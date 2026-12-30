package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/telemetry"
)

const maxBodyBytes = 10 << 20 // 10 MiB

type Server struct {
	repo       store.Repository
	scraper    *ingest.ScrapeManager
	aggregator *ingest.BatchAggregator
	telemetry  *telemetry.RingBuffer
	notifier   *notify.Dispatcher
	enterpriseState
	auth              *auth.Authenticator
	localAuthEnabled  bool
	dummyPasswordHash string
	authIPLimiter     *rateLimiter
	emailFailures     *emailFailTracker
	presence          *BoardPresenceHub
	sec               SecurityOptions
	connect           ConnectOptions
	connectMu         sync.Mutex
	digestOpts        DigestOptions
	digestRunning     atomic.Bool
	digestCooldownMu  sync.Mutex
	digestLastManual  map[string]time.Time
	digestInFlight    map[string]bool
	apiLimiter        *rateLimiter
	otlpLimit         *rateLimiter
	metrics           *Metrics
	logger            *slog.Logger
	playground        bool
	mux               *http.ServeMux
}

func NewServer(repo store.Repository) *Server {
	a := auth.NewAuthenticator(auth.Config{Enabled: false})
	s := &Server{
		repo:              repo,
		telemetry:         telemetry.NewRingBuffer(telemetry.Options{}),
		enterpriseState:   newEnterpriseState(),
		auth:              a,
		dummyPasswordHash: startupDummyHash(),
		authIPLimiter:     newBoundedRateLimiter(10.0/60.0, 10, authRateLimitMax),
		emailFailures:     newEmailFailTracker(emailFailMaxAttempts, emailFailWindow, authRateLimitMax),
		presence:          newBoardPresenceHub(),
		connect:           defaultConnectOptions(),
		digestLastManual:  make(map[string]time.Time),
		digestInFlight:    make(map[string]bool),
		metrics:           newMetrics(),
		logger:            slog.Default(),
		mux:               http.NewServeMux(),
	}
	a.SetTokenVerifier(s.verifyDBToken)
	a.SetSessionVerifier(s.verifySessionToken)
	s.registerRoutes()
	return s
}

// SetPlaygroundMode enables or disables strict read-only public playground mode.
func (s *Server) SetPlaygroundMode(enabled bool) {
	s.playground = enabled
}

// SeedDemoTelemetry populates the live telemetry ring buffer with realistic demo traces, logs, and errors.
func (s *Server) SeedDemoTelemetry(workspaceID string) {
	spans, logs := ingest.DemoTelemetrySeed(time.Now().UTC())
	s.telemetry.RecordDemoData(workspaceID, spans, logs)
}

// RecordDemoTelemetry appends curated synthetic telemetry (e.g. demo or playground showcases)
// while keeping readable PII-scrubbed text regardless of StoreRawLogs.
func (s *Server) RecordDemoTelemetry(workspaceID string, spans []domain.TraceSpan, logs []domain.LogRecord) {
	s.telemetry.RecordDemoData(workspaceID, spans, logs)
}

// SetTelemetryOptions replaces the live telemetry RingBuffer with the provided configuration.
func (s *Server) SetTelemetryOptions(opts telemetry.Options) {
	s.telemetry = telemetry.NewRingBuffer(opts)
}

// MetricsHandler returns an unauthenticated Prometheus /metrics handler for use on an internal metrics listener.
func (s *Server) MetricsHandler() http.Handler {
	return http.HandlerFunc(s.handleMetrics)
}

// AllowOTLPRequest applies the OTLP rate limiter to non-HTTP ingest transports (such as OTLP/gRPC).
func (s *Server) AllowOTLPRequest(r *http.Request) bool {
	if s.otlpLimit != nil && !s.otlpLimit.Allow(s.clientIP(r)) {
		s.metrics.rateLimitedTotal.Add(1)
		return false
	}
	return true
}

// RecordTelemetrySpans appends normalized trace spans into the workspace's live telemetry ring buffer.
func (s *Server) RecordTelemetrySpans(workspaceID string, spans []domain.TraceSpan) {
	s.telemetry.RecordSpans(workspaceID, spans)
}

// RecordTelemetryLogs appends normalized log records into the workspace's live telemetry ring buffer.
func (s *Server) RecordTelemetryLogs(workspaceID string, logs []domain.LogRecord) {
	s.telemetry.RecordLogs(workspaceID, logs)
}

func (s *Server) SetScrapeManager(m *ingest.ScrapeManager) {
	s.scraper = m
}

// SetBatchAggregator attaches an in-memory OTLP BatchAggregator to decouple HTTP ingest from SQL writes.
func (s *Server) SetBatchAggregator(agg *ingest.BatchAggregator) {
	s.aggregator = agg
}

