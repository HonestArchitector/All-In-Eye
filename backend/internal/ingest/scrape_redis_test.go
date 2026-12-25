package ingest

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func startMockRESP2Server(t *testing.T, expectedUser, expectedPass, keyspace string) (string, int, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock redis: %v", err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				br := bufio.NewReader(c)
				for {
					cmd, err := readMockRESP2Command(br)
					if err != nil || len(cmd) == 0 {
						return
					}
					switch strings.ToUpper(cmd[0]) {
					case "AUTH":
						ok := false
						if len(cmd) == 2 && expectedUser == "" && cmd[1] == expectedPass {
							ok = true
						} else if len(cmd) == 3 && cmd[1] == expectedUser && cmd[2] == expectedPass {
							ok = true
						}
						if ok {
							_, _ = io.WriteString(c, "+OK\r\n")
						} else {
							_, _ = io.WriteString(c, "-WRONGPASS invalid username-password pair\r\n")
						}
					case "PING":
						_, _ = io.WriteString(c, "+PONG\r\n")
					case "INFO":
						_, _ = fmt.Fprintf(c, "$%d\r\n%s\r\n", len(keyspace), keyspace)
					default:
						_, _ = io.WriteString(c, "-ERR unknown command\r\n")
					}
				}
			}(conn)
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	return host, port, func() {
		_ = ln.Close()
		<-done
	}
}

func readMockRESP2Command(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimRight(line, "\r\n")
	if !strings.HasPrefix(line, "*") {
		return nil, fmt.Errorf("expected array header, got %q", line)
	}
	n, err := strconv.Atoi(line[1:])
	if err != nil {
		return nil, err
	}
	args := make([]string, 0, n)
	for i := 0; i < n; i++ {
		hdr, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		hdr = strings.TrimRight(hdr, "\r\n")
		if !strings.HasPrefix(hdr, "$") {
			return nil, fmt.Errorf("expected bulk header, got %q", hdr)
		}
		length, err := strconv.Atoi(hdr[1:])
		if err != nil {
			return nil, err
		}
		buf := make([]byte, length+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		args = append(args, string(buf[:length]))
	}
	return args, nil
}

func TestRedisScraperAuthAndKeyspace(t *testing.T) {
	keyspace := "# Keyspace\r\ndb0:keys=42,expires=5,avg_ttl=100\r\ndb2:keys=7,expires=0,avg_ttl=0\r\n"
	host, port, stop := startMockRESP2Server(t, "observer", "secret123", keyspace)
	defer stop()

	scraper := &RedisScraper{
		TargetName: "Session Redis",
		Host:       host,
		Port:       port,
		Username:   "observer",
		Password:   "secret123",
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	batch, err := scraper.Scrape(ctx)
	if err != nil {
		t.Fatalf("Scrape failed: %v", err)
	}
	if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerRedis {
		t.Fatalf("unexpected containers: %+v", batch.Containers)
	}
	if len(batch.Resources) != 2 || batch.Resources[0].Name != "db0" || batch.Resources[1].Name != "db2" {
		t.Fatalf("unexpected resources: %+v", batch.Resources)
	}
	for _, r := range batch.Resources {
		if r.Kind != domain.ResourceCache {
			t.Fatalf("expected cache resource kind, got %s", r.Kind)
		}
	}
}

func TestRedisScraperEmptyKeyspaceDefaultsToDB0(t *testing.T) {
	host, port, stop := startMockRESP2Server(t, "", "", "# Keyspace\r\n")
	defer stop()

	scraper := &RedisScraper{
		TargetName: "Empty Redis",
		Host:       host,
		Port:       port,
	}
	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Scrape failed: %v", err)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "db0" {
		t.Fatalf("expected fallback db0 resource, got %+v", batch.Resources)
	}
}

func TestRedisScraperWrongPassword(t *testing.T) {
	host, port, stop := startMockRESP2Server(t, "", "right-pass", "# Keyspace\r\n")
	defer stop()

	scraper := &RedisScraper{
		TargetName: "Auth Redis",
		Host:       host,
		Port:       port,
		Password:   "wrong-pass",
	}
	if _, err := scraper.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "AUTH failed") {
		t.Fatalf("expected AUTH failure, got %v", err)
	}
}

func TestRedisScraperRequiresHost(t *testing.T) {
	scraper := &RedisScraper{}
	if _, err := scraper.Scrape(context.Background()); err == nil {
		t.Fatalf("expected error when host is empty")
	}
}

func TestRedisScraperRejectsOversizedUnterminatedLine(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		// Consume PING request minimally then send >8 KiB unterminated line.
		buf := make([]byte, 64)
		_, _ = conn.Read(buf)
		_, _ = io.WriteString(conn, "+"+strings.Repeat("A", maxRedisLineBytes+128))
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	scraper := &RedisScraper{
		TargetName: "Oversized Redis",
		Host:       host,
		Port:       port,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := scraper.Scrape(ctx); err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Fatalf("expected oversized RESP2 line error, got %v", err)
	}
}
