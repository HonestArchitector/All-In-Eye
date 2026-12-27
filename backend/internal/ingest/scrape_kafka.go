package ingest

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash"
	"io"
	"log/slog"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	kafkaMinSCRAMIterations = 4096
	kafkaMaxSCRAMIterations = 1000000
	kafkaMaxItems           = 50000
	maxKafkaItems           = kafkaMaxItems
)

// KafkaScraper queries Kafka broker metadata via pure-stdlib Kafka Wire Protocol (MetadataRequest v1)
// with optional TLS 1.2+ and SASL (PLAIN, SCRAM-SHA-256, SCRAM-SHA-512) authentication
// to discover topics without external driver dependencies.
type KafkaScraper struct {
	TargetName            string
	Brokers               []string
	ExcludeInternal       bool
	UseTLS                bool
	TLSInsecureSkipVerify bool
	TLSRootCert           string
	SASLMechanism         string // "", "PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"
	SASLUsername          string
	SASLPassword          string
	DialContext           func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (s *KafkaScraper) Name() string {
	if s.TargetName != "" {
		return s.TargetName
	}
	return "Kafka"
}

func (s *KafkaScraper) Kind() string { return "kafka" }

func (s *KafkaScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	if len(s.Brokers) == 0 {
		return domain.IngestBatch{}, fmt.Errorf("kafka brokers list is empty")
	}

	mech, err := normalizeKafkaSASLMechanism(s.SASLMechanism)
	if err != nil {
		return domain.IngestBatch{}, err
	}
	if mech != "" && (s.SASLUsername == "" || s.SASLPassword == "") {
		return domain.IngestBatch{}, fmt.Errorf("kafka SASL %s requires both username and password", mech)
	}
	opts := kafkaConnOptions{
		useTLS:                s.UseTLS,
		tlsInsecureSkipVerify: s.TLSInsecureSkipVerify,
		tlsRootCert:           strings.TrimSpace(s.TLSRootCert),
		saslMechanism:         mech,
		saslUsername:          s.SASLUsername,
		saslPassword:          s.SASLPassword,
		dialCtx:               s.DialContext,
	}

	var topics []string
	var lastErr error
	for _, broker := range s.Brokers {
		t, err := fetchKafkaTopicsMetadataV1WithOptions(ctx, strings.TrimSpace(broker), s.ExcludeInternal, opts)
		if err == nil {
			topics = t
			lastErr = nil
			break
		}
		lastErr = err
	}
	if lastErr != nil {
		return domain.IngestBatch{}, fmt.Errorf("kafka metadata scrape: %w", lastErr)
	}

	sort.Strings(topics)
	containerID, containerName := CanonicalBrokerOrCacheContainer(domain.ContainerKafka, s.TargetName)
	batch := domain.IngestBatch{
		Containers: []domain.Container{
			{
				ID:   containerID,
				Name: containerName,
				Kind: domain.ContainerKafka,
			},
		},
	}

	for _, topic := range topics {
		batch.Resources = append(batch.Resources, domain.Resource{
			ID:          CanonicalResourceID(containerID, topic),
			ContainerID: containerID,
			Name:        topic,
			Kind:        domain.ResourceTopic,
		})
	}
	return batch, nil
}

type kafkaConnOptions struct {
	useTLS                bool
	tlsInsecureSkipVerify bool
	tlsRootCert           string
	saslMechanism         string
	saslUsername          string
	saslPassword          string
	dialCtx               func(ctx context.Context, network, addr string) (net.Conn, error)
}

func normalizeKafkaSASLMechanism(raw string) (string, error) {
	mech := strings.ToUpper(strings.TrimSpace(raw))
	switch mech {
	case "", "PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512":
		return mech, nil
	default:
		return "", fmt.Errorf("unsupported kafka SASL mechanism %q (valid: PLAIN, SCRAM-SHA-256, SCRAM-SHA-512)", raw)
	}
}

func buildKafkaTLSConfig(host string, insecureSkip bool, rootCertPath string) (*tls.Config, error) {
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		ServerName: host,
	}
	if insecureSkip {
		slog.Warn("WARN: kafka TLS certificate verification disabled; configure tlsRootCert or valid CA in production",
			"host", host,
		)
		cfg.InsecureSkipVerify = true
		return cfg, nil
	}
	if rootCertPath != "" {
		pool, err := loadPGCertPool(rootCertPath)
		if err != nil {
			return nil, fmt.Errorf("kafka tlsRootCert: %w", err)
		}
		cfg.RootCAs = pool
	}
	return cfg, nil
}