// SetSecurityOptions updates CORS allowlist, rate limiting, and structured logger settings.
func (s *Server) SetSecurityOptions(opts SecurityOptions) {
	s.sec = opts
	if opts.Logger != nil {
		s.logger = opts.Logger
	}
	s.apiLimiter = newRateLimiter(opts.RateLimitRPS, opts.RateLimitBurst)
	if opts.OTLPRateLimitRPS > 0 {
		s.otlpLimit = newRateLimiter(opts.OTLPRateLimitRPS, opts.OTLPRateLimitBurst)
	} else {
		s.otlpLimit = s.apiLimiter
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	reqID := strings.TrimSpace(r.Header.Get("X-Request-ID"))
	if reqID == "" {
		reqID = generateRequestID()
	}
	w.Header().Set("X-Request-ID", reqID)
	s.applySecurityHeaders(w, r)
	s.applyCORS(w, r)

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if s.playground && s.rejectPlaygroundRequest(w, r) {
		return
	}

	// Rate limiting (skip liveness/readiness probes so orchestrators never get 429).
	isOTLPPath := r.URL.Path == "/v1/traces" || r.URL.Path == "/v1/logs" || r.URL.Path == "/v1/metrics"
	if r.URL.Path != "/healthz" && r.URL.Path != "/readyz" && r.URL.Path != "/api/health" {
		limiter := s.apiLimiter
		if isOTLPPath {
			limiter = s.otlpLimit
		}
		if limiter != nil && !limiter.Allow(s.clientIP(r)) {
			s.metrics.rateLimitedTotal.Add(1)
			w.Header().Set("Retry-After", "1")
			writeError(w, http.StatusTooManyRequests, "rate limit exceeded")
			return
		}
	}

	cw := &statusCaptureWriter{ResponseWriter: w, status: http.StatusOK}
	ctx := context.WithValue(r.Context(), requestIDContextKey{}, reqID)
	s.mux.ServeHTTP(cw, r.WithContext(ctx))

	s.metrics.httpRequestsTotal.Add(1)
	if cw.status >= 500 {
		s.metrics.httpErrorsTotal.Add(1)
	}
	if s.logger != nil && (strings.HasPrefix(r.URL.Path, "/api/") || isOTLPPath) {
		s.logger.Debug("http request",
			"request_id", reqID,
			"method", r.Method,
			"path", r.URL.Path,
			"status", cw.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	}
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /readyz", s.handleReadyz)
	s.mux.HandleFunc("GET /metrics", s.withRole(auth.RoleViewer, s.handleMetrics))
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/auth/me", s.handleAuthMe)
	s.registerLocalAuthRoutes()
	s.mux.HandleFunc("GET /api/share/{token}", s.handleGetSharedDraft)

	s.mux.HandleFunc("GET /api/tokens", s.withRole(auth.RoleAdmin, s.handleListAPITokens))
	s.mux.HandleFunc("POST /api/tokens", s.withRole(auth.RoleAdmin, s.handleCreateAPIToken))
	s.mux.HandleFunc("DELETE /api/tokens/{id}", s.withRole(auth.RoleAdmin, s.handleRevokeAPIToken))
	s.mux.HandleFunc("GET /api/audit", s.withRole(auth.RoleAdmin, s.handleListAuditEvents))

	s.mux.HandleFunc("GET /api/workspaces", s.handleListWorkspaces)
	s.mux.HandleFunc("POST /api/workspaces", s.withRole(auth.RoleAdmin, s.handleCreateWorkspace))
	s.mux.HandleFunc("DELETE /api/workspaces/{id}", s.withRole(auth.RoleAdmin, s.handleDeleteWorkspace))

	s.mux.HandleFunc("GET /api/topology", s.withRole(auth.RoleViewer, s.handleGetTopology))
	s.mux.HandleFunc("DELETE /api/topology", s.withRole(auth.RoleAdmin, s.handleResetTopology))

	s.mux.HandleFunc("POST /api/demo/seed", s.withRole(auth.RoleAdmin, s.handleDemoSeed))
	s.mux.HandleFunc("POST /api/ingest/compose", s.withRole(auth.RoleEditor, s.handleIngestCompose))
	s.mux.HandleFunc("POST /api/ingest/k8s", s.withRole(auth.RoleEditor, s.handleIngestKubernetes))
	s.mux.HandleFunc("POST /api/ingest/codeowners", s.withRole(auth.RoleEditor, s.handleIngestCodeowners))
	s.mux.HandleFunc("POST /api/ingest/catalog", s.withRole(auth.RoleEditor, s.handleIngestCatalog))
	s.mux.HandleFunc("POST /v1/traces", s.withRole(auth.RoleEditor, s.handleIngestOTLP))

	s.mux.HandleFunc("PATCH /api/services/{id}/owner", s.withRole(auth.RoleEditor, s.handleUpdateServiceOwner))
	s.mux.HandleFunc("POST /api/services/{id}/snapshot", s.withRole(auth.RoleEditor, s.handleSaveSnapshot))
	s.mux.HandleFunc("GET /api/services/{id}/snapshot", s.withRole(auth.RoleViewer, s.handleGetSnapshot))

	s.mux.HandleFunc("GET /api/layout", s.withRole(auth.RoleViewer, s.handleGetLayout))
	s.mux.HandleFunc("PUT /api/layout", s.withRole(auth.RoleEditor, s.handleSaveLayout))

	s.mux.HandleFunc("GET /api/heuristics", s.withRole(auth.RoleViewer, s.handleGetHeuristics))
	s.mux.HandleFunc("GET /api/bindings", s.withRole(auth.RoleViewer, s.handleGetBindings))
	s.mux.HandleFunc("GET /api/scrape/status", s.withRole(auth.RoleViewer, s.handleScrapeStatus))
	s.mux.HandleFunc("POST /api/scrape/run", s.withRole(auth.RoleAdmin, s.handleScrapeRun))
	s.registerConnectRoutes()

	s.mux.HandleFunc("GET /api/drafts", s.withRole(auth.RoleViewer, s.handleListDrafts))
	s.mux.HandleFunc("PUT /api/drafts/{id}", s.withRole(auth.RoleEditor, s.handleSaveDraft))
	s.mux.HandleFunc("DELETE /api/drafts/{id}", s.withRole(auth.RoleEditor, s.handleDeleteDraft))
	s.mux.HandleFunc("POST /api/drafts/{id}/share", s.withRole(auth.RoleEditor, s.handleShareDraft))
	s.mux.HandleFunc("DELETE /api/drafts/{id}/share", s.withRole(auth.RoleEditor, s.handleRevokeDraftShare))
	s.mux.HandleFunc("POST /api/drafts/{id}/status", s.withRole(auth.RoleEditor, s.handleUpdateDraftStatus))
	s.mux.HandleFunc("POST /api/drafts/{id}/comments", s.withRole(auth.RoleViewer, s.handleAddDraftComment))
	s.mux.HandleFunc("PATCH /api/drafts/{id}/comments/{commentId}", s.withRole(auth.RoleEditor, s.handleResolveDraftComment))
	s.mux.HandleFunc("GET /api/drafts/{id}/versions", s.withRole(auth.RoleViewer, s.handleListDraftVersions))
	s.mux.HandleFunc("POST /api/drafts/{id}/versions/{versionId}/restore", s.withRole(auth.RoleEditor, s.handleRestoreDraftVersion))
	s.registerPresenceRoutes()

	s.mux.HandleFunc("GET /api/flows", s.withRole(auth.RoleViewer, s.handleListUserFlows))
	s.mux.HandleFunc("PUT /api/flows/{id}", s.withRole(auth.RoleEditor, s.handleSaveUserFlow))
	s.mux.HandleFunc("DELETE /api/flows/{id}", s.withRole(auth.RoleEditor, s.handleDeleteUserFlow))

	s.mux.HandleFunc("GET /api/embed/svg", s.handleEmbedSVG)
	s.mux.HandleFunc("POST /api/notifications/test", s.withRole(auth.RoleAdmin, s.handleTestNotifications))

	s.registerEnterpriseRoutes()

	s.mux.HandleFunc("GET /api/snapshots", s.withRole(auth.RoleViewer, s.handleListTopologySnapshots))
	s.mux.HandleFunc("POST /api/snapshots", s.withRole(auth.RoleEditor, s.handleCreateTopologySnapshot))
	s.mux.HandleFunc("DELETE /api/snapshots/{id}", s.withRole(auth.RoleEditor, s.handleDeleteTopologySnapshot))
	s.mux.HandleFunc("GET /api/diff", s.withRole(auth.RoleViewer, s.handleTopologyDiff))

	s.mux.HandleFunc("GET /api/drift/feed", s.withRole(auth.RoleViewer, s.handleGetDriftFeed))
	s.mux.HandleFunc("GET /api/drift/digest/preview", s.withRole(auth.RoleViewer, s.handleGetDigestPreview))
	s.mux.HandleFunc("POST /api/drift/digest/send", s.withRole(auth.RoleAdmin, s.handleSendDriftDigest))

	s.registerTelemetryRoutes()

	s.mux.HandleFunc("/", s.handleStaticWeb)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":        "ok",
		"schemaVersion": domain.SchemaVersion,
		"playground":    s.playground,
	})
}

