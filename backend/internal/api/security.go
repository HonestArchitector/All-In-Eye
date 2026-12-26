package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

type requestIDContextKey struct{}
type principalContextKey struct{}

// RequestIDFromContext returns the request correlation ID attached by the HTTP middleware.
func RequestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if id, ok := ctx.Value(requestIDContextKey{}).(string); ok {
		return id
	}
	return ""
}

// SecurityOptions configures CORS, security headers, rate limiting, and structured logging.
type SecurityOptions struct {
	CORSAllowedOrigins  []string
	EmbedAllowedOrigins []string
	RateLimitRPS        float64 // 0 disables rate limiting
	RateLimitBurst      int
	OTLPRateLimitRPS    float64 // optional higher limit for /v1/traces
	OTLPRateLimitBurst  int
	Logger              *slog.Logger
}

// Metrics tracks lightweight Prometheus-compatible operational counters without external dependencies.
type Metrics struct {
	startedAt         time.Time
	httpRequestsTotal atomic.Int64
	httpErrorsTotal   atomic.Int64
	rateLimitedTotal  atomic.Int64
	otlpBatchesTotal  atomic.Int64
	otlpErrorsTotal   atomic.Int64
	auditEventsTotal  atomic.Int64
}

func newMetrics() *Metrics {
	return &Metrics{startedAt: time.Now().UTC()}
}

// --- In-memory token-bucket rate limiter per client IP ---

const defaultRateLimitMaxBuckets = 10_000

type rateLimiter struct {
	rps        float64
	burst      float64
	maxBuckets int

	mu      sync.Mutex
	buckets map[string]*tokenBucket
	lastGC  time.Time
}

type tokenBucket struct {
	tokens   float64
	lastSeen time.Time
}

func newRateLimiter(rps float64, burst int) *rateLimiter {
	return newBoundedRateLimiter(rps, burst, defaultRateLimitMaxBuckets)
}

func newBoundedRateLimiter(rps float64, burst int, maxBuckets int) *rateLimiter {
	if rps <= 0 {
		return nil
	}
	if burst <= 0 {
		burst = int(rps * 2)
		if burst < 1 {
			burst = 1
		}
	}
	if maxBuckets <= 0 {
		maxBuckets = defaultRateLimitMaxBuckets
	}
	return &rateLimiter{
		rps:        rps,
		burst:      float64(burst),
		maxBuckets: maxBuckets,
		buckets:    make(map[string]*tokenBucket),
		lastGC:     time.Now(),
	}
}

