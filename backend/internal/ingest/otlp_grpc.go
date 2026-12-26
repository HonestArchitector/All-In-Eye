package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

const (
	otlpGRPCTraceExportPath = "/opentelemetry.proto.collector.trace.v1.TraceService/Export"
	maxGRPCFrameBytes       = 10 << 20 // 10 MiB
)

// OTLPGRPCAuthFunc validates an incoming OTLP/gRPC request and returns the target workspace ID.
// Returning a non-nil error rejects the RPC with gRPC status UNAUTHENTICATED (16) or PERMISSION_DENIED (7).
type OTLPGRPCAuthFunc func(r *http.Request) (workspaceID string, grpcStatus int, err error)

// OTLPGRPCHandler implements the OTLP/gRPC TraceService/Export endpoint over HTTP/2 (h2c)
// using Go 1.24 stdlib without external gRPC runtime dependencies.
type OTLPGRPCHandler struct {
	authFn  OTLPGRPCAuthFunc
	allowFn func(r *http.Request) bool
	onBatch func(ctx context.Context, workspaceID string, batch domain.IngestBatch) error
	onSpans func(ctx context.Context, workspaceID string, spans []domain.TraceSpan)
}

// NewOTLPGRPCHandler constructs an HTTP/2 gRPC handler for OTLP trace ingestion.
func NewOTLPGRPCHandler(
	authFn OTLPGRPCAuthFunc,
	onBatch func(ctx context.Context, workspaceID string, batch domain.IngestBatch) error,
) *OTLPGRPCHandler {
	return &OTLPGRPCHandler{
		authFn:  authFn,
		onBatch: onBatch,
	}
}

// SetSpansHandler registers an optional callback to record normalized TraceSpan records
// extracted from incoming OTLP/gRPC TraceService/Export requests.
func (h *OTLPGRPCHandler) SetSpansHandler(fn func(ctx context.Context, workspaceID string, spans []domain.TraceSpan)) {
	if h != nil {
		h.onSpans = fn
	}
}

// SetRateLimiter registers an optional request rate limiter checked before reading the gRPC body.
func (h *OTLPGRPCHandler) SetRateLimiter(fn func(r *http.Request) bool) {
	if h != nil {
		h.allowFn = fn
	}
}

// NewOTLPGRPCServer creates an *http.Server with unencrypted HTTP/2 (h2c) enabled for standard OTLP/gRPC (:4317).
func NewOTLPGRPCServer(addr string, handler http.Handler) *http.Server {
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		Protocols:         &protocols,
		ReadHeaderTimeout: 10 * time.Second,
	}
}

// NewOTLPGRPCServerWithTLS creates an *http.Server serving OTLP/gRPC over TLS 1.2+ with HTTP/2 enabled.
func NewOTLPGRPCServerWithTLS(addr string, handler http.Handler, certFile, keyFile string) (*http.Server, error) {
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, fmt.Errorf("load OTLP gRPC TLS keypair: %w", err)
	}
	return &http.Server{
		Addr:    addr,
		Handler: handler,
		TLSConfig: &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
			NextProtos:   []string{"h2", "http/1.1"},
		},
		ReadHeaderTimeout: 10 * time.Second,
	}, nil
}

func (h *OTLPGRPCHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != otlpGRPCTraceExportPath {
		writeGRPCResponse(w, 12, "method not implemented") // UNIMPLEMENTED
		return
	}

	if h.authFn == nil {
		writeGRPCResponse(w, 16, "authentication handler not configured") // UNAUTHENTICATED
		return
	}
	wsID, grpcCode, err := h.authFn(r)
	if err != nil {
		if grpcCode == 0 {
			grpcCode = 16 // UNAUTHENTICATED
		}
		writeGRPCResponse(w, grpcCode, err.Error())
		return
	}

	if h.allowFn != nil && !h.allowFn(r) {
		writeGRPCResponse(w, 8, "rate limit exceeded") // RESOURCE_EXHAUSTED
		return
	}

	defer func() { _ = r.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(r.Body, maxGRPCFrameBytes+5))
	if err != nil {
		writeGRPCResponse(w, 3, "failed to read grpc body") // INVALID_ARGUMENT
		return
	}

	msgBytes, err := unwrapGRPCFrame(body, r.Header.Get("Grpc-Encoding"))
	if err != nil {
		writeGRPCResponse(w, 3, err.Error()) // INVALID_ARGUMENT
		return
	}

	batch, spans, err := ParseOTLPTracesProtobufWithSpans(msgBytes)
	if err != nil {
		writeGRPCResponse(w, 3, err.Error()) // INVALID_ARGUMENT
		return
	}

	if h.onSpans != nil && len(spans) > 0 {
		h.onSpans(r.Context(), wsID, spans)
	}

	if h.onBatch != nil {
		if err := h.onBatch(r.Context(), wsID, batch); err != nil {
			writeGRPCResponse(w, 13, err.Error()) // INTERNAL
			return
		}
	}

	// Empty ExportTraceServiceResponse frame: [compressed=0][length=0]
	w.Header().Set("Content-Type", "application/grpc")
	w.Header().Set("Trailer", "Grpc-Status, Grpc-Message")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte{0, 0, 0, 0, 0})
	w.Header().Set("Grpc-Status", "0")
	w.Header().Set("Grpc-Message", "")
}

func writeGRPCResponse(w http.ResponseWriter, statusCode int, msg string) {
	w.Header().Set("Content-Type", "application/grpc")
	w.Header().Set("Trailer", "Grpc-Status, Grpc-Message")
	w.WriteHeader(http.StatusOK)
	w.Header().Set("Grpc-Status", fmt.Sprintf("%d", statusCode))
	w.Header().Set("Grpc-Message", strings.ReplaceAll(msg, "\n", " "))
}

func unwrapGRPCFrame(frame []byte, encoding string) ([]byte, error) {
	if len(frame) < 5 {
		return nil, errors.New("grpc frame shorter than 5-byte header")
	}
	compressed := frame[0]
	length := binary.BigEndian.Uint32(frame[1:5])
	if int(length) > maxGRPCFrameBytes {
		return nil, errors.New("grpc message exceeds maximum size")
	}
	if len(frame) < 5+int(length) {
		return nil, errors.New("grpc frame truncated")
	}
	payload := frame[5 : 5+int(length)]
	if compressed == 1 {
		if !strings.EqualFold(strings.TrimSpace(encoding), "gzip") && encoding != "" {
			return nil, fmt.Errorf("unsupported grpc-encoding: %s", encoding)
		}
		gr, err := gzip.NewReader(bytes.NewReader(payload))
		if err != nil {
			return nil, fmt.Errorf("gunzip grpc frame: %w", err)
		}
		decompressed, err := io.ReadAll(io.LimitReader(gr, maxDecompressedOTLPBytes+1))
		_ = gr.Close()
		if err != nil {
			return nil, fmt.Errorf("read gunzipped grpc frame: %w", err)
		}
		if len(decompressed) > maxDecompressedOTLPBytes {
			return nil, errors.New("decompressed grpc frame exceeds limit")
		}
		return decompressed, nil
	}
	return payload, nil
}
