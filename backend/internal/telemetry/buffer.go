package telemetry

import (
	"crypto/sha1"
	"encoding/hex"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// Options configures memory limits and payload retention for the in-memory bounded RingBuffer.
type Options struct {
	MaxWorkspaces        int
	MaxTraces            int
	MaxSpansPerTrace     int
	MaxLogs              int
	MaxErrorGroups       int
	MaxAttributesPerItem int
	MaxAttributeValueLen int
	MaxLogBodyLen        int
	MaxStacktraceLen     int
	StoreRawLogs         bool
}

var safeTelemetryAttributes = map[string]struct{}{
	"http.method":                {},
	"http.request.method":        {},
	"http.route":                 {},
	"http.response.status_code":  {},
	"http.status_code":           {},
	"url.path":                   {},
	"db.system":                  {},
	"db.operation":               {},
	"db.operation.name":          {},
	"db.collection.name":         {},
	"db.sql.table":               {},
	"db.name":                    {},
	"messaging.system":           {},
	"messaging.destination":      {},
	"messaging.destination.name": {},
	"messaging.operation":        {},
	"messaging.operation.name":   {},
	"rpc.system":                 {},
	"rpc.service":                {},
	"rpc.method":                 {},
	"peer.service":               {},
	"server.address":             {},
	"error":                      {},
	"error.type":                 {},
	"exception.type":             {},
	"service.name":               {},
	"service.namespace":          {},
	"k8s.namespace.name":         {},
	"log.level":                  {},
}

const redactedLogBody = "[redacted: telemetry.storeRawLogs=false]"

// RingBuffer stores bounded recent traces, logs, error groups, and RED telemetry per workspace.
type RingBuffer struct {
	mu         sync.RWMutex
	opts       Options
	workspaces map[string]*wsBuffer
}

type wsBuffer struct {
	traceOrder []string
	traces     map[string][]domain.TraceSpan
	logs       []domain.LogRecord
	errors     map[string]*domain.ErrorGroup
}

func NewRingBuffer(opts Options) *RingBuffer {
	if opts.MaxWorkspaces <= 0 {
		opts.MaxWorkspaces = 256
	}
	if opts.MaxTraces <= 0 {
		opts.MaxTraces = 2000
	}
	if opts.MaxSpansPerTrace <= 0 {
		opts.MaxSpansPerTrace = 256
	}
	if opts.MaxLogs <= 0 {
		opts.MaxLogs = 5000
	}
	if opts.MaxErrorGroups <= 0 {
		opts.MaxErrorGroups = 1000
	}
	if opts.MaxAttributesPerItem <= 0 {
		opts.MaxAttributesPerItem = 32
	}
	if opts.MaxAttributeValueLen <= 0 {
		opts.MaxAttributeValueLen = 512
	}
	if opts.MaxLogBodyLen <= 0 {
		opts.MaxLogBodyLen = 2048
	}
	if opts.MaxStacktraceLen <= 0 {
		opts.MaxStacktraceLen = 2048
	}
	return &RingBuffer{
		opts:       opts,
		workspaces: make(map[string]*wsBuffer),
	}
}

func (b *RingBuffer) ws(workspaceID string) *wsBuffer {
	if strings.TrimSpace(workspaceID) == "" {
		workspaceID = domain.DefaultWorkspaceID
	}
	w, ok := b.workspaces[workspaceID]
	if !ok {
		if len(b.workspaces) >= b.opts.MaxWorkspaces {
			return nil
		}
		w = &wsBuffer{
			traces: make(map[string][]domain.TraceSpan),
			errors: make(map[string]*domain.ErrorGroup),
		}
		b.workspaces[workspaceID] = w
	}
	return w
}

// Reset clears all buffered traces, logs, and error groups for a workspace.
func (b *RingBuffer) Reset(workspaceID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.workspaces, defaultWS(workspaceID))
}

// RecordSpans stores normalized trace spans, applying cardinality caps and StoreRawLogs filtering.
func (b *RingBuffer) RecordSpans(workspaceID string, spans []domain.TraceSpan) {
	b.recordSpans(workspaceID, spans, !b.opts.StoreRawLogs)
}

// RecordDemoData stores synthetic demo telemetry while preserving readable demo text regardless of StoreRawLogs.
// All cardinality and size caps are still enforced.
func (b *RingBuffer) RecordDemoData(workspaceID string, spans []domain.TraceSpan, logs []domain.LogRecord) {
	b.recordSpans(workspaceID, spans, false)
	b.recordLogs(workspaceID, logs, false)
}

