package ingest

import (
	"bufio"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	maxRedisReplyBytes = 1 << 20 // 1 MiB safety cap for INFO keyspace output
	maxRedisLineBytes  = 8192    // 8 KiB cap for single RESP2 header/status line
)

// RedisScraper inspects Redis logical databases via pure-stdlib RESP2 protocol
// using read-only PING and INFO keyspace commands (never KEYS *).
type RedisScraper struct {
	TargetName  string
	Host        string
	Port        int
	Username    string
	Password    string
	UseTLS      bool
	DialContext func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (s *RedisScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "Redis"
}

func (s *RedisScraper) Kind() string { return "redis" }

func (s *RedisScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	host := strings.TrimSpace(s.Host)
	if host == "" {
		return domain.IngestBatch{}, fmt.Errorf("redis host is required")
	}
	port := s.Port
	if port == 0 {
		port = 6379
	}

	dbs, err := queryRedisKeyspace(ctx, host, port, s.Username, s.Password, s.UseTLS, s.DialContext)
	if err != nil {
		return domain.IngestBatch{}, fmt.Errorf("redis keyspace scrape: %w", err)
	}
	if len(dbs) == 0 {
		dbs = []string{"db0"}
	}
	sort.Strings(dbs)

	containerID, containerName := CanonicalBrokerOrCacheContainer(domain.ContainerRedis, s.TargetName)
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: containerName,
				Kind: domain.ContainerRedis,
			},
		},
	}
	for _, dbName := range dbs {
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          CanonicalResourceID(containerID, dbName),
			ContainerID: containerID,
			Name:        dbName,
			Kind:        domain.ResourceCache,
		})
	}
	return batch, nil
}

func queryRedisKeyspace(
	ctx context.Context,
	host string,
	port int,
	username, password string,
	useTLS bool,
	dialCtx func(ctx context.Context, network, addr string) (net.Conn, error),
) ([]string, error) {
	if dialCtx == nil {
		var dialer net.Dialer
		dialCtx = dialer.DialContext
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	conn, err := dialCtx(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	}

	if useTLS {
		tlsConn := tls.Client(conn, &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: host,
		})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return nil, fmt.Errorf("redis TLS handshake: %w", err)
		}
		conn = tlsConn
	}

	br := bufio.NewReaderSize(conn, maxRedisLineBytes)

	if password != "" {
		var authCmd []string
		if strings.TrimSpace(username) != "" {
			authCmd = []string{"AUTH", strings.TrimSpace(username), password}
		} else {
			authCmd = []string{"AUTH", password}
		}
		if err := writeRESP2Command(conn, authCmd...); err != nil {
			return nil, fmt.Errorf("send redis AUTH: %w", err)
		}
		if _, err := readRESP2Reply(br); err != nil {
			return nil, fmt.Errorf("redis AUTH failed: %w", err)
		}
	}

	if err := writeRESP2Command(conn, "PING"); err != nil {
		return nil, fmt.Errorf("send redis PING: %w", err)
	}
	pong, err := readRESP2Reply(br)
	if err != nil {
		return nil, fmt.Errorf("redis PING failed: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(pong), "PONG") {
		return nil, fmt.Errorf("unexpected redis PING reply %q", pong)
	}

	if err := writeRESP2Command(conn, "INFO", "keyspace"); err != nil {
		return nil, fmt.Errorf("send redis INFO keyspace: %w", err)
	}
	info, err := readRESP2Reply(br)
	if err != nil {
		return nil, fmt.Errorf("redis INFO keyspace failed: %w", err)
	}

	return parseRedisKeyspaceInfo(info), nil
}

func writeRESP2Command(w io.Writer, args ...string) error {
	var b strings.Builder
	b.WriteByte('*')
	b.WriteString(strconv.Itoa(len(args)))
	b.WriteString("\r\n")
	for _, arg := range args {
		b.WriteByte('$')
		b.WriteString(strconv.Itoa(len(arg)))
		b.WriteString("\r\n")
		b.WriteString(arg)
		b.WriteString("\r\n")
	}
	_, err := io.WriteString(w, b.String())
	return err
}

func readRESP2Reply(r *bufio.Reader) (string, error) {
	slice, err := r.ReadSlice('\n')
	if err != nil {
		if err == bufio.ErrBufferFull {
			return "", fmt.Errorf("RESP2 reply line exceeds %d byte limit", maxRedisLineBytes)
		}
		return "", err
	}
	line := strings.TrimRight(string(slice), "\r\n")
	if line == "" {
		return "", fmt.Errorf("empty RESP2 reply")
	}
	prefix := line[0]
	rest := line[1:]
	switch prefix {
	case '+':
		return rest, nil
	case '-':
		return "", fmt.Errorf("server error: %s", rest)
	case ':':
		return rest, nil
	case '$':
		length, err := strconv.Atoi(rest)
		if err != nil {
			return "", fmt.Errorf("invalid RESP2 bulk length %q", rest)
		}
		if length < 0 {
			return "", nil
		}
		if length > maxRedisReplyBytes {
			return "", fmt.Errorf("RESP2 bulk reply exceeds %d byte limit", maxRedisReplyBytes)
		}
		buf := make([]byte, length+2) // payload + CRLF
		if _, err := io.ReadFull(r, buf); err != nil {
			return "", err
		}
		if buf[length] != '\r' || buf[length+1] != '\n' {
			return "", fmt.Errorf("malformed RESP2 bulk reply terminator")
		}
		return string(buf[:length]), nil
	default:
		return "", fmt.Errorf("unsupported RESP2 reply prefix %q", string(prefix))
	}
}

func parseRedisKeyspaceInfo(info string) []string {
	seen := make(map[string]bool)
	var dbs []string
	for _, rawLine := range strings.Split(info, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		name := strings.TrimSpace(line[:colon])
		meta := line[colon+1:]
		if !strings.HasPrefix(name, "db") || !strings.Contains(meta, "keys=") {
			continue
		}
		if _, err := strconv.Atoi(name[2:]); err != nil {
			continue
		}
		if !seen[name] {
			seen[name] = true
			dbs = append(dbs, name)
		}
	}
	return dbs
}
