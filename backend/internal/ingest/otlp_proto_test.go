package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

// --- Test protobuf encoder helpers ---

func pbAppendTag(dst []byte, fieldNum uint64, wireType uint64) []byte {
	return binary.AppendUvarint(dst, (fieldNum<<3)|wireType)
}

func pbAppendString(dst []byte, fieldNum uint64, s string) []byte {
	dst = pbAppendTag(dst, fieldNum, 2)
	dst = binary.AppendUvarint(dst, uint64(len(s)))
	return append(dst, s...)
}

func pbAppendBytes(dst []byte, fieldNum uint64, b []byte) []byte {
	dst = pbAppendTag(dst, fieldNum, 2)
	dst = binary.AppendUvarint(dst, uint64(len(b)))
	return append(dst, b...)
}

func pbAppendVarint(dst []byte, fieldNum uint64, v uint64) []byte {
	dst = pbAppendTag(dst, fieldNum, 0)
	return binary.AppendUvarint(dst, v)
}

func pbAppendFixed64(dst []byte, fieldNum uint64, v uint64) []byte {
	dst = pbAppendTag(dst, fieldNum, 1)
	return binary.LittleEndian.AppendUint64(dst, v)
}

func pbKV(key, val string) []byte {
	av := pbAppendString(nil, 1, val)
	kv := pbAppendString(nil, 1, key)
	kv = pbAppendBytes(kv, 2, av)
	return kv
}

func buildSampleOTLPProto() []byte {
	// Resource: service.name="checkout-api", telemetry.sdk.language="go", service.owner="payments"
	var res []byte
	res = pbAppendBytes(res, 1, pbKV("service.name", "checkout-api"))
	res = pbAppendBytes(res, 1, pbKV("telemetry.sdk.language", "go"))
	res = pbAppendBytes(res, 1, pbKV("service.owner", "payments"))

	// Span 1: Kafka publish to "orders-events", duration 15ms
	var sp1 []byte
	sp1 = pbAppendString(sp1, 5, "kafka.publish")
	sp1 = pbAppendVarint(sp1, 6, 4) // PRODUCER
	sp1 = pbAppendFixed64(sp1, 7, 1_000_000_000)
	sp1 = pbAppendFixed64(sp1, 8, 1_015_000_000) // +15ms
	sp1 = pbAppendBytes(sp1, 9, pbKV("messaging.system", "kafka"))
	sp1 = pbAppendBytes(sp1, 9, pbKV("messaging.destination.name", "orders-events"))
	sp1 = pbAppendBytes(sp1, 9, pbKV("messaging.operation", "publish"))

	// Span 2: gRPC client call to "billing.payments.svc.cluster.local", duration 25ms
	var sp2 []byte
	sp2 = pbAppendString(sp2, 5, "billing.Charge")
	sp2 = pbAppendVarint(sp2, 6, 3) // CLIENT
	sp2 = pbAppendFixed64(sp2, 7, 2_000_000_000)
	sp2 = pbAppendFixed64(sp2, 8, 2_025_000_000) // +25ms
	sp2 = pbAppendBytes(sp2, 9, pbKV("peer.service", "billing.payments.svc.cluster.local"))
	sp2 = pbAppendBytes(sp2, 9, pbKV("rpc.system", "grpc"))
	sp2 = pbAppendBytes(sp2, 9, pbKV("rpc.service", "BillingService"))
	sp2 = pbAppendBytes(sp2, 9, pbKV("rpc.method", "Charge"))

	var scopeSpans []byte
	scopeSpans = pbAppendBytes(scopeSpans, 2, sp1)
	scopeSpans = pbAppendBytes(scopeSpans, 2, sp2)

	var resSpans []byte
	resSpans = pbAppendBytes(resSpans, 1, res)
	resSpans = pbAppendBytes(resSpans, 2, scopeSpans)

	return pbAppendBytes(nil, 1, resSpans)
}