func (rl *rateLimiter) Allow(key string) bool {
	if rl == nil {
		return true
	}
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()

	// Periodic lazy GC of idle IP buckets to prevent unbounded memory growth.
	if now.Sub(rl.lastGC) > 5*time.Minute {
		for k, b := range rl.buckets {
			if now.Sub(b.lastSeen) > 10*time.Minute {
				delete(rl.buckets, k)
			}
		}
		rl.lastGC = now
	}

	b, ok := rl.buckets[key]
	if !ok {
		if len(rl.buckets) >= rl.maxBuckets {
			// First evict idle buckets (>10m).
			for k, entry := range rl.buckets {
				if now.Sub(entry.lastSeen) > 10*time.Minute {
					delete(rl.buckets, k)
				}
			}
			// If still at capacity, evict the single oldest entry.
			if len(rl.buckets) >= rl.maxBuckets {
				var oldestKey string
				var oldestTime time.Time
				first := true
				for k, entry := range rl.buckets {
					if first || entry.lastSeen.Before(oldestTime) {
						oldestKey = k
						oldestTime = entry.lastSeen
						first = false
					}
				}
				if !first {
					delete(rl.buckets, oldestKey)
				}
			}
		}
		rl.buckets[key] = &tokenBucket{
			tokens:   rl.burst - 1,
			lastSeen: now,
		}
		return true
	}
	elapsed := now.Sub(b.lastSeen).Seconds()
	b.tokens += elapsed * rl.rps
	if b.tokens > rl.burst {
		b.tokens = rl.burst
	}
	b.lastSeen = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// --- CORS & Security Headers ---

func (s *Server) applySecurityHeaders(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

	if r.URL.Path == "/api/embed/svg" {
		if len(s.sec.EmbedAllowedOrigins) > 0 {
			ancestors := "'self' " + strings.Join(s.sec.EmbedAllowedOrigins, " ")
			h.Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors "+ancestors)
		} else {
			h.Set("X-Frame-Options", "DENY")
			h.Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:")
		}
	} else {
		isEmbed := r.URL.Query().Get("embed") == "1"
		if isEmbed && len(s.sec.EmbedAllowedOrigins) > 0 {
			ancestors := "'self' " + strings.Join(s.sec.EmbedAllowedOrigins, " ")
			h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors "+ancestors)
		} else {
			h.Set("X-Frame-Options", "DENY")
			h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'")
		}
	}
	isHTTPS := r.TLS != nil
	if !isHTTPS && s.auth != nil && s.auth.IsTrustedProxy(r.RemoteAddr) {
		isHTTPS = strings.EqualFold(firstCommaValue(r.Header.Get("X-Forwarded-Proto")), "https")
	}
	if isHTTPS {
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
}

func (s *Server) applyCORS(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	allowed := s.resolveAllowedOrigin(origin)
	if allowed != "" {
		w.Header().Set("Access-Control-Allow-Origin", allowed)
		if allowed != "*" {
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Atlas-Workspace, X-Atlas-Token, X-Request-ID, X-AINE-CSRF")
	}
}

func (s *Server) resolveAllowedOrigin(origin string) string {
	if origin == "" {
		return ""
	}
	// If explicit allowlist is configured, enforce it strictly.
	if len(s.sec.CORSAllowedOrigins) > 0 {
		for _, entry := range s.sec.CORSAllowedOrigins {
			e := strings.TrimSpace(entry)
			if e == "*" {
				return "*"
			}
			if strings.EqualFold(e, origin) {
				return origin
			}
		}
		return ""
	}
	// Default safe policy: when auth is disabled (local Docker/dev mode), allow localhost origins for Vite dev server.
	if !s.auth.Enabled() && isLocalDevOrigin(origin) {
		return origin
	}
	return ""
}

func isLocalDevOrigin(origin string) bool {
	lower := strings.ToLower(origin)
	return strings.HasPrefix(lower, "http://localhost:") ||
		lower == "http://localhost" ||
		strings.HasPrefix(lower, "http://127.0.0.1:") ||
		lower == "http://127.0.0.1"
}

func (s *Server) clientIP(r *http.Request) string {
	if s.auth != nil && s.auth.IsTrustedProxy(r.RemoteAddr) {
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			var firstValid string
			for i := len(parts) - 1; i >= 0; i-- {
				candidate := strings.TrimSpace(parts[i])
				if candidate == "" {
					continue
				}
				firstValid = candidate
				if !s.auth.IsTrustedProxy(candidate) {
					return candidate
				}
			}
			if firstValid != "" {
				return firstValid
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func generateRequestID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

type statusCaptureWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusCaptureWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusCaptureWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusCaptureWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// --- Probes & Prometheus Metrics ---

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"status":        "ok",
		"schemaVersion": domain.SchemaVersion,
	})
}

func (s *Server) handleReadyz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	if err := s.repo.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"status": "not_ready",
			"error":  "database unreachable",
		})
		return
	}
	schemaVer, _ := s.repo.SchemaVersion(ctx)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":          "ready",
		"schemaVersion":   domain.SchemaVersion,
		"dbSchemaVersion": schemaVer,
	})
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	uptimeSec := time.Since(s.metrics.startedAt).Seconds()
	var svcCount, edgeCount int
	if topo, err := s.repo.GetTopology(r.Context()); err == nil {
		svcCount = len(topo.Services)
		edgeCount = len(topo.Edges)
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = fmt.Fprintf(w,
		"# HELP atlas_uptime_seconds Seconds since All In Eye started.\n"+
			"# TYPE atlas_uptime_seconds gauge\n"+
			"atlas_uptime_seconds %.2f\n"+
			"# HELP atlas_http_requests_total Total HTTP requests handled.\n"+
			"# TYPE atlas_http_requests_total counter\n"+
			"atlas_http_requests_total %d\n"+
			"# HELP atlas_http_errors_total Total HTTP 5xx responses.\n"+
			"# TYPE atlas_http_errors_total counter\n"+
			"atlas_http_errors_total %d\n"+
			"# HELP atlas_rate_limited_total Total HTTP requests rejected by rate limiter.\n"+
			"# TYPE atlas_rate_limited_total counter\n"+
			"atlas_rate_limited_total %d\n"+
			"# HELP atlas_otlp_batches_total Total OTLP trace batches ingested.\n"+
			"# TYPE atlas_otlp_batches_total counter\n"+
			"atlas_otlp_batches_total %d\n"+
			"# HELP atlas_otlp_errors_total Total OTLP ingest decoding/storage errors.\n"+
			"# TYPE atlas_otlp_errors_total counter\n"+
			"atlas_otlp_errors_total %d\n"+
			"# HELP atlas_audit_events_total Total audit events recorded since startup.\n"+
			"# TYPE atlas_audit_events_total counter\n"+
			"atlas_audit_events_total %d\n"+
			"# HELP atlas_topology_services Current number of services in default workspace.\n"+
			"# TYPE atlas_topology_services gauge\n"+
			"atlas_topology_services %d\n"+
			"# HELP atlas_topology_edges Current number of edges in default workspace.\n"+
			"# TYPE atlas_topology_edges gauge\n"+
			"atlas_topology_edges %d\n",
		uptimeSec,
		s.metrics.httpRequestsTotal.Load(),
		s.metrics.httpErrorsTotal.Load(),
		s.metrics.rateLimitedTotal.Load(),
		s.metrics.otlpBatchesTotal.Load(),
		s.metrics.otlpErrorsTotal.Load(),
		s.metrics.auditEventsTotal.Load(),
		svcCount,
		edgeCount,
	)
}

