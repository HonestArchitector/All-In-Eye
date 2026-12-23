package ingest

import (
	"testing"
	"time"
)

func TestExtractOTLPTraceSpansAndParseOTLPLogs(t *testing.T) {
	traceJSON := []byte(`{
		"resourceSpans": [{
			"resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "Billing Service" } }] },
			"scopeSpans": [{
				"spans": [{
					"traceId": "abc123",
					"spanId": "sp1",
					"name": "POST /charge",
					"kind": 2,
					"startTimeUnixNano": "1734700000000000000",
					"endTimeUnixNano": "1734700000045000000",
					"status": { "code": 2, "message": "card declined for user@example.com" }
				}]
			}]
		}]
	}`)

	spans, err := ExtractOTLPTraceSpans(traceJSON)
	if err != nil {
		t.Fatalf("ExtractOTLPTraceSpans error: %v", err)
	}
	if len(spans) != 1 || spans[0].Status != "error" || spans[0].ServiceID != "svc:billing-service" {
		t.Fatalf("unexpected spans: %+v", spans)
	}
	if spans[0].ErrorMessage == "card declined for user@example.com" {
		t.Fatalf("expected PII email to be scrubbed in errorMessage: %q", spans[0].ErrorMessage)
	}

	logJSON := []byte(`{
		"resourceLogs": [{
			"resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "Billing Service" } }] },
			"scopeLogs": [{
				"logRecords": [{
					"severityText": "ERROR",
					"body": { "stringValue": "payment failed for alice@corp.io" },
					"traceId": "abc123"
				}]
			}]
		}]
	}`)

	logs, err := ParseOTLPLogs(logJSON)
	if err != nil {
		t.Fatalf("ParseOTLPLogs error: %v", err)
	}
	if len(logs) != 1 || logs[0].Severity != "ERROR" || logs[0].TraceID != "abc123" {
		t.Fatalf("unexpected logs: %+v", logs)
	}

	demoSpans, demoLogs := DemoTelemetrySeed(time.Now().UTC())
	if len(demoSpans) < 5 || len(demoLogs) < 3 {
		t.Fatalf("expected rich demo telemetry seed, got %d spans, %d logs", len(demoSpans), len(demoLogs))
	}
}
