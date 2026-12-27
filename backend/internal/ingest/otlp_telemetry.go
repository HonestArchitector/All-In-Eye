package ingest

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

type otlpLogsRequest struct {
	ResourceLogs []struct {
		Resource struct {
			Attributes []otlpKeyValue `json:"attributes"`
		} `json:"resource"`
		ScopeLogs []struct {
			LogRecords []struct {
				TimeUnixNano   any            `json:"timeUnixNano"`
				SeverityText   string         `json:"severityText"`
				SeverityNumber int            `json:"severityNumber"`
				Body           otlpAnyValue   `json:"body"`
				TraceID        string         `json:"traceId"`
				SpanID         string         `json:"spanId"`
				Attributes     []otlpKeyValue `json:"attributes"`
			} `json:"logRecords"`
		} `json:"scopeLogs"`
	} `json:"resourceLogs"`
}

type otlpMetricsRequest struct {
	ResourceMetrics []struct {
		Resource struct {
			Attributes []otlpKeyValue `json:"attributes"`
		} `json:"resource"`
		ScopeMetrics []struct {
			Metrics []struct {
				Name string `json:"name"`
			} `json:"metrics"`
		} `json:"scopeMetrics"`
	} `json:"resourceMetrics"`
}

// ExtractOTLPTraceSpans parses an OTLP/HTTP JSON traces payload into normalized domain.TraceSpan records.
func ExtractOTLPTraceSpans(data []byte) ([]domain.TraceSpan, error) {
	var req otlpExportRequest
	if err := json.Unmarshal(data, &req); err != nil {
		return nil, fmt.Errorf("decode otlp trace spans: %w", err)
	}
	return extractTraceSpansFromOTLPRequest(req), nil
}

func extractTraceSpansFromOTLPRequest(req otlpExportRequest) []domain.TraceSpan {
	now := time.Now().UTC()
	out := make([]domain.TraceSpan, 0, 32)
	seq := 0
	totalScopes := 0
	for i, rs := range req.ResourceSpans {
		if i >= maxResourceBlocksPerRequest || totalScopes >= maxScopeBlocksPerRequest || len(out) >= maxSpansPerOTLPRequest {
			break
		}
		resAttrs := kvMap(rs.Resource.Attributes)
		svcName := firstNonEmpty(resAttrs["service.name"], "unknown-service")
		svcID := SlugifyID("svc", svcName)

		for _, ss := range rs.ScopeSpans {
			if totalScopes >= maxScopeBlocksPerRequest || len(out) >= maxSpansPerOTLPRequest {
				break
			}
			totalScopes++
			for _, sp := range ss.Spans {
				if len(out) >= maxSpansPerOTLPRequest {
					return out
				}
				seq++
				attrs := kvMap(sp.Attributes)
				start := parseUnixNanoTime(sp.StartTimeUnixNano, now)
				durMs := rawSpanDurationMs(sp.StartTimeUnixNano, sp.EndTimeUnixNano)
				if durMs <= 0 {
					durMs = 1
				}
				traceID := strings.TrimSpace(sp.TraceID)
				if traceID == "" {
					traceID = fmt.Sprintf("tr-%d-%d", start.UnixMilli(), seq)
				}
				spanID := strings.TrimSpace(sp.SpanID)
				if spanID == "" {
					spanID = fmt.Sprintf("sp-%d", seq)
				}

				status := "ok"
				errMsg := ""
				if sp.Status.Code == 2 || strings.EqualFold(attrs["error"], "true") || strings.HasPrefix(attrs["http.response.status_code"], "5") {
					status = "error"
					errMsg = ScrubPII(firstNonEmpty(sp.Status.Message, attrs["exception.message"], attrs["error.type"], "span error"))
				}

				targetID := resolveSpanTargetNode(attrs)
				cleanAttrs := sanitizeTelemetryAttrs(attrs)

				out = append(out, domain.TraceSpan{
					TraceID:      traceID,
					SpanID:       spanID,
					ParentSpanID: strings.TrimSpace(sp.ParentSpanID),
					ServiceID:    svcID,
					ServiceName:  svcName,
					TargetNodeID: targetID,
					Operation:    ScrubPII(firstNonEmpty(sp.Name, attrs["http.route"], attrs["db.operation.name"], "span")),
					Kind:         spanKindName(sp.Kind),
					StartTime:    start,
					DurationMs:   durMs,
					Status:       status,
					ErrorMessage: errMsg,
					Attributes:   cleanAttrs,
				})
			}
		}
	}
	return out
}

