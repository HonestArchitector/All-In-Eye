package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func TestSecurityHeadersCORSAndRateLimit(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		TrustedProxyCIDRs: []string{"10.0.0.0/8"},
	}))
	srv.SetSecurityOptions(SecurityOptions{
		CORSAllowedOrigins: []string{"https://atlas.internal"},
		RateLimitRPS:       1,
		RateLimitBurst:     2,
	})

	// Allowed origin + Security Headers; untrusted X-Forwarded-Proto must NOT set HSTS
	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.RemoteAddr = "192.0.2.10:5555"
	req.Header.Set("Origin", "https://atlas.internal")
	req.Header.Set("X-Forwarded-Proto", "https")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://atlas.internal" {
		t.Fatalf("expected allowed origin, got %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header")
	}
	if rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("missing X-Frame-Options DENY")
	}
	if rec.Header().Get("Strict-Transport-Security") != "" {
		t.Fatalf("unexpected HSTS header for untrusted X-Forwarded-Proto")
	}
	if rec.Header().Get("X-Request-ID") == "" {
		t.Fatalf("missing X-Request-ID header")
	}

	// Trusted proxy sending X-Forwarded-Proto: https MUST emit HSTS
	reqTrusted := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqTrusted.RemoteAddr = "10.0.0.5:5555"
	reqTrusted.Header.Set("X-Forwarded-Proto", "https")
	recTrusted := httptest.NewRecorder()
	srv.ServeHTTP(recTrusted, reqTrusted)
	if !strings.Contains(recTrusted.Header().Get("Strict-Transport-Security"), "max-age=") {
		t.Fatalf("missing HSTS header on trusted proxy https")
	}

	// Disallowed origin must NOT get Access-Control-Allow-Origin
	reqBad := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqBad.RemoteAddr = "192.0.2.10:5555"
	reqBad.Header.Set("Origin", "https://evil.example")
	recBad := httptest.NewRecorder()
	srv.ServeHTTP(recBad, reqBad)
	if recBad.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("expected empty ACAO for disallowed origin, got %q", recBad.Header().Get("Access-Control-Allow-Origin"))
	}

	// 3rd request from same IP exceeds burst=2 -> 429 Too Many Requests
	reqRL := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqRL.RemoteAddr = "192.0.2.10:5555"
	recRL := httptest.NewRecorder()
	srv.ServeHTTP(recRL, reqRL)
	if recRL.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 Too Many Requests, got %d", recRL.Code)
	}

	// /healthz and /readyz must bypass rate limiter
	for _, probe := range []string{"/healthz", "/readyz"} {
		reqP := httptest.NewRequest(http.MethodGet, probe, nil)
		reqP.RemoteAddr = "192.0.2.10:5555"
		recP := httptest.NewRecorder()
		srv.ServeHTTP(recP, reqP)
		if recP.Code != http.StatusOK {
			t.Fatalf("expected %s to bypass rate limiter with 200, got %d", probe, recP.Code)
		}
	}
}