func (b *RingBuffer) recordSpans(workspaceID string, spans []domain.TraceSpan, redactRaw bool) {
	if len(spans) == 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	w := b.ws(workspaceID)
	if w == nil {
		return
	}

	for _, sp := range spans {
		if sp.TraceID == "" {
			continue
		}
		sp.TraceID = truncate(sp.TraceID, b.opts.MaxAttributeValueLen)
		sp.SpanID = truncate(sp.SpanID, b.opts.MaxAttributeValueLen)
		sp.Operation = truncate(sp.Operation, b.opts.MaxAttributeValueLen)

		existingSpans, exists := w.traces[sp.TraceID]
		if !exists {
			w.traceOrder = append(w.traceOrder, sp.TraceID)
			if len(w.traceOrder) > b.opts.MaxTraces {
				evict := w.traceOrder[0]
				w.traceOrder = w.traceOrder[1:]
				delete(w.traces, evict)
			}
		} else {
			if sp.SpanID != "" && containsSpanID(existingSpans, sp.SpanID) {
				continue
			}
			if len(existingSpans) >= b.opts.MaxSpansPerTrace {
				continue
			}
		}

		stacktrace := ""
		if !redactRaw && sp.Attributes != nil {
			stacktrace = truncate(attrFold(sp.Attributes, "exception.stacktrace"), b.opts.MaxStacktraceLen)
		}
		sp.Attributes = b.sanitizeAttributes(sp.Attributes, redactRaw)
		if redactRaw {
			if sp.Status == "error" {
				sp.ErrorMessage = truncate(firstNonEmpty(
					attrFold(sp.Attributes, "error.type"),
					attrFold(sp.Attributes, "exception.type"),
					"span error",
				), b.opts.MaxAttributeValueLen)
			} else {
				sp.ErrorMessage = ""
			}
		} else {
			sp.ErrorMessage = truncate(sp.ErrorMessage, b.opts.MaxAttributeValueLen)
		}
		w.traces[sp.TraceID] = append(existingSpans, sp)

		if sp.Status == "error" {
			msg := sp.ErrorMessage
			if msg == "" {
				msg = sp.Operation + " failed"
			}
			b.recordErrorLocked(w, sp.ServiceID, sp.ServiceName, sp.Operation+": "+msg, msg, sp.TraceID, stacktrace, sp.StartTime)
		}
	}
}

func containsSpanID(spans []domain.TraceSpan, spanID string) bool {
	for _, existing := range spans {
		if existing.SpanID == spanID {
			return true
		}
	}
	return false
}

// RecordLogs stores normalized log records, applying length/attribute caps and StoreRawLogs redaction.
func (b *RingBuffer) RecordLogs(workspaceID string, logs []domain.LogRecord) {
	b.recordLogs(workspaceID, logs, !b.opts.StoreRawLogs)
}

func (b *RingBuffer) recordLogs(workspaceID string, logs []domain.LogRecord, redactRaw bool) {
	if len(logs) == 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	w := b.ws(workspaceID)
	if w == nil {
		return
	}

	for _, rec := range logs {
		stacktrace := ""
		if !redactRaw && rec.Attributes != nil {
			stacktrace = truncate(attrFold(rec.Attributes, "stacktrace"), b.opts.MaxStacktraceLen)
		}
		rec.Attributes = b.sanitizeAttributes(rec.Attributes, redactRaw)
		if redactRaw {
			rec.Body = redactedLogBody
		} else {
			rec.Body = truncate(rec.Body, b.opts.MaxLogBodyLen)
		}

		w.logs = append(w.logs, rec)
		sev := strings.ToUpper(rec.Severity)
		if sev == "ERROR" || sev == "FATAL" {
			var sig string
			if redactRaw {
				errDetail := firstNonEmpty(attrFold(rec.Attributes, "error.type"), rec.Severity)
				sig = rec.Service + ": " + errDetail
			} else {
				sig = rec.Service + ": " + truncate(rec.Body, 96)
			}
			b.recordErrorLocked(w, rec.ServiceID, rec.Service, sig, rec.Body, rec.TraceID, stacktrace, rec.Timestamp)
		}
	}
	if len(w.logs) > b.opts.MaxLogs {
		if cap(w.logs) > b.opts.MaxLogs*2 {
			compacted := make([]domain.LogRecord, b.opts.MaxLogs)
			copy(compacted, w.logs[len(w.logs)-b.opts.MaxLogs:])
			w.logs = compacted
		} else {
			w.logs = w.logs[len(w.logs)-b.opts.MaxLogs:]
		}
	}
}