// fetchKafkaTopicsMetadataV1 sends a MetadataRequest (API Key 3, Version 1) with null topics array (-1)
// to fetch all topics from the broker and parses the MetadataResponse v1 payload.
func fetchKafkaTopicsMetadataV1(ctx context.Context, addr string, excludeInternal bool) ([]string, error) {
	return fetchKafkaTopicsMetadataV1WithOptions(ctx, addr, excludeInternal, kafkaConnOptions{})
}

func fetchKafkaTopicsMetadataV1WithDialer(ctx context.Context, addr string, excludeInternal bool, dialCtx func(ctx context.Context, network, addr string) (net.Conn, error)) ([]string, error) {
	return fetchKafkaTopicsMetadataV1WithOptions(ctx, addr, excludeInternal, kafkaConnOptions{dialCtx: dialCtx})
}

func fetchKafkaTopicsMetadataV1WithOptions(ctx context.Context, addr string, excludeInternal bool, opts kafkaConnOptions) ([]string, error) {
	dialCtx := opts.dialCtx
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
		_ = conn.SetDeadline(time.Now().Add(6 * time.Second))
	}

	if opts.useTLS {
		host := addr
		if h, _, splitErr := net.SplitHostPort(addr); splitErr == nil {
			host = h
		}
		tlsCfg, err := buildKafkaTLSConfig(host, opts.tlsInsecureSkipVerify, opts.tlsRootCert)
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return nil, fmt.Errorf("kafka TLS handshake: %w", err)
		}
		conn = tlsConn
	}

	corrID := int32(1)
	if opts.saslMechanism != "" {
		if opts.saslMechanism == "PLAIN" && !opts.useTLS {
			slog.Warn("WARN: kafka SASL PLAIN authentication over plaintext TCP; enable tls=true in production",
				"broker", addr,
			)
		}
		if err := performKafkaSASL(conn, opts.saslMechanism, opts.saslUsername, opts.saslPassword); err != nil {
			return nil, err
		}
		corrID = 4
	}

	// Build MetadataRequest v1:
	// api_key (int16=3), api_version (int16=1), correlation_id (int32),
	// client_id (string="aine"), topics (int32=-1 for all topics).
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, int16(3))
	_ = binary.Write(&body, binary.BigEndian, int16(1))
	_ = binary.Write(&body, binary.BigEndian, corrID)
	clientID := "aine"
	_ = binary.Write(&body, binary.BigEndian, int16(len(clientID)))
	body.WriteString(clientID)
	_ = binary.Write(&body, binary.BigEndian, int32(-1))

	payload, err := sendKafkaFrame(conn, body.Bytes())
	if err != nil {
		return nil, err
	}

	return parseKafkaMetadataResponseV1(payload, excludeInternal)
}

func sendKafkaFrame(conn net.Conn, body []byte) ([]byte, error) {
	var frame bytes.Buffer
	_ = binary.Write(&frame, binary.BigEndian, int32(len(body)))
	frame.Write(body)
	if _, err := conn.Write(frame.Bytes()); err != nil {
		return nil, fmt.Errorf("write kafka request: %w", err)
	}
	var respSize int32
	if err := binary.Read(conn, binary.BigEndian, &respSize); err != nil {
		return nil, fmt.Errorf("read kafka response size: %w", err)
	}
	if respSize <= 0 || respSize > 16<<20 {
		return nil, fmt.Errorf("invalid kafka response size: %d", respSize)
	}
	payload := make([]byte, respSize)
	if _, err := io.ReadFull(conn, payload); err != nil {
		return nil, fmt.Errorf("read kafka response payload: %w", err)
	}
	return payload, nil
}

func writeKafkaHeader(buf *bytes.Buffer, apiKey, apiVersion int16, corrID int32) {
	_ = binary.Write(buf, binary.BigEndian, apiKey)
	_ = binary.Write(buf, binary.BigEndian, apiVersion)
	_ = binary.Write(buf, binary.BigEndian, corrID)
	clientID := "aine"
	_ = binary.Write(buf, binary.BigEndian, int16(len(clientID)))
	buf.WriteString(clientID)
}

