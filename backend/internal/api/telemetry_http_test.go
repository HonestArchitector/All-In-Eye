package api

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/telemetry"
)

func TestTelemetryEndpointsEndToEnd(t *testing.T) {
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// 1. Seed demo -> also seeds demo telemetry
	req := httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("demo seed status = %d", rec.Code)
	}

	// 2. Summary reports error counts
	req = httptest.NewRequest(http.MethodGet, "/api/telemetry/summary", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("summary status = %d", rec.Code)
	}
	var sum domain.TelemetrySummary
	if err := json.Unmarshal(rec.Body.Bytes(), &sum); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if sum.TotalTraces < 3 || sum.TotalLogs < 3 || sum.TotalErrorGroups == 0 {
		t.Fatalf("unexpected demo summary: %+v", sum)
	}

	// 3. Ingest OTLP logs
	logPayload := `{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"Payments"}}]},"scopeLogs":[{"logRecords":[{"severityText":"ERROR","body":{"stringValue":"gateway timeout"},"traceId":"tr-custom-9"}]}]}]}`
	req = httptest.NewRequest(http.MethodPost, "/v1/logs", bytes.NewBufferString(logPayload))
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("ingest logs status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// 4. Query logs by traceId
	req = httptest.NewRequest(http.MethodGet, "/api/telemetry/logs?traceId=tr-custom-9", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("query logs status = %d", rec.Code)
	}
	var logResp struct {
		Logs []domain.LogRecord `json:"logs"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &logResp)
	if len(logResp.Logs) != 1 || logResp.Logs[0].Service != "Payments" {
		t.Fatalf("unexpected logs response: %+v", logResp)
	}
	if logResp.Logs[0].Body != "[redacted: telemetry.storeRawLogs=false]" {
		t.Fatalf("expected raw log body redacted by default, got %q", logResp.Logs[0].Body)
	}

	// 5. Query trace detail
	req = httptest.NewRequest(http.MethodGet, "/api/telemetry/traces/a1b2c3d4e5f60001", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("trace detail status = %d", rec.Code)
	}
	var detail domain.TraceDetail
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if len(detail.Spans) < 3 || len(detail.NodeIDs) < 2 {
		t.Fatalf("unexpected trace detail: %+v", detail)
	}
}

func TestNonDemoEndpointsDoNotMutateTelemetry(t *testing.T) {
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	ws := "fintech-test"

	createReq := httptest.NewRequest(http.MethodPost, "/api/workspaces", bytes.NewBufferString(`{"id":"fintech-test","name":"FinTech Test"}`))
	createRec := httptest.NewRecorder()
	srv.ServeHTTP(createRec, createReq)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create workspace status = %d, body = %s", createRec.Code, createRec.Body.String())
	}

	tracePayload := `{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"transfer-gateway"}}]},"scopeSpans":[{"spans":[{"traceId":"f2000000000000000000000000000001","spanId":"sp-1","name":"POST /v1/transfers","kind":2,"startTimeUnixNano":"1734701000000000000","endTimeUnixNano":"1734701001000000000","status":{"code":2,"message":"timeout"}}]}]}]}`
	traceReq := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewBufferString(tracePayload))
	traceReq.Header.Set("X-Atlas-Workspace", ws)
	traceRec := httptest.NewRecorder()
	srv.ServeHTTP(traceRec, traceReq)
	if traceRec.Code != http.StatusOK {
		t.Fatalf("ingest traces status = %d, body = %s", traceRec.Code, traceRec.Body.String())
	}

	getSummary := func(workspace string) domain.TelemetrySummary {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/telemetry/summary", nil)
		req.Header.Set("X-Atlas-Workspace", workspace)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("summary status = %d", rec.Code)
		}
		var s domain.TelemetrySummary
		if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
			t.Fatalf("decode summary: %v", err)
		}
		return s
	}

	totalErrs := func(s domain.TelemetrySummary) int {
		total := 0
		for _, c := range s.ErrorCountByService {
			total += c
		}
		return total
	}

	calls := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/ingest/compose", "services:\n  transfer-gateway:\n    image: alpine\n"},
		{http.MethodGet, "/api/heuristics", ""},
		{http.MethodGet, "/api/bindings", ""},
		{http.MethodPost, "/api/scrape/run", ""},
		{http.MethodPost, "/api/snapshots", `{"id":"snap-test","label":"v1"}`},
		{http.MethodGet, "/api/diff?from=snap-test&to=live", ""},
	}
	for _, c := range calls {
		req := httptest.NewRequest(c.method, c.path, bytes.NewBufferString(c.body))
		req.Header.Set("X-Atlas-Workspace", ws)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code >= 300 {
			t.Fatalf("%s %s status = %d, body = %s", c.method, c.path, rec.Code, rec.Body.String())
		}
	}

	got := getSummary(ws)
	if got.TotalTraces != 1 || got.TotalErrorGroups != 1 || totalErrs(got) != 1 {
		t.Fatalf("telemetry mutated by non-demo endpoints: %+v", got)
	}

	// Re-seeding demo on default workspace must reset telemetry instead of doubling counts.
	for i := 0; i < 2; i++ {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("demo seed #%d status = %d", i+1, rec.Code)
		}
	}
	demoSum := getSummary("default")
	if demoSum.TotalTraces != 4 || demoSum.TotalLogs != 4 || demoSum.TotalErrorGroups != 2 || totalErrs(demoSum) != 4 {
		t.Fatalf("expected stable demo summary after repeated seed, got %+v", demoSum)
	}

	// Resetting topology in ws must clear ws telemetry without touching default workspace.
	delReq := httptest.NewRequest(http.MethodDelete, "/api/topology", nil)
	delReq.Header.Set("X-Atlas-Workspace", ws)
	delRec := httptest.NewRecorder()
	srv.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete topology status = %d", delRec.Code)
	}
	if afterReset := getSummary(ws); afterReset.TotalTraces != 0 || afterReset.TotalErrorGroups != 0 || totalErrs(afterReset) != 0 {
		t.Fatalf("expected cleared telemetry after topology reset, got %+v", afterReset)
	}
	if defaultAfter := getSummary("default"); defaultAfter.TotalTraces != 4 || totalErrs(defaultAfter) != 4 {
		t.Fatalf("expected default workspace telemetry untouched, got %+v", defaultAfter)
	}
}

func testPBAppend(dst []byte, fieldNum, wireType uint64) []byte {
	return binary.AppendUvarint(dst, (fieldNum<<3)|wireType)
}

func testPBBytes(dst []byte, fieldNum uint64, b []byte) []byte {
	dst = testPBAppend(dst, fieldNum, 2)
	dst = binary.AppendUvarint(dst, uint64(len(b)))
	return append(dst, b...)
}

func testPBVarint(dst []byte, fieldNum, v uint64) []byte {
	dst = testPBAppend(dst, fieldNum, 0)
	return binary.AppendUvarint(dst, v)
}

func testPBFixed64(dst []byte, fieldNum, v uint64) []byte {
	dst = testPBAppend(dst, fieldNum, 1)
	return binary.LittleEndian.AppendUint64(dst, v)
}

func testPBKV(key, val string) []byte {
	av := testPBBytes(nil, 1, []byte(val))
	kv := testPBBytes(nil, 1, []byte(key))
	return testPBBytes(kv, 2, av)
}

func buildTestOTLPProtoTrace(traceIDHex, spanIDHex, serviceName string) []byte {
	traceID, _ := hex.DecodeString(traceIDHex)
	spanID, _ := hex.DecodeString(spanIDHex)

	res := testPBBytes(nil, 1, testPBKV("service.name", serviceName))

	var sp []byte
	sp = testPBBytes(sp, 1, traceID)
	sp = testPBBytes(sp, 2, spanID)
	sp = testPBBytes(sp, 5, []byte("GET /health"))
	sp = testPBVarint(sp, 6, 2) // SERVER
	sp = testPBFixed64(sp, 7, 1_734_701_000_000_000_000)
	sp = testPBFixed64(sp, 8, 1_734_701_000_025_000_000)

	scopeSpans := testPBBytes(nil, 2, sp)
	var resSpans []byte
	resSpans = testPBBytes(resSpans, 1, res)
	resSpans = testPBBytes(resSpans, 2, scopeSpans)
	return testPBBytes(nil, 1, resSpans)
}

func TestIngestOTLPProtobufAndGzipRecordsTelemetrySpans(t *testing.T) {
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// 1. Raw application/x-protobuf
	rawProto := buildTestOTLPProtoTrace("aa000000000000000000000000000001", "bb00000000000001", "proto-svc")
	req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(rawProto))
	req.Header.Set("Content-Type", "application/x-protobuf")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("raw protobuf POST /v1/traces status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// 2. Gzipped application/x-protobuf
	gzProto := buildTestOTLPProtoTrace("aa000000000000000000000000000002", "bb00000000000002", "proto-gz-svc")
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(gzProto)
	_ = gw.Close()
	reqGZ := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(gzBuf.Bytes()))
	reqGZ.Header.Set("Content-Type", "application/x-protobuf")
	reqGZ.Header.Set("Content-Encoding", "gzip")
	recGZ := httptest.NewRecorder()
	srv.ServeHTTP(recGZ, reqGZ)
	if recGZ.Code != http.StatusOK {
		t.Fatalf("gzip protobuf POST /v1/traces status = %d, body = %s", recGZ.Code, recGZ.Body.String())
	}

	// 3. Summary reports >= 1 (in fact 2) traces
	sumReq := httptest.NewRequest(http.MethodGet, "/api/telemetry/summary", nil)
	sumRec := httptest.NewRecorder()
	srv.ServeHTTP(sumRec, sumReq)
	if sumRec.Code != http.StatusOK {
		t.Fatalf("summary status = %d", sumRec.Code)
	}
	var sum domain.TelemetrySummary
	if err := json.Unmarshal(sumRec.Body.Bytes(), &sum); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if sum.TotalTraces < 2 {
		t.Fatalf("expected >= 2 traces from raw+gzip protobuf, got %+v", sum)
	}

	// 4. GET /api/telemetry/traces returns both traces
	trReq := httptest.NewRequest(http.MethodGet, "/api/telemetry/traces", nil)
	trRec := httptest.NewRecorder()
	srv.ServeHTTP(trRec, trReq)
	if trRec.Code != http.StatusOK {
		t.Fatalf("traces list status = %d", trRec.Code)
	}
	var trResp struct {
		Traces []domain.TraceSummary `json:"traces"`
	}
	if err := json.Unmarshal(trRec.Body.Bytes(), &trResp); err != nil {
		t.Fatalf("decode traces list: %v", err)
	}
	found := map[string]bool{}
	for _, tr := range trResp.Traces {
		found[tr.TraceID] = true
	}
	if !found["aa000000000000000000000000000001"] || !found["aa000000000000000000000000000002"] {
		t.Fatalf("expected both protobuf traces in /api/telemetry/traces, got %+v", trResp.Traces)
	}
}

func TestTelemetryGzipZipBombRateLimitAndScrubbing(t *testing.T) {
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	gzipBytes := func(data []byte) []byte {
		var buf bytes.Buffer
		gw := gzip.NewWriter(&buf)
		_, _ = gw.Write(data)
		_ = gw.Close()
		return buf.Bytes()
	}

	// 1. Gzipped /v1/logs (without Content-Encoding header to test magic-byte detection too)
	logJSON := []byte(`{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"AuthSvc"}}]},"scopeLogs":[{"logRecords":[{"severityText":"INFO","body":{"stringValue":"secret body"},"traceId":"tr-gz-1","attributes":[{"key":"http.request.header.authorization","value":{"stringValue":"Bearer secret-tok"}},{"key":"http.method","value":{"stringValue":"GET"}}]}]}]}]}`)
	reqLogs := httptest.NewRequest(http.MethodPost, "/v1/logs", bytes.NewReader(gzipBytes(logJSON)))
	recLogs := httptest.NewRecorder()
	srv.ServeHTTP(recLogs, reqLogs)
	if recLogs.Code != http.StatusOK {
		t.Fatalf("gzip /v1/logs status = %d, body = %s", recLogs.Code, recLogs.Body.String())
	}

	// Verify log body redacted & authorization header dropped
	getLogReq := httptest.NewRequest(http.MethodGet, "/api/telemetry/logs?traceId=tr-gz-1", nil)
	getLogRec := httptest.NewRecorder()
	srv.ServeHTTP(getLogRec, getLogReq)
	var logResp struct {
		Logs []domain.LogRecord `json:"logs"`
	}
	_ = json.Unmarshal(getLogRec.Body.Bytes(), &logResp)
	if len(logResp.Logs) != 1 || logResp.Logs[0].Body != "[redacted: telemetry.storeRawLogs=false]" {
		t.Fatalf("expected redacted gzip log, got %+v", logResp.Logs)
	}
	if _, ok := logResp.Logs[0].Attributes["http.request.header.authorization"]; ok {
		t.Fatalf("expected authorization header dropped from log attributes")
	}

	// 2. Gzipped /v1/metrics
	metricsJSON := []byte(`{"resourceMetrics":[{"scopeMetrics":[{"metrics":[{"name":"http_requests_total"}]}]}]}`)
	reqMet := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(gzipBytes(metricsJSON)))
	reqMet.Header.Set("Content-Encoding", "gzip")
	recMet := httptest.NewRecorder()
	srv.ServeHTTP(recMet, reqMet)
	if recMet.Code != http.StatusOK {
		t.Fatalf("gzip /v1/metrics status = %d, body = %s", recMet.Code, recMet.Body.String())
	}

	// 3. Oversized zip-bomb rejection (> 32 MiB decompressed, tiny compressed payload)
	bombRaw := bytes.Repeat([]byte("A"), (32<<20)+1024)
	bombGZ := gzipBytes(bombRaw)
	reqBomb := httptest.NewRequest(http.MethodPost, "/v1/logs", bytes.NewReader(bombGZ))
	reqBomb.Header.Set("Content-Encoding", "gzip")
	recBomb := httptest.NewRecorder()
	srv.ServeHTTP(recBomb, reqBomb)
	if recBomb.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting oversized gzip bomb on /v1/logs, got %d", recBomb.Code)
	}

	// 4. SQL/URL/header scrubbing in live traces (enable StoreRawLogs to verify ingest-level scrubbing)
	repoRaw, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite raw: %v", err)
	}
	defer func() { _ = repoRaw.Close() }()
	srvRaw := NewServer(repoRaw)
	srvRaw.SetTelemetryOptions(telemetry.Options{StoreRawLogs: true})
	tracePayload := `{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"orders-api"}}]},"scopeSpans":[{"spans":[{"traceId":"tr-scrub-1","spanId":"sp-1","name":"GET /orders","kind":3,"startTimeUnixNano":"1734701000000000000","endTimeUnixNano":"1734701000050000000","attributes":[{"key":"db.statement","value":{"stringValue":"SELECT * FROM orders WHERE email = 'alice@example.com' AND id = 42"}},{"key":"url.full","value":{"stringValue":"https://pay.internal/charge?api_key=sk_live_abc123&user=bob"}},{"key":"http.request.header.cookie","value":{"stringValue":"session=secret"}},{"key":"url.query","value":{"stringValue":"token=secret"}}]}]}]}]}`
	reqTr := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewBufferString(tracePayload))
	recTr := httptest.NewRecorder()
	srvRaw.ServeHTTP(recTr, reqTr)
	if recTr.Code != http.StatusOK {
		t.Fatalf("ingest trace status = %d", recTr.Code)
	}
	detReq := httptest.NewRequest(http.MethodGet, "/api/telemetry/traces/tr-scrub-1", nil)
	detRec := httptest.NewRecorder()
	srvRaw.ServeHTTP(detRec, detReq)
	var detail domain.TraceDetail
	_ = json.Unmarshal(detRec.Body.Bytes(), &detail)
	if len(detail.Spans) != 1 {
		t.Fatalf("expected 1 span, got %+v", detail.Spans)
	}
	attrs := detail.Spans[0].Attributes
	if attrs["url.full"] != "https://pay.internal/charge" {
		t.Fatalf("expected query stripped from url.full, got %q", attrs["url.full"])
	}
	if attrs["db.statement"] != "SELECT * FROM orders WHERE email = '?' AND id = ?" {
		t.Fatalf("expected SQL literals masked, got %q", attrs["db.statement"])
	}
	if _, ok := attrs["http.request.header.cookie"]; ok {
		t.Fatalf("expected cookie header dropped")
	}
	if _, ok := attrs["url.query"]; ok {
		t.Fatalf("expected url.query dropped")
	}

	// 5. OTLP rate limit applied to /v1/logs and /v1/metrics
	srv.SetSecurityOptions(SecurityOptions{
		RateLimitRPS:       100,
		RateLimitBurst:     100,
		OTLPRateLimitRPS:   0.1,
		OTLPRateLimitBurst: 1,
	})
	r1 := httptest.NewRequest(http.MethodPost, "/v1/logs", bytes.NewReader(logJSON))
	r1.RemoteAddr = "198.51.100.10:1234"
	w1 := httptest.NewRecorder()
	srv.ServeHTTP(w1, r1)
	if w1.Code != http.StatusOK {
		t.Fatalf("first /v1/logs expected 200, got %d", w1.Code)
	}
	r2 := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(metricsJSON))
	r2.RemoteAddr = "198.51.100.10:1234"
	w2 := httptest.NewRecorder()
	srv.ServeHTTP(w2, r2)
	if w2.Code != http.StatusTooManyRequests {
		t.Fatalf("second OTLP call (/v1/metrics) expected 429, got %d", w2.Code)
	}
}
