package api

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

const (
	authTimeLayout       = "2006-01-02T15:04:05.000000000Z"
	authRateLimitMax     = 10_000
	emailFailMaxAttempts = 5
	emailFailWindow      = 15 * time.Minute
	sessionTouchInterval = 5 * time.Minute
	maxInviteTTLHours    = 168
	maxDisplayNameRunes  = 64
	maxUserAgentBytes    = 256
)

var (
	dummyHashOnce     sync.Once
	cachedDummyHash   string
)

func startupDummyHash() string {
	dummyHashOnce.Do(func() {
		cachedDummyHash = auth.GenerateDummyHash()
	})
	return cachedDummyHash
}

// --- Bounded sliding-window failed-login tracker keyed by normalized email ---

type emailFailTracker struct {
	maxAttempts int
	window      time.Duration
	maxEntries  int

	mu      sync.Mutex
	entries map[string][]time.Time
}

func newEmailFailTracker(maxAttempts int, window time.Duration, maxEntries int) *emailFailTracker {
	return &emailFailTracker{
		maxAttempts: maxAttempts,
		window:      window,
		maxEntries:  maxEntries,
		entries:     make(map[string][]time.Time),
	}
}

func (t *emailFailTracker) Check(email string, now time.Time) (allowed bool, retryAfterSec int) {
	if t == nil || email == "" {
		return true, 0
	}
	cutoff := now.Add(-t.window)
	t.mu.Lock()
	defer t.mu.Unlock()

	list := pruneTimestamps(t.entries[email], cutoff)
	if len(list) == 0 {
		delete(t.entries, email)
		return true, 0
	}
	t.entries[email] = list
	if len(list) >= t.maxAttempts {
		retry := int(list[0].Add(t.window).Sub(now).Seconds()) + 1
		if retry < 1 {
			retry = 1
		}
		return false, retry
	}
	return true, 0
}

func (t *emailFailTracker) RecordFailure(email string, now time.Time) {
	if t == nil || email == "" {
		return
	}
	cutoff := now.Add(-t.window)
	t.mu.Lock()
	defer t.mu.Unlock()

	if _, exists := t.entries[email]; !exists && len(t.entries) >= t.maxEntries {
		// Evict expired entries first, then oldest entry if still full.
		for k, v := range t.entries {
			p := pruneTimestamps(v, cutoff)
			if len(p) == 0 {
				delete(t.entries, k)
			} else {
				t.entries[k] = p
			}
		}
		if len(t.entries) >= t.maxEntries {
			var oldestKey string
			var oldestTime time.Time
			first := true
			for k, v := range t.entries {
				last := v[len(v)-1]
				if first || last.Before(oldestTime) {
					oldestKey = k
					oldestTime = last
					first = false
				}
			}
			if !first {
				delete(t.entries, oldestKey)
			}
		}
	}

	list := pruneTimestamps(t.entries[email], cutoff)
	t.entries[email] = append(list, now)
}

func (t *emailFailTracker) Clear(email string) {
	if t == nil || email == "" {
		return
	}
	t.mu.Lock()
	delete(t.entries, email)
	t.mu.Unlock()
}

func pruneTimestamps(list []time.Time, cutoff time.Time) []time.Time {
	if len(list) == 0 {
		return nil
	}
	idx := 0
	for idx < len(list) && !list[idx].After(cutoff) {
		idx++
	}
	if idx == len(list) {
		return nil
	}
	return list[idx:]
}

// --- Server helpers for local auth, cookies, CSRF ---

// SetLocalAuthEnabled toggles local email/password auth on the server.
// Effective local auth still requires auth.Enabled() && !playground.
func (s *Server) SetLocalAuthEnabled(enabled bool) {
	s.localAuthEnabled = enabled
}

func (s *Server) isLocalAuthActive() bool {
	return s.auth != nil && s.auth.Enabled() && (s.localAuthEnabled || s.auth.LocalAuthEnabled()) && !s.playground
}

func (s *Server) needsSetup(ctx context.Context) bool {
	if !s.isLocalAuthActive() {
		return false
	}
	count, err := s.repo.CountUsers(ctx)
	if err != nil {
		return false
	}
	return count == 0
}