func performKafkaSASL(conn net.Conn, mechanism, username, password string) error {
	// Step A: SaslHandshakeRequest (API Key 17, Version 1)
	var hsBody bytes.Buffer
	writeKafkaHeader(&hsBody, 17, 1, 1)
	_ = binary.Write(&hsBody, binary.BigEndian, int16(len(mechanism)))
	hsBody.WriteString(mechanism)

	hsResp, err := sendKafkaFrame(conn, hsBody.Bytes())
	if err != nil {
		return fmt.Errorf("kafka SASL handshake: %w", err)
	}
	if err := parseKafkaSaslHandshakeResponseV1(hsResp, mechanism); err != nil {
		return err
	}

	// Step B: SaslAuthenticateRequest (API Key 36, Version 1)
	switch mechanism {
	case "PLAIN":
		authBytes := make([]byte, 0, 2+len(username)+len(password))
		authBytes = append(authBytes, 0)
		authBytes = append(authBytes, username...)
		authBytes = append(authBytes, 0)
		authBytes = append(authBytes, password...)
		if _, err := sendKafkaSaslAuthenticate(conn, 2, authBytes); err != nil {
			return fmt.Errorf("kafka SASL PLAIN auth: %w", err)
		}
		return nil
	case "SCRAM-SHA-256":
		return performKafkaSCRAM(conn, mechanism, sha256.New, sha256.Size, username, password)
	case "SCRAM-SHA-512":
		return performKafkaSCRAM(conn, mechanism, sha512.New, sha512.Size, username, password)
	default:
		return fmt.Errorf("unsupported kafka SASL mechanism %q", mechanism)
	}
}

func parseKafkaSaslHandshakeResponseV1(payload []byte, requested string) error {
	r := bytes.NewReader(payload)
	var corrID int32
	if err := binary.Read(r, binary.BigEndian, &corrID); err != nil {
		return fmt.Errorf("parse kafka SASL handshake corrID: %w", err)
	}
	var errCode int16
	if err := binary.Read(r, binary.BigEndian, &errCode); err != nil {
		return fmt.Errorf("parse kafka SASL handshake errorCode: %w", err)
	}
	var mechCount int32
	var offered []string
	if err := binary.Read(r, binary.BigEndian, &mechCount); err == nil && mechCount >= 0 && mechCount <= 64 {
		for i := int32(0); i < mechCount; i++ {
			m, readErr := readKafkaString(r)
			if readErr != nil {
				break
			}
			if m != "" {
				offered = append(offered, m)
			}
		}
	}
	if errCode != 0 {
		if len(offered) > 0 {
			return fmt.Errorf("kafka SASL handshake rejected %q (error_code=%d, server offers: %s)", requested, errCode, strings.Join(offered, ", "))
		}
		return fmt.Errorf("kafka SASL handshake rejected %q (error_code=%d)", requested, errCode)
	}
	return nil
}

func sendKafkaSaslAuthenticate(conn net.Conn, corrID int32, authBytes []byte) ([]byte, error) {
	var body bytes.Buffer
	writeKafkaHeader(&body, 36, 1, corrID)
	_ = binary.Write(&body, binary.BigEndian, int32(len(authBytes)))
	body.Write(authBytes)

	resp, err := sendKafkaFrame(conn, body.Bytes())
	if err != nil {
		return nil, err
	}
	r := bytes.NewReader(resp)
	var gotCorr int32
	if err := binary.Read(r, binary.BigEndian, &gotCorr); err != nil {
		return nil, fmt.Errorf("parse SASL auth corrID: %w", err)
	}
	var errCode int16
	if err := binary.Read(r, binary.BigEndian, &errCode); err != nil {
		return nil, fmt.Errorf("parse SASL auth errorCode: %w", err)
	}
	errMsg, err := readKafkaString(r)
	if err != nil {
		return nil, fmt.Errorf("parse SASL auth errorMessage: %w", err)
	}
	var respAuthLen int32
	if err := binary.Read(r, binary.BigEndian, &respAuthLen); err != nil {
		return nil, fmt.Errorf("parse SASL auth bytes length: %w", err)
	}
	if respAuthLen < 0 || respAuthLen > 1<<20 || int64(respAuthLen) > int64(r.Len()) {
		return nil, fmt.Errorf("invalid SASL auth bytes length: %d", respAuthLen)
	}
	respAuth := make([]byte, respAuthLen)
	if respAuthLen > 0 {
		if _, err := io.ReadFull(r, respAuth); err != nil {
			return nil, fmt.Errorf("read SASL auth bytes: %w", err)
		}
	}
	if errCode != 0 {
		if errMsg != "" {
			return nil, fmt.Errorf("kafka SASL authentication failed (error_code=%d: %s)", errCode, sanitizeScrapeText(errMsg))
		}
		return nil, fmt.Errorf("kafka SASL authentication failed (error_code=%d)", errCode)
	}
	return respAuth, nil
}

