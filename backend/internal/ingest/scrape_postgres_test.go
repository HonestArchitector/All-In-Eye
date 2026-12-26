package ingest

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/binary"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type mockPGOptions struct {
	allowTLS       bool
	tlsCert        tls.Certificate
	useSCRAM       bool
	password       string
	tamperSCRAMSig bool
	skipSCRAMFinal bool
	tables         []string
}

func startMockPGServer(t *testing.T, opts mockPGOptions) (string, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

		var msgLen int32
		if err := binary.Read(conn, binary.BigEndian, &msgLen); err != nil {
			return
		}
		body := make([]byte, msgLen-4)
		if _, err := readFull(conn, body); err != nil {
			return
		}

		// Handle SSLRequest (length 8, code 80877103 = 0x04D2162F)
		if msgLen == 8 && bytes.Equal(body, []byte{0x04, 0xD2, 0x16, 0x2F}) {
			if opts.allowTLS {
				_, _ = conn.Write([]byte{'S'})
				tlsConn := tls.Server(conn, &tls.Config{
					MinVersion:   tls.VersionTLS12,
					Certificates: []tls.Certificate{opts.tlsCert},
				})
				if err := tlsConn.Handshake(); err != nil {
					return
				}
				conn = tlsConn
			} else {
				_, _ = conn.Write([]byte{'N'})
			}
			// Now read actual StartupMessage
			if err := binary.Read(conn, binary.BigEndian, &msgLen); err != nil {
				return
			}
			if msgLen < 4 || msgLen > 1<<20 {
				return
			}
			body = make([]byte, msgLen-4)
			if _, err := readFull(conn, body); err != nil {
				return
			}
		}

		if opts.useSCRAM {
			if !handleMockSCRAM(conn, opts.password, opts.tamperSCRAMSig, opts.skipSCRAMFinal) {
				return
			}
		}

		// AuthenticationOk + ReadyForQuery
		writePGAuthMsg(conn, 0, nil)
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})

		// Read SimpleQuery
		if _, _, err := readPGMessage(conn); err != nil {
			return
		}
		for _, tbl := range opts.tables {
			writeTestPGDataRow(conn, "public", tbl)
		}
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	return host, port
}

func readFull(conn net.Conn, buf []byte) (int, error) {
	total := 0
	for total < len(buf) {
		n, err := conn.Read(buf[total:])
		total += n
		if err != nil {
			return total, err
		}
	}
	return total, nil
}

func writePGAuthMsg(conn net.Conn, authType uint32, extra []byte) {
	var frame bytes.Buffer
	frame.WriteByte('R')
	_ = binary.Write(&frame, binary.BigEndian, int32(8+len(extra)))
	_ = binary.Write(&frame, binary.BigEndian, authType)
	frame.Write(extra)
	_, _ = conn.Write(frame.Bytes())
}

func handleMockSCRAM(conn net.Conn, password string, tamperSig, skipFinal bool) bool {
	// AuthenticationSASL: offer SCRAM-SHA-256
	writePGAuthMsg(conn, 10, []byte("SCRAM-SHA-256\x00\x00"))

	// Read SASLInitialResponse ('p')
	msgType, payload, err := readPGMessage(conn)
	if err != nil || msgType != 'p' {
		return false
	}
	nul := bytes.IndexByte(payload, 0)
	if nul < 0 || string(payload[:nul]) != "SCRAM-SHA-256" {
		return false
	}
	rest := payload[nul+1:]
	if len(rest) < 4 {
		return false
	}
	initLen := int(binary.BigEndian.Uint32(rest[:4]))
	if len(rest) < 4+initLen {
		return false
	}
	clientFirst := string(rest[4 : 4+initLen])
	if !strings.HasPrefix(clientFirst, "n,,") {
		return false
	}
	clientFirstBare := strings.TrimPrefix(clientFirst, "n,,")
	cAttrs := parseSCRAMAttrs(clientFirstBare)
	cNonce := cAttrs["r"]
	if cNonce == "" {
		return false
	}

	serverNonce := cNonce + "ServerEntropyXYZ"
	salt := []byte("0123456789abcdef")
	iterations := 4096
	serverFirst := "r=" + serverNonce + ",s=" + base64.StdEncoding.EncodeToString(salt) + ",i=" + strconv.Itoa(iterations)
	writePGAuthMsg(conn, 11, []byte(serverFirst))

	// Read SASLResponse ('p')
	msgType, payload, err = readPGMessage(conn)
	if err != nil || msgType != 'p' {
		return false
	}
	clientFinal := string(payload)
	idx := strings.LastIndex(clientFinal, ",p=")
	if idx < 0 {
		return false
	}
	clientFinalWithoutProof := clientFinal[:idx]
	gotProof, err := base64.StdEncoding.DecodeString(clientFinal[idx+3:])
	if err != nil {
		return false
	}

	saltedPassword, err := pbkdf2.Key(sha256.New, password, salt, iterations, sha256.Size)
	if err != nil {
		return false
	}
	authMessage := clientFirstBare + "," + serverFirst + "," + clientFinalWithoutProof
	clientKey := hmacSHA256(saltedPassword, []byte("Client Key"))
	storedKeySum := sha256.Sum256(clientKey)
	clientSig := hmacSHA256(storedKeySum[:], []byte(authMessage))
	expectedProof := make([]byte, len(clientKey))
	for i := range clientKey {
		expectedProof[i] = clientKey[i] ^ clientSig[i]
	}
	if !bytes.Equal(gotProof, expectedProof) {
		return false
	}

	if skipFinal {
		return true
	}

	serverKey := hmacSHA256(saltedPassword, []byte("Server Key"))
	serverSig := hmacSHA256(serverKey, []byte(authMessage))
	if tamperSig {
		serverSig[0] ^= 0xff
	}
	writePGAuthMsg(conn, 12, []byte("v="+base64.StdEncoding.EncodeToString(serverSig)))
	return true
}