func (s *Server) rejectPlaygroundRequest(w http.ResponseWriter, r *http.Request) bool {
	rawPath := r.URL.Path
	cleanPath := path.Clean("/" + rawPath)

	isBlockedReadPath := func(p string) bool {
		if strings.HasPrefix(p, "/api/drafts/") &&
			(strings.HasSuffix(p, "/presence") || strings.Contains(p, "/presence/") ||
				strings.HasSuffix(p, "/lock") || strings.Contains(p, "/lock/")) {
			return true
		}
		return p == "/metrics" || strings.HasPrefix(p, "/metrics/") ||
			p == "/scim" || strings.HasPrefix(p, "/scim/") ||
			p == "/api/tokens" || strings.HasPrefix(p, "/api/tokens/") ||
			p == "/api/audit" || strings.HasPrefix(p, "/api/audit/") ||
			p == "/api/connect" || strings.HasPrefix(p, "/api/connect/") ||
			p == "/api/scrape" || strings.HasPrefix(p, "/api/scrape/") ||
			p == "/api/users" || strings.HasPrefix(p, "/api/users/") ||
			p == "/api/sessions" || strings.HasPrefix(p, "/api/sessions/") ||
			p == "/api/invites" || strings.HasPrefix(p, "/api/invites/") ||
			p == "/api/auth/setup" || strings.HasPrefix(p, "/api/auth/setup/") ||
			p == "/api/auth/login" || strings.HasPrefix(p, "/api/auth/login/") ||
			p == "/api/auth/logout" || strings.HasPrefix(p, "/api/auth/logout/") ||
			p == "/api/auth/invites" || strings.HasPrefix(p, "/api/auth/invites/")
	}
	if isBlockedReadPath(rawPath) || isBlockedReadPath(cleanPath) {
		writeError(w, http.StatusForbidden, "endpoint is disabled in read-only playground mode")
		return true
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
		isAPIPath := func(p string) bool {
			return p == "/api" || strings.HasPrefix(p, "/api/") ||
				p == "/v1" || strings.HasPrefix(p, "/v1/")
		}
		if isAPIPath(rawPath) || isAPIPath(cleanPath) {
			writeError(w, http.StatusForbidden, "write operations are disabled in read-only playground mode")
			return true
		}
	}
	return false
}

