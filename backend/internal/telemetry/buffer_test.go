package telemetry

import (
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestRingBufferTracesLogsErrorsAndMetrics(t *testing.T) {
	buf := NewRingBuffer(Options{MaxTraces: 5, MaxLogs: 10, MaxErrorGroups: 5})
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