func TestParseOTLPTracesProtobufAndGzip(t *testing.T) {
	rawProto := buildSampleOTLPProto()

	batch, isProto, err := ParseOTLPTracesAuto("application/x-protobuf", "", rawProto)
	if err != nil {
		t.Fatalf("ParseOTLPTracesAuto protobuf failed: %v", err)
	}
	if !isProto {
		t.Fatalf("expected isProto=true")
	}
	if len(batch.Services) != 2 {
		t.Fatalf("expected 2 services (checkout-api, billing), got %d", len(batch.Services))
	}
	if len(batch.Containers) != 1 || batch.Containers[0].Kind != domain.ContainerKafka {
		t.Fatalf("expected Kafka container, got %+v", batch.Containers)
	}
	if len(batch.Resources) != 1 || batch.Resources[0].Name != "orders-events" {
		t.Fatalf("expected orders-events resource, got %+v", batch.Resources)
	}
	if len(batch.Edges) != 2 {
		t.Fatalf("expected 2 edges, got %d", len(batch.Edges))
	}

	// Verify gzip-compressed protobuf
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(rawProto)
	_ = gw.Close()

	gzBatch, gzIsProto, err := ParseOTLPTracesAuto("application/x-protobuf", "gzip", gzBuf.Bytes())
	if err != nil {
		t.Fatalf("ParseOTLPTracesAuto gzip+protobuf failed: %v", err)
	}
	if !gzIsProto || len(gzBatch.Edges) != 2 {
		t.Fatalf("unexpected gzip batch: proto=%v edges=%d", gzIsProto, len(gzBatch.Edges))
	}
}

func TestOTLPGRPCHandler(t *testing.T) {
	rawProto := buildSampleOTLPProto()

	// Wrap into 5-byte gRPC frame (uncompressed)
	frame := make([]byte, 5+len(rawProto))
	frame[0] = 0
	binary.BigEndian.PutUint32(frame[1:5], uint32(len(rawProto)))
	copy(frame[5:], rawProto)

	var gotWS string
	var gotBatch domain.IngestBatch
	h := NewOTLPGRPCHandler(
		func(r *http.Request) (string, int, error) {
			if r.Header.Get("X-Atlas-Token") != "secret" {
				return "", 16, errors.New("invalid token")
			}
			return "prod", 0, nil
		},
		func(_ context.Context, wsID string, b domain.IngestBatch) error {
			gotWS = wsID
			gotBatch = b
			return nil
		},
	)

	// 1. Unauthorized call -> Grpc-Status: 16
	reqUnauth := httptest.NewRequest(http.MethodPost, otlpGRPCTraceExportPath, bytes.NewReader(frame))
	recUnauth := httptest.NewRecorder()
	h.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Header().Get("Grpc-Status") != "16" {
		t.Fatalf("expected Grpc-Status 16, got %q", recUnauth.Header().Get("Grpc-Status"))
	}

	// 2. Authorized call -> Grpc-Status: 0 and parsed batch
	reqOK := httptest.NewRequest(http.MethodPost, otlpGRPCTraceExportPath, bytes.NewReader(frame))
	reqOK.Header.Set("X-Atlas-Token", "secret")
	recOK := httptest.NewRecorder()
	h.ServeHTTP(recOK, reqOK)
	if recOK.Header().Get("Grpc-Status") != "0" {
		t.Fatalf("expected Grpc-Status 0, got %q (msg=%q)", recOK.Header().Get("Grpc-Status"), recOK.Header().Get("Grpc-Message"))
	}
	if gotWS != "prod" {
		t.Fatalf("expected workspace prod, got %q", gotWS)
	}
	if len(gotBatch.Edges) != 2 {
		t.Fatalf("expected 2 edges from gRPC, got %d", len(gotBatch.Edges))
	}

	// 3. Gzip-compressed gRPC frame
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(rawProto)
	_ = gw.Close()
	gzFrame := make([]byte, 5+gzBuf.Len())
	gzFrame[0] = 1
	binary.BigEndian.PutUint32(gzFrame[1:5], uint32(gzBuf.Len()))
	copy(gzFrame[5:], gzBuf.Bytes())

	reqGZ := httptest.NewRequest(http.MethodPost, otlpGRPCTraceExportPath, bytes.NewReader(gzFrame))
	reqGZ.Header.Set("X-Atlas-Token", "secret")
	reqGZ.Header.Set("Grpc-Encoding", "gzip")
	recGZ := httptest.NewRecorder()
	h.ServeHTTP(recGZ, reqGZ)
	if recGZ.Header().Get("Grpc-Status") != "0" {
		t.Fatalf("expected Grpc-Status 0 for gzip frame, got %q", recGZ.Header().Get("Grpc-Status"))
	}
}