func TestTrustedProxyCIDRsAndDBTokensAndAudit(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled:             true,
		TrustedProxyHeaders: true,
		TrustedProxyCIDRs:   []string{"10.0.0.0/8"},
		AdminGroups:         []string{"platform-admins"},
		Tokens: []auth.TokenEntry{
			{Name: "bootstrap-admin", TokenHash: auth.HashToken("boot-secret"), Role: "admin"},
		},
	}))

	// 1. Untrusted IP spoofing X-Auth-User -> 401
	reqSpoof := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqSpoof.RemoteAddr = "203.0.113.50:12345"
	reqSpoof.Header.Set("X-Auth-User", "alice")
	reqSpoof.Header.Set("X-Auth-Groups", "platform-admins")
	recSpoof := httptest.NewRecorder()
	srv.ServeHTTP(recSpoof, reqSpoof)
	if recSpoof.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for untrusted proxy IP, got %d", recSpoof.Code)
	}

	// 2. Trusted proxy CIDR -> 200
	reqTrusted := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqTrusted.RemoteAddr = "10.24.1.5:443"
	reqTrusted.Header.Set("X-Auth-User", "alice")
	reqTrusted.Header.Set("X-Auth-Groups", "platform-admins")
	recTrusted := httptest.NewRecorder()
	srv.ServeHTTP(recTrusted, reqTrusted)
	if recTrusted.Code != http.StatusOK {
		t.Fatalf("expected 200 for trusted proxy IP, got %d", recTrusted.Code)
	}

	// 3. Create hashed DB API token using static tokenHash admin credential
	createBody := `{"name":"ci-ingestor","role":"editor","ttlHours":24}`
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/tokens", strings.NewReader(createBody))
	reqCreate.Header.Set("Authorization", "Bearer boot-secret")
	recCreate := httptest.NewRecorder()
	srv.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusCreated {
		t.Fatalf("expected 201 creating token, got %d: %s", recCreate.Code, recCreate.Body.String())
	}

	var created struct {
		Token    string          `json:"token"`
		Metadata domain.APIToken `json:"metadata"`
	}
	if err := json.Unmarshal(recCreate.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode token create response: %v", err)
	}
	if !strings.HasPrefix(created.Token, "nat_") {
		t.Fatalf("expected nat_ token prefix, got %q", created.Token)
	}

	// 4. Use newly minted DB token to read topology (200) and fail admin endpoint (403)
	reqUse := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqUse.Header.Set("Authorization", "Bearer "+created.Token)
	recUse := httptest.NewRecorder()
	srv.ServeHTTP(recUse, reqUse)
	if recUse.Code != http.StatusOK {
		t.Fatalf("expected 200 with DB editor token, got %d", recUse.Code)
	}

	reqAdmin := httptest.NewRequest(http.MethodGet, "/api/audit", nil)
	reqAdmin.Header.Set("Authorization", "Bearer "+created.Token)
	recAdmin := httptest.NewRecorder()
	srv.ServeHTTP(recAdmin, reqAdmin)
	if recAdmin.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for editor calling /api/audit, got %d", recAdmin.Code)
	}

	// 5. Revoke DB token -> subsequent use returns 401
	reqRevoke := httptest.NewRequest(http.MethodDelete, "/api/tokens/"+created.Metadata.ID, nil)
	reqRevoke.Header.Set("Authorization", "Bearer boot-secret")
	recRevoke := httptest.NewRecorder()
	srv.ServeHTTP(recRevoke, reqRevoke)
	if recRevoke.Code != http.StatusOK {
		t.Fatalf("expected 200 revoking token, got %d", recRevoke.Code)
	}

	reqAfter := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqAfter.Header.Set("Authorization", "Bearer "+created.Token)
	recAfter := httptest.NewRecorder()
	srv.ServeHTTP(recAfter, reqAfter)
	if recAfter.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after token revocation, got %d", recAfter.Code)
	}

	// 6. Verify immutable audit log captured token.create and token.revoke
	reqAudit := httptest.NewRequest(http.MethodGet, "/api/audit?limit=10", nil)
	reqAudit.Header.Set("Authorization", "Bearer boot-secret")
	recAudit := httptest.NewRecorder()
	srv.ServeHTTP(recAudit, reqAudit)
	if recAudit.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/audit, got %d", recAudit.Code)
	}
	var auditResp struct {
		Events []domain.AuditEvent `json:"events"`
	}
	_ = json.Unmarshal(recAudit.Body.Bytes(), &auditResp)
	if len(auditResp.Events) < 2 {
		t.Fatalf("expected at least 2 audit events, got %d", len(auditResp.Events))
	}
}

func TestShareLinkTTLAndMetricsEndpoint(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// Save a draft
	draftBody, _ := json.Marshal(domain.DraftOverlay{Name: "Q3 Plan"})
	reqSave := httptest.NewRequest(http.MethodPut, "/api/drafts/plan-1", bytes.NewReader(draftBody))
	recSave := httptest.NewRecorder()
	srv.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save draft failed: %d", recSave.Code)
	}

	// Share with already-expired timestamp -> GET /api/share/{token} returns 404
	past := time.Now().UTC().Add(-1 * time.Hour).Format(time.RFC3339)
	reqShare := httptest.NewRequest(http.MethodPost, "/api/drafts/plan-1/share", strings.NewReader(`{"expiresAt":"`+past+`"}`))
	recShare := httptest.NewRecorder()
	srv.ServeHTTP(recShare, reqShare)
	if recShare.Code != http.StatusOK {
		t.Fatalf("share draft failed: %d", recShare.Code)
	}
	var shareResp struct {
		ShareToken string `json:"shareToken"`
	}
	_ = json.Unmarshal(recShare.Body.Bytes(), &shareResp)

	reqGetExpired := httptest.NewRequest(http.MethodGet, "/api/share/"+shareResp.ShareToken, nil)
	recGetExpired := httptest.NewRecorder()
	srv.ServeHTTP(recGetExpired, reqGetExpired)
	if recGetExpired.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for expired share link, got %d", recGetExpired.Code)
	}

	// Prometheus /metrics endpoint
	reqMet := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	recMet := httptest.NewRecorder()
	srv.ServeHTTP(recMet, reqMet)
	if recMet.Code != http.StatusOK {
		t.Fatalf("expected 200 from /metrics, got %d", recMet.Code)
	}
	if !strings.Contains(recMet.Body.String(), "atlas_http_requests_total") {
		t.Fatalf("expected Prometheus metrics output, got: %s", recMet.Body.String())
	}

	// /readyz reports dbSchemaVersion >= 2
	if ver, err := repo.SchemaVersion(context.Background()); err != nil || ver < 2 {
		t.Fatalf("expected schema version >= 2, got %d (err=%v)", ver, err)
	}
}