func makeSelfSignedCert(t *testing.T, dnsNames []string, ips []net.IP) (tls.Certificate, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "mock-pg"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA:         true,
		BasicConstraintsValid: true,
		DNSNames:     dnsNames,
		IPAddresses:  ips,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	tlsCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatalf("key pair: %v", err)
	}
	caPath := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caPath, certPEM, 0600); err != nil {
		t.Fatalf("write ca pem: %v", err)
	}
	return tlsCert, caPath
}

func TestPostgresScraperUnknownSSLMode(t *testing.T) {
	s := &PostgresScraper{Host: "127.0.0.1", Database: "app", User: "u", SSLMode: "allow-invalid"}
	if _, err := s.Scrape(context.Background()); err == nil {
		t.Fatal("expected error for unknown sslMode")
	}
}

func TestPostgresScraperSSLRefused(t *testing.T) {
	host, port := startMockPGServer(t, mockPGOptions{allowTLS: false, tables: []string{"orders"}})

	// require + server 'N' => error
	reqScraper := &PostgresScraper{Host: host, Port: port, Database: "app", User: "u", SSLMode: "require"}
	if _, err := reqScraper.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "refused TLS") {
		t.Fatalf("expected refused TLS error for require mode, got %v", err)
	}

	host2, port2 := startMockPGServer(t, mockPGOptions{allowTLS: false, tables: []string{"orders"}})
	// prefer + server 'N' => succeeds over plain TCP
	prefScraper := &PostgresScraper{Host: host2, Port: port2, Database: "app", User: "u", SSLMode: "prefer"}
	batch, err := prefScraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("expected prefer mode to succeed when server refuses TLS, got %v", err)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "orders" {
		t.Fatalf("unexpected resources: %+v", batch.Resources)
	}
}

func TestPostgresScraperTLSVerifyFullAndSCRAM(t *testing.T) {
	cert, caPath := makeSelfSignedCert(t, []string{"localhost"}, []net.IP{net.ParseIP("127.0.0.1")})
	host, port := startMockPGServer(t, mockPGOptions{
		allowTLS: true,
		tlsCert:  cert,
		useSCRAM: true,
		password: "super-secret-pg-password",
		tables:   []string{"orders", "invoices"},
	})

	s := &PostgresScraper{
		Host:        host,
		Port:        port,
		Database:    "app",
		User:        "aine",
		Password:    "super-secret-pg-password",
		SSLMode:     "verify-full",
		SSLRootCert: caPath,
	}
	batch, err := s.Scrape(context.Background())
	if err != nil {
		t.Fatalf("verify-full + SCRAM-SHA-256 failed: %v", err)
	}
	if len(batch.Resources) != 2 || batch.Resources[0].Name != "invoices" || batch.Resources[1].Name != "orders" {
		t.Fatalf("unexpected resources: %+v", batch.Resources)
	}
}