func TestBatchAggregatorDedupAndGracefulFlush(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	agg := NewBatchAggregator(repo, AggregatorOptions{
		FlushInterval: 10 * time.Second, // long interval so we test explicit Close() flush
		MaxPending:    100,
	})

	b1 := domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:a", Name: "Service A", Source: domain.SourceOTLP}},
		Edges: []domain.Edge{{
			ID:           "edge:a:b",
			From:         "svc:a",
			To:           "svc:b",
			Kind:         domain.EdgeHTTP,
			Direction:    domain.DirectionOut,
			Operations:   []string{"GET /orders"},
			AvgLatencyMs: 10,
			Count:        2,
			Source:       domain.SourceOTLP,
		}},
	}
	b2 := domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:b", Name: "Service B", Source: domain.SourceOTLP}},
		Edges: []domain.Edge{{
			ID:           "edge:a:b",
			From:         "svc:a",
			To:           "svc:b",
			Kind:         domain.EdgeHTTP,
			Direction:    domain.DirectionOut,
			Operations:   []string{"POST /orders"},
			AvgLatencyMs: 40,
			Count:        1,
			Source:       domain.SourceOTLP,
		}},
	}

	agg.Add(domain.DefaultWorkspaceID, b1)
	agg.Add(domain.DefaultWorkspaceID, b2)

	if err := agg.Close(context.Background()); err != nil {
		t.Fatalf("aggregator Close failed: %v", err)
	}

	topo, err := repo.GetTopology(context.Background())
	if err != nil {
		t.Fatalf("GetTopology failed: %v", err)
	}
	if len(topo.Services) != 2 {
		t.Fatalf("expected 2 services after flush, got %d", len(topo.Services))
	}
	if len(topo.Edges) != 1 {
		t.Fatalf("expected 1 merged edge, got %d", len(topo.Edges))
	}
	if topo.Edges[0].Count != 3 {
		t.Fatalf("expected merged edge count 3, got %d", topo.Edges[0].Count)
	}
	// Weighted avg: (10*2 + 40*1) / 3 = 20
	if topo.Edges[0].AvgLatencyMs != 20 {
		t.Fatalf("expected weighted avg latency 20, got %v", topo.Edges[0].AvgLatencyMs)
	}
}