func isMutatingMethod(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func firstCommaValue(v string) string {
	v = strings.TrimSpace(v)
	if idx := strings.IndexByte(v, ','); idx >= 0 {
		return strings.TrimSpace(v[:idx])
	}
	return v
}

func (s *Server) isSecureCookieRequest(r *http.Request) bool {
	mode := "auto"
	if s.auth != nil {
		mode = s.auth.LocalAuthConfig().EffectiveCookieSecure()
	}
	switch mode {
	case "true":
		return true
	case "false":
		return false
	default:
		if r.TLS != nil {
			return true
		}
		if s.auth != nil && s.auth.IsTrustedProxy(r.RemoteAddr) {
			return strings.EqualFold(firstCommaValue(r.Header.Get("X-Forwarded-Proto")), "https")
		}
		return false
	}
}

func normalizeOriginHost(scheme, host string) string {
	scheme = strings.ToLower(strings.TrimSpace(scheme))
	host = strings.ToLower(strings.TrimSpace(host))
	h, port, err := net.SplitHostPort(host)
	if err == nil {
		if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
			return h
		}
		return net.JoinHostPort(h, port)
	}
	return host
}

func (s *Server) checkCSRF(r *http.Request) error {
	if r.Header.Get("X-AINE-CSRF") != "1" {
		return errors.New("missing or invalid CSRF header")
	}

	rawOrigin := strings.TrimSpace(r.Header.Get("Origin"))
	if strings.EqualFold(rawOrigin, "null") {
		return errors.New("cross-origin request rejected")
	}
	source := rawOrigin
	if source == "" {
		source = strings.TrimSpace(r.Header.Get("Referer"))
	}
	if source == "" {
		return errors.New("missing Origin or Referer header")
	}

	parsed, err := url.Parse(source)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return errors.New("invalid Origin or Referer header")
	}

	expectedScheme := "http"
	if r.TLS != nil {
		expectedScheme = "https"
	}
	expectedHost := r.Host
	if s.auth != nil && s.auth.IsTrustedProxy(r.RemoteAddr) {
		if xfp := strings.ToLower(firstCommaValue(r.Header.Get("X-Forwarded-Proto"))); xfp == "https" || xfp == "http" {
			expectedScheme = xfp
		}
		if xfh := firstCommaValue(r.Header.Get("X-Forwarded-Host")); xfh != "" {
			expectedHost = xfh
		}
	}

	gotScheme := strings.ToLower(parsed.Scheme)
	if gotScheme != expectedScheme || normalizeOriginHost(gotScheme, parsed.Host) != normalizeOriginHost(expectedScheme, expectedHost) {
		return errors.New("cross-origin request rejected")
	}
	return nil
}

func (s *Server) verifySessionToken(ctx context.Context, rawToken string) (auth.Principal, bool) {
	if !s.isLocalAuthActive() {
		return auth.Principal{}, false
	}
	cfg := s.auth.LocalAuthConfig()
	now := time.Now().UTC()
	idleCutoff := now.Add(-cfg.ParseIdleTTL())
	tokenHash := auth.HashToken(rawToken)

	sess, user, err := s.repo.LookupActiveSession(ctx, tokenHash, now, idleCutoff)
	if err != nil {
		return auth.Principal{}, false
	}
	if lastSeen, parseErr := time.Parse(time.RFC3339Nano, sess.LastSeenAt); parseErr == nil {
		if now.Sub(lastSeen) >= sessionTouchInterval {
			_ = s.repo.TouchSession(ctx, sess.ID, now)
		}
	} else {
		_ = s.repo.TouchSession(ctx, sess.ID, now)
	}

	return auth.Principal{
		Subject:     user.Email,
		Email:       user.Email,
		DisplayName: user.DisplayName,
		Role:        auth.NormalizeRole(user.Role),
		Workspaces:  user.Workspaces,
		AuthMethod:  "session",
	}, true
}

