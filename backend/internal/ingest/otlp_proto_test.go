package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"errors"
	"net/http"
	"net/http/httptest"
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
