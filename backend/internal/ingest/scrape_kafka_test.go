package ingest

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/binary"
	"encoding/pem"
	"hash"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseKafkaMetadataResponseV1BoundsValidation(t *testing.T) {
	t.Run("negative_topic_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // correlation_id
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // broker_count
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // controller_id
		_ = binary.Write(&buf, binary.BigEndian, int32(-1)) // topic_count
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "topic count") {
			t.Fatalf("expected invalid topic count error, got %v", err)
		}
	})

	t.Run("huge_topic_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))
		_ = binary.Write(&buf, binary.BigEndian, int32(0))
		_ = binary.Write(&buf, binary.BigEndian, int32(0))
		_ = binary.Write(&buf, binary.BigEndian, int32(2_000_000_000))
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "topic count") {
			t.Fatalf("expected invalid topic count error, got %v", err)
		}
	})

	t.Run("huge_broker_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))
		_ = binary.Write(&buf, binary.BigEndian, int32(2_000_000_000))
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "broker count") {
			t.Fatalf("expected invalid broker count error, got %v", err)
		}
	})

	t.Run("negative_partition_count", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // correlation_id
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // broker_count
		_ = binary.Write(&buf, binary.BigEndian, int32(0))  // controller_id
		_ = binary.Write(&buf, binary.BigEndian, int32(1))  // topic_count
		_ = binary.Write(&buf, binary.BigEndian, int16(0))  // error_code
		_ = binary.Write(&buf, binary.BigEndian, int16(3))  // topic name length
		buf.WriteString("foo")                              // topic name
		buf.WriteByte(0)                                    // is_internal
		_ = binary.Write(&buf, binary.BigEndian, int32(-5)) // part_count
		if _, err := parseKafkaMetadataResponseV1(buf.Bytes(), true); err == nil || !strings.Contains(err.Error(), "partition count") {
			t.Fatalf("expected invalid partition count error, got %v", err)
		}
	})
}

func TestKafkaScraper_TLSAndSASLPlain(t *testing.T) {
	serverCert, caPath := generateSelfSignedKafkaCert(t)
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		Certificates: []tls.Certificate{serverCert},
		MinVersion:   tls.VersionTLS12,
	})
	if err != nil {
		t.Fatalf("tls listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	done := make(chan string, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			done <- err.Error()
			return
		}
		defer func() { _ = conn.Close() }()

		// 1. SaslHandshakeRequest (API Key 17, v1)
		apiKey, corrID, payload, err := readMockKafkaReq(conn)
		if err != nil || apiKey != 17 {
			done <- "expected SaslHandshakeRequest"
			return
		}
		mech, _ := readKafkaString(bytes.NewReader(payload))
		if mech != "PLAIN" {
			done <- "expected PLAIN mechanism"
			return
		}
		writeMockSaslHandshakeResp(conn, corrID, 0, []string{"PLAIN"})

		// 2. SaslAuthenticateRequest (API Key 36, v1)
		apiKey, corrID, payload, err = readMockKafkaReq(conn)
		if err != nil || apiKey != 36 {
			done <- "expected SaslAuthenticateRequest"
			return
		}
		authBytes, err := readMockKafkaBytes(bytes.NewReader(payload))
		if err != nil || string(authBytes) != "\x00alice\x00s3cr3t" {
			done <- "unexpected PLAIN credentials"
			return
		}
		writeMockSaslAuthResp(conn, corrID, 0, "", nil)

		// 3. MetadataRequest (API Key 3, v1)
		apiKey, corrID, _, err = readMockKafkaReq(conn)
		if err != nil || apiKey != 3 {
			done <- "expected MetadataRequest"
			return
		}
		writeMockMetadataResp(conn, corrID, []string{"payments.events"})
		done <- ""
	}()

	scraper := &KafkaScraper{
		Brokers:       []string{ln.Addr().String()},
		UseTLS:        true,
		TLSRootCert:   caPath,
		SASLMechanism: "PLAIN",
		SASLUsername:  "alice",
		SASLPassword:  "s3cr3t",
	}
	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("KafkaScraper TLS+PLAIN failed: %v", err)
	}
	if serverErr := <-done; serverErr != "" {
		t.Fatalf("mock broker error: %s", serverErr)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "payments.events" {
		t.Fatalf("unexpected topics: %+v", batch.Resources)
	}
}