func (b *RingBuffer) sanitizeAttributes(attrs map[string]string, redactRaw bool) map[string]string {
	if len(attrs) == 0 {
		return nil
	}
	keys := make([]string, 0, len(attrs))
	for k := range attrs {
		if redactRaw {
			lk := strings.ToLower(k)
			if lk == "exception.stacktrace" || lk == "stacktrace" {
				continue
			}
			if _, ok := safeTelemetryAttributes[lk]; !ok {
				continue
			}
		}
		keys = append(keys, k)
	}
	if len(keys) == 0 {
		return nil
	}
	if len(keys) > b.opts.MaxAttributesPerItem {
		sort.Strings(keys)
		keys = keys[:b.opts.MaxAttributesPerItem]
	}
	out := make(map[string]string, len(keys))
	for _, k := range keys {
		maxLen := b.opts.MaxAttributeValueLen
		lk := strings.ToLower(k)
		if !redactRaw && (lk == "exception.stacktrace" || lk == "stacktrace") {
			maxLen = b.opts.MaxStacktraceLen
		}
		out[k] = truncate(attrs[k], maxLen)
	}
	return out
}

func attrFold(attrs map[string]string, target string) string {
	if len(attrs) == 0 {
		return ""
	}
	if v, ok := attrs[target]; ok {
		return v
	}
	for k, v := range attrs {
		if strings.EqualFold(k, target) {
			return v
		}
	}
	return ""
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (b *RingBuffer) recordErrorLocked(
	w *wsBuffer,
	serviceID, serviceName, signature, message, traceID, stacktrace string,
	ts time.Time,
) {
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	h := sha1.Sum([]byte(serviceID + "|" + signature))
	id := "err:" + hex.EncodeToString(h[:8])
	if existing, ok := w.errors[id]; ok {
		existing.Count++
		if ts.After(existing.LastSeen) {
			existing.LastSeen = ts
		}
		if traceID != "" {
			existing.SampleTraceID = traceID
		}
		if stacktrace != "" && existing.Stacktrace == "" {
			existing.Stacktrace = stacktrace
		}
		return
	}
	if len(w.errors) >= b.opts.MaxErrorGroups {
		var oldestID string
		var oldestTime time.Time
		for k, v := range w.errors {
			if oldestID == "" || v.LastSeen.Before(oldestTime) {
				oldestID = k
				oldestTime = v.LastSeen
			}
		}
		delete(w.errors, oldestID)
	}
	w.errors[id] = &domain.ErrorGroup{
		ID:            id,
		ServiceID:     serviceID,
		ServiceName:   serviceName,
		Signature:     signature,
		Message:       message,
		Count:         1,
		FirstSeen:     ts,
		LastSeen:      ts,
		SampleTraceID: traceID,
		Stacktrace:    stacktrace,
	}
}

func (b *RingBuffer) QueryTraces(workspaceID, serviceID, statusFilter, q string, limit int) []domain.TraceSummary {
	b.mu.RLock()
	defer b.mu.RUnlock()
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return []domain.TraceSummary{}
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	ql := strings.ToLower(strings.TrimSpace(q))
	sf := strings.ToLower(strings.TrimSpace(statusFilter))

	out := make([]domain.TraceSummary, 0, limit)
	for i := len(w.traceOrder) - 1; i >= 0 && len(out) < limit; i-- {
		tid := w.traceOrder[i]
		spans := w.traces[tid]
		if len(spans) == 0 {
			continue
		}
		summary := summarizeTrace(tid, spans)
		if serviceID != "" && !traceTouchesService(spans, serviceID) {
			continue
		}
		if sf == "error" && !summary.HasError {
			continue
		}
		if sf == "slow" && summary.DurationMs < 200 {
			continue
		}
		if ql != "" && !strings.Contains(strings.ToLower(summary.TraceID), ql) &&
			!strings.Contains(strings.ToLower(summary.RootOperation), ql) &&
			!strings.Contains(strings.ToLower(summary.RootService), ql) {
			continue
		}
		out = append(out, summary)
	}
	return out
}

func (b *RingBuffer) GetTrace(workspaceID, traceID string) (domain.TraceDetail, bool) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return domain.TraceDetail{}, false
	}
	spans, exists := w.traces[traceID]
	if !exists || len(spans) == 0 {
		return domain.TraceDetail{}, false
	}
	sorted := append([]domain.TraceSpan(nil), spans...)
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].StartTime.Before(sorted[j].StartTime)
	})
	nodeSet := make(map[string]struct{})
	nodeIDs := make([]string, 0, len(sorted)*2)
	addNode := func(id string) {
		if id == "" {
			return
		}
		if _, dup := nodeSet[id]; !dup {
			nodeSet[id] = struct{}{}
			nodeIDs = append(nodeIDs, id)
		}
	}
	for _, sp := range sorted {
		addNode(sp.ServiceID)
		addNode(sp.TargetNodeID)
	}
	return domain.TraceDetail{
		Summary: summarizeTrace(traceID, sorted),
		Spans:   sorted,
		NodeIDs: nodeIDs,
	}, true
}