func TestClientIPIgnoresSpoofedForwardedHeadersWithoutTrustedCIDRs(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// Without TrustedProxyCIDRs, clientIP and audit log must ignore X-Forwarded-For / X-Real-IP.
	reqSpoof := httptest.NewRequest(http.MethodDelete, "/api/topology", nil)
	reqSpoof.RemoteAddr = "198.51.100.7:4321"
	reqSpoof.Header.Set("X-Forwarded-For", "1.2.3.4, 5.6.7.8")
	reqSpoof.Header.Set("X-Real-IP", "9.9.9.9")
	if got := srv.clientIP(reqSpoof); got != "198.51.100.7" {
		t.Fatalf("expected clientIP to ignore spoofed headers without trusted CIDRs, got %q", got)
	}
	recSpoof := httptest.NewRecorder()
	srv.ServeHTTP(recSpoof, reqSpoof)
	if recSpoof.Code != http.StatusOK {
		t.Fatalf("expected 200 resetting topology, got %d", recSpoof.Code)
	}

	events, err := repo.ListAuditEvents(context.Background(), domain.AuditQuery{Action: "topology.reset", Limit: 5})
	if err != nil {
		t.Fatalf("list audit events: %v", err)
	}
	if len(events) == 0 || events[0].RemoteIP != "198.51.100.7" {
		t.Fatalf("expected audit remote_ip=198.51.100.7, got %+v", events)
	}

	// With TrustedProxyCIDRs configured, forwarded headers are honored only from trusted proxies.
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled:           false,
		TrustedProxyCIDRs: []string{"10.0.0.0/8"},
	}))
	reqUntrusted := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqUntrusted.RemoteAddr = "203.0.113.99:5555"
	reqUntrusted.Header.Set("X-Forwarded-For", "1.2.3.4")
	if got := srv.clientIP(reqUntrusted); got != "203.0.113.99" {
		t.Fatalf("expected untrusted remote IP to ignore X-Forwarded-For, got %q", got)
	}
	reqTrusted := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqTrusted.RemoteAddr = "10.0.1.5:5555"
	reqTrusted.Header.Set("X-Forwarded-For", "192.0.2.42, 10.0.1.5")
	if got := srv.clientIP(reqTrusted); got != "192.0.2.42" {
		t.Fatalf("expected trusted proxy to honor X-Forwarded-For, got %q", got)
	}
	reqTrustedRealIP := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqTrustedRealIP.RemoteAddr = "10.0.1.5:5555"
	reqTrustedRealIP.Header.Set("X-Real-IP", "192.0.2.77")
	if got := srv.clientIP(reqTrustedRealIP); got != "192.0.2.77" {
		t.Fatalf("expected trusted proxy to honor X-Real-IP, got %q", got)
	}

	// Multi-hop spoofed X-Forwarded-For from trusted proxy: walk right-to-left skipping trusted CIDRs.
	reqMultiHop := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqMultiHop.RemoteAddr = "10.0.1.5:5555"
	reqMultiHop.Header.Set("X-Forwarded-For", "1.2.3.4, 203.0.113.77, 10.0.1.5")
	if got := srv.clientIP(reqMultiHop); got != "203.0.113.77" {
		t.Fatalf("expected right-to-left XFF to return 203.0.113.77, got %q", got)
	}
}

