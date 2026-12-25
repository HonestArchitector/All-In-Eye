package telemetry

import (
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestRingBufferTracesLogsErrorsAndMetrics(t *testing.T) {
	buf := NewRingBuffer(Options{MaxTraces: 5, MaxLogs: 10, MaxErrorGroups: 5, StoreRawLogs: true})
	now := time.Now().UTC()

	buf.RecordSpans("default", []domain.TraceSpan{
		{
			TraceID:      "tr-1",
			SpanID:       "sp-1",
			ServiceID:    "svc:service-a",
			ServiceName:  "Service A",
			TargetNodeID: "res:container-kafka:order-1",
			Operation:    "POST /orders",
			Kind:         "server",
			StartTime:    now.Add(-2 * time.Minute),
			DurationMs:   45,
			Status:       "ok",
		},
		{
			TraceID:      "tr-2",
			SpanID:       "sp-2",
			ServiceID:    "svc:service-b",
			ServiceName:  "Service B",
			Operation:    "consume order-1",
			Kind:         "consumer",
			StartTime:    now.Add(-1 * time.Minute),
			DurationMs:   310,
			Status:       "error",
			ErrorMessage: "timeout acquiring db lock",
		},
	})

	buf.RecordLogs("default", []domain.LogRecord{
		{
			ID:        "log-1",
			Timestamp: now.Add(-1 * time.Minute),
			ServiceID: "svc:service-b",
			Service:   "Service B",
			Severity:  "ERROR",
			Body:      "failed to commit transaction: deadlock detected",
			TraceID:   "tr-2",
		},
	})

	traces := buf.QueryTraces("default", "", "", "", 10)
	if len(traces) != 2 {
		t.Fatalf("expected 2 traces, got %d", len(traces))
	}
	errTraces := buf.QueryTraces("default", "", "error", "", 10)
	if len(errTraces) != 1 || errTraces[0].TraceID != "tr-2" {
		t.Fatalf("expected error trace tr-2, got %+v", errTraces)
	}

	detail, ok := buf.GetTrace("default", "tr-1")
	if !ok || len(detail.NodeIDs) != 2 {
		t.Fatalf("expected tr-1 with 2 nodeIds, got ok=%v nodes=%v", ok, detail.NodeIDs)
	}

	logs := buf.QueryLogs("default", "", "tr-2", "ERROR", "", 10)
	if len(logs) != 1 || logs[0].TraceID != "tr-2" {
		t.Fatalf("expected 1 correlated error log, got %+v", logs)
	}

	errs := buf.QueryErrors("default", "svc:service-b", 10)
	if len(errs) != 2 {
		t.Fatalf("expected 2 error groups for service-b, got %d", len(errs))
	}

	metrics := buf.QueryServiceMetrics("default", "svc:service-b")
	if len(metrics.Buckets) == 0 || len(metrics.Operations) == 0 {
		t.Fatalf("expected non-empty metrics buckets and operations, got %+v", metrics)
	}

	sum := buf.GetSummary("default")
	if sum.ErrorCountByService["svc:service-b"] != 2 {
		t.Fatalf("expected 2 errors for service-b, got %+v", sum)
	}
}

func TestRingBufferDeduplicatesSpansAndResetsWorkspace(t *testing.T) {
	buf := NewRingBuffer(Options{MaxTraces: 5, MaxLogs: 10, MaxErrorGroups: 5})
	now := time.Now().UTC()

	errSpan := domain.TraceSpan{
		TraceID:      "tr-dup",
		SpanID:       "sp-1",
		ServiceID:    "svc:api",
		ServiceName:  "api",
		Operation:    "POST /pay",
		Kind:         "server",
		StartTime:    now,
		DurationMs:   120,
		Status:       "error",
		ErrorMessage: "timeout",
	}
	childSpan := domain.TraceSpan{
		TraceID:      "tr-dup",
		SpanID:       "sp-2",
		ParentSpanID: "sp-1",
		ServiceID:    "svc:api",
		ServiceName:  "api",
		Operation:    "DB query",
		Kind:         "client",
		StartTime:    now.Add(time.Millisecond),
		DurationMs:   40,
		Status:       "ok",
	}

	buf.RecordSpans("ws-a", []domain.TraceSpan{errSpan})
	buf.RecordSpans("ws-a", []domain.TraceSpan{errSpan, childSpan})
	buf.RecordSpans("ws-b", []domain.TraceSpan{errSpan})

	detail, ok := buf.GetTrace("ws-a", "tr-dup")
	if !ok || len(detail.Spans) != 2 {
		t.Fatalf("expected 2 unique spans in ws-a, got ok=%v spans=%d", ok, len(detail.Spans))
	}
	sumA := buf.GetSummary("ws-a")
	if sumA.TotalTraces != 1 || sumA.TotalErrorGroups != 1 || sumA.ErrorCountByService["svc:api"] != 1 {
		t.Fatalf("expected deduplicated summary in ws-a, got %+v", sumA)
	}

	buf.Reset("ws-a")
	if got := buf.GetSummary("ws-a"); got.TotalTraces != 0 || got.TotalErrorGroups != 0 || len(got.ErrorCountByService) != 0 {
		t.Fatalf("expected empty summary after reset for ws-a, got %+v", got)
	}
	if got := buf.GetSummary("ws-b"); got.TotalTraces != 1 || got.ErrorCountByService["svc:api"] != 1 {
		t.Fatalf("expected ws-b to remain untouched after resetting ws-a, got %+v", got)
	}
}

func TestRingBufferMaxSpansPerTraceCap(t *testing.T) {
	buf := NewRingBuffer(Options{MaxTraces: 10, MaxSpansPerTrace: 5, MaxErrorGroups: 10})
	now := time.Now().UTC()
	spans := make([]domain.TraceSpan, 12)
	for i := range spans {
		spans[i] = domain.TraceSpan{
			TraceID:     "tr-flood",
			SpanID:      fmt.Sprintf("sp-%d", i),
			ServiceID:   "svc:api",
			ServiceName: "api",
			Operation:   "op",
			Kind:        "internal",
			StartTime:   now.Add(time.Duration(i) * time.Millisecond),
			DurationMs:  1,
			Status:      "ok",
		}
	}
	buf.RecordSpans("default", spans)
	detail, ok := buf.GetTrace("default", "tr-flood")
	if !ok {
		t.Fatalf("expected trace tr-flood to exist")
	}
	if len(detail.Spans) != 5 {
		t.Fatalf("expected spans capped at 5, got %d", len(detail.Spans))
	}
}

func TestRingBufferStoreRawLogsPolicyAndAllowlist(t *testing.T) {
	now := time.Now().UTC()

	// Default StoreRawLogs=false redacts body, strips stacktrace, and filters attributes to allowlist
	bufRedacted := NewRingBuffer(Options{MaxTraces: 10, MaxLogs: 10, MaxErrorGroups: 10})
	bufRedacted.RecordSpans("default", []domain.TraceSpan{{
		TraceID:      "tr-1",
		SpanID:       "sp-1",
		ServiceID:    "svc:api",
		ServiceName:  "api",
		Operation:    "POST /pay",
		Kind:         "server",
		StartTime:    now,
		DurationMs:   50,
		Status:       "error",
		ErrorMessage: "boom",
		Attributes: map[string]string{
			"http.method":          "POST",
			"user.secret":          "super-sensitive",
			"exception.stacktrace": "goroutine 1 running main.go:42",
		},
	}})
	bufRedacted.RecordLogs("default", []domain.LogRecord{{
		ID:        "log-1",
		Timestamp: now,
		ServiceID: "svc:api",
		Service:   "api",
		Severity:  "ERROR",
		Body:      "customer SSN 123-45-6789 failed",
		TraceID:   "tr-1",
		Attributes: map[string]string{
			"error.type": "PaymentError",
			"raw.dump":   "secret payload",
			"stacktrace": "at Handler.Charge:99",
		},
	}})

	det, ok := bufRedacted.GetTrace("default", "tr-1")
	if !ok || len(det.Spans) != 1 {
		t.Fatalf("expected trace tr-1")
	}
	if det.Spans[0].Attributes["http.method"] != "POST" {
		t.Fatalf("expected allowlisted http.method preserved, got %+v", det.Spans[0].Attributes)
	}
	if _, exists := det.Spans[0].Attributes["user.secret"]; exists {
		t.Fatalf("expected non-allowlisted user.secret stripped")
	}
	if _, exists := det.Spans[0].Attributes["exception.stacktrace"]; exists {
		t.Fatalf("expected exception.stacktrace stripped when StoreRawLogs=false")
	}

	logs := bufRedacted.QueryLogs("default", "", "", "", "", 10)
	if len(logs) != 1 || logs[0].Body != redactedLogBody {
		t.Fatalf("expected redacted log body, got %+v", logs)
	}
	if logs[0].Attributes["error.type"] != "PaymentError" {
		t.Fatalf("expected allowlisted error.type preserved, got %+v", logs[0].Attributes)
	}
	if _, exists := logs[0].Attributes["raw.dump"]; exists {
		t.Fatalf("expected non-allowlisted raw.dump stripped")
	}
	errs := bufRedacted.QueryErrors("default", "", 10)
	for _, eg := range errs {
		if strings.Contains(eg.Message, "123-45-6789") || eg.Stacktrace != "" {
			t.Fatalf("expected no raw log body or stacktrace in ErrorGroup, got %+v", eg)
		}
	}

	// StoreRawLogs=true retains capped body & stacktrace
	bufRaw := NewRingBuffer(Options{MaxTraces: 10, MaxLogs: 10, MaxErrorGroups: 10, StoreRawLogs: true, MaxLogBodyLen: 20, MaxStacktraceLen: 15})
	bufRaw.RecordLogs("default", []domain.LogRecord{{
		ID:         "log-raw",
		Timestamp:  now,
		ServiceID:  "svc:api",
		Service:    "api",
		Severity:   "ERROR",
		Body:       "012345678901234567890123456789",
		Attributes: map[string]string{"stacktrace": "abcdefghijklmnopqrstuvwxyz"},
	}})
	rawLogs := bufRaw.QueryLogs("default", "", "", "", "", 10)
	if len(rawLogs) != 1 || !strings.HasPrefix(rawLogs[0].Body, "01234567890123456789") || !strings.HasSuffix(rawLogs[0].Body, "...") {
		t.Fatalf("expected truncated raw log body, got %+v", rawLogs)
	}
	rawErrs := bufRaw.QueryErrors("default", "", 10)
	if len(rawErrs) != 1 || !strings.HasPrefix(rawErrs[0].Stacktrace, "abcdefghijklmno") || !strings.HasSuffix(rawErrs[0].Stacktrace, "...") {
		t.Fatalf("expected truncated stacktrace, got %+v", rawErrs)
	}
}

func TestRingBufferLogCompactionAndRecordDemoData(t *testing.T) {
	buf := NewRingBuffer(Options{MaxTraces: 5, MaxLogs: 4, MaxErrorGroups: 5, StoreRawLogs: false})
	now := time.Now().UTC()

	// Append many logs to trigger backing-array compaction (cap > MaxLogs*2)
	for i := 0; i < 40; i++ {
		buf.RecordLogs("ws", []domain.LogRecord{{
			ID:        fmt.Sprintf("l-%d", i),
			Timestamp: now.Add(time.Duration(i) * time.Second),
			ServiceID: "svc:a",
			Service:   "a",
			Severity:  "INFO",
			Body:      "secret",
		}})
	}
	buf.mu.RLock()
	w := buf.workspaces["ws"]
	gotLen, gotCap := len(w.logs), cap(w.logs)
	buf.mu.RUnlock()
	if gotLen != 4 || gotCap > 8 {
		t.Fatalf("expected compacted log slice len=4 cap<=8, got len=%d cap=%d", gotLen, gotCap)
	}

	// RecordDemoData preserves readable demo text and stacktrace even when StoreRawLogs=false
	buf.RecordDemoData("demo", []domain.TraceSpan{{
		TraceID:      "demo-tr-1",
		SpanID:       "demo-sp-1",
		ServiceID:    "svc:demo",
		ServiceName:  "Demo",
		Operation:    "POST /demo",
		Kind:         "server",
		StartTime:    now,
		DurationMs:   10,
		Status:       "error",
		ErrorMessage: "deadlock",
		Attributes: map[string]string{
			"exception.stacktrace": "at Demo.Run (Demo.go:10)",
		},
	}}, []domain.LogRecord{{
		ID:        "demo-log-1",
		Timestamp: now,
		ServiceID: "svc:demo",
		Service:   "Demo",
		Severity:  "INFO",
		Body:      "Order accepted for demo UI",
	}})
	demoLogs := buf.QueryLogs("demo", "", "", "", "", 10)
	if len(demoLogs) != 1 || demoLogs[0].Body != "Order accepted for demo UI" {
		t.Fatalf("expected RecordDemoData to preserve readable body, got %+v", demoLogs)
	}
	demoErrs := buf.QueryErrors("demo", "", 10)
	if len(demoErrs) != 1 || demoErrs[0].Stacktrace == "" {
		t.Fatalf("expected RecordDemoData to preserve demo stacktrace, got %+v", demoErrs)
	}
}

func TestRingBufferSpanErrorRedactionUTF8TruncateAndMaxWorkspaces(t *testing.T) {
	now := time.Now().UTC()
	buf := NewRingBuffer(Options{
		MaxWorkspaces:        2,
		MaxTraces:            5,
		MaxLogs:              5,
		MaxErrorGroups:       5,
		MaxAttributeValueLen: 10,
		StoreRawLogs:         false,
	})

	// Multi-byte UTF-8 operation & raw error message
	buf.RecordSpans("ws-1", []domain.TraceSpan{{
		TraceID:      "tr-utf8",
		SpanID:       "sp-1",
		ServiceID:    "svc:api",
		ServiceName:  "api",
		Operation:    "ОплатаЗаказаУспешно", // >10 Cyrillic runes (2 bytes each)
		Kind:         "server",
		StartTime:    now,
		DurationMs:   15,
		Status:       "error",
		ErrorMessage: "declined card for alice@example.com",
		Attributes: map[string]string{
			"ERROR.TYPE":           "DeclinedError",
			"EXCEPTION.STACKTRACE": "secret stack",
		},
	}})

	det, ok := buf.GetTrace("ws-1", "tr-utf8")
	if !ok || len(det.Spans) != 1 {
		t.Fatalf("expected trace tr-utf8")
	}
	sp := det.Spans[0]
	if !utf8.ValidString(sp.Operation) {
		t.Fatalf("expected valid UTF-8 after truncation, got %q", sp.Operation)
	}
	if strings.Contains(sp.ErrorMessage, "alice@example.com") || strings.Contains(sp.ErrorMessage, "declined") {
		t.Fatalf("expected raw span ErrorMessage redacted when StoreRawLogs=false, got %q", sp.ErrorMessage)
	}
	if !strings.HasPrefix(sp.ErrorMessage, "DeclinedEr") {
		t.Fatalf("expected case-insensitive ERROR.TYPE used for redacted ErrorMessage, got %q", sp.ErrorMessage)
	}
	if _, exists := sp.Attributes["EXCEPTION.STACKTRACE"]; exists {
		t.Fatalf("expected case-insensitive EXCEPTION.STACKTRACE stripped")
	}

	// Case-insensitive ERROR.TYPE in log signature
	buf.RecordLogs("ws-1", []domain.LogRecord{{
		ID:         "l-case",
		Timestamp:  now,
		ServiceID:  "svc:api",
		Service:    "api",
		Severity:   "ERROR",
		Body:       "raw sensitive log text",
		Attributes: map[string]string{"ERROR.TYPE": "TimeoutErr"},
	}})
	foundLogErr := false
	for _, eg := range buf.QueryErrors("ws-1", "", 10) {
		if strings.Contains(eg.Message, "raw sensitive") || strings.Contains(eg.Message, "alice@example.com") {
			t.Fatalf("raw text leaked into ErrorGroup: %+v", eg)
		}
		if eg.Signature == "api: TimeoutErr" {
			foundLogErr = true
		}
	}
	if !foundLogErr {
		t.Fatalf("expected case-insensitive ERROR.TYPE in log error group signature, got %+v", buf.QueryErrors("ws-1", "", 10))
	}

	// MaxWorkspaces=2 drops ws-3 cleanly
	buf.RecordSpans("ws-2", []domain.TraceSpan{{TraceID: "tr-2", SpanID: "sp-2", ServiceID: "svc:b", StartTime: now}})
	buf.RecordSpans("ws-3", []domain.TraceSpan{{TraceID: "tr-3", SpanID: "sp-3", ServiceID: "svc:c", StartTime: now}})
	buf.mu.RLock()
	wsCount := len(buf.workspaces)
	buf.mu.RUnlock()
	if wsCount != 2 {
		t.Fatalf("expected workspaces capped at MaxWorkspaces=2, got %d", wsCount)
	}
}