func (s *Server) handleResetTopology(w http.ResponseWriter, r *http.Request) {
	if err := s.repo.ResetTopology(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	wsID := store.WorkspaceFromContext(r.Context())
	s.telemetry.Reset(wsID)
	s.recordAudit(r, "topology.reset", wsID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "reset"})
}

func (s *Server) handleDemoSeed(w http.ResponseWriter, r *http.Request) {
	if err := s.repo.ResetTopology(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	batch, snapshots := ingest.DemoSeed()
	if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, snap := range snapshots {
		if err := s.repo.SaveSnapshot(r.Context(), snap); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	_ = s.repo.SaveUserFlow(r.Context(), domain.UserFlow{
		ID:          "flow-order-checkout",
		Name:        "Order Checkout Flow",
		Description: "End-to-end Transactional Outbox -> Kafka -> Inbox fulfillment path.",
		Steps: []domain.UserFlowStep{
			{Order: 1, NodeID: "svc:service-a", EdgeID: "edge:svc:service-a:res:container:postgres:transaction-outbox", Title: "Create Order & Write Outbox", Note: "Service A persists order + outbox event in PostgreSQL."},
			{Order: 2, NodeID: "res:container:postgres:transaction-outbox", EdgeID: "edge:svc:service-a:res:container:kafka:order-1", Title: "Relay Outbox to Kafka", Note: "OutboxRelay publishes event to Order 1 topic."},
			{Order: 3, NodeID: "res:container:kafka:order-1", EdgeID: "edge:res:container:kafka:order-1:svc:service-b", Title: "Consume in Fulfillment", Note: "Service B consumes Order 1 from Kafka."},
			{Order: 4, NodeID: "svc:service-b", EdgeID: "edge:svc:service-b:res:container:postgres:transaction-inbox", Title: "Idempotent Inbox Write", Note: "Service B records message in Transaction Inbox."},
		},
		UpdatedAt: time.Now().UTC(),
	})
	wsID := store.WorkspaceFromContext(r.Context())
	s.telemetry.Reset(wsID)
	s.SeedDemoTelemetry(wsID)
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, topo)
}

func (s *Server) handleIngestCompose(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBodyN(w, r, 2<<20)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	batch, err := ingest.ParseCompose(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, topo)
}

func (s *Server) handleUpdateServiceOwner(w http.ResponseWriter, r *http.Request) {
	serviceID := strings.TrimSpace(r.PathValue("id"))
	if serviceID == "" {
		writeError(w, http.StatusBadRequest, "missing service id")
		return
	}
	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Owner string `json:"owner"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	var b strings.Builder
	b.Grow(len(req.Owner))
	for _, ru := range req.Owner {
		switch {
		case ru == '\r' || ru == '\n' || ru == '\t':
			b.WriteByte(' ')
		case ru < 0x20 || ru == 0x7f:
			continue
		default:
			b.WriteRune(ru)
		}
	}
	owner := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(owner) > 128 {
		writeError(w, http.StatusBadRequest, "owner must be at most 128 characters")
		return
	}
	locked := owner != ""
	svc, err := s.repo.UpdateServiceOwner(r.Context(), serviceID, owner, locked)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "service not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "service.owner.update", serviceID, http.StatusOK)
	writeJSON(w, http.StatusOK, svc)
}

func (s *Server) handleIngestCodeowners(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBodyN(w, r, ingest.MaxOwnershipBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	current, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	batch, matched, skippedLocked, err := ingest.ParseCodeowners(body, current.Services)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(batch.Services) > 0 {
		if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	wsID := store.WorkspaceFromContext(r.Context())
	s.recordAudit(r, "ingest.codeowners", wsID, http.StatusOK)
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"matched":       matched,
		"updated":       len(batch.Services),
		"skippedLocked": skippedLocked,
		"topology":      topo,
	})
}

func (s *Server) handleIngestCatalog(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBodyN(w, r, ingest.MaxOwnershipBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	batch, imported, err := ingest.ParseBackstageCatalog(body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if imported > 0 {
		if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	wsID := store.WorkspaceFromContext(r.Context())
	s.recordAudit(r, "ingest.catalog", wsID, http.StatusOK)
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": imported,
		"topology": topo,
	})
}

func (s *Server) handleIngestOTLP(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBody(w, r)
	if err != nil {
		s.metrics.otlpErrorsTotal.Add(1)
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	batch, spans, isProto, err := ingest.ParseOTLPTracesAutoWithSpans(r.Header.Get("Content-Type"), r.Header.Get("Content-Encoding"), body)
	if err != nil {
		s.metrics.otlpErrorsTotal.Add(1)
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	wsID := store.WorkspaceFromContext(r.Context())
	if len(spans) > 0 {
		s.telemetry.RecordSpans(wsID, spans)
	}
	if s.aggregator != nil {
		s.aggregator.Add(wsID, batch)
	} else {
		if err := s.repo.ApplyBatch(r.Context(), batch); err != nil {
			s.metrics.otlpErrorsTotal.Add(1)
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	s.metrics.otlpBatchesTotal.Add(1)
	if isProto {
		// Standard OTLP/HTTP Protobuf empty ExportTraceServiceResponse.
		w.Header().Set("Content-Type", "application/x-protobuf")
		w.WriteHeader(http.StatusOK)
		return
	}
	// Standard OTLP/HTTP JSON success response.
	writeJSON(w, http.StatusOK, map[string]any{"partialSuccess": map[string]any{}})
}

func (s *Server) handleSaveSnapshot(w http.ResponseWriter, r *http.Request) {
	serviceID := r.PathValue("id")
	if serviceID == "" {
		writeError(w, http.StatusBadRequest, "missing service id")
		return
	}
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !json.Valid(body) {
		writeError(w, http.StatusBadRequest, "snapshot body must be valid JSON")
		return
	}
	var envelope struct {
		Language string          `json:"language"`
		Version  string          `json:"version"`
		Facts    json.RawMessage `json:"facts"`
	}
	_ = json.Unmarshal(body, &envelope)

	factsJSON := body
	if trimmed := strings.TrimSpace(string(envelope.Facts)); trimmed != "" && trimmed != "null" {
		factsJSON = envelope.Facts
		if envelope.Language == "" {
			var inner struct {
				Language string `json:"language"`
			}
			_ = json.Unmarshal(envelope.Facts, &inner)
			envelope.Language = inner.Language
		}
	}

	version := r.URL.Query().Get("version")
	if version == "" {
		version = envelope.Version
	}
	if version == "" {
		version = "latest"
	}

	snap := domain.ServiceSnapshot{
		ServiceID: serviceID,
		Version:   version,
		Language:  envelope.Language,
		FactsJSON: factsJSON,
		UpdatedAt: time.Now().UTC(),
	}
	if err := s.repo.SaveSnapshot(r.Context(), snap); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"serviceId": serviceID,
		"version":   version,
	})
}

func (s *Server) handleGetSnapshot(w http.ResponseWriter, r *http.Request) {
	serviceID := r.PathValue("id")
	snap, err := s.repo.GetSnapshot(r.Context(), serviceID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "snapshot not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"serviceId": snap.ServiceID,
		"version":   snap.Version,
		"language":  snap.Language,
		"updatedAt": snap.UpdatedAt,
		"facts":     json.RawMessage(snap.FactsJSON),
	})
}

func (s *Server) handleGetLayout(w http.ResponseWriter, r *http.Request) {
	layout, err := s.repo.GetLayout(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, layout)
}

func (s *Server) handleSaveLayout(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var positions map[string]domain.NodePosition
	if err := json.Unmarshal(body, &positions); err != nil {
		writeError(w, http.StatusBadRequest, "invalid layout json: "+err.Error())
		return
	}
	if err := s.repo.SaveLayout(r.Context(), positions); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
}

func (s *Server) handleListDrafts(w http.ResponseWriter, r *http.Request) {
	drafts, err := s.repo.ListDrafts(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, drafts)
}

func (s *Server) handleSaveDraft(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing draft id")
		return
	}
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var draft domain.DraftOverlay
	if err := json.Unmarshal(body, &draft); err != nil {
		writeError(w, http.StatusBadRequest, "invalid draft json: "+err.Error())
		return
	}
	draft.ID = id
	draft.ShareToken = ""
	draft.IsShared = false
	draft.ShareExpiresAt = nil
	if err := validateDraftOverlay(&draft); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if draft.Name == "" {
		draft.Name = "Architecture Plan"
	}
	if draft.Status == "" {
		draft.Status = domain.BoardStatusDraft
	}
	draft.UpdatedAt = time.Now().UTC()
	saved, err := s.repo.SaveDraftChecked(r.Context(), draft)
	if errors.Is(err, store.ErrRevisionConflict) {
		latest, getErr := s.repo.GetDraft(r.Context(), id)
		if getErr != nil {
			s.logger.Warn("failed to fetch latest draft on revision conflict", "draft_id", id, "error", getErr)
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": "draft was modified by another user",
				"code":  "revision_conflict",
			})
			return
		}
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":           "draft was modified by another user",
			"code":            "revision_conflict",
			"currentRevision": latest.Revision,
			"draft":           latest,
		})
		return
	}
	if err != nil {
		s.logger.Error("failed to save draft", "draft_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to save draft")
		return
	}
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	if _, verErr := s.repo.SaveDraftVersion(r.Context(), domain.DraftVersion{
		DraftID:  id,
		Author:   p.Subject,
		Summary:  "Saved board snapshot",
		Status:   saved.Status,
		Snapshot: saved,
	}); verErr != nil {
		s.logger.Warn("failed to save draft version snapshot", "draft_id", id, "error", verErr)
	}
	s.recordAudit(r, "draft.save", id, http.StatusOK)
	writeJSON(w, http.StatusOK, saved)
}

var (
	// Mirror validation regexes in web/src/domain/boardStorage.ts.
	safeColorHexRe  = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`)
	safeColorVarRe  = regexp.MustCompile(`^var\(--aine-[a-z0-9-]+\)$`)
	safeMetaTokenRe = regexp.MustCompile(`^[a-zA-Z0-9._:-]+$`)
)