func (b *RingBuffer) QueryLogs(workspaceID, serviceID, traceID, severity, q string, limit int) []domain.LogRecord {
	b.mu.RLock()
	defer b.mu.RUnlock()
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return []domain.LogRecord{}
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	sev := strings.ToUpper(strings.TrimSpace(severity))
	ql := strings.ToLower(strings.TrimSpace(q))

	out := make([]domain.LogRecord, 0, limit)
	for i := len(w.logs) - 1; i >= 0 && len(out) < limit; i-- {
		rec := w.logs[i]
		if serviceID != "" && rec.ServiceID != serviceID {
			continue
		}
		if traceID != "" && rec.TraceID != traceID {
			continue
		}
		if sev != "" && sev != "ALL" && strings.ToUpper(rec.Severity) != sev {
			continue
		}
		if ql != "" && !strings.Contains(strings.ToLower(rec.Body), ql) &&
			!strings.Contains(strings.ToLower(rec.Service), ql) &&
			!strings.Contains(strings.ToLower(rec.TraceID), ql) {
			continue
		}
		out = append(out, rec)
	}
	return out
}

func (b *RingBuffer) QueryErrors(workspaceID, serviceID string, limit int) []domain.ErrorGroup {
	b.mu.RLock()
	defer b.mu.RUnlock()
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return []domain.ErrorGroup{}
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	out := make([]domain.ErrorGroup, 0, len(w.errors))
	for _, g := range w.errors {
		if serviceID != "" && g.ServiceID != serviceID {
			continue
		}
		out = append(out, *g)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].LastSeen.Equal(out[j].LastSeen) {
			return out[i].Count > out[j].Count
		}
		return out[i].LastSeen.After(out[j].LastSeen)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

func (b *RingBuffer) QueryServiceMetrics(workspaceID, serviceID string) domain.ServiceMetrics {
	b.mu.RLock()
	defer b.mu.RUnlock()
	res := domain.ServiceMetrics{
		ServiceID:  serviceID,
		Buckets:    []domain.MetricBucket{},
		Operations: []domain.OperationStats{},
	}
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return res
	}

	type bucketAcc struct {
		ts        time.Time
		durations []float64
		errors    int
	}
	type opAcc struct {
		kind      string
		durations []float64
		errors    int
	}
	buckets := make(map[int64]*bucketAcc)
	ops := make(map[string]*opAcc)

	for _, spans := range w.traces {
		for _, sp := range spans {
			if serviceID != "" && sp.ServiceID != serviceID {
				continue
			}
			minuteTs := sp.StartTime.UTC().Truncate(time.Minute)
			key := minuteTs.Unix()
			acc, ok := buckets[key]
			if !ok {
				acc = &bucketAcc{ts: minuteTs}
				buckets[key] = acc
			}
			acc.durations = append(acc.durations, sp.DurationMs)
			if sp.Status == "error" {
				acc.errors++
			}

			opKey := sp.Operation
			if opKey == "" {
				opKey = sp.Kind
			}
			oacc, ok := ops[opKey]
			if !ok {
				oacc = &opAcc{kind: sp.Kind}
				ops[opKey] = oacc
			}
			oacc.durations = append(oacc.durations, sp.DurationMs)
			if sp.Status == "error" {
				oacc.errors++
			}
		}
	}

	keys := make([]int64, 0, len(buckets))
	for k := range buckets {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	if len(keys) > 30 {
		keys = keys[len(keys)-30:]
	}
	for _, k := range keys {
		acc := buckets[k]
		req := len(acc.durations)
		errRate := 0.0
		if req > 0 {
			errRate = math.Round(float64(acc.errors)/float64(req)*1000) / 10
		}
		res.Buckets = append(res.Buckets, domain.MetricBucket{
			Timestamp: acc.ts,
			Requests:  req,
			Errors:    acc.errors,
			ErrorRate: errRate,
			P50Ms:     percentile(acc.durations, 0.50),
			P95Ms:     percentile(acc.durations, 0.95),
			P99Ms:     percentile(acc.durations, 0.99),
			RPS:       math.Round(float64(req)/60.0*100) / 100,
		})
	}

	for opName, oacc := range ops {
		req := len(oacc.durations)
		sum := 0.0
		for _, d := range oacc.durations {
			sum += d
		}
		avg := 0.0
		errRate := 0.0
		if req > 0 {
			avg = math.Round(sum/float64(req)*10) / 10
			errRate = math.Round(float64(oacc.errors)/float64(req)*1000) / 10
		}
		res.Operations = append(res.Operations, domain.OperationStats{
			Operation: opName,
			Kind:      oacc.kind,
			Requests:  req,
			Errors:    oacc.errors,
			ErrorRate: errRate,
			AvgMs:     avg,
			P95Ms:     percentile(oacc.durations, 0.95),
		})
	}
	sort.Slice(res.Operations, func(i, j int) bool {
		if res.Operations[i].Errors != res.Operations[j].Errors {
			return res.Operations[i].Errors > res.Operations[j].Errors
		}
		return res.Operations[i].P95Ms > res.Operations[j].P95Ms
	})
	if len(res.Operations) > 25 {
		res.Operations = res.Operations[:25]
	}
	return res
}

func (b *RingBuffer) GetSummary(workspaceID string) domain.TelemetrySummary {
	b.mu.RLock()
	defer b.mu.RUnlock()
	sum := domain.TelemetrySummary{
		ErrorCountByService: make(map[string]int),
	}
	w, ok := b.workspaces[defaultWS(workspaceID)]
	if !ok {
		return sum
	}
	sum.TotalTraces = len(w.traceOrder)
	sum.TotalLogs = len(w.logs)
	sum.TotalErrorGroups = len(w.errors)
	for _, g := range w.errors {
		if g.ServiceID != "" {
			sum.ErrorCountByService[g.ServiceID] += g.Count
		}
	}
	return sum
}

func defaultWS(id string) string {
	if strings.TrimSpace(id) == "" {
		return domain.DefaultWorkspaceID
	}
	return id
}

func summarizeTrace(traceID string, spans []domain.TraceSpan) domain.TraceSummary {
	root := spans[0]
	minStart := spans[0].StartTime
	maxEnd := spans[0].StartTime.Add(time.Duration(spans[0].DurationMs * float64(time.Millisecond)))
	hasErr := false
	svcSet := make(map[string]struct{})
	services := make([]string, 0, 4)

	for _, sp := range spans {
		if sp.ParentSpanID == "" {
			root = sp
		}
		if sp.StartTime.Before(minStart) {
			minStart = sp.StartTime
		}
		end := sp.StartTime.Add(time.Duration(sp.DurationMs * float64(time.Millisecond)))
		if end.After(maxEnd) {
			maxEnd = end
		}
		if sp.Status == "error" {
			hasErr = true
		}
		if sp.ServiceName != "" {
			if _, ok := svcSet[sp.ServiceName]; !ok {
				svcSet[sp.ServiceName] = struct{}{}
				services = append(services, sp.ServiceName)
			}
		}
	}
	durMs := maxEnd.Sub(minStart).Seconds() * 1000
	if durMs < root.DurationMs {
		durMs = root.DurationMs
	}
	return domain.TraceSummary{
		TraceID:       traceID,
		RootServiceID: root.ServiceID,
		RootService:   root.ServiceName,
		RootOperation: root.Operation,
		StartTime:     minStart,
		DurationMs:    math.Round(durMs*10) / 10,
		SpanCount:     len(spans),
		HasError:      hasErr,
		Services:      services,
	}
}

func traceTouchesService(spans []domain.TraceSpan, serviceID string) bool {
	for _, sp := range spans {
		if sp.ServiceID == serviceID || sp.TargetNodeID == serviceID {
			return true
		}
	}
	return false
}

func percentile(values []float64, p float64) float64 {
	if len(values) == 0 {
		return 0
	}
	cp := append([]float64(nil), values...)
	sort.Float64s(cp)
	idx := int(math.Ceil(p*float64(len(cp)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(cp) {
		idx = len(cp) - 1
	}
	return math.Round(cp[idx]*10) / 10
}

func truncate(s string, max int) string {
	if max <= 0 || len(s) <= max {
		return s
	}
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max]) + "..."
}
