package domain

import "time"

// TraceSpan represents a single normalized span captured from OTLP traces for the live ring buffer.
type TraceSpan struct {
	TraceID      string            `json:"traceId"`
	SpanID       string            `json:"spanId"`
	ParentSpanID string            `json:"parentSpanId,omitempty"`
	ServiceID    string            `json:"serviceId"`
	ServiceName  string            `json:"serviceName"`
	TargetNodeID string            `json:"targetNodeId,omitempty"`
	Operation    string            `json:"operation"`
	Kind         string            `json:"kind"` // "server" | "client" | "producer" | "consumer" | "internal"
	StartTime    time.Time         `json:"startTime"`
	DurationMs   float64           `json:"durationMs"`
	Status       string            `json:"status"` // "ok" | "error"
	ErrorMessage string            `json:"errorMessage,omitempty"`
	Attributes   map[string]string `json:"attributes,omitempty"`
}

// TraceSummary is a compact list item for the Traces tab.
type TraceSummary struct {
	TraceID       string    `json:"traceId"`
	RootServiceID string    `json:"rootServiceId"`
	RootService   string    `json:"rootService"`
	RootOperation string    `json:"rootOperation"`
	StartTime     time.Time `json:"startTime"`
	DurationMs    float64   `json:"durationMs"`
	SpanCount     int       `json:"spanCount"`
	HasError      bool      `json:"hasError"`
	Services      []string  `json:"services"`
}

// TraceDetail includes all spans plus the resolved map node/edge IDs for "Show on Map".
type TraceDetail struct {
	Summary TraceSummary `json:"summary"`
	Spans   []TraceSpan  `json:"spans"`
	NodeIDs []string     `json:"nodeIds"`
}

// LogRecord is a normalized log entry ingested via OTLP /v1/logs.
type LogRecord struct {
	ID         string            `json:"id"`
	Timestamp  time.Time         `json:"timestamp"`
	ServiceID  string            `json:"serviceId"`
	Service    string            `json:"service"`
	Severity   string            `json:"severity"` // "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL"
	Body       string            `json:"body"`
	TraceID    string            `json:"traceId,omitempty"`
	SpanID     string            `json:"spanId,omitempty"`
	Attributes map[string]string `json:"attributes,omitempty"`
}

// ErrorGroup aggregates repeated errors by (serviceId, signature).
type ErrorGroup struct {
	ID            string    `json:"id"`
	ServiceID     string    `json:"serviceId"`
	ServiceName   string    `json:"serviceName"`
	Signature     string    `json:"signature"`
	Message       string    `json:"message"`
	Count         int       `json:"count"`
	FirstSeen     time.Time `json:"firstSeen"`
	LastSeen      time.Time `json:"lastSeen"`
	SampleTraceID string    `json:"sampleTraceId,omitempty"`
	Stacktrace    string    `json:"stacktrace,omitempty"`
}

// MetricBucket represents one time-series point for Service RED Dashboards.
type MetricBucket struct {
	Timestamp  time.Time `json:"timestamp"`
	Requests   int       `json:"requests"`
	Errors     int       `json:"errors"`
	ErrorRate  float64   `json:"errorRate"`
	P50Ms      float64   `json:"p50Ms"`
	P95Ms      float64   `json:"p95Ms"`
	P99Ms      float64   `json:"p99Ms"`
	RPS        float64   `json:"rps"`
}

// OperationStats summarizes RED metrics for a single HTTP route, SQL table, or Kafka topic.
type OperationStats struct {
	Operation string  `json:"operation"`
	Kind      string  `json:"kind"`
	Requests  int     `json:"requests"`
	Errors    int     `json:"errors"`
	ErrorRate float64 `json:"errorRate"`
	AvgMs     float64 `json:"avgMs"`
	P95Ms     float64 `json:"p95Ms"`
}

// ServiceMetrics bundles time-series RED points and top operations for the Dashboards & Operations tabs.
type ServiceMetrics struct {
	ServiceID  string           `json:"serviceId"`
	Buckets    []MetricBucket   `json:"buckets"`
	Operations []OperationStats `json:"operations"`
}

// TelemetrySummary exposes lightweight counts for map badges without heavy payloads.
type TelemetrySummary struct {
	TotalTraces         int            `json:"totalTraces"`
	TotalLogs           int            `json:"totalLogs"`
	TotalErrorGroups    int            `json:"totalErrorGroups"`
	ErrorCountByService map[string]int `json:"errorCountByService"`
}