func isFiniteFloat(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func validateMetaToken(val, label string, maxLen int) error {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return nil
	}
	if len(trimmed) > maxLen || !safeMetaTokenRe.MatchString(trimmed) {
		return errors.New(label + " must match ^[a-zA-Z0-9._:-]+$ and fit within max length")
	}
	return nil
}

func validateSimProfile(p *domain.NodeSimProfile, label string) error {
	if p == nil {
		return nil
	}
	if !isFiniteFloat(p.CapacityRPS) || p.CapacityRPS < 0 || p.CapacityRPS > 1_000_000 {
		return errors.New(label + ": capacityRps must be finite and in [0, 1000000]")
	}
	if p.BaseLatencyMs != nil && (!isFiniteFloat(*p.BaseLatencyMs) || *p.BaseLatencyMs < 0 || *p.BaseLatencyMs > 60_000) {
		return errors.New(label + ": baseLatencyMs must be finite and in [0, 60000]")
	}
	if p.Replicas < 0 || p.Replicas > 1000 {
		return errors.New(label + ": replicas must be in [0, 1000]")
	}
	if p.CacheHitRate != nil && (!isFiniteFloat(*p.CacheHitRate) || *p.CacheHitRate < 0 || *p.CacheHitRate > 1) {
		return errors.New(label + ": cacheHitRate must be finite and in [0, 1]")
	}
	if p.Shards < 0 || p.Shards > 256 {
		return errors.New(label + ": shards must be 0 or in [1, 256]")
	}
	if p.HotShardSkew != nil && (!isFiniteFloat(*p.HotShardSkew) || *p.HotShardSkew < 0 || *p.HotShardSkew > 1) {
		return errors.New(label + ": hotShardSkew must be finite and in [0, 1]")
	}
	if p.ReadRatio != nil && (!isFiniteFloat(*p.ReadRatio) || *p.ReadRatio < 0 || *p.ReadRatio > 1) {
		return errors.New(label + ": readRatio must be finite and in [0, 1]")
	}
	switch p.Role {
	case "", "primary", "replica":
	default:
		return errors.New(label + ": role must be empty, 'primary', or 'replica'")
	}
	return nil
}