func TestParseOTLPTracesProtobufExtractsSpansAndScrubsPII(t *testing.T) {
	traceID, _ := hex.DecodeString("0102030405060708090a0b0c0d0e0f10")
	spanID, _ := hex.DecodeString("1112131415161718")
	parentID, _ := hex.DecodeString("2122232425262728")

	var res []byte
	res = pbAppendBytes(res, 1, pbKV("service.name", "payments-api"))

	var status []byte
	status = pbAppendString(status, 2, "declined for alice@example.com")
	status = pbAppendVarint(status, 3, 2) // ERROR

	var sp []byte
	sp = pbAppendBytes(sp, 1, traceID)
	sp = pbAppendBytes(sp, 2, spanID)
	sp = pbAppendBytes(sp, 4, parentID)
	sp = pbAppendString(sp, 5, "POST /charge")
	sp = pbAppendVarint(sp, 6, 2) // SERVER
	sp = pbAppendFixed64(sp, 7, 1_700_000_000_000_000_000)
	sp = pbAppendFixed64(sp, 8, 1_700_000_000_042_000_000) // +42ms
	sp = pbAppendBytes(sp, 9, pbKV("user.email", "bob@corp.io"))
	sp = pbAppendBytes(sp, 15, status)

	var scopeSpans []byte
	scopeSpans = pbAppendBytes(scopeSpans, 2, sp)
	var resSpans []byte
	resSpans = pbAppendBytes(resSpans, 1, res)
	resSpans = pbAppendBytes(resSpans, 2, scopeSpans)
	raw := pbAppendBytes(nil, 1, resSpans)

	_, spans, err := ParseOTLPTracesProtobufWithSpans(raw)
	if err != nil {
		t.Fatalf("ParseOTLPTracesProtobufWithSpans failed: %v", err)
	}
	if len(spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(spans))
	}
	got := spans[0]
	if got.TraceID != "0102030405060708090a0b0c0d0e0f10" {
		t.Fatalf("unexpected traceID: %q", got.TraceID)
	}
	if got.SpanID != "1112131415161718" {
		t.Fatalf("unexpected spanID: %q", got.SpanID)
	}
	if got.ParentSpanID != "2122232425262728" {
		t.Fatalf("unexpected parentSpanID: %q", got.ParentSpanID)
	}
	if got.Status != "error" {
		t.Fatalf("expected error status, got %q", got.Status)
	}
	if got.DurationMs != 42 {
		t.Fatalf("expected duration 42ms, got %v", got.DurationMs)
	}
	if strings.Contains(got.ErrorMessage, "alice@example.com") {
		t.Fatalf("expected PII email scrubbed from ErrorMessage, got %q", got.ErrorMessage)
	}
	if strings.Contains(got.Attributes["user.email"], "bob@corp.io") {
		t.Fatalf("expected PII email scrubbed from attributes, got %q", got.Attributes["user.email"])
	}
}