func performKafkaSCRAM(conn net.Conn, mechanism string, hashNew func() hash.Hash, hashSize int, username, password string) error {
	nonceBytes := make([]byte, 18)
	if _, err := rand.Read(nonceBytes); err != nil {
		return fmt.Errorf("generate kafka SCRAM nonce: %w", err)
	}
	cNonce := base64.StdEncoding.EncodeToString(nonceBytes)
	escapedUser := strings.ReplaceAll(strings.ReplaceAll(username, "=", "=3D"), ",", "=2C")
	clientFirstBare := "n=" + escapedUser + ",r=" + cNonce
	clientFirst := "n,," + clientFirstBare

	serverFirstBytes, err := sendKafkaSaslAuthenticate(conn, 2, []byte(clientFirst))
	if err != nil {
		return fmt.Errorf("kafka %s step 1: %w", mechanism, err)
	}
	serverFirst := string(serverFirstBytes)
	attrs := parseSCRAMAttrs(serverFirst)
	serverNonce := attrs["r"]
	saltB64 := attrs["s"]
	iterStr := attrs["i"]

	if serverNonce == "" || len(serverNonce) <= len(cNonce) || !strings.HasPrefix(serverNonce, cNonce) {
		return fmt.Errorf("kafka %s server nonce does not match client nonce", mechanism)
	}
	salt, err := base64.StdEncoding.DecodeString(saltB64)
	if err != nil || len(salt) == 0 {
		return fmt.Errorf("kafka %s invalid or empty salt", mechanism)
	}
	iterations, err := strconv.Atoi(iterStr)
	if err != nil || iterations < kafkaMinSCRAMIterations || iterations > kafkaMaxSCRAMIterations {
		return fmt.Errorf("kafka %s invalid iteration count %q", mechanism, iterStr)
	}

	saltedPassword, err := pbkdf2.Key(hashNew, password, salt, iterations, hashSize)
	if err != nil {
		return fmt.Errorf("kafka %s PBKDF2: %w", mechanism, err)
	}
	clientKey := kafkaHMACSum(hashNew, saltedPassword, []byte("Client Key"))
	h := hashNew()
	_, _ = h.Write(clientKey)
	storedKey := h.Sum(nil)

	clientFinalWithoutProof := "c=biws,r=" + serverNonce
	authMessage := clientFirstBare + "," + serverFirst + "," + clientFinalWithoutProof

	clientSig := kafkaHMACSum(hashNew, storedKey, []byte(authMessage))
	clientProof := make([]byte, len(clientKey))
	for i := range clientKey {
		clientProof[i] = clientKey[i] ^ clientSig[i]
	}

	serverKey := kafkaHMACSum(hashNew, saltedPassword, []byte("Server Key"))
	expectedServerSig := kafkaHMACSum(hashNew, serverKey, []byte(authMessage))

	clientFinal := clientFinalWithoutProof + ",p=" + base64.StdEncoding.EncodeToString(clientProof)
	serverFinalBytes, err := sendKafkaSaslAuthenticate(conn, 3, []byte(clientFinal))
	if err != nil {
		return fmt.Errorf("kafka %s step 2: %w", mechanism, err)
	}
	finalAttrs := parseSCRAMAttrs(string(serverFinalBytes))
	if errMsg := finalAttrs["e"]; errMsg != "" {
		return fmt.Errorf("kafka %s server error: %s", mechanism, sanitizeScrapeText(errMsg))
	}
	vB64 := finalAttrs["v"]
	if vB64 == "" {
		return fmt.Errorf("kafka %s missing server signature", mechanism)
	}
	gotSig, err := base64.StdEncoding.DecodeString(vB64)
	if err != nil || !hmac.Equal(gotSig, expectedServerSig) {
		return fmt.Errorf("kafka %s server signature mismatch", mechanism)
	}
	return nil
}

