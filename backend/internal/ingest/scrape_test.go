package ingest

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestRabbitMQScraper(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "guest" || pass != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.EscapedPath() {
		case "/api/queues/%2F":
			_, _ = w.Write([]byte(`[{"name":"orders.created","vhost":"/"},{"name":"amq.gen-123","vhost":"/"}]`))
		case "/api/exchanges/%2F":
			_, _ = w.Write([]byte(`[{"name":"orders.events","vhost":"/","type":"topic","internal":false},{"name":"amq.direct","vhost":"/","type":"direct","internal":false}]`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	scraper := &RabbitMQScraper{
		TargetName:    "RabbitMQ",
		ManagementURL: srv.URL,
		Username:      "guest",
		Password:      "secret",
		VHost:         "/",
		Client:        srv.Client(),
	}

	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("RabbitMQ scrape failed: %v", err)
	}
	if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerRabbitMQ {
		t.Fatalf("expected 1 rabbitmq container, got %+v", batch.Containers)
	}
	if len(batch.Resources) != 2 {
		t.Fatalf("expected 2 resources (1 queue + 1 exchange), got %+v", batch.Resources)
	}
}

func TestDockerScraper(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/containers/json" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`[
			{"Id":"1","Names":["/my-orders"],"Image":"orders-svc:latest","State":"running","Labels":{"com.docker.compose.service":"orders-service"}},
			{"Id":"2","Names":["/pg"],"Image":"postgres:16-alpine","State":"running","Labels":{"com.docker.compose.service":"postgres"}}
		]`))
	}))
	defer srv.Close()

	scraper := &DockerScraper{
		TargetName: "Local Docker",
		Host:       srv.URL,
		Client:     srv.Client(),
	}

	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Docker scrape failed: %v", err)
	}
	if len(batch.Services) != 1 || batch.Services[0].Name != "orders-service" {
		t.Fatalf("expected 1 service orders-service, got %+v", batch.Services)
	}
	if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerPostgres {
		t.Fatalf("expected 1 postgres container, got %+v", batch.Containers)
	}
}

func TestDockerScraper_CanonicalContainerAliases(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/containers/json" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`[
			{"Id":"1","Names":["/db"],"Image":"postgres:16","State":"running","Labels":{"com.docker.compose.service":"db"}},
			{"Id":"2","Names":["/cache"],"Image":"redis:7","State":"running","Labels":{"com.docker.compose.service":"cache"}},
			{"Id":"3","Names":["/orders-db"],"Image":"postgres:16","State":"running","Labels":{"com.docker.compose.service":"orders-db"}},
			{"Id":"4","Names":["/pg-main"],"Image":"postgres:16","State":"running","Labels":{"com.docker.compose.service":"postgres"}}
		]`))
	}))
	defer srv.Close()

	scraper := &DockerScraper{
		TargetName: "Local Docker",
		Host:       srv.URL,
		Client:     srv.Client(),
	}

	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Docker scrape failed: %v", err)
	}
	byID := make(map[string]domain.Container, len(batch.Containers))
	for _, c := range batch.Containers {
		byID[c.ID] = c
	}
	if len(byID) != 4 {
		t.Fatalf("expected 4 unique containers, got %+v", batch.Containers)
	}
	if byID["container:postgres"].Name != "PostgreSQL" {
		t.Fatalf("expected container:postgres named PostgreSQL, got %+v", byID["container:postgres"])
	}
	if byID["container:db"].Name != "PostgreSQL" {
		t.Fatalf("expected secondary db alias to stay container:db, got %+v", byID["container:db"])
	}
	if byID["container:redis"].Name != "Redis" {
		t.Fatalf("expected cache alias normalized to container:redis (Redis), got %+v", byID["container:redis"])
	}
	if byID["container:orders-db"].Name != "orders-db" {
		t.Fatalf("expected orders-db to preserve its ID and name, got %+v", byID["container:orders-db"])
	}
}

func TestKafkaScraper_WireProtocolV1(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()

		// Read incoming request frame
		var reqLen int32
		if err := binary.Read(conn, binary.BigEndian, &reqLen); err != nil {
			return
		}
		reqBody := make([]byte, reqLen)
		if _, err := io.ReadFull(conn, reqBody); err != nil {
			return
		}

		// Build MetadataResponse v1 with 1 broker and 2 topics (1 normal + 1 internal)
		var resp bytes.Buffer
		_ = binary.Write(&resp, binary.BigEndian, int32(1)) // correlation_id
		_ = binary.Write(&resp, binary.BigEndian, int32(1)) // 1 broker
		_ = binary.Write(&resp, binary.BigEndian, int32(1)) // node_id
		writeTestKafkaStr(&resp, "localhost")
		_ = binary.Write(&resp, binary.BigEndian, int32(9092))
		_ = binary.Write(&resp, binary.BigEndian, int16(-1)) // rack null
		_ = binary.Write(&resp, binary.BigEndian, int32(1))  // controller_id

		_ = binary.Write(&resp, binary.BigEndian, int32(2)) // 2 topics
		// Topic 1: orders.v1 (not internal, 0 partitions)
		_ = binary.Write(&resp, binary.BigEndian, int16(0))
		writeTestKafkaStr(&resp, "orders.v1")
		resp.WriteByte(0)
		_ = binary.Write(&resp, binary.BigEndian, int32(0))
		// Topic 2: __consumer_offsets (internal, 0 partitions)
		_ = binary.Write(&resp, binary.BigEndian, int16(0))
		writeTestKafkaStr(&resp, "__consumer_offsets")
		resp.WriteByte(1)
		_ = binary.Write(&resp, binary.BigEndian, int32(0))

		var frame bytes.Buffer
		_ = binary.Write(&frame, binary.BigEndian, int32(resp.Len()))
		frame.Write(resp.Bytes())
		_, _ = conn.Write(frame.Bytes())
	}()

	scraper := &KafkaScraper{
		TargetName:      "Kafka",
		Brokers:         []string{ln.Addr().String()},
		ExcludeInternal: true,
	}

	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Kafka scrape failed: %v", err)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "orders.v1" {
		t.Fatalf("expected 1 non-internal topic orders.v1, got %+v", batch.Resources)
	}
}

func writeTestKafkaStr(buf *bytes.Buffer, s string) {
	_ = binary.Write(buf, binary.BigEndian, int16(len(s)))
	buf.WriteString(s)
}

func TestPostgresScraper_WireProtocolV3(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()

		// Read StartupMessage
		var startupLen int32
		if err := binary.Read(conn, binary.BigEndian, &startupLen); err != nil {
			return
		}
		startupBody := make([]byte, startupLen-4)
		_, _ = io.ReadFull(conn, startupBody)

		// Send AuthOK ('R' + len=8 + int32(0)) + ReadyForQuery ('Z' + len=5 + 'I')
		_, _ = conn.Write([]byte{'R', 0, 0, 0, 8, 0, 0, 0, 0})
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})

		// Read SimpleQuery ('Q')
		_, _, err = readPGMessage(conn)
		if err != nil {
			return
		}

		// Send 2 DataRows: ("public", "orders"), ("public", "outbox_events")
		writeTestPGDataRow(conn, "public", "orders")
		writeTestPGDataRow(conn, "public", "outbox_events")
		// Send ReadyForQuery
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)

	scraper := &PostgresScraper{
		TargetName: "PostgreSQL",
		Host:       host,
		Port:       port,
		Database:   "app",
		User:       "atlas",
		SSLMode:    "disable",
		Schemas:    []string{"public"},
	}

	batch, err := scraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("Postgres scrape failed: %v", err)
	}
	if len(batch.Resources) != 2 {
		t.Fatalf("expected 2 tables, got %+v", batch.Resources)
	}
	if batch.Resources[0].Name != "orders" || batch.Resources[1].Name != "outbox_events" {
		t.Fatalf("unexpected tables: %+v", batch.Resources)
	}
}

func writeTestPGDataRow(w io.Writer, cols ...string) {
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, int16(len(cols)))
	for _, c := range cols {
		_ = binary.Write(&body, binary.BigEndian, int32(len(c)))
		body.WriteString(c)
	}
	var frame bytes.Buffer
	frame.WriteByte('D')
	_ = binary.Write(&frame, binary.BigEndian, int32(body.Len()+4))
	frame.Write(body.Bytes())
	_, _ = w.Write(frame.Bytes())
}

func TestRabbitMQScraperRedactsURLUserinfoInErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()

	badURL := strings.Replace(srv.URL, "http://", "http://rmqadmin:SuperSecretPass99@", 1)
	scraper := &RabbitMQScraper{
		TargetName:    "RMQ",
		ManagementURL: badURL,
		Client:        srv.Client(),
	}
	_, err := scraper.Scrape(context.Background())
	if err == nil {
		t.Fatal("expected error on 401")
	}
	if strings.Contains(err.Error(), "SuperSecretPass99") || strings.Contains(err.Error(), "rmqadmin") {
		t.Fatalf("RabbitMQ error leaked credentials: %v", err)
	}
}

type blockingTestScraper struct {
	started chan struct{}
	release chan struct{}
	runs    atomic.Int32
	err     error
}

func (b *blockingTestScraper) Name() string { return "blocking" }
func (b *blockingTestScraper) Kind() string { return "test" }
func (b *blockingTestScraper) Scrape(ctx context.Context) (domain.IngestBatch, error) {
	b.runs.Add(1)
	select {
	case b.started <- struct{}{}:
	default:
	}
	select {
	case <-b.release:
	case <-ctx.Done():
		return domain.IngestBatch{}, ctx.Err()
	}
	return domain.IngestBatch{}, b.err
}

func TestScrapeManagerOverlapGuardAndErrorSanitization(t *testing.T) {
	s := &blockingTestScraper{
		started: make(chan struct{}, 1),
		release: make(chan struct{}),
		err:     errors.New("dial http://admin:hunter2@broker.internal:15672 failed"),
	}
	mgr := NewScrapeManager(nil, s)

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		mgr.RunAll(context.Background())
	}()

	<-s.started
	// Overlapping call should skip cleanly without invoking Scrape a second time.
	mgr.RunAll(context.Background())
	close(s.release)
	wg.Wait()

	if got := s.runs.Load(); got != 1 {
		t.Fatalf("expected overlapping RunAll to skip (1 run), got %d", got)
	}
	statuses := mgr.Status()
	if len(statuses) != 1 {
		t.Fatalf("expected 1 status, got %d", len(statuses))
	}
	if strings.Contains(statuses[0].LastError, "hunter2") || strings.Contains(statuses[0].LastError, "admin:") {
		t.Fatalf("LastError leaked URL userinfo: %q", statuses[0].LastError)
	}
}

func TestScrapers_CanonicalIDParityWithOTLP(t *testing.T) {
	// 1. PostgresScraper with single non-public schema ("auth") produces same IDs as OTLP.
	lnPG, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen pg: %v", err)
	}
	defer func() { _ = lnPG.Close() }()
	go func() {
		conn, err := lnPG.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		var startupLen int32
		if err := binary.Read(conn, binary.BigEndian, &startupLen); err != nil {
			return
		}
		_, _ = io.CopyN(io.Discard, conn, int64(startupLen-4))
		_, _ = conn.Write([]byte{'R', 0, 0, 0, 8, 0, 0, 0, 0})
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
		_, _, err = readPGMessage(conn)
		if err != nil {
			return
		}
		writeTestPGDataRow(conn, "auth", "users")
		_, _ = conn.Write([]byte{'Z', 0, 0, 0, 5, 'I'})
	}()

	host, portStr, _ := net.SplitHostPort(lnPG.Addr().String())
	port, _ := strconv.Atoi(portStr)
	pgScraper := &PostgresScraper{
		Host:     "main-db",
		Port:     port,
		Database: "app",
		User:     "u",
		SSLMode:  "disable",
		Schemas:  []string{"auth"},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, network, net.JoinHostPort(host, portStr))
		},
	}
	pgBatch, err := pgScraper.Scrape(context.Background())
	if err != nil {
		t.Fatalf("PostgresScraper failed: %v", err)
	}
	if pgBatch.Containers[0].ID != "container:postgres:main-db:app" {
		t.Fatalf("unexpected PG container ID: %q", pgBatch.Containers[0].ID)
	}
	if pgBatch.Resources[0].Name != "auth.users" || pgBatch.Resources[0].ID != "res:container:postgres:main-db:app:auth.users" {
		t.Fatalf("unexpected PG resource: %+v", pgBatch.Resources[0])
	}

	otlpPG, err := ParseOTLPTraces([]byte(`{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"auth-svc"}}]},"scopeSpans":[{"spans":[{"name":"q","kind":3,"attributes":[{"key":"db.system","value":{"stringValue":"postgresql"}},{"key":"server.address","value":{"stringValue":"main-db"}},{"key":"db.name","value":{"stringValue":"app"}},{"key":"db.statement","value":{"stringValue":"SELECT * FROM auth.users"}}]}]}]}]}`))
	if err != nil {
		t.Fatalf("ParseOTLPTraces PG failed: %v", err)
	}
	if otlpPG.Containers[0].ID != pgBatch.Containers[0].ID || otlpPG.Resources[0].ID != pgBatch.Resources[0].ID {
		t.Fatalf("OTLP/PG ID mismatch: otlp=(%s, %s) scrape=(%s, %s)",
			otlpPG.Containers[0].ID, otlpPG.Resources[0].ID,
			pgBatch.Containers[0].ID, pgBatch.Resources[0].ID)
	}

	// 2. KafkaScraper produces exact same IDs as OTLP (no false orphan topics when merged).
	lnKafka, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen kafka: %v", err)
	}
	defer func() { _ = lnKafka.Close() }()
	go func() {
		conn, err := lnKafka.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		var reqLen int32
		if err := binary.Read(conn, binary.BigEndian, &reqLen); err != nil {
			return
		}
		_, _ = io.CopyN(io.Discard, conn, int64(reqLen))
		var resp bytes.Buffer
		_ = binary.Write(&resp, binary.BigEndian, int32(1))
		_ = binary.Write(&resp, binary.BigEndian, int32(0)) // brokers
		_ = binary.Write(&resp, binary.BigEndian, int32(1)) // controller
		_ = binary.Write(&resp, binary.BigEndian, int32(1)) // 1 topic
		_ = binary.Write(&resp, binary.BigEndian, int16(0))
		writeTestKafkaStr(&resp, "orders.v1")
		resp.WriteByte(0)
		_ = binary.Write(&resp, binary.BigEndian, int32(0))
		var frame bytes.Buffer
		_ = binary.Write(&frame, binary.BigEndian, int32(resp.Len()))
		frame.Write(resp.Bytes())
		_, _ = conn.Write(frame.Bytes())
	}()
	kafkaBatch, err := (&KafkaScraper{Brokers: []string{lnKafka.Addr().String()}}).Scrape(context.Background())
	if err != nil {
		t.Fatalf("KafkaScraper failed: %v", err)
	}
	if kafkaBatch.Containers[0].ID != "container:kafka" || kafkaBatch.Resources[0].ID != "res:container:kafka:orders.v1" {
		t.Fatalf("unexpected Kafka IDs: %+v %+v", kafkaBatch.Containers[0], kafkaBatch.Resources[0])
	}
	otlpKafka, err := ParseOTLPTraces([]byte(`{"resourceSpans":[
		{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"svc-a"}}]},"scopeSpans":[{"spans":[{"name":"pub","kind":4,"attributes":[{"key":"messaging.system","value":{"stringValue":"kafka"}},{"key":"messaging.destination.name","value":{"stringValue":"orders.v1"}},{"key":"messaging.operation","value":{"stringValue":"publish"}}]}]}]},
		{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"svc-b"}}]},"scopeSpans":[{"spans":[{"name":"sub","kind":5,"attributes":[{"key":"messaging.system","value":{"stringValue":"kafka"}},{"key":"messaging.destination.name","value":{"stringValue":"orders.v1"}},{"key":"messaging.operation","value":{"stringValue":"consume"}}]}]}]}
	]}`))
	if err != nil {
		t.Fatalf("ParseOTLPTraces Kafka failed: %v", err)
	}
	if otlpKafka.Containers[0].ID != kafkaBatch.Containers[0].ID || otlpKafka.Resources[0].ID != kafkaBatch.Resources[0].ID {
		t.Fatalf("OTLP/Kafka ID mismatch: otlp=(%s, %s) scrape=(%s, %s)",
			otlpKafka.Containers[0].ID, otlpKafka.Resources[0].ID,
			kafkaBatch.Containers[0].ID, kafkaBatch.Resources[0].ID)
	}
	mergedTopo := batchToTopologyForTest(otlpKafka)
	for _, f := range domain.AnalyzeHeuristics(mergedTopo) {
		if f.Kind == domain.HeuristicOrphanResource {
			t.Fatalf("unexpected orphan_resource finding after OTLP/Kafka merge: %+v", f)
		}
	}

	// 3. RabbitMQ and Redis canonical IDs (no extra kind middle segments).
	rmqSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/queues":
			_, _ = w.Write([]byte(`[{"name":"jobs","vhost":"/"}]`))
		case "/api/exchanges":
			_, _ = w.Write([]byte(`[{"name":"jobs.ex","vhost":"/","type":"topic","internal":false}]`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer rmqSrv.Close()
	rmqBatch, err := (&RabbitMQScraper{ManagementURL: rmqSrv.URL, Client: rmqSrv.Client()}).Scrape(context.Background())
	if err != nil {
		t.Fatalf("RabbitMQScraper failed: %v", err)
	}
	if rmqBatch.Resources[0].ID != "res:container:rabbitmq:jobs" || rmqBatch.Resources[1].ID != "res:container:rabbitmq:jobs.ex" {
		t.Fatalf("unexpected RabbitMQ resource IDs: %+v", rmqBatch.Resources)
	}

	lnRedis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen redis: %v", err)
	}
	defer func() { _ = lnRedis.Close() }()
	go func() {
		conn, err := lnRedis.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		buf := make([]byte, 256)
		_, _ = conn.Read(buf)
		_, _ = io.WriteString(conn, "+PONG\r\n")
		_, _ = conn.Read(buf)
		info := "# Keyspace\r\ndb0:keys=12,expires=0,avg_ttl=0\r\n"
		_, _ = io.WriteString(conn, "$"+strconv.Itoa(len(info))+"\r\n"+info+"\r\n")
	}()
	rHost, rPortStr, _ := net.SplitHostPort(lnRedis.Addr().String())
	rPort, _ := strconv.Atoi(rPortStr)
	redisBatch, err := (&RedisScraper{Host: rHost, Port: rPort}).Scrape(context.Background())
	if err != nil {
		t.Fatalf("RedisScraper failed: %v", err)
	}
	if redisBatch.Resources[0].ID != "res:container:redis:db0" {
		t.Fatalf("unexpected Redis resource ID: %+v", redisBatch.Resources[0])
	}
}