func validateEdgeResiliencePolicy(p *domain.EdgeResiliencePolicy, label string) error {
	if p == nil {
		return nil
	}
	if cb := p.CircuitBreaker; cb != nil {
		if cb.ErrorThresholdPercent != nil && (!isFiniteFloat(*cb.ErrorThresholdPercent) || *cb.ErrorThresholdPercent < 1 || *cb.ErrorThresholdPercent > 100) {
			return errors.New(label + ": circuitBreaker.errorThresholdPercent must be finite and in [1, 100]")
		}
		switch cb.Fallback {
		case "", "fail_fast", "degraded_ok":
		default:
			return errors.New(label + ": circuitBreaker.fallback must be empty, 'fail_fast', or 'degraded_ok'")
		}
	}
	if rl := p.RateLimit; rl != nil {
		if !isFiniteFloat(rl.MaxRPS) || rl.MaxRPS < 1 || rl.MaxRPS > 1_000_000 {
			return errors.New(label + ": rateLimit.maxRps must be finite and in [1, 1000000]")
		}
	}
	if rt := p.Retry; rt != nil {
		if rt.MaxAttempts == nil {
			return errors.New(label + ": retry.maxAttempts is required")
		}
		if *rt.MaxAttempts < 0 || *rt.MaxAttempts > 5 {
			return errors.New(label + ": retry.maxAttempts must be in [0, 5]")
		}
		if rt.BudgetFraction != nil && (!isFiniteFloat(*rt.BudgetFraction) || *rt.BudgetFraction < 0.05 || *rt.BudgetFraction > 1) {
			return errors.New(label + ": retry.budgetFraction must be finite and in [0.05, 1]")
		}
	}
	if bh := p.Bulkhead; bh != nil {
		if bh.MaxConcurrent < 1 || bh.MaxConcurrent > 10_000 {
			return errors.New(label + ": bulkhead.maxConcurrent must be in [1, 10000]")
		}
	}
	return nil
}