// --- Audit Logging ---

func (s *Server) recordAudit(r *http.Request, action, target string, status int) {
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)
	if p.Subject == "" {
		p.Subject = "local"
		p.Role = auth.RoleAdmin
		p.AuthMethod = "none"
	}
	ev := domain.AuditEvent{
		Timestamp:   time.Now().UTC(),
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Actor:       p.Subject,
		AuthMethod:  p.AuthMethod,
		Role:        string(p.Role),
		Action:      action,
		Target:      target,
		Status:      status,
		RequestID:   RequestIDFromContext(r.Context()),
		RemoteIP:    s.clientIP(r),
	}
	if err := s.repo.AppendAuditEvent(r.Context(), ev); err == nil {
		s.metrics.auditEventsTotal.Add(1)
	}
}

func (s *Server) handleListAuditEvents(w http.ResponseWriter, r *http.Request) {
	limit := 200
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	events, err := s.repo.ListAuditEvents(r.Context(), domain.AuditQuery{
		WorkspaceID: strings.TrimSpace(r.URL.Query().Get("workspace")),
		Action:      strings.TrimSpace(r.URL.Query().Get("action")),
		Actor:       strings.TrimSpace(r.URL.Query().Get("actor")),
		Limit:       limit,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events})
}

// --- Hashed DB API Token Management ---

func (s *Server) verifyDBToken(ctx context.Context, rawToken string) (auth.Principal, bool) {
	hash := auth.HashToken(rawToken)
	tok, err := s.repo.LookupAPITokenByHash(ctx, hash)
	if err != nil {
		return auth.Principal{}, false
	}
	if !tok.IsActive(time.Now().UTC()) {
		return auth.Principal{}, false
	}
	return auth.Principal{
		Subject:    tok.Name,
		Role:       auth.NormalizeRole(tok.Role),
		Workspaces: tok.Workspaces,
		AuthMethod: "db-token",
	}, true
}

func (s *Server) handleListAPITokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.repo.ListAPITokens(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

func (s *Server) handleCreateAPIToken(w http.ResponseWriter, r *http.Request) {
	body, err := readLimitedBody(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Name       string   `json:"name"`
		Role       string   `json:"role"`
		Workspaces []string `json:"workspaces"`
		TTLHours   int      `json:"ttlHours"`
		ExpiresAt  string   `json:"expiresAt"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid token request json")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "token name is required")
		return
	}

	var expiresAt *time.Time
	if req.TTLHours > 0 {
		t := time.Now().UTC().Add(time.Duration(req.TTLHours) * time.Hour)
		expiresAt = &t
	} else if strings.TrimSpace(req.ExpiresAt) != "" {
		t, err := time.Parse(time.RFC3339, strings.TrimSpace(req.ExpiresAt))
		if err != nil {
			writeError(w, http.StatusBadRequest, "expiresAt must be RFC3339 timestamp")
			return
		}
		utc := t.UTC()
		expiresAt = &utc
	}

	rawHex, err := generateRandomHex(24)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate token secret")
		return
	}
	idHex, err := generateRandomHex(8)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate token id")
		return
	}
	rawSecret := "nat_" + rawHex
	tokID := "tok_" + idHex
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)

	tok := domain.APIToken{
		ID:         tokID,
		Name:       name,
		Prefix:     rawSecret[:12],
		TokenHash:  auth.HashToken(rawSecret),
		Role:       string(auth.NormalizeRole(req.Role)),
		Workspaces: req.Workspaces,
		CreatedBy:  p.Subject,
		CreatedAt:  time.Now().UTC(),
		ExpiresAt:  expiresAt,
	}
	if err := s.repo.CreateAPIToken(r.Context(), tok); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "token.create", tok.ID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":    rawSecret,
		"metadata": tok,
	})
}

func (s *Server) handleRevokeAPIToken(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing token id")
		return
	}
	if err := s.repo.RevokeAPIToken(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "token not found or already revoked")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "token.revoke", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

func generateRandomHex(nBytes int) (string, error) {
	if nBytes <= 0 {
		return "", errors.New("random byte length must be positive")
	}
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("crypto/rand read failed: %w", err)
	}
	return hex.EncodeToString(buf), nil
}