// ParseOTLPLogs parses an OTLP/HTTP JSON ExportLogsServiceRequest into normalized LogRecords with PII scrubbing.
func ParseOTLPLogs(data []byte) ([]domain.LogRecord, error) {
	var req otlpLogsRequest
	if err := json.Unmarshal(data, &req); err != nil {
		return nil, fmt.Errorf("decode otlp logs json: %w", err)
	}
	now := time.Now().UTC()
	out := make([]domain.LogRecord, 0, 32)
	seq := 0
	totalScopes := 0
	for i, rl := range req.ResourceLogs {
		if i >= maxResourceBlocksPerRequest || totalScopes >= maxScopeBlocksPerRequest || len(out) >= maxLogsPerOTLPRequest {
			break
		}
		resAttrs := kvMap(rl.Resource.Attributes)
		svcName := firstNonEmpty(resAttrs["service.name"], "unknown-service")
		svcID := SlugifyID("svc", svcName)

		for _, sl := range rl.ScopeLogs {
			if totalScopes >= maxScopeBlocksPerRequest || len(out) >= maxLogsPerOTLPRequest {
				break
			}
			totalScopes++
			for _, lr := range sl.LogRecords {
				if len(out) >= maxLogsPerOTLPRequest {
					return out, nil
				}
				seq++
				ts := parseUnixNanoTime(lr.TimeUnixNano, now)
				sev := normalizeSeverity(lr.SeverityText, lr.SeverityNumber)
				attrs := kvMap(lr.Attributes)
				cleanAttrs := sanitizeTelemetryAttrs(attrs)
				body := ScrubPII(strings.TrimSpace(lr.Body.StringValue))
				if body == "" {
					body = "(empty log body)"
				}
				out = append(out, domain.LogRecord{
					ID:         fmt.Sprintf("log-%d-%d", ts.UnixNano(), seq),
					Timestamp:  ts,
					ServiceID:  svcID,
					Service:    svcName,
					Severity:   sev,
					Body:       body,
					TraceID:    strings.TrimSpace(lr.TraceID),
					SpanID:     strings.TrimSpace(lr.SpanID),
					Attributes: cleanAttrs,
				})
			}
		}
	}
	return out, nil
}

// ParseOTLPMetrics validates an OTLP/HTTP JSON ExportMetricsServiceRequest and returns the number of received metrics.
func ParseOTLPMetrics(data []byte) (int, error) {
	var req otlpMetricsRequest
	if err := json.Unmarshal(data, &req); err != nil {
		return 0, fmt.Errorf("decode otlp metrics json: %w", err)
	}
	count := 0
	for _, rm := range req.ResourceMetrics {
		for _, sm := range rm.ScopeMetrics {
			count += len(sm.Metrics)
		}
	}
	return count, nil
}