func TestKafkaScraper_SASLSCRAM(t *testing.T) {
	for _, tc := range []struct {
		mech     string
		hashNew  func() hash.Hash
		hashSize int
		badSig   bool
	}{
		{mech: "SCRAM-SHA-256", hashNew: sha256.New, hashSize: sha256.Size},
		{mech: "SCRAM-SHA-512", hashNew: sha512.New, hashSize: sha512.Size},
		{mech: "SCRAM-SHA-256", hashNew: sha256.New, hashSize: sha256.Size, badSig: true},
	} {
		name := tc.mech
		if tc.badSig {
			name += "_bad_server_sig"
		}
		t.Run(name, func(t *testing.T) {
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatalf("listen: %v", err)
			}
			defer func() { _ = ln.Close() }()

			password := "kafka-scram-pass"
			salt := []byte("0123456789abcdef")
			iterations := 4096

			go func() {
				conn, err := ln.Accept()
				if err != nil {
					return
				}
				defer func() { _ = conn.Close() }()

				// Handshake
				_, corrID, _, err := readMockKafkaReq(conn)
				if err != nil {
					return
				}
				writeMockSaslHandshakeResp(conn, corrID, 0, []string{tc.mech})

				// SCRAM step 1
				_, corrID, payload, err := readMockKafkaReq(conn)
				if err != nil {
					return
				}
				clientFirstBytes, err := readMockKafkaBytes(bytes.NewReader(payload))
				if err != nil {
					return
				}
				clientFirst := string(clientFirstBytes)
				clientFirstBare := strings.TrimPrefix(clientFirst, "n,,")
				cAttrs := parseSCRAMAttrs(clientFirstBare)
				serverNonce := cAttrs["r"] + "srvnonce"
				serverFirst := "r=" + serverNonce + ",s=" + base64.StdEncoding.EncodeToString(salt) + ",i=4096"
				writeMockSaslAuthResp(conn, corrID, 0, "", []byte(serverFirst))

				// SCRAM step 2
				_, corrID, payload, err = readMockKafkaReq(conn)
				if err != nil {
					return
				}
				clientFinalBytes, err := readMockKafkaBytes(bytes.NewReader(payload))
				if err != nil {
					return
				}
				clientFinal := string(clientFinalBytes)
				idx := strings.LastIndex(clientFinal, ",p=")
				if idx < 0 {
					return
				}
				authMsg := clientFirstBare + "," + serverFirst + "," + clientFinal[:idx]
				salted, err := pbkdf2.Key(tc.hashNew, password, salt, iterations, tc.hashSize)
				if err != nil {
					return
				}
				serverKey := kafkaHMACSum(tc.hashNew, salted, []byte("Server Key"))
				sig := kafkaHMACSum(tc.hashNew, serverKey, []byte(authMsg))
				if tc.badSig {
					sig[0] ^= 0xff
				}
				writeMockSaslAuthResp(conn, corrID, 0, "", []byte("v="+base64.StdEncoding.EncodeToString(sig)))

				if tc.badSig {
					return
				}
				// Metadata
				_, corrID, _, err = readMockKafkaReq(conn)
				if err != nil {
					return
				}
				writeMockMetadataResp(conn, corrID, []string{"orders.scram"})
			}()

			scraper := &KafkaScraper{
				Brokers:       []string{ln.Addr().String()},
				SASLMechanism: tc.mech,
				SASLUsername:  "svc=user,1",
				SASLPassword:  password,
			}
			batch, err := scraper.Scrape(context.Background())
			if tc.badSig {
				if err == nil || !strings.Contains(err.Error(), "signature mismatch") {
					t.Fatalf("expected server signature mismatch error, got %v", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("KafkaScraper %s failed: %v", tc.mech, err)
			}
			if len(batch.Resources) != 1 || batch.Resources[0].Name != "orders.scram" {
				t.Fatalf("unexpected topics: %+v", batch.Resources)
			}
		})
	}
}

func TestKafkaScraper_SASLValidationErrors(t *testing.T) {
	if _, err := (&KafkaScraper{Brokers: []string{"127.0.0.1:1"}, SASLMechanism: "GSSAPI", SASLUsername: "u", SASLPassword: "p"}).Scrape(context.Background()); err == nil {
		t.Fatal("expected error for unsupported SASL mechanism")
	}
	if _, err := (&KafkaScraper{Brokers: []string{"127.0.0.1:1"}, SASLMechanism: "PLAIN", SASLUsername: "u"}).Scrape(context.Background()); err == nil {
		t.Fatal("expected error for missing SASL password")
	}
}

func generateSelfSignedKafkaCert(t *testing.T) (tls.Certificate, string) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gen key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		IsCA:         true,
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	tlsCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatalf("key pair: %v", err)
	}
	caPath := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caPath, certPEM, 0o600); err != nil {
		t.Fatalf("write ca: %v", err)
	}
	return tlsCert, caPath
}