func (s *Server) issueSessionCookie(w http.ResponseWriter, r *http.Request, user domain.LocalUser) (time.Time, error) {
	// Rotate any pre-existing session cookie.
	if oldCookie, err := r.Cookie(auth.SessionCookieName); err == nil {
		if oldRaw := strings.TrimSpace(oldCookie.Value); oldRaw != "" {
			_ = s.repo.RevokeSessionByHash(r.Context(), auth.HashToken(oldRaw))
		}
	}

	rawBytes := make([]byte, 32)
	if _, err := rand.Read(rawBytes); err != nil {
		return time.Time{}, err
	}
	rawToken := base64.RawURLEncoding.EncodeToString(rawBytes)
	tokenHash := auth.HashToken(rawToken)

	now := time.Now().UTC()
	ttl := s.auth.LocalAuthConfig().ParseSessionTTL()
	expiresAt := now.Add(ttl)

	ua := strings.TrimSpace(r.UserAgent())
	if len(ua) > maxUserAgentBytes {
		ua = ua[:maxUserAgentBytes]
	}
	sessHex, err := generateRandomHex(12)
	if err != nil {
		return time.Time{}, err
	}
	sess := domain.UserSession{
		ID:         "ses_" + sessHex,
		UserID:     user.ID,
		TokenHash:  tokenHash,
		CreatedAt:  now.Format(authTimeLayout),
		ExpiresAt:  expiresAt.Format(authTimeLayout),
		LastSeenAt: now.Format(authTimeLayout),
		UserAgent:  ua,
		RemoteIP:   s.clientIP(r),
	}
	if err := s.repo.CreateSession(r.Context(), sess); err != nil {
		return time.Time{}, err
	}

	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.isSecureCookieRequest(r),
		MaxAge:   int(ttl.Seconds()),
		Expires:  expiresAt,
	})
	return expiresAt, nil
}

func (s *Server) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.isSecureCookieRequest(r),
		MaxAge:   -1,
		Expires:  time.Unix(0, 0).UTC(),
	})
}

func sanitizeDisplayName(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, ru := range raw {
		if ru < 0x20 || ru == 0x7f {
			continue
		}
		b.WriteRune(ru)
	}
	out := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(out) > maxDisplayNameRunes {
		runes := []rune(out)
		out = strings.TrimSpace(string(runes[:maxDisplayNameRunes]))
	}
	return out
}

func isValidLocalRole(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "admin":
		return "admin", true
	case "editor":
		return "editor", true
	case "viewer":
		return "viewer", true
	default:
		return "", false
	}
}

func writeAuthErrorCode(w http.ResponseWriter, status int, msg, code string) {
	writeJSON(w, status, map[string]string{
		"error": msg,
		"code":  code,
	})
}

func (s *Server) recordAuthAudit(r *http.Request, actor, authMethod, role, action, target string, status int) {
	if actor == "" {
		actor = "anonymous"
	}
	ev := domain.AuditEvent{
		Timestamp:   time.Now().UTC(),
		WorkspaceID: store.WorkspaceFromContext(r.Context()),
		Actor:       actor,
		AuthMethod:  authMethod,
		Role:        role,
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

// StartSessionPruner runs an hourly background loop that removes expired, idle, or revoked sessions.
func (s *Server) StartSessionPruner(ctx context.Context, logger *slog.Logger) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now := time.Now().UTC()
			idleCutoff := now.Add(-s.auth.LocalAuthConfig().ParseIdleTTL())
			pruned, err := s.repo.PruneExpiredSessions(ctx, now, idleCutoff)
			if err != nil {
				if logger != nil {
					logger.Warn("failed to prune expired sessions", "error", err)
				}
				continue
			}
			if pruned > 0 && logger != nil {
				logger.Debug("pruned expired local sessions", "count", pruned)
			}
		}
	}
}

func (s *Server) registerLocalAuthRoutes() {
	s.mux.HandleFunc("GET /api/auth/status", s.handleAuthStatus)
	s.mux.HandleFunc("POST /api/auth/setup", s.handleAuthSetup)
	s.mux.HandleFunc("POST /api/auth/login", s.handleAuthLogin)
	s.mux.HandleFunc("POST /api/auth/logout", s.handleAuthLogout)
	s.mux.HandleFunc("GET /api/auth/invites/{token}", s.handlePreviewInvite)
	s.mux.HandleFunc("POST /api/auth/invites/accept", s.handleAcceptInvite)

	s.mux.HandleFunc("GET /api/users", s.withRole(auth.RoleAdmin, s.handleListUsers))
	s.mux.HandleFunc("PATCH /api/users/{id}", s.withRole(auth.RoleAdmin, s.handleUpdateUser))
	s.mux.HandleFunc("DELETE /api/users/{id}", s.withRole(auth.RoleAdmin, s.handleDeleteUser))
	s.mux.HandleFunc("GET /api/users/invites", s.withRole(auth.RoleAdmin, s.handleListInvites))
	s.mux.HandleFunc("POST /api/users/invites", s.withRole(auth.RoleAdmin, s.handleCreateInvite))
	s.mux.HandleFunc("DELETE /api/users/invites/{id}", s.withRole(auth.RoleAdmin, s.handleRevokeInvite))
}