// DemoTelemetrySeed builds realistic multi-hop traces, correlated logs, and error groups for -demo mode.
func DemoTelemetrySeed(now time.Time) ([]domain.TraceSpan, []domain.LogRecord) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	spans := []domain.TraceSpan{
		// Trace 1: Healthy end-to-end checkout flow (Service A -> Redis -> Kafka Order 1 -> Service B -> PostgreSQL)
		{
			TraceID: "a1b2c3d4e5f60001", SpanID: "sp-101", ServiceID: "svc:service-a", ServiceName: "Service A",
			Operation: "POST /api/v1/orders", Kind: "server", StartTime: now.Add(-6 * time.Minute), DurationMs: 42.5, Status: "ok",
			Attributes: map[string]string{"http.method": "POST", "http.route": "/api/v1/orders", "http.response.status_code": "201"},
		},
		{
			TraceID: "a1b2c3d4e5f60001", SpanID: "sp-102", ParentSpanID: "sp-101", ServiceID: "svc:service-a", ServiceName: "Service A",
			TargetNodeID: "res:container-redis:session-cache", Operation: "REDIS GET session:*", Kind: "client", StartTime: now.Add(-6*time.Minute + 4*time.Millisecond), DurationMs: 3.2, Status: "ok",
		},
		{
			TraceID: "a1b2c3d4e5f60001", SpanID: "sp-103", ParentSpanID: "sp-101", ServiceID: "svc:service-a", ServiceName: "Service A",
			TargetNodeID: "res:container-kafka:order-1", Operation: "kafka publish Order 1", Kind: "producer", StartTime: now.Add(-6*time.Minute + 12*time.Millisecond), DurationMs: 9.8, Status: "ok",
		},
		{
			TraceID: "a1b2c3d4e5f60001", SpanID: "sp-104", ParentSpanID: "sp-103", ServiceID: "svc:service-b", ServiceName: "Service B",
			TargetNodeID: "res:container-postgres:transaction-inbox", Operation: "INSERT Transaction Inbox", Kind: "consumer", StartTime: now.Add(-6*time.Minute + 25*time.Millisecond), DurationMs: 14.1, Status: "ok",
		},

		// Trace 2: Slow query (>250ms)
		{
			TraceID: "a1b2c3d4e5f60002", SpanID: "sp-201", ServiceID: "svc:service-a", ServiceName: "Service A",
			Operation: "GET /api/v1/orders/history", Kind: "server", StartTime: now.Add(-4 * time.Minute), DurationMs: 286.4, Status: "ok",
			Attributes: map[string]string{"http.method": "GET", "http.response.status_code": "200"},
		},
		{
			TraceID: "a1b2c3d4e5f60002", SpanID: "sp-202", ParentSpanID: "sp-201", ServiceID: "svc:service-a", ServiceName: "Service A",
			TargetNodeID: "res:container-postgres:transaction-outbox", Operation: "SELECT Transaction Outbox", Kind: "client", StartTime: now.Add(-4*time.Minute + 8*time.Millisecond), DurationMs: 264.0, Status: "ok",
		},

		// Trace 3: Error trace with deadlock in Service B
		{
			TraceID: "a1b2c3d4e5f60003", SpanID: "sp-301", ServiceID: "svc:service-a", ServiceName: "Service A",
			Operation: "POST /api/v1/orders", Kind: "server", StartTime: now.Add(-2 * time.Minute), DurationMs: 118.2, Status: "ok",
		},
		{
			TraceID: "a1b2c3d4e5f60003", SpanID: "sp-302", ParentSpanID: "sp-301", ServiceID: "svc:service-a", ServiceName: "Service A",
			TargetNodeID: "res:container-kafka:order-1", Operation: "kafka publish Order 1", Kind: "producer", StartTime: now.Add(-2*time.Minute + 10*time.Millisecond), DurationMs: 11.4, Status: "ok",
		},
		{
			TraceID: "a1b2c3d4e5f60003", SpanID: "sp-303", ParentSpanID: "sp-302", ServiceID: "svc:service-b", ServiceName: "Service B",
			TargetNodeID: "res:container-postgres:transaction-inbox", Operation: "UPDATE Transaction Inbox", Kind: "consumer", StartTime: now.Add(-2*time.Minute + 32*time.Millisecond), DurationMs: 84.5, Status: "error",
			ErrorMessage: "pq: deadlock detected on table transaction_inbox",
			Attributes: map[string]string{
				"exception.type":       "PostgresDeadlockError",
				"exception.stacktrace": "at ServiceB.InboxHandler.CommitAsync (InboxHandler.cs:142)\nat ServiceB.KafkaConsumer.ProcessMessage (KafkaConsumer.cs:88)",
			},
		},

		// Trace 4: Second occurrence of deadlock for grouping
		{
			TraceID: "a1b2c3d4e5f60004", SpanID: "sp-401", ServiceID: "svc:service-b", ServiceName: "Service B",
			TargetNodeID: "res:container-postgres:transaction-inbox", Operation: "UPDATE Transaction Inbox", Kind: "consumer", StartTime: now.Add(-45 * time.Second), DurationMs: 92.1, Status: "error",
			ErrorMessage: "pq: deadlock detected on table transaction_inbox",
		},
	}

	logs := []domain.LogRecord{
		{
			ID: "demo-log-1", Timestamp: now.Add(-6 * time.Minute), ServiceID: "svc:service-a", Service: "Service A",
			Severity: "INFO", Body: "Order accepted and published to Kafka topic Order 1", TraceID: "a1b2c3d4e5f60001", SpanID: "sp-101",
		},
		{
			ID: "demo-log-2", Timestamp: now.Add(-4 * time.Minute), ServiceID: "svc:service-a", Service: "Service A",
			Severity: "WARN", Body: "Slow query on Transaction Outbox exceeded 200ms threshold (264ms)", TraceID: "a1b2c3d4e5f60002", SpanID: "sp-202",
		},
		{
			ID: "demo-log-3", Timestamp: now.Add(-2 * time.Minute), ServiceID: "svc:service-b", Service: "Service B",
			Severity: "ERROR", Body: "pq: deadlock detected while updating Transaction Inbox; message scheduled for retry", TraceID: "a1b2c3d4e5f60003", SpanID: "sp-303",
		},
		{
			ID: "demo-log-4", Timestamp: now.Add(-45 * time.Second), ServiceID: "svc:service-b", Service: "Service B",
			Severity: "ERROR", Body: "pq: deadlock detected while updating Transaction Inbox; message scheduled for retry", TraceID: "a1b2c3d4e5f60004", SpanID: "sp-401",
		},
	}
	return spans, logs
}