func TestPostgresScraperVerifyCAvsVerifyFullHostnameMismatch(t *testing.T) {
	cert, caPath := makeSelfSignedCert(t, []string{"wrong-host.example.com"}, nil)

	// verify-ca succeeds when chain is valid even if hostname mismatches
	host, port := startMockPGServer(t, mockPGOptions{allowTLS: true, tlsCert: cert, tables: []string{"users"}})
	caScraper := &PostgresScraper{
		Host:        host,
		Port:        port,
		Database:    "app",
		User:        "u",
		SSLMode:     "verify-ca",
		SSLRootCert: caPath,
	}
	if _, err := caScraper.Scrape(context.Background()); err != nil {
		t.Fatalf("expected verify-ca to succeed with hostname mismatch, got %v", err)
	}

	// verify-full fails when hostname mismatches
	host2, port2 := startMockPGServer(t, mockPGOptions{allowTLS: true, tlsCert: cert, tables: []string{"users"}})
	fullScraper := &PostgresScraper{
		Host:        host2,
		Port:        port2,
		Database:    "app",
		User:        "u",
		SSLMode:     "verify-full",
		SSLRootCert: caPath,
	}
	if _, err := fullScraper.Scrape(context.Background()); err == nil {
		t.Fatal("expected verify-full to fail with hostname mismatch")
	}
}

func TestPostgresScraperSCRAMFinalTamperedOrSkipped(t *testing.T) {
	cert, caPath := makeSelfSignedCert(t, nil, []net.IP{net.ParseIP("127.0.0.1")})

	host, port := startMockPGServer(t, mockPGOptions{
		allowTLS:       true,
		tlsCert:        cert,
		useSCRAM:       true,
		password:       "pw1234",
		tamperSCRAMSig: true,
		tables:         []string{"orders"},
	})
	s := &PostgresScraper{Host: host, Port: port, Database: "app", User: "u", Password: "pw1234", SSLMode: "verify-full", SSLRootCert: caPath}
	if _, err := s.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "signature mismatch") {
		t.Fatalf("expected SCRAM signature mismatch error, got %v", err)
	}

	host2, port2 := startMockPGServer(t, mockPGOptions{
		allowTLS:       true,
		tlsCert:        cert,
		useSCRAM:       true,
		password:       "pw1234",
		skipSCRAMFinal: true,
		tables:         []string{"orders"},
	})
	s2 := &PostgresScraper{Host: host2, Port: port2, Database: "app", User: "u", Password: "pw1234", SSLMode: "verify-full", SSLRootCert: caPath}
	if _, err := s2.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "skipped SCRAM-SHA-256 final verification") {
		t.Fatalf("expected skipped SCRAM final error, got %v", err)
	}
}

func TestPostgresScraperInvalidRootCert(t *testing.T) {
	cert, _ := makeSelfSignedCert(t, nil, []net.IP{net.ParseIP("127.0.0.1")})
	host, port := startMockPGServer(t, mockPGOptions{allowTLS: true, tlsCert: cert, tables: []string{"orders"}})
	s := &PostgresScraper{
		Host:        host,
		Port:        port,
		Database:    "app",
		User:        "u",
		SSLMode:     "verify-full",
		SSLRootCert: filepath.Join(t.TempDir(), "does-not-exist.pem"),
	}
	if _, err := s.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "sslRootCert") {
		t.Fatalf("expected explicit sslRootCert error, got %v", err)
	}
}

func TestPostgresScraperRejectsSCRAMDowngrade(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	sawPassword := make(chan bool, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			sawPassword <- false
			return
		}
		defer func() { _ = conn.Close() }()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

		// Read StartupMessage
		var msgLen int32
		if err := binary.Read(conn, binary.BigEndian, &msgLen); err != nil {
			sawPassword <- false
			return
		}
		body := make([]byte, msgLen-4)
		if _, err := readFull(conn, body); err != nil {
			sawPassword <- false
			return
		}

		// Start SCRAM-SHA-256
		writePGAuthMsg(conn, 10, []byte("SCRAM-SHA-256\x00\x00"))
		// Read SASLInitialResponse
		if _, _, err := readPGMessage(conn); err != nil {
			sawPassword <- false
			return
		}
		// Maliciously attempt downgrade to CleartextPassword (3)
		writePGAuthMsg(conn, 3, nil)
		// Wait briefly to ensure client does NOT send the password
		msgType, _, err := readPGMessage(conn)
		sawPassword <- (err == nil && msgType == 'p')
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)

	s := &PostgresScraper{
		Host:     host,
		Port:     port,
		Database: "app",
		User:     "u",
		Password: "top-secret-password",
		SSLMode:  "disable",
	}
	if _, err := s.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "downgrade") {
		t.Fatalf("expected SCRAM auth downgrade error, got %v", err)
	}
	if <-sawPassword {
		t.Fatal("client leaked password after SCRAM downgrade attempt")
	}
}