func (s *Server) checkAuthIPRateLimit(w http.ResponseWriter, r *http.Request) bool {
	if s.authIPLimiter != nil && !s.authIPLimiter.Allow(s.clientIP(r)) {
		s.metrics.rateLimitedTotal.Add(1)
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "too many authentication attempts; please try again later")
		return false
	}
	return true
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	localActive := s.isLocalAuthActive()
	writeJSON(w, http.StatusOK, map[string]any{
		"authEnabled":      s.auth.Enabled(),
		"localAuthEnabled": localActive,
		"setupRequired":    s.needsSetup(r.Context()),
		"playground":       s.playground,
	})
}

func (s *Server) handleAuthSetup(w http.ResponseWriter, r *http.Request) {
	if err := s.checkCSRF(r); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if !s.checkAuthIPRateLimit(w, r) {
		return
	}
	if !s.isLocalAuthActive() {
		writeAuthErrorCode(w, http.StatusConflict, "local authentication is disabled", "auth_disabled")
		return
	}

	if count, err := s.repo.CountUsers(r.Context()); err == nil && count > 0 {
		writeAuthErrorCode(w, http.StatusConflict, "instance is already initialized", "already_initialized")
		return
	}

	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Email       string `json:"email"`
		Password    string `json:"password"`
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	email, err := auth.NormalizeEmail(req.Email)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	pwHash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	userHex, err := generateRandomHex(12)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate user id")
		return
	}
	nowStr := time.Now().UTC().Format(authTimeLayout)
	user := domain.LocalUser{
		ID:           "usr_" + userHex,
		Email:        email,
		DisplayName:  sanitizeDisplayName(req.DisplayName),
		PasswordHash: pwHash,
		Role:         string(auth.RoleAdmin),
		Source:       "local",
		CreatedAt:    nowStr,
		UpdatedAt:    nowStr,
		LastLoginAt:  nowStr,
	}
	if err := s.repo.BootstrapFirstAdmin(r.Context(), user); err != nil {
		if errors.Is(err, store.ErrAlreadyInitialized) {
			writeAuthErrorCode(w, http.StatusConflict, "instance is already initialized", "already_initialized")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	expiresAt, err := s.issueSessionCookie(w, r, user)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	s.recordAuthAudit(r, user.Email, "session", user.Role, "auth.setup", user.ID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":      user,
		"role":      user.Role,
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	if err := s.checkCSRF(r); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if !s.checkAuthIPRateLimit(w, r) {
		return
	}
	if !s.isLocalAuthActive() {
		writeAuthErrorCode(w, http.StatusConflict, "local authentication is disabled", "auth_disabled")
		return
	}

	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}

	now := time.Now().UTC()
	email, emailErr := auth.NormalizeEmail(req.Email)
	if emailErr == nil {
		if allowed, retryAfter := s.emailFailures.Check(email, now); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			writeError(w, http.StatusTooManyRequests, "too many failed login attempts for this account; please try again later")
			return
		}
	}

	var user domain.LocalUser
	var lookupErr error
	if emailErr == nil {
		user, lookupErr = s.repo.GetUserByEmail(r.Context(), email)
	} else {
		lookupErr = store.ErrNotFound
	}

	hashToCheck := s.dummyPasswordHash
	userUsable := lookupErr == nil && user.DisabledAt == "" && user.PasswordHash != ""
	if userUsable {
		hashToCheck = user.PasswordHash
	}

	passwordOK := auth.VerifyPassword(req.Password, hashToCheck)
	if !userUsable || !passwordOK {
		if emailErr == nil {
			s.emailFailures.RecordFailure(email, now)
		}
		s.recordAuthAudit(r, email, "local", "", "auth.login.failed", email, http.StatusUnauthorized)
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}

	s.emailFailures.Clear(email)
	_ = s.repo.TouchUserLogin(r.Context(), user.ID, now)
	user.LastLoginAt = now.Format(authTimeLayout)

	expiresAt, err := s.issueSessionCookie(w, r, user)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	s.recordAuthAudit(r, user.Email, "session", user.Role, "auth.login", user.ID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":      user,
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	if err := s.checkCSRF(r); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}

	actor := "anonymous"
	role := ""
	if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
		if raw := strings.TrimSpace(cookie.Value); raw != "" {
			if p, ok := s.verifySessionToken(r.Context(), raw); ok {
				actor = p.Subject
				role = string(p.Role)
			}
			_ = s.repo.RevokeSessionByHash(r.Context(), auth.HashToken(raw))
		}
	}
	s.clearSessionCookie(w, r)
	s.recordAuthAudit(r, actor, "session", role, "auth.logout", actor, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "logged_out"})
}

