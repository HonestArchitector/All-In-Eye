package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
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
