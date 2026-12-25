package api

import (
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const maxDecompressedBodyBytes = 32 << 20 // 32 MiB anti-zip-bomb ceiling

func (s *Server) registerTelemetryRoutes() {
	s.mux.HandleFunc("POST /v1/logs", s.withRole(auth.RoleEditor, s.handleIngestOTLPLogs))
	s.mux.HandleFunc("POST /v1/metrics", s.withRole(auth.RoleEditor, s.handleIngestOTLPMetrics))

	s.mux.HandleFunc("GET /api/telemetry/summary", s.withRole(auth.RoleViewer, s.handleTelemetrySummary))
	s.mux.HandleFunc("GET /api/telemetry/traces", s.withRole(auth.RoleViewer, s.handleTelemetryTraces))
	s.mux.HandleFunc("GET /api/telemetry/traces/{traceId}", s.withRole(auth.RoleViewer, s.handleTelemetryTraceDetail))
	s.mux.HandleFunc("GET /api/telemetry/logs", s.withRole(auth.RoleViewer, s.handleTelemetryLogs))
	s.mux.HandleFunc("GET /api/telemetry/errors", s.withRole(auth.RoleViewer, s.handleTelemetryErrors))
	s.mux.HandleFunc("GET /api/telemetry/metrics", s.withRole(auth.RoleViewer, s.handleTelemetryMetrics))
}

func (s *Server) handleIngestOTLPLogs(w http.ResponseWriter, r *http.Request) {
	body, err := readPossiblyGzippedBody(w, r, maxBodyBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}
	records, err := ingest.ParseOTLPLogs(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	wsID := store.WorkspaceFromContext(r.Context())
	s.telemetry.RecordLogs(wsID, records)
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "logsIngested": len(records)})
}

func (s *Server) handleIngestOTLPMetrics(w http.ResponseWriter, r *http.Request) {
	body, err := readPossiblyGzippedBody(w, r, maxBodyBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}
	count, err := ingest.ParseOTLPMetrics(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "metricsIngested": count})
}

func (s *Server) handleTelemetrySummary(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	writeJSON(w, http.StatusOK, s.telemetry.GetSummary(wsID))
}

func (s *Server) handleTelemetryTraces(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	items := s.telemetry.QueryTraces(wsID, q.Get("service"), q.Get("status"), q.Get("q"), limit)
	writeJSON(w, http.StatusOK, map[string]any{"traces": items})
}

func (s *Server) handleTelemetryTraceDetail(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	traceID := strings.TrimSpace(r.PathValue("traceId"))
	detail, ok := s.telemetry.GetTrace(wsID, traceID)
	if !ok {
		writeError(w, http.StatusNotFound, "trace not found in live buffer")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleTelemetryLogs(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	items := s.telemetry.QueryLogs(wsID, q.Get("service"), q.Get("traceId"), q.Get("severity"), q.Get("q"), limit)
	writeJSON(w, http.StatusOK, map[string]any{"logs": items})
}

func (s *Server) handleTelemetryErrors(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	items := s.telemetry.QueryErrors(wsID, q.Get("service"), limit)
	writeJSON(w, http.StatusOK, map[string]any{"errors": items})
}

func (s *Server) handleTelemetryMetrics(w http.ResponseWriter, r *http.Request) {
	wsID := store.WorkspaceFromContext(r.Context())
	serviceID := r.URL.Query().Get("service")
	writeJSON(w, http.StatusOK, s.telemetry.QueryServiceMetrics(wsID, serviceID))
}

func readPossiblyGzippedBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	defer func() { _ = r.Body.Close() }()
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return nil, err
	}
	isGzip := strings.Contains(strings.ToLower(r.Header.Get("Content-Encoding")), "gzip") ||
		(len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b)
	if !isGzip {
		return raw, nil
	}
	gr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("gunzip payload: %w", err)
	}
	decompressed, readErr := io.ReadAll(io.LimitReader(gr, maxDecompressedBodyBytes+1))
	_ = gr.Close()
	if readErr != nil {
		return nil, fmt.Errorf("read gunzipped payload: %w", readErr)
	}
	if len(decompressed) > maxDecompressedBodyBytes {
		return nil, errors.New("decompressed payload exceeds limit")
	}
	return decompressed, nil
}