func validateDraftOverlay(draft *domain.DraftOverlay) error {
	switch draft.Mode {
	case "", "overlay", "standalone", "blank", "fork":
	default:
		return errors.New("invalid draft mode")
	}
	if len(draft.Teams) > 200 {
		return errors.New("too many teams (max 200)")
	}
	for _, t := range draft.Teams {
		if strings.TrimSpace(t.ID) == "" || strings.TrimSpace(t.Name) == "" {
			return errors.New("team id and name are required")
		}
		switch t.Kind {
		case domain.TeamStreamAligned, domain.TeamPlatform, domain.TeamEnabling, domain.TeamComplicatedSubsystem:
		default:
			return errors.New("invalid team kind: " + string(t.Kind))
		}
		if ct := strings.TrimSpace(t.ColorToken); ct != "" {
			if !safeColorHexRe.MatchString(ct) && !safeColorVarRe.MatchString(ct) {
				return errors.New("invalid team colorToken")
			}
		}
	}
	if len(draft.TeamInteractions) > 500 {
		return errors.New("too many team interactions (max 500)")
	}
	for _, ti := range draft.TeamInteractions {
		if strings.TrimSpace(ti.ID) == "" || strings.TrimSpace(ti.FromTeamID) == "" || strings.TrimSpace(ti.ToTeamID) == "" {
			return errors.New("team interaction id, fromTeamId, and toTeamId are required")
		}
		if ti.FromTeamID == ti.ToTeamID {
			return errors.New("team interaction cannot be self-referential")
		}
		switch ti.Kind {
		case domain.InteractionCollaboration, domain.InteractionXAsAService, domain.InteractionFacilitating:
		default:
			return errors.New("invalid team interaction kind: " + string(ti.Kind))
		}
	}
	if len(draft.AddedContainers) > 2000 {
		return errors.New("too many added containers (max 2000)")
	}
	if len(draft.AddedNodes) > 2000 {
		return errors.New("too many added nodes (max 2000)")
	}
	if len(draft.AddedEdges) > 4000 {
		return errors.New("too many added edges (max 4000)")
	}
	if len(draft.Notes) > 2000 {
		return errors.New("too many notes (max 2000)")
	}
	if len(draft.Positions) > 4000 {
		return errors.New("too many positions (max 4000)")
	}
	for i := range draft.AddedContainers {
		c := &draft.AddedContainers[i]
		c.ID = strings.TrimSpace(c.ID)
		c.Name = strings.TrimSpace(c.Name)
		if c.ID == "" || len(c.ID) > 256 || c.Name == "" || len(c.Name) > 256 {
			return errors.New("addedContainer id and name are required and must be <= 256 bytes")
		}
		switch c.Kind {
		case "postgres", "mysql", "mongodb", "redis", "kafka", "rabbitmq", "http", "other", "domain":
		default:
			return errors.New("addedContainer " + c.ID + ": invalid kind: " + c.Kind)
		}
		c.PresetID = strings.TrimSpace(c.PresetID)
		c.Zone = strings.TrimSpace(c.Zone)
		if err := validateMetaToken(c.PresetID, "addedContainer "+c.ID+": presetId", 64); err != nil {
			return err
		}
		if err := validateMetaToken(c.Zone, "addedContainer "+c.ID+": zone", 32); err != nil {
			return err
		}
		if err := validateSimProfile(c.SimProfile, "addedContainer "+c.ID); err != nil {
			return err
		}
	}
	for i := range draft.AddedNodes {
		n := &draft.AddedNodes[i]
		n.ID = strings.TrimSpace(n.ID)
		n.Name = strings.TrimSpace(n.Name)
		n.ContainerID = strings.TrimSpace(n.ContainerID)
		if n.ID == "" || len(n.ID) > 256 || n.Name == "" || len(n.Name) > 256 {
			return errors.New("addedNode id and name are required and must be <= 256 bytes")
		}
		if len(n.ContainerID) > 256 {
			return errors.New("addedNode " + n.ID + ": containerId must be <= 256 bytes")
		}
		switch n.Kind {
		case "service", "table", "topic", "queue", "cache", "endpoint", "database":
		default:
			return errors.New("addedNode " + n.ID + ": invalid kind: " + n.Kind)
		}
		n.PresetID = strings.TrimSpace(n.PresetID)
		n.Zone = strings.TrimSpace(n.Zone)
		if err := validateMetaToken(n.PresetID, "addedNode "+n.ID+": presetId", 64); err != nil {
			return err
		}
		if err := validateMetaToken(n.Zone, "addedNode "+n.ID+": zone", 32); err != nil {
			return err
		}
		if err := validateSimProfile(n.SimProfile, "addedNode "+n.ID); err != nil {
			return err
		}
	}
	for i := range draft.AddedEdges {
		e := &draft.AddedEdges[i]
		e.ID = strings.TrimSpace(e.ID)
		e.From = strings.TrimSpace(e.From)
		e.To = strings.TrimSpace(e.To)
		if e.ID == "" || len(e.ID) > 256 || e.From == "" || len(e.From) > 256 || e.To == "" || len(e.To) > 256 {
			return errors.New("addedEdge id, from, and to are required and must be <= 256 bytes")
		}
		if len(e.Label) > 256 {
			return errors.New("addedEdge " + e.ID + ": label must be <= 256 bytes")
		}
		if len(e.Protocol) > 64 {
			return errors.New("addedEdge " + e.ID + ": protocol must be <= 64 bytes")
		}
		switch e.Kind {
		case "", domain.EdgeDB, domain.EdgeCache, domain.EdgeQueue, domain.EdgeHTTP, domain.EdgeDependsOn, domain.EdgeReplication:
		default:
			return errors.New("addedEdge " + e.ID + ": invalid kind: " + string(e.Kind))
		}
		switch e.Direction {
		case "", domain.DirectionOut, domain.DirectionIn, domain.DirectionBoth:
		default:
			return errors.New("addedEdge " + e.ID + ": invalid direction: " + string(e.Direction))
		}
		if !isFiniteFloat(e.TimeoutMs) || e.TimeoutMs < 0 || e.TimeoutMs > 300_000 {
			return errors.New("addedEdge " + e.ID + ": timeoutMs must be finite and in [0, 300000]")
		}
		if err := validateEdgeResiliencePolicy(e.Resilience, "addedEdge "+e.ID); err != nil {
			return err
		}
	}
	for i := range draft.Notes {
		n := &draft.Notes[i]
		n.ID = strings.TrimSpace(n.ID)
		if n.ID == "" || len(n.ID) > 256 {
			return errors.New("note id is required and must be <= 256 bytes")
		}
		if len(n.Text) > 10_000 {
			return errors.New("note " + n.ID + ": text must be <= 10000 bytes")
		}
	}
	return nil
}