func resolveSpanTargetNode(attrs map[string]string) string {
	if msgSys := strings.ToLower(attrs["messaging.system"]); msgSys != "" {
		dest := ScrubPII(firstNonEmpty(attrs["messaging.destination.name"], attrs["messaging.destination"]))
		if dest != "" {
			cKind, cName, _ := classifyMessaging(msgSys)
			cID, _ := CanonicalBrokerOrCacheContainer(cKind, cName)
			return CanonicalResourceID(cID, dest)
		}
	}
	if dbSys := strings.ToLower(attrs["db.system"]); dbSys != "" {
		if dbSys == "redis" {
			rawKey := firstNonEmpty(attrs["db.statement"], attrs["db.query.text"], "cache")
			cID, _ := CanonicalBrokerOrCacheContainer(domain.ContainerRedis, "Redis")
			return CanonicalResourceID(cID, NormalizeRedisKey(rawKey))
		}
		rawHost := firstNonEmpty(attrs["server.address"], attrs["net.peer.name"], attrs["network.peer.address"])
		rawDB := firstNonEmpty(attrs["db.namespace"], attrs["db.name"])
		cKind, fallbackName := classifyDB(dbSys)
		cID, _ := CanonicalDBContainer(cKind, fallbackName, rawHost, rawDB)
		table := NormalizeSQLTableName(ScrubPII(firstNonEmpty(attrs["db.collection.name"], attrs["db.sql.table"])))
		if table == "" {
			table = ScrubPII(ExtractSQLTable(firstNonEmpty(attrs["db.query.text"], attrs["db.statement"])))
		}
		if table != "" {
			return CanonicalResourceID(cID, table)
		}
		resName := firstNonEmpty(NormalizeDBName(rawDB, cKind), "database (tables not visible)")
		return CanonicalResourceID(cID, resName)
	}
	if peer := firstNonEmpty(attrs["peer.service"], attrs["rpc.service"]); peer != "" {
		return SlugifyID("svc", peer)
	}
	return ""
}

func spanKindName(k int) string {
	switch k {
	case 2:
		return "server"
	case 3:
		return "client"
	case 4:
		return "producer"
	case 5:
		return "consumer"
	default:
		return "internal"
	}
}

func normalizeSeverity(text string, num int) string {
	t := strings.ToUpper(strings.TrimSpace(text))
	switch {
	case strings.HasPrefix(t, "FATAL") || num >= 21:
		return "FATAL"
	case strings.HasPrefix(t, "ERR") || num >= 17:
		return "ERROR"
	case strings.HasPrefix(t, "WARN") || num >= 13:
		return "WARN"
	case strings.HasPrefix(t, "DEBUG") || strings.HasPrefix(t, "TRACE") || (num > 0 && num <= 8):
		return "DEBUG"
	default:
		return "INFO"
	}
}

var droppedTelemetryAttrs = map[string]struct{}{
	"http.request.header.authorization": {},
	"http.request.header.cookie":        {},
	"http.response.header.set-cookie":   {},
	"url.query":                         {},
}

func sanitizeTelemetryAttrs(attrs map[string]string) map[string]string {
	clean := make(map[string]string, len(attrs))
	for k, v := range attrs {
		lk := strings.ToLower(k)
		if _, drop := droppedTelemetryAttrs[lk]; drop {
			continue
		}
		switch lk {
		case "url.full", "http.url":
			v = StripURLQuery(v)
		case "db.statement", "db.query.text":
			v = SanitizeSQLStatement(v)
		}
		clean[k] = ScrubPII(v)
	}
	return clean
}

func kvMap(items []otlpKeyValue) map[string]string {
	limit := len(items)
	if limit > maxProtoAttrsPerItem {
		limit = maxProtoAttrsPerItem
	}
	m := make(map[string]string, limit)
	for i := 0; i < limit; i++ {
		kv := items[i]
		if kv.Value.StringValue != "" {
			m[kv.Key] = kv.Value.StringValue
		} else if kv.Value.IntValue != nil {
			m[kv.Key] = fmt.Sprintf("%v", kv.Value.IntValue)
		}
	}
	return m
}

func rawSpanDurationMs(startRaw, endRaw any) float64 {
	s := parseUnixNanoTime(startRaw, time.Time{})
	e := parseUnixNanoTime(endRaw, time.Time{})
	if s.IsZero() || e.IsZero() || !e.After(s) {
		return 0
	}
	return float64(e.Sub(s).Microseconds()) / 1000.0
}

func parseUnixNanoTime(v any, fallback time.Time) time.Time {
	switch x := v.(type) {
	case string:
		if n, err := strconv.ParseInt(strings.TrimSpace(x), 10, 64); err == nil && n > 0 {
			return time.Unix(0, n).UTC()
		}
	case float64:
		if x > 0 {
			return time.Unix(0, int64(x)).UTC()
		}
	case int64:
		if x > 0 {
			return time.Unix(0, x).UTC()
		}
	}
	return fallback
}