func (s *Server) handlePreviewInvite(w http.ResponseWriter, r *http.Request) {
	if !s.checkAuthIPRateLimit(w, r) {
		return
	}
	if !s.isLocalAuthActive() {
		writeAuthErrorCode(w, http.StatusConflict, "local authentication is disabled", "auth_disabled")
		return
	}
	rawToken := strings.TrimSpace(r.PathValue("token"))
	if rawToken == "" {
		writeAuthErrorCode(w, http.StatusNotFound, "invite not found", "invite_not_found")
		return
	}
	inv, err := s.repo.GetInviteByTokenHash(r.Context(), auth.HashToken(rawToken))
	if err != nil {
		if errors.Is(err, store.ErrInviteNotFound) {
			writeAuthErrorCode(w, http.StatusNotFound, "invite not found", "invite_not_found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if inv.RevokedAt != "" {
		writeAuthErrorCode(w, http.StatusGone, "invite has been revoked", "invite_revoked")
		return
	}
	if inv.AcceptedAt != "" {
		writeAuthErrorCode(w, http.StatusGone, "invite has already been used", "invite_used")
		return
	}
	if inv.ExpiresAt <= time.Now().UTC().Format(authTimeLayout) {
		writeAuthErrorCode(w, http.StatusGone, "invite has expired", "invite_expired")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"valid":     true,
		"email":     inv.Email,
		"role":      inv.Role,
		"expiresAt": inv.ExpiresAt,
	})
}

func (s *Server) handleAcceptInvite(w http.ResponseWriter, r *http.Request) {
	if err := s.checkCSRF(r); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if !s.checkAuthIPRateLimit(w, r) {
		return
	}
	if !s.isLocalAuthActive() {
		writeAuthErrorCode(w, http.StatusConflict, "local authentication is disabled", "auth_disabled")
		return
	}

	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Token       string `json:"token"`
		Email       string `json:"email"`
		Password    string `json:"password"`
		DisplayName string `json:"displayName"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	rawToken := strings.TrimSpace(req.Token)
	if rawToken == "" {
		writeError(w, http.StatusBadRequest, "invite token is required")
		return
	}
	email, err := auth.NormalizeEmail(req.Email)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	pwHash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	userHex, err := generateRandomHex(12)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate user id")
		return
	}
	now := time.Now().UTC()
	user := domain.LocalUser{
		ID:           "usr_" + userHex,
		Email:        email,
		DisplayName:  sanitizeDisplayName(req.DisplayName),
		PasswordHash: pwHash,
	}
	created, err := s.repo.AcceptInviteAtomic(r.Context(), auth.HashToken(rawToken), user, now)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrInviteNotFound):
			writeAuthErrorCode(w, http.StatusNotFound, "invite not found", "invite_not_found")
		case errors.Is(err, store.ErrInviteRevoked):
			writeAuthErrorCode(w, http.StatusGone, "invite has been revoked", "invite_revoked")
		case errors.Is(err, store.ErrInviteUsed):
			writeAuthErrorCode(w, http.StatusGone, "invite has already been used", "invite_used")
		case errors.Is(err, store.ErrInviteExpired):
			writeAuthErrorCode(w, http.StatusGone, "invite has expired", "invite_expired")
		case errors.Is(err, store.ErrInviteInvalid):
			writeAuthErrorCode(w, http.StatusBadRequest, "email does not match the invitation", "invite_email_mismatch")
		case errors.Is(err, store.ErrEmailExists):
			writeAuthErrorCode(w, http.StatusConflict, "an account with this email already exists", "email_exists")
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}

	expiresAt, err := s.issueSessionCookie(w, r, created)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	s.recordAuthAudit(r, created.Email, "session", created.Role, "user.invite.accept", created.ID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":      created,
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

func (s *Server) requireLocalAuthAdmin(w http.ResponseWriter) bool {
	if !s.isLocalAuthActive() {
		writeAuthErrorCode(w, http.StatusConflict, "local authentication is disabled", "auth_disabled")
		return false
	}
	return true
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	users, err := s.repo.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}
	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		DisplayName *string   `json:"displayName"`
		Role        *string   `json:"role"`
		Workspaces  *[]string `json:"workspaces"`
		Disabled    *bool     `json:"disabled"`
		Password    *string   `json:"password"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}

	var patch store.UserUpdate
	if req.DisplayName != nil {
		dn := sanitizeDisplayName(*req.DisplayName)
		patch.DisplayName = &dn
	}
	if req.Role != nil {
		role, ok := isValidLocalRole(*req.Role)
		if !ok {
			writeError(w, http.StatusBadRequest, "role must be one of: viewer, editor, admin")
			return
		}
		patch.Role = &role
	}
	if req.Workspaces != nil {
		cleaned := make([]string, 0, len(*req.Workspaces))
		for _, ws := range *req.Workspaces {
			if trimmed := strings.TrimSpace(ws); trimmed != "" {
				cleaned = append(cleaned, trimmed)
			}
		}
		patch.Workspaces = &cleaned
	}
	disabling := false
	if req.Disabled != nil {
		if *req.Disabled {
			ts := time.Now().UTC().Format(authTimeLayout)
			patch.DisabledAt = &ts
			disabling = true
		} else {
			empty := ""
			patch.DisabledAt = &empty
		}
	}
	if req.Password != nil && *req.Password != "" {
		pwHash, err := auth.HashPassword(*req.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		patch.NewPasswordHash = &pwHash
	}

	updated, err := s.repo.UpdateUser(r.Context(), id, patch)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "user not found")
		case errors.Is(err, store.ErrLastAdmin):
			writeAuthErrorCode(w, http.StatusConflict, "cannot remove or demote the last active admin", "last_admin")
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}

	action := "user.update"
	if disabling {
		action = "user.disable"
	}
	s.recordAudit(r, action, id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing user id")
		return
	}
	if err := s.repo.DeleteUser(r.Context(), id); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "user not found")
		case errors.Is(err, store.ErrLastAdmin):
			writeAuthErrorCode(w, http.StatusConflict, "cannot remove or demote the last active admin", "last_admin")
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	s.recordAudit(r, "user.delete", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListInvites(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	invites, err := s.repo.ListInvites(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	body, err := readLimitedBodyN(w, r, 16<<10)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var req struct {
		Email      string   `json:"email"`
		Role       string   `json:"role"`
		Workspaces []string `json:"workspaces"`
		TTLHours   int      `json:"ttlHours"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}

	var email string
	if strings.TrimSpace(req.Email) != "" {
		norm, err := auth.NormalizeEmail(req.Email)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		email = norm
	}

	role := "viewer"
	if strings.TrimSpace(req.Role) != "" {
		validRole, ok := isValidLocalRole(req.Role)
		if !ok {
			writeError(w, http.StatusBadRequest, "role must be one of: viewer, editor, admin")
			return
		}
		role = validRole
	}

	if req.TTLHours < 0 {
		writeError(w, http.StatusBadRequest, "ttlHours must be non-negative")
		return
	}
	ttl := s.auth.LocalAuthConfig().ParseInviteTTL()
	if req.TTLHours > 0 {
		hours := req.TTLHours
		if hours > maxInviteTTLHours {
			hours = maxInviteTTLHours
		}
		ttl = time.Duration(hours) * time.Hour
	} else if ttl > maxInviteTTLHours*time.Hour {
		ttl = maxInviteTTLHours * time.Hour
	}

	rawBytes := make([]byte, 32)
	if _, err := rand.Read(rawBytes); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate invite token")
		return
	}
	rawToken := base64.RawURLEncoding.EncodeToString(rawBytes)
	now := time.Now().UTC()
	p, _ := r.Context().Value(principalContextKey{}).(auth.Principal)

	var workspaces []string
	for _, ws := range req.Workspaces {
		if trimmed := strings.TrimSpace(ws); trimmed != "" {
			workspaces = append(workspaces, trimmed)
		}
	}

	invHex, err := generateRandomHex(12)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate invite id")
		return
	}
	inv := domain.UserInvite{
		ID:         "inv_" + invHex,
		Email:      email,
		Role:       role,
		Workspaces: workspaces,
		TokenHash:  auth.HashToken(rawToken),
		CreatedBy:  p.Subject,
		CreatedAt:  now.Format(authTimeLayout),
		ExpiresAt:  now.Add(ttl).Format(authTimeLayout),
	}
	if err := s.repo.CreateInvite(r.Context(), inv); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "user.invite.create", inv.ID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"invite":     inv,
		"token":      rawToken,
		"invitePath": fmt.Sprintf("/?invite=%s", rawToken),
	})
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalAuthAdmin(w) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing invite id")
		return
	}
	if err := s.repo.RevokeInvite(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrInviteNotFound) {
			writeAuthErrorCode(w, http.StatusNotFound, "invite not found or already used/revoked", "invite_not_found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, "user.invite.revoke", id, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}