func (s *Server) handleGetHeuristics(w http.ResponseWriter, r *http.Request) {
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	findings := domain.AnalyzeHeuristics(topo)
	if findings == nil {
		findings = []domain.HeuristicFinding{}
	}
	writeJSON(w, http.StatusOK, findings)
}

func (s *Server) handleGetBindings(w http.ResponseWriter, r *http.Request) {
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	snaps, err := s.repo.ListSnapshots(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	bindings := domain.ExtractResourceBindings(topo, snaps)
	if bindings == nil {
		bindings = []domain.ResourceBinding{}
	}
	writeJSON(w, http.StatusOK, bindings)
}

func (s *Server) handleScrapeStatus(w http.ResponseWriter, r *http.Request) {
	statuses := s.scraper.Status()
	if dynamic := s.connectStatusesForWorkspace(r.Context()); len(dynamic) > 0 {
		statuses = append(statuses, dynamic...)
	}
	writeJSON(w, http.StatusOK, statuses)
}

func (s *Server) handleScrapeRun(w http.ResponseWriter, r *http.Request) {
	statuses := s.scraper.RunAll(r.Context())
	if dynamic := s.runConnectTargetsForWorkspace(r.Context()); len(dynamic) > 0 {
		statuses = append(statuses, dynamic...)
	}
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"statuses": statuses,
		"topology": topo,
	})
}

func (s *Server) handleDeleteDraft(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.repo.DeleteDraft(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "draft not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "draft.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListTopologySnapshots(w http.ResponseWriter, r *http.Request) {
	list, err := s.repo.ListTopologySnapshots(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": list})
}

func (s *Server) handleCreateTopologySnapshot(w http.ResponseWriter, r *http.Request) {
	raw, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read request body")
		return
	}
	var req struct {
		ID    string `json:"id"`
		Label string `json:"label"`
	}
	if len(strings.TrimSpace(string(raw))) > 0 {
		if err := json.Unmarshal(raw, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON payload")
			return
		}
	}
	now := time.Now().UTC()
	label := strings.TrimSpace(req.Label)
	if label == "" {
		label = "snapshot-" + now.Format("20060102-150405")
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		id = "snap-" + now.Format("20060102150405.000000000")
	}
	topo, err := s.repo.GetTopology(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	snap := domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta(id, label, now, topo),
		Topology:             topo,
	}
	if err := s.repo.SaveTopologySnapshot(r.Context(), snap); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, snap.TopologySnapshotMeta)
}

func (s *Server) handleDeleteTopologySnapshot(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	err := s.repo.DeleteTopologySnapshot(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "snapshot not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "snapshot.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleTopologyDiff(w http.ResponseWriter, r *http.Request) {
	fromID := strings.TrimSpace(r.URL.Query().Get("from"))
	toID := strings.TrimSpace(r.URL.Query().Get("to"))
	if fromID == "" {
		writeError(w, http.StatusBadRequest, "missing 'from' snapshot id")
		return
	}
	if toID == "" {
		toID = "live"
	}

	resolve := func(ref string) (domain.TopologyDiffRef, domain.Topology, int, error) {
		if ref == "live" {
			topo, err := s.repo.GetTopology(r.Context())
			if err != nil {
				return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusInternalServerError, err
			}
			return domain.TopologyDiffRef{ID: "live", Label: "Live"}, topo, http.StatusOK, nil
		}
		snap, err := s.repo.GetTopologySnapshot(r.Context(), ref)
		if errors.Is(err, store.ErrNotFound) {
			return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusNotFound, errors.New("snapshot not found: " + ref)
		}
		if err != nil {
			return domain.TopologyDiffRef{}, domain.Topology{}, http.StatusInternalServerError, err
		}
		return domain.TopologyDiffRef{ID: snap.ID, Label: snap.Label}, snap.Topology, http.StatusOK, nil
	}

	fromRef, baseTopo, status, err := resolve(fromID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	toRef, targetTopo, status, err := resolve(toID)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}

	diff := domain.DiffTopologies(fromRef, toRef, baseTopo, targetTopo)
	writeJSON(w, http.StatusOK, diff)
}

func (s *Server) handleStaticWeb(w http.ResponseWriter, r *http.Request) {
	sub, err := webFS()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "web assets unavailable")
		return
	}

	reqPath := strings.TrimPrefix(r.URL.Path, "/")
	if reqPath == "" {
		reqPath = "index.html"
	}

	if f, err := sub.Open(reqPath); err == nil {
		_ = f.Close()
		http.FileServer(http.FS(sub)).ServeHTTP(w, r)
		return
	}

	// SPA fallback to index.html if built.
	if indexBytes, err := fs.ReadFile(sub, "index.html"); err == nil {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(indexBytes)
		return
	}

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("All In Eye API is running. Build web/ to serve the UI from this binary.\n"))
}

func readLimitedBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	return readLimitedBodyN(w, r, maxBodyBytes)
}

func readLimitedBodyN(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	defer func() { _ = r.Body.Close() }()
	return io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
