package ingest

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/md5"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	pgMinSCRAMIterations = 4096
	pgMaxSCRAMIterations = 1000000
)

var (
	pgSSLRequestMsg = []byte{0, 0, 0, 8, 0x04, 0xD2, 0x16, 0x2F}
	pgSchemaIdentRe = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_$]*$`)
)

func validatePGStartupField(field, val string) error {
	if strings.ContainsAny(val, "\x00\r\n") {
		return fmt.Errorf("postgres %s contains disallowed control characters", field)
	}
	return nil
}

func validatePGSchemas(schemas []string) ([]string, error) {
	if len(schemas) == 0 {
		return []string{"public"}, nil
	}
	out := make([]string, 0, len(schemas))
	for _, raw := range schemas {
		sc := strings.TrimSpace(raw)
		if sc == "" {
			continue
		}
		if err := validatePGStartupField("schema", sc); err != nil {
			return nil, err
		}
		if !pgSchemaIdentRe.MatchString(sc) {
			return nil, fmt.Errorf("invalid postgres schema identifier %q", sc)
		}
		out = append(out, sc)
	}
	if len(out) == 0 {
		return []string{"public"}, nil
	}
	return out, nil
}

// PostgresScraper inspects tables from information_schema.tables using pure-stdlib
// PostgreSQL Wire Protocol v3 (supports TLS via SSLRequest and trust, cleartext, md5, and SCRAM-SHA-256 auth).
type PostgresScraper struct {
	TargetName  string
	Host        string
	Port        int
	Database    string
	User        string
	Password    string
	SSLMode     string
	SSLRootCert string
	Schemas     []string
	DialContext func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (s *PostgresScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "PostgreSQL"
}

func (s *PostgresScraper) Kind() string { return "postgres" }

func (s *PostgresScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	if strings.TrimSpace(s.Host) == "" || strings.TrimSpace(s.Database) == "" || strings.TrimSpace(s.User) == "" {
		return domain.IngestBatch{}, fmt.Errorf("postgres host, database, and user are required")
	}
	if err := validatePGStartupField("database", s.Database); err != nil {
		return domain.IngestBatch{}, err
	}
	if err := validatePGStartupField("user", s.User); err != nil {
		return domain.IngestBatch{}, err
	}
	sslMode, err := normalizePGSSLMode(s.SSLMode)
	if err != nil {
		return domain.IngestBatch{}, err
	}
	port := s.Port
	if port == 0 {
		port = 5432
	}
	schemas, err := validatePGSchemas(s.Schemas)
	if err != nil {
		return domain.IngestBatch{}, err
	}

	tables, err := queryPostgresTablesTLSWithDialer(ctx, s.Host, port, s.Database, s.User, s.Password, sslMode, strings.TrimSpace(s.SSLRootCert), schemas, s.DialContext)
	if err != nil {
		return domain.IngestBatch{}, fmt.Errorf("postgres information_schema scrape: %w", err)
	}

	sort.Strings(tables)
	containerID, containerName := CanonicalDBContainer(domain.ContainerPostgres, s.TargetName, s.Host, s.Database)
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: containerName,
				Kind: domain.ContainerPostgres,
			},
		},
	}

	for _, tbl := range tables {
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          CanonicalResourceID(containerID, tbl),
			ContainerID: containerID,
			Name:        tbl,
			Kind:        domain.ResourceTable,
		})
	}
	return batch, nil
}

func normalizePGSSLMode(raw string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode == "" {
		return "prefer", nil
	}
	switch mode {
	case "disable", "prefer", "require", "verify-ca", "verify-full":
		return mode, nil
	default:
		return "", fmt.Errorf("unsupported postgres sslMode %q (valid: disable, prefer, require, verify-ca, verify-full)", raw)
	}
}

func buildPGTLSConfig(host, sslMode, sslRootCert string) (*tls.Config, error) {
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
	}
	switch sslMode {
	case "prefer", "require":
		slog.Warn("WARN: postgres TLS certificate verification disabled; use sslMode=verify-full in production",
			"host", host,
			"sslMode", sslMode,
		)
		cfg.InsecureSkipVerify = true
		return cfg, nil
	case "verify-ca", "verify-full":
		pool, err := loadPGCertPool(sslRootCert)
		if err != nil {
			return nil, err
		}
		if sslMode == "verify-ca" {
			cfg.InsecureSkipVerify = true
			cfg.VerifyConnection = func(cs tls.ConnectionState) error {
				if len(cs.PeerCertificates) == 0 {
					return fmt.Errorf("postgres TLS server sent no peer certificates")
				}
				intermediates := x509.NewCertPool()
				for _, cert := range cs.PeerCertificates[1:] {
					intermediates.AddCert(cert)
				}
				_, err := cs.PeerCertificates[0].Verify(x509.VerifyOptions{
					Roots:         pool,
					Intermediates: intermediates,
				})
				return err
			}
			return cfg, nil
		}
		cfg.ServerName = host
		cfg.RootCAs = pool
		return cfg, nil
	default:
		return nil, fmt.Errorf("unsupported postgres sslMode %q", sslMode)
	}
}

func loadPGCertPool(rootCertPath string) (*x509.CertPool, error) {
	if rootCertPath == "" {
		pool, err := x509.SystemCertPool()
		if err != nil {
			return nil, fmt.Errorf("load system cert pool: %w", err)
		}
		return pool, nil
	}
	pemBytes, err := os.ReadFile(rootCertPath)
	if err != nil {
		return nil, fmt.Errorf("read postgres sslRootCert %q: %w", rootCertPath, err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pemBytes) {
		return nil, fmt.Errorf("parse postgres sslRootCert %q: no valid PEM certificates found", rootCertPath)
	}
	return pool, nil
}

func queryPostgresTables(ctx context.Context, addr, database, user, password string, schemas []string) ([]string, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		return nil, err
	}
	return queryPostgresTablesTLS(ctx, host, port, database, user, password, "prefer", "", schemas)
}

func queryPostgresTablesTLS(ctx context.Context, host string, port int, database, user, password, sslMode, sslRootCert string, schemas []string) ([]string, error) {
	return queryPostgresTablesTLSWithDialer(ctx, host, port, database, user, password, sslMode, sslRootCert, schemas, nil)
}

func queryPostgresTablesTLSWithDialer(ctx context.Context, host string, port int, database, user, password, sslMode, sslRootCert string, schemas []string, dialCtx func(ctx context.Context, network, addr string) (net.Conn, error)) ([]string, error) {
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	if dialCtx == nil {
		var dialer net.Dialer
		dialCtx = dialer.DialContext
	}
	conn, err := dialCtx(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	}

	tlsActive := false
	if sslMode != "disable" {
		if _, err := conn.Write(pgSSLRequestMsg); err != nil {
			return nil, fmt.Errorf("send postgres SSLRequest: %w", err)
		}
		var reply [1]byte
		if _, err := io.ReadFull(conn, reply[:]); err != nil {
			return nil, fmt.Errorf("read postgres SSLRequest reply: %w", err)
		}
		switch reply[0] {
		case 'S':
			tlsCfg, err := buildPGTLSConfig(host, sslMode, sslRootCert)
			if err != nil {
				return nil, err
			}
			tlsConn := tls.Client(conn, tlsCfg)
			if err := tlsConn.HandshakeContext(ctx); err != nil {
				return nil, fmt.Errorf("postgres TLS handshake: %w", err)
			}
			conn = tlsConn
			tlsActive = true
		case 'N':
			if sslMode != "prefer" {
				return nil, fmt.Errorf("postgres server refused TLS")
			}
			slog.Warn("WARN: postgres server refused TLS; downgrading to plaintext due to sslMode=prefer",
				"host", host,
				"port", port,
			)
		default:
			return nil, fmt.Errorf("unexpected postgres SSLRequest reply byte 0x%02x", reply[0])
		}
	}

	// Send StartupMessage (protocol 3.0 = 196608)
	if err := writePGStartup(conn, user, database); err != nil {
		return nil, err
	}

	var scram pgSCRAMState

	// Read authentication / startup handshake until ReadyForQuery ('Z')
	for {
		msgType, payload, err := readPGMessage(conn)
		if err != nil {
			return nil, err
		}
		switch msgType {
		case 'R': // Authentication
			if len(payload) < 4 {
				return nil, fmt.Errorf("malformed postgres auth message")
			}
			authType := binary.BigEndian.Uint32(payload[:4])
			switch authType {
			case 0: // AuthenticationOk
				if scram.started && !scram.verified {
					return nil, fmt.Errorf("postgres server skipped SCRAM-SHA-256 final verification")
				}
			case 3: // CleartextPassword
				if scram.started {
					return nil, fmt.Errorf("unexpected postgres auth downgrade after SCRAM started")
				}
				if !tlsActive && sslMode != "disable" {
					return nil, fmt.Errorf("refusing postgres cleartext password auth over non-TLS connection (enable TLS or explicitly set sslMode=disable)")
				}
				if err := writePGPassword(conn, password); err != nil {
					return nil, err
				}
			case 5: // MD5Password
				if scram.started {
					return nil, fmt.Errorf("unexpected postgres auth downgrade after SCRAM started")
				}
				if len(payload) < 8 {
					return nil, fmt.Errorf("malformed postgres md5 salt")
				}
				salt := payload[4:8]
				hash := pgMD5Password(user, password, salt)
				if err := writePGPassword(conn, hash); err != nil {
					return nil, err
				}
			case 10: // AuthenticationSASL
				if scram.started {
					return nil, fmt.Errorf("unexpected duplicate postgres AuthenticationSASL message")
				}
				if !hasPGMechanism(payload[4:], "SCRAM-SHA-256") {
					return nil, fmt.Errorf("postgres server does not offer SCRAM-SHA-256")
				}
				if err := scram.start(conn); err != nil {
					return nil, err
				}
			case 11: // AuthenticationSASLContinue
				if !scram.started || scram.continued {
					return nil, fmt.Errorf("unexpected postgres AuthenticationSASLContinue message")
				}
				if err := scram.handleContinue(conn, password, string(payload[4:])); err != nil {
					return nil, err
				}
			case 12: // AuthenticationSASLFinal
				if !scram.continued || scram.verified {
					return nil, fmt.Errorf("unexpected postgres AuthenticationSASLFinal message")
				}
				if err := scram.handleFinal(string(payload[4:])); err != nil {
					return nil, err
				}
			default:
				return nil, fmt.Errorf("unsupported postgres auth method %d (supported: trust, cleartext, md5, scram-sha-256)", authType)
			}
		case 'E': // ErrorResponse
			return nil, fmt.Errorf("postgres error: %s", parsePGError(payload))
		case 'Z': // ReadyForQuery
			if scram.started && !scram.verified {
				return nil, fmt.Errorf("postgres server skipped SCRAM-SHA-256 final verification")
			}
			goto sendQuery
		}
	}

sendQuery:
	quotedSchemas := make([]string, 0, len(schemas))
	validSchemas, err := validatePGSchemas(schemas)
	if err != nil {
		return nil, err
	}
	for _, sc := range validSchemas {
		quotedSchemas = append(quotedSchemas, "'"+sc+"'")
	}

	sql := fmt.Sprintf(
		"SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema IN (%s) ORDER BY table_schema, table_name",
		strings.Join(quotedSchemas, ","),
	)
	if err := writePGSimpleQuery(conn, sql); err != nil {
		return nil, err
	}

	var tables []string

	for {
		msgType, payload, err := readPGMessage(conn)
		if err != nil {
			return nil, err
		}
		switch msgType {
		case 'D': // DataRow
			cols, err := parsePGDataRow(payload)
			if err != nil {
				return nil, err
			}
			if len(cols) >= 2 {
				name := cols[1]
				if cols[0] != "" && !strings.EqualFold(cols[0], "public") {
					name = cols[0] + "." + cols[1]
				}
				if name != "" {
					tables = append(tables, name)
				}
			}
		case 'E':
			return nil, fmt.Errorf("postgres query error: %s", parsePGError(payload))
		case 'Z': // ReadyForQuery (query complete)
			// Send Terminate ('X') politely
			_, _ = conn.Write([]byte{'X', 0, 0, 0, 4})
			return tables, nil
		}
	}
}

type pgSCRAMState struct {
	started           bool
	continued         bool
	verified          bool
	clientNonce       string
	clientFirstBare   string
	expectedServerSig []byte
}

func hasPGMechanism(raw []byte, target string) bool {
	for _, p := range bytes.Split(raw, []byte{0}) {
		if string(p) == target {
			return true
		}
	}
	return false
}

func (st *pgSCRAMState) start(w io.Writer) error {
	nonceBytes := make([]byte, 18)
	if _, err := rand.Read(nonceBytes); err != nil {
		return fmt.Errorf("generate SCRAM nonce: %w", err)
	}
	cNonce := base64.StdEncoding.EncodeToString(nonceBytes)
	clientFirstBare := "n=,r=" + cNonce
	clientFirst := "n,," + clientFirstBare

	var frame bytes.Buffer
	mech := "SCRAM-SHA-256\x00"
	frame.WriteByte('p')
	_ = binary.Write(&frame, binary.BigEndian, int32(4+len(mech)+4+len(clientFirst)))
	frame.WriteString(mech)
	_ = binary.Write(&frame, binary.BigEndian, int32(len(clientFirst)))
	frame.WriteString(clientFirst)
	if _, err := w.Write(frame.Bytes()); err != nil {
		return err
	}

	st.started = true
	st.clientNonce = cNonce
	st.clientFirstBare = clientFirstBare
	return nil
}

func (st *pgSCRAMState) handleContinue(w io.Writer, password, serverFirst string) error {
	attrs := parseSCRAMAttrs(serverFirst)
	serverNonce := attrs["r"]
	saltB64 := attrs["s"]
	iterStr := attrs["i"]

	if serverNonce == "" || len(serverNonce) <= len(st.clientNonce) || !strings.HasPrefix(serverNonce, st.clientNonce) {
		return fmt.Errorf("SCRAM-SHA-256 server nonce does not match client nonce")
	}
	salt, err := base64.StdEncoding.DecodeString(saltB64)
	if err != nil || len(salt) == 0 {
		return fmt.Errorf("SCRAM-SHA-256 invalid or empty salt")
	}
	iterations, err := strconv.Atoi(iterStr)
	if err != nil || iterations < pgMinSCRAMIterations || iterations > pgMaxSCRAMIterations {
		return fmt.Errorf("SCRAM-SHA-256 invalid iteration count %q", iterStr)
	}

	saltedPassword, err := pbkdf2.Key(sha256.New, password, salt, iterations, sha256.Size)
	if err != nil {
		return fmt.Errorf("SCRAM-SHA-256 PBKDF2: %w", err)
	}
	clientKey := hmacSHA256(saltedPassword, []byte("Client Key"))
	storedKeySum := sha256.Sum256(clientKey)
	storedKey := storedKeySum[:]

	clientFinalWithoutProof := "c=biws,r=" + serverNonce
	authMessage := st.clientFirstBare + "," + serverFirst + "," + clientFinalWithoutProof

	clientSig := hmacSHA256(storedKey, []byte(authMessage))
	clientProof := make([]byte, len(clientKey))
	for i := range clientKey {
		clientProof[i] = clientKey[i] ^ clientSig[i]
	}

	serverKey := hmacSHA256(saltedPassword, []byte("Server Key"))
	st.expectedServerSig = hmacSHA256(serverKey, []byte(authMessage))

	clientFinal := clientFinalWithoutProof + ",p=" + base64.StdEncoding.EncodeToString(clientProof)
	var frame bytes.Buffer
	frame.WriteByte('p')
	_ = binary.Write(&frame, binary.BigEndian, int32(4+len(clientFinal)))
	frame.WriteString(clientFinal)
	if _, err := w.Write(frame.Bytes()); err != nil {
		return err
	}
	st.continued = true
	return nil
}

func (st *pgSCRAMState) handleFinal(serverFinal string) error {
	attrs := parseSCRAMAttrs(serverFinal)
	if errMsg := attrs["e"]; errMsg != "" {
		return fmt.Errorf("SCRAM-SHA-256 server error: %s", errMsg)
	}
	vB64 := attrs["v"]
	if vB64 == "" {
		return fmt.Errorf("SCRAM-SHA-256 missing server signature")
	}
	gotSig, err := base64.StdEncoding.DecodeString(vB64)
	if err != nil || !hmac.Equal(gotSig, st.expectedServerSig) {
		return fmt.Errorf("SCRAM-SHA-256 server signature mismatch")
	}
	st.verified = true
	return nil
}

func parseSCRAMAttrs(s string) map[string]string {
	out := make(map[string]string)
	for _, part := range strings.Split(s, ",") {
		if len(part) >= 2 && part[1] == '=' {
			out[part[:1]] = part[2:]
		}
	}
	return out
}

func hmacSHA256(key, msg []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(msg)
	return mac.Sum(nil)
}

func writePGStartup(w io.Writer, user, database string) error {
	if err := validatePGStartupField("user", user); err != nil {
		return err
	}
	if err := validatePGStartupField("database", database); err != nil {
		return err
	}
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, int32(196608)) // 3.0
	body.WriteString("user\x00" + user + "\x00")
	body.WriteString("database\x00" + database + "\x00")
	body.WriteByte(0)

	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(body.Len()+4))
	frame.Write(body.Bytes())
	_, err := w.Write(frame.Bytes())
	return err
}

func writePGPassword(w io.Writer, password string) error {
	var frame bytes.Buffer
	frame.WriteByte('p')
	_ = binary.Write(&frame, binary.BigEndian, int32(len(password)+1+4))
	frame.WriteString(password)
	frame.WriteByte(0)
	_, err := w.Write(frame.Bytes())
	return err
}

func writePGSimpleQuery(w io.Writer, query string) error {
	var frame bytes.Buffer
	frame.WriteByte('Q')
	_ = binary.Write(&frame, binary.BigEndian, int32(len(query)+1+4))
	frame.WriteString(query)
	frame.WriteByte(0)
	_, err := w.Write(frame.Bytes())
	return err
}

func readPGMessage(r io.Reader) (byte, []byte, error) {
	var header [5]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return 0, nil, err
	}
	msgType := header[0]
	length := int(binary.BigEndian.Uint32(header[1:5]))
	if length < 4 || length > 16<<20 {
		return 0, nil, fmt.Errorf("invalid postgres message length %d", length)
	}
	payload := make([]byte, length-4)
	if len(payload) > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
	}
	return msgType, payload, nil
}

func parsePGDataRow(payload []byte) ([]string, error) {
	r := bytes.NewReader(payload)
	var colCount int16
	if err := binary.Read(r, binary.BigEndian, &colCount); err != nil {
		return nil, err
	}
	if colCount < 0 {
		return nil, fmt.Errorf("invalid negative postgres column count %d", colCount)
	}
	cols := make([]string, 0, colCount)
	for i := int16(0); i < colCount; i++ {
		var colLen int32
		if err := binary.Read(r, binary.BigEndian, &colLen); err != nil {
			return nil, err
		}
		if colLen < 0 {
			cols = append(cols, "")
			continue
		}
		if int64(colLen) > int64(r.Len()) {
			return nil, fmt.Errorf("postgres column length %d exceeds remaining row bytes %d", colLen, r.Len())
		}
		buf := make([]byte, colLen)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		cols = append(cols, string(buf))
	}
	return cols, nil
}

func parsePGError(payload []byte) string {
	parts := bytes.Split(payload, []byte{0})
	for _, p := range parts {
		if len(p) > 1 && p[0] == 'M' {
			return string(p[1:])
		}
	}
	return "unknown error"
}

func pgMD5Password(user, password string, salt []byte) string {
	inner := md5.Sum([]byte(password + user))
	innerHex := hex.EncodeToString(inner[:])
	outer := md5.Sum(append([]byte(innerHex), salt...))
	return "md5" + hex.EncodeToString(outer[:])
}