func TestParsePGDataRowBounds(t *testing.T) {
	// Negative column count (-1)
	var negCols bytes.Buffer
	_ = binary.Write(&negCols, binary.BigEndian, int16(-1))
	if _, err := parsePGDataRow(negCols.Bytes()); err == nil || !strings.Contains(err.Error(), "negative") {
		t.Fatalf("expected negative column count error, got %v", err)
	}

	// Oversized column length (0x7fffffff)
	var bigCol bytes.Buffer
	_ = binary.Write(&bigCol, binary.BigEndian, int16(1))
	_ = binary.Write(&bigCol, binary.BigEndian, int32(0x7fffffff))
	if _, err := parsePGDataRow(bigCol.Bytes()); err == nil || !strings.Contains(err.Error(), "exceeds remaining") {
		t.Fatalf("expected oversized column length error, got %v", err)
	}
}

func TestPostgresScraperRejectsNullBytesAndInvalidSchemas(t *testing.T) {
	cases := []struct {
		name string
		s    PostgresScraper
	}{
		{"null_in_user", PostgresScraper{Host: "db.internal", Database: "app", User: "ro\x00admin"}},
		{"newline_in_db", PostgresScraper{Host: "db.internal", Database: "app\nDROP", User: "ro"}},
		{"quote_in_schema", PostgresScraper{Host: "db.internal", Database: "app", User: "ro", Schemas: []string{"public' OR '1'='1"}}},
		{"backslash_in_schema", PostgresScraper{Host: "db.internal", Database: "app", User: "ro", Schemas: []string{`public\`}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.s.Scrape(context.Background()); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}
	var buf bytes.Buffer
	if err := writePGStartup(&buf, "ro\x00evil", "app"); err == nil {
		t.Fatalf("expected writePGStartup to reject NUL byte in user")
	}
	if err := writePGStartup(&buf, "ro", "app\x00evil"); err == nil {
		t.Fatalf("expected writePGStartup to reject NUL byte in database")
	}
}

func TestPostgresScraperRejectsCleartextOverNonTLSUnlessDisabled(t *testing.T) {
	startCleartextServer := func(t *testing.T) (string, int) {
		t.Helper()
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatalf("listen: %v", err)
		}
		t.Cleanup(func() { _ = ln.Close() })

		go func() {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			defer func() { _ = conn.Close() }()
			_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

			var msgLen int32
			if err := binary.Read(conn, binary.BigEndian, &msgLen); err != nil {
				return
			}
			body := make([]byte, msgLen-4)
			if _, err := readFull(conn, body); err != nil {
				return
			}
			if msgLen == 8 && bytes.Equal(body, []byte{0x04, 0xD2, 0x16, 0x2F}) {
				_, _ = conn.Write([]byte{'N'})
				if err := binary.Read(conn, binary.BigEndian, &msgLen); err != nil {
					return
				}
				body = make([]byte, msgLen-4)
				if _, err := readFull(conn, body); err != nil {
					return
				}
			}
			// Request CleartextPassword (3)
			writePGAuthMsg(conn, 3, nil)
			// Expect password message when client allows it
			msgType, _, err := readPGMessage(conn)
			if err != nil || msgType != 'p' {
				return
			}
			writePGAuthMsg(conn, 0, nil)
			_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
			if _, _, err := readPGMessage(conn); err != nil {
				return
			}
			writeTestPGDataRow(conn, "public", "orders")
			_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
		}()

		host, portStr, _ := net.SplitHostPort(ln.Addr().String())
		port, _ := strconv.Atoi(portStr)
		return host, port
	}

	// prefer + server refuses TLS + cleartext => rejected
	host1, port1 := startCleartextServer(t)
	pref := &PostgresScraper{Host: host1, Port: port1, Database: "app", User: "u", Password: "secret", SSLMode: "prefer"}
	if _, err := pref.Scrape(context.Background()); err == nil || !strings.Contains(err.Error(), "cleartext password auth over non-TLS") {
		t.Fatalf("expected cleartext non-TLS rejection under prefer, got %v", err)
	}

	// disable + cleartext => explicitly allowed
	host2, port2 := startCleartextServer(t)
	dis := &PostgresScraper{Host: host2, Port: port2, Database: "app", User: "u", Password: "secret", SSLMode: "disable"}
	batch, err := dis.Scrape(context.Background())
	if err != nil {
		t.Fatalf("expected explicit sslMode=disable to allow cleartext, got %v", err)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "orders" {
		t.Fatalf("unexpected resources: %+v", batch.Resources)
	}
}