func kafkaHMACSum(hashNew func() hash.Hash, key, msg []byte) []byte {
	mac := hmac.New(hashNew, key)
	_, _ = mac.Write(msg)
	return mac.Sum(nil)
}

func parseKafkaMetadataResponseV1(payload []byte, excludeInternal bool) ([]string, error) {
	r := bytes.NewReader(payload)

	// correlation_id (int32)
	var corrID int32
	if err := binary.Read(r, binary.BigEndian, &corrID); err != nil {
		return nil, err
	}

	// brokers array: [node_id(int32), host(string), port(int32), rack(nullable_string)]
	var brokerCount int32
	if err := binary.Read(r, binary.BigEndian, &brokerCount); err != nil {
		return nil, err
	}
	if brokerCount < 0 || brokerCount > maxKafkaItems {
		return nil, fmt.Errorf("invalid kafka broker count: %d", brokerCount)
	}
	for i := int32(0); i < brokerCount; i++ {
		var nodeID int32
		if err := binary.Read(r, binary.BigEndian, &nodeID); err != nil {
			return nil, err
		}
		if _, err := readKafkaString(r); err != nil {
			return nil, err
		}
		var port int32
		if err := binary.Read(r, binary.BigEndian, &port); err != nil {
			return nil, err
		}
		if _, err := readKafkaString(r); err != nil {
			return nil, err
		}
	}

	// controller_id (int32)
	var controllerID int32
	if err := binary.Read(r, binary.BigEndian, &controllerID); err != nil {
		return nil, err
	}

	// topics array: [error_code(int16), name(string), is_internal(bool), partitions(...)]
	var topicCount int32
	if err := binary.Read(r, binary.BigEndian, &topicCount); err != nil {
		return nil, err
	}
	if topicCount < 0 || topicCount > maxKafkaItems {
		return nil, fmt.Errorf("invalid kafka topic count: %d", topicCount)
	}
	initialCap := int(topicCount)
	if maxCap := r.Len() / 4; initialCap > maxCap {
		initialCap = maxCap
	}
	if initialCap < 0 {
		initialCap = 0
	}

	topics := make([]string, 0, initialCap)
	for i := int32(0); i < topicCount; i++ {
		var errCode int16
		if err := binary.Read(r, binary.BigEndian, &errCode); err != nil {
			return nil, err
		}
		name, err := readKafkaString(r)
		if err != nil {
			return nil, err
		}
		var isInternal byte
		if err := binary.Read(r, binary.BigEndian, &isInternal); err != nil {
			return nil, err
		}

		// Skip partitions array
		var partCount int32
		if err := binary.Read(r, binary.BigEndian, &partCount); err != nil {
			return nil, err
		}
		if partCount < 0 || partCount > maxKafkaItems {
			return nil, fmt.Errorf("invalid kafka partition count: %d", partCount)
		}
		for p := int32(0); p < partCount; p++ {
			// error_code(2) + partition_id(4) + leader(4) = 10 bytes
			if _, err := r.Seek(10, io.SeekCurrent); err != nil {
				return nil, err
			}
			// replicas array of int32
			if err := skipKafkaInt32Array(r); err != nil {
				return nil, err
			}
			// isr array of int32
			if err := skipKafkaInt32Array(r); err != nil {
				return nil, err
			}
		}

		if errCode != 0 || name == "" {
			continue
		}
		if excludeInternal && (isInternal != 0 || strings.HasPrefix(name, "__")) {
			continue
		}
		topics = append(topics, name)
	}
	return topics, nil
}

func readKafkaString(r *bytes.Reader) (string, error) {
	var length int16
	if err := binary.Read(r, binary.BigEndian, &length); err != nil {
		return "", err
	}
	if length <= 0 {
		return "", nil
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

func skipKafkaInt32Array(r *bytes.Reader) error {
	var count int32
	if err := binary.Read(r, binary.BigEndian, &count); err != nil {
		return err
	}
	if count <= 0 {
		return nil
	}
	_, err := r.Seek(int64(count)*4, io.SeekCurrent)
	return err
}