func readMockKafkaReq(conn net.Conn) (apiKey int16, corrID int32, rest []byte, err error) {
	var size int32
	if err = binary.Read(conn, binary.BigEndian, &size); err != nil {
		return
	}
	buf := make([]byte, size)
	if _, err = io.ReadFull(conn, buf); err != nil {
		return
	}
	r := bytes.NewReader(buf)
	_ = binary.Read(r, binary.BigEndian, &apiKey)
	var apiVer int16
	_ = binary.Read(r, binary.BigEndian, &apiVer)
	_ = binary.Read(r, binary.BigEndian, &corrID)
	_, err = readKafkaString(r)
	if err != nil {
		return
	}
	rest, err = io.ReadAll(r)
	return
}

func readMockKafkaBytes(r *bytes.Reader) ([]byte, error) {
	var n int32
	if err := binary.Read(r, binary.BigEndian, &n); err != nil {
		return nil, err
	}
	if n <= 0 {
		return nil, nil
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return b, err
}

func writeMockSaslHandshakeResp(w io.Writer, corrID int32, errCode int16, mechs []string) {
	var resp bytes.Buffer
	_ = binary.Write(&resp, binary.BigEndian, corrID)
	_ = binary.Write(&resp, binary.BigEndian, errCode)
	_ = binary.Write(&resp, binary.BigEndian, int32(len(mechs)))
	for _, m := range mechs {
		writeTestKafkaStr(&resp, m)
	}
	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(resp.Len()))
	frame.Write(resp.Bytes())
	_, _ = w.Write(frame.Bytes())
}

func writeMockSaslAuthResp(w io.Writer, corrID int32, errCode int16, errMsg string, authBytes []byte) {
	var resp bytes.Buffer
	_ = binary.Write(&resp, binary.BigEndian, corrID)
	_ = binary.Write(&resp, binary.BigEndian, errCode)
	if errMsg == "" {
		_ = binary.Write(&resp, binary.BigEndian, int16(-1))
	} else {
		writeTestKafkaStr(&resp, errMsg)
	}
	_ = binary.Write(&resp, binary.BigEndian, int32(len(authBytes)))
	resp.Write(authBytes)
	_ = binary.Write(&resp, binary.BigEndian, int64(0))
	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(resp.Len()))
	frame.Write(resp.Bytes())
	_, _ = w.Write(frame.Bytes())
}

func writeMockMetadataResp(w io.Writer, corrID int32, topics []string) {
	var resp bytes.Buffer
	_ = binary.Write(&resp, binary.BigEndian, corrID)
	_ = binary.Write(&resp, binary.BigEndian, int32(0)) // brokers
	_ = binary.Write(&resp, binary.BigEndian, int32(1)) // controller
	_ = binary.Write(&resp, binary.BigEndian, int32(len(topics)))
	for _, topic := range topics {
		_ = binary.Write(&resp, binary.BigEndian, int16(0))
		writeTestKafkaStr(&resp, topic)
		resp.WriteByte(0)
		_ = binary.Write(&resp, binary.BigEndian, int32(0))
	}
	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(resp.Len()))
	frame.Write(resp.Bytes())
	_, _ = w.Write(frame.Bytes())
}