func TestOTLPGRPCHandlerRateLimitReturnsResourceExhausted(t *testing.T) {
	allowAuth := func(_ *http.Request) (string, int, error) {
		return domain.DefaultWorkspaceID, 0, nil
	}
	h := NewOTLPGRPCHandler(allowAuth, nil)
	h.SetRateLimiter(func(_ *http.Request) bool { return false })

	req := httptest.NewRequest(http.MethodPost, otlpGRPCTraceExportPath, bytes.NewReader([]byte{0, 0, 0, 0, 0}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Header().Get("Grpc-Status") != "8" {
		t.Fatalf("expected Grpc-Status 8 (RESOURCE_EXHAUSTED), got %q", rec.Header().Get("Grpc-Status"))
	}
	if !strings.Contains(rec.Header().Get("Grpc-Message"), "rate limit") {
		t.Fatalf("expected rate limit message, got %q", rec.Header().Get("Grpc-Message"))
	}
}

func TestOTLPGRPCHandlerNilAuthFailsClosed(t *testing.T) {
	h := NewOTLPGRPCHandler(nil, nil)

	req := httptest.NewRequest(http.MethodPost, otlpGRPCTraceExportPath, bytes.NewReader([]byte{0, 0, 0, 0, 0}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Header().Get("Grpc-Status") != "16" {
		t.Fatalf("expected Grpc-Status 16 (UNAUTHENTICATED), got %q", rec.Header().Get("Grpc-Status"))
	}
	if !strings.Contains(rec.Header().Get("Grpc-Message"), "authentication handler not configured") {
		t.Fatalf("unexpected message: %q", rec.Header().Get("Grpc-Message"))
	}
}

func TestBatchAggregatorBoundedConcurrencyEntityAndOpsCaps(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	var flushCount atomic.Int64
	agg := NewBatchAggregator(repo, AggregatorOptions{
		FlushInterval:       10 * time.Second,
		MaxPending:          2,
		FlushWorkers:        2,
		MaxBufferedEntities: 5,
		OnFlush: func(_ string, _ domain.IngestBatch, _ time.Duration) {
			flushCount.Add(1)
		},
	})

	// Add 10 distinct services in a single batch; only 5 should be accepted in the buffer window
	svcs := make([]domain.Service, 10)
	for i := range svcs {
		svcs[i] = domain.Service{ID: fmt.Sprintf("svc:s-%d", i), Name: fmt.Sprintf("S%d", i), Source: domain.SourceOTLP}
	}
	ops := make([]string, 50)
	for i := range ops {
		ops[i] = fmt.Sprintf("GET /op/%d", i)
	}
	agg.Add(domain.DefaultWorkspaceID, domain.IngestBatch{
		Services: svcs,
		Edges: []domain.Edge{{
			ID:         "edge:ops",
			From:       "svc:s-0",
			To:         "svc:s-1",
			Kind:       domain.EdgeHTTP,
			Direction:  domain.DirectionOut,
			Operations: ops,
			Count:      1,
			Source:     domain.SourceOTLP,
		}},
	})
	if err := agg.Close(context.Background()); err != nil {
		t.Fatalf("close aggregator: %v", err)
	}

	topo, err := repo.GetTopology(context.Background())
	if err != nil {
		t.Fatalf("get topology: %v", err)
	}
	if len(topo.Services) > 5 {
		t.Fatalf("expected MaxBufferedEntities=5 to cap services, got %d", len(topo.Services))
	}
	if len(topo.Edges) == 1 && len(topo.Edges[0].Operations) > maxOperationsPerEdge {
		t.Fatalf("expected Operations capped at %d, got %d", maxOperationsPerEdge, len(topo.Edges[0].Operations))
	}

	// Verify addEdge also caps Operations directly
	edges := make(map[string]domain.Edge)
	for i := 0; i < 60; i++ {
		addEdge(edges, "svc:a", "svc:b", domain.EdgeHTTP, "HTTP", domain.DirectionOut, fmt.Sprintf("OP-%d", i), domain.SourceOTLP, 1, false)
	}
	if len(edges[SlugifyID("edge", "svc:a", "svc:b")].Operations) != maxOperationsPerEdge {
		t.Fatalf("expected addEdge operations capped at %d, got %d", maxOperationsPerEdge, len(edges[SlugifyID("edge", "svc:a", "svc:b")].Operations))
	}
}

func TestOTLPCardinalityAndWorkspaceCeilings(t *testing.T) {
	// 1. attrsToMap caps attributes at maxProtoAttrsPerItem (64)
	attrs := make([]otlpKeyValue, 120)
	for i := range attrs {
		attrs[i] = otlpKeyValue{
			Key:   fmt.Sprintf("k-%d", i),
			Value: otlpAnyValue{StringValue: "v"},
		}
	}
	mapped := attrsToMap(attrs)
	if len(mapped) != maxProtoAttrsPerItem {
		t.Fatalf("expected attrsToMap capped at %d, got %d", maxProtoAttrsPerItem, len(mapped))
	}

	// 2. Empty ResourceSpans flood (>512 blocks) is capped at decode time
	var protoFlood []byte
	for i := 0; i < 700; i++ {
		protoFlood = pbAppendBytes(protoFlood, 1, nil)
	}
	req, err := decodeOTLPExportRequestProto(protoFlood)
	if err != nil {
		t.Fatalf("decode empty resource spans flood: %v", err)
	}
	if len(req.ResourceSpans) > maxResourceBlocksPerRequest {
		t.Fatalf("expected ResourceSpans capped at %d, got %d", maxResourceBlocksPerRequest, len(req.ResourceSpans))
	}

	// 3. BatchAggregator caps new workspace buffers at MaxWorkspaces
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	agg := NewBatchAggregator(repo, AggregatorOptions{
		FlushInterval: 10 * time.Second,
		MaxPending:    1000,
		MaxWorkspaces: 3,
	})
	for i := 0; i < 10; i++ {
		agg.Add(fmt.Sprintf("ws-%d", i), domain.IngestBatch{
			Services: []domain.Service{{ID: fmt.Sprintf("svc:s-%d", i), Name: "S", Source: domain.SourceOTLP}},
		})
	}
	agg.mu.Lock()
	bufCount := len(agg.buffers)
	agg.mu.Unlock()
	if bufCount > 3 {
		t.Fatalf("expected BatchAggregator buffers capped at MaxWorkspaces=3, got %d", bufCount)
	}
	_ = agg.Close(context.Background())
}