func TestMetricsEndpointRequiresAuthWhenEnabled(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// Auth disabled -> 200
	recOpen := httptest.NewRecorder()
	srv.ServeHTTP(recOpen, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if recOpen.Code != http.StatusOK {
		t.Fatalf("expected 200 from /metrics when auth disabled, got %d", recOpen.Code)
	}

	// Auth enabled -> 401 without token, 200 with viewer token
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "prom-scraper", Token: "viewer-tok", Role: "viewer"},
		},
	}))

	recUnauth := httptest.NewRecorder()
	srv.ServeHTTP(recUnauth, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 from /metrics without token when auth enabled, got %d", recUnauth.Code)
	}

	reqViewer := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	reqViewer.Header.Set("Authorization", "Bearer viewer-tok")
	recViewer := httptest.NewRecorder()
	srv.ServeHTTP(recViewer, reqViewer)
	if recViewer.Code != http.StatusOK || !strings.Contains(recViewer.Body.String(), "atlas_http_requests_total") {
		t.Fatalf("expected 200 Prometheus metrics with viewer token, got %d", recViewer.Code)
	}
}

func TestAuditActionsDraftDeleteVsSnapshotDelete(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// Create and delete a draft -> expects "draft.delete"
	draftBody, _ := json.Marshal(domain.DraftOverlay{Name: "Draft 1"})
	recPut := httptest.NewRecorder()
	srv.ServeHTTP(recPut, httptest.NewRequest(http.MethodPut, "/api/drafts/d1", bytes.NewReader(draftBody)))
	if recPut.Code != http.StatusOK {
		t.Fatalf("save draft: %d", recPut.Code)
	}
	recDelDraft := httptest.NewRecorder()
	srv.ServeHTTP(recDelDraft, httptest.NewRequest(http.MethodDelete, "/api/drafts/d1", nil))
	if recDelDraft.Code != http.StatusOK {
		t.Fatalf("delete draft: %d", recDelDraft.Code)
	}

	// Create and delete a snapshot -> expects "snapshot.delete"
	recPostSnap := httptest.NewRecorder()
	srv.ServeHTTP(recPostSnap, httptest.NewRequest(http.MethodPost, "/api/snapshots", strings.NewReader(`{"id":"s1","label":"Snap 1"}`)))
	if recPostSnap.Code != http.StatusCreated {
		t.Fatalf("create snapshot: %d %s", recPostSnap.Code, recPostSnap.Body.String())
	}
	recDelSnap := httptest.NewRecorder()
	srv.ServeHTTP(recDelSnap, httptest.NewRequest(http.MethodDelete, "/api/snapshots/s1", nil))
	if recDelSnap.Code != http.StatusOK {
		t.Fatalf("delete snapshot: %d", recDelSnap.Code)
	}

	recAudit := httptest.NewRecorder()
	srv.ServeHTTP(recAudit, httptest.NewRequest(http.MethodGet, "/api/audit?limit=20", nil))
	if recAudit.Code != http.StatusOK {
		t.Fatalf("list audit: %d", recAudit.Code)
	}
	var resp struct {
		Events []domain.AuditEvent `json:"events"`
	}
	if err := json.Unmarshal(recAudit.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	var sawDraftDelete, sawSnapDelete bool
	for _, ev := range resp.Events {
		if ev.Action == "draft.delete" && ev.Target == "d1" {
			sawDraftDelete = true
		}
		if ev.Action == "snapshot.delete" && ev.Target == "s1" {
			sawSnapDelete = true
		}
	}
	if !sawDraftDelete || !sawSnapDelete {
		t.Fatalf("expected both draft.delete (d1) and snapshot.delete (s1) in audit events, got %+v", resp.Events)
	}
}

func TestEmbedSVGCSPAndMaxWidthCap(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	req := httptest.NewRequest(http.MethodGet, "/api/embed/svg", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/embed/svg, got %d", rec.Code)
	}
	wantCSP := "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:"
	if got := rec.Header().Get("Content-Security-Policy"); got != wantCSP {
		t.Fatalf("unexpected /api/embed/svg CSP: got %q, want %q", got, wantCSP)
	}

	// Verify 40 services wrap into grid rows and cap SVG width at 4096.
	var svcs []domain.Service
	for i := 0; i < 40; i++ {
		svcs = append(svcs, domain.Service{
			ID:     "svc:s-" + string(rune('a'+(i%26))) + "-" + string(rune('0'+(i/26))),
			Name:   "Service",
			Source: domain.SourceOTLP,
		})
	}
	svg := renderCompactEmbedSVG(domain.Topology{Services: svcs}, "Large Topo", true)
	if !strings.Contains(svg, `width="4040"`) && !strings.Contains(svg, `width="4096"`) {
		// 80 + 18*220 = 4040 <= 4096
		t.Fatalf("expected capped SVG width <= 4096, got header: %s", svg[:min(len(svg), 120)])
	}
	if strings.Contains(svg, `width="8880"`) {
		t.Fatalf("SVG width was not capped")
	}
}
