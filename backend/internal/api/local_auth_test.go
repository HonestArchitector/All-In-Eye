package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func newTestLocalAuthServer(t *testing.T, cfg auth.Config) (*Server, *store.SQLiteStore, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "local_auth.db")
	repo, err := store.OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = repo.Close() })

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(cfg))
	if cfg.Enabled && cfg.LocalAuth.Enabled {
		srv.SetLocalAuthEnabled(true)
	}
	return srv, repo, dbPath
}

func newCSRFRequest(method, target, body string, cookies ...*http.Cookie) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Host = "app.example.local"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://app.example.local")
	req.Header.Set("X-AINE-CSRF", "1")
	req.RemoteAddr = "203.0.113.10:4000"
	for _, c := range cookies {
		req.AddCookie(c)
	}
	return req
}

func findCookie(rec *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, c := range rec.Result().Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestOpenModeLocalAuthDisabled(t *testing.T) {
	srv, _, _ := newTestLocalAuthServer(t, auth.Config{Enabled: false})

	recStatus := httptest.NewRecorder()
	srv.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "/api/auth/status", nil))
	if recStatus.Code != http.StatusOK {
		t.Fatalf("status endpoint returned %d", recStatus.Code)
	}
	var st map[string]any
	_ = json.Unmarshal(recStatus.Body.Bytes(), &st)
	if st["authEnabled"] != false || st["localAuthEnabled"] != false || st["setupRequired"] != false {
		t.Fatalf("unexpected open-mode /api/auth/status: %+v", st)
	}

	recMe := httptest.NewRecorder()
	srv.ServeHTTP(recMe, httptest.NewRequest(http.MethodGet, "/api/auth/me", nil))
	if recMe.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/auth/me in open mode, got %d", recMe.Code)
	}
	var me map[string]any
	_ = json.Unmarshal(recMe.Body.Bytes(), &me)
	if me["needsSetup"] != false || me["localAuthEnabled"] != false {
		t.Fatalf("unexpected open-mode /api/auth/me: %+v", me)
	}

	recUsers := httptest.NewRecorder()
	srv.ServeHTTP(recUsers, httptest.NewRequest(http.MethodGet, "/api/users", nil))
	if recUsers.Code != http.StatusConflict || !strings.Contains(recUsers.Body.String(), "auth_disabled") {
		t.Fatalf("expected 409 auth_disabled for /api/users, got %d: %s", recUsers.Code, recUsers.Body.String())
	}
}

func TestConcurrentSetupOnlyOneAdminSucceeds(t *testing.T) {
	srv, repo, _ := newTestLocalAuthServer(t, auth.Config{
		Enabled:   true,
		LocalAuth: auth.LocalAuthConfig{Enabled: true},
	})

	recStatus := httptest.NewRecorder()
	srv.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "/api/auth/status", nil))
	var st map[string]any
	_ = json.Unmarshal(recStatus.Body.Bytes(), &st)
	if st["setupRequired"] != true || st["localAuthEnabled"] != true {
		t.Fatalf("expected setupRequired=true, got %+v", st)
	}

	const workers = 5
	codes := make([]int, workers)
	bodies := make([]string, workers)
	var wg sync.WaitGroup
	start := make(chan struct{})

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			payload := `{"email":"admin` + string(rune('a'+idx)) + `@example.com","password":"super-secret-password-1","displayName":"Admin"}`
			req := newCSRFRequest(http.MethodPost, "/api/auth/setup", payload)
			req.RemoteAddr = "198.51.100." + string(rune('1'+idx)) + ":5000"
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)
			codes[idx] = rec.Code
			bodies[idx] = rec.Body.String()
		}(i)
	}
	close(start)
	wg.Wait()

	created, conflicts := 0, 0
	for i, code := range codes {
		switch code {
		case http.StatusCreated:
			created++
		case http.StatusConflict:
			conflicts++
			if !strings.Contains(bodies[i], "already_initialized") {
				t.Errorf("expected already_initialized code in 409 body, got %s", bodies[i])
			}
		default:
			t.Errorf("unexpected status code %d: %s", code, bodies[i])
		}
	}
	if created != 1 || conflicts != workers-1 {
		t.Fatalf("expected 1 created and %d conflicts, got created=%d conflicts=%d", workers-1, created, conflicts)
	}

	count, err := repo.CountUsers(context.Background())
	if err != nil || count != 1 {
		t.Fatalf("expected exactly 1 user in DB, got %d (err=%v)", count, err)
	}
}

func TestLoginCookieSecurityCSRFBearerPrecedenceAndLogout(t *testing.T) {
	srv, _, _ := newTestLocalAuthServer(t, auth.Config{
		Enabled:           true,
		TrustedProxyCIDRs: []string{"10.0.0.0/8"},
		LocalAuth: auth.LocalAuthConfig{
			Enabled:      true,
			CookieSecure: "auto",
		},
		Tokens: []auth.TokenEntry{
			{Name: "ci-token", Token: "valid-bearer-token", Role: "admin"},
		},
	})

	// Setup admin
	setupReq := newCSRFRequest(http.MethodPost, "/api/auth/setup", `{"email":"Admin@Example.com","password":"initial-admin-password","displayName":"Root Admin"}`)
	setupRec := httptest.NewRecorder()
	srv.ServeHTTP(setupRec, setupReq)
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup failed: %d %s", setupRec.Code, setupRec.Body.String())
	}

	// Wrong password returns generic 401
	badLogin := newCSRFRequest(http.MethodPost, "/api/auth/login", `{"email":"admin@example.com","password":"wrong-password-123"}`)
	badRec := httptest.NewRecorder()
	srv.ServeHTTP(badRec, badLogin)
	if badRec.Code != http.StatusUnauthorized || !strings.Contains(badRec.Body.String(), "invalid email or password") {
		t.Fatalf("expected generic 401, got %d %s", badRec.Code, badRec.Body.String())
	}

	// Non-existent user also returns identical generic 401
	missLogin := newCSRFRequest(http.MethodPost, "/api/auth/login", `{"email":"missing@example.com","password":"wrong-password-123"}`)
	missRec := httptest.NewRecorder()
	srv.ServeHTTP(missRec, missLogin)
	if missRec.Code != http.StatusUnauthorized || !strings.Contains(missRec.Body.String(), "invalid email or password") {
		t.Fatalf("expected generic 401 for unknown user, got %d %s", missRec.Code, missRec.Body.String())
	}

	// Spoofed X-Forwarded-Proto from untrusted IP must NOT mark cookie Secure
	untrustedReq := newCSRFRequest(http.MethodPost, "/api/auth/login", `{"email":"admin@example.com","password":"initial-admin-password"}`)
	untrustedReq.RemoteAddr = "203.0.113.55:1234"
	untrustedReq.Header.Set("X-Forwarded-Proto", "https")
	untrustedRec := httptest.NewRecorder()
	srv.ServeHTTP(untrustedRec, untrustedReq)
	if untrustedRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", untrustedRec.Code, untrustedRec.Body.String())
	}
	cUntrusted := findCookie(untrustedRec, auth.SessionCookieName)
	if cUntrusted == nil {
		t.Fatal("missing session cookie")
	}
	if !cUntrusted.HttpOnly || cUntrusted.SameSite != http.SameSiteLaxMode || cUntrusted.Secure {
		t.Fatalf("unexpected cookie attributes for untrusted proxy: %+v", cUntrusted)
	}
	if untrustedRec.Header().Get("Strict-Transport-Security") != "" {
		t.Fatalf("expected no HSTS header for spoofed X-Forwarded-Proto from untrusted IP")
	}

	// Trusted proxy sending X-Forwarded-Proto: https MUST mark cookie Secure
	trustedReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"email":"admin@example.com","password":"initial-admin-password"}`))
	trustedReq.Host = "app.example.local"
	trustedReq.RemoteAddr = "10.1.2.3:8080"
	trustedReq.Header.Set("Content-Type", "application/json")
	trustedReq.Header.Set("Origin", "https://app.example.local")
	trustedReq.Header.Set("X-Forwarded-Proto", "https")
	trustedReq.Header.Set("X-AINE-CSRF", "1")
	trustedReq.AddCookie(cUntrusted) // verify rotation revokes old cookie
	trustedRec := httptest.NewRecorder()
	srv.ServeHTTP(trustedRec, trustedReq)
	if trustedRec.Code != http.StatusOK {
		t.Fatalf("trusted proxy login failed: %d %s", trustedRec.Code, trustedRec.Body.String())
	}
	cTrusted := findCookie(trustedRec, auth.SessionCookieName)
	if cTrusted == nil || !cTrusted.Secure {
		t.Fatalf("expected Secure cookie behind trusted proxy, got %+v", cTrusted)
	}
	if trustedRec.Header().Get("Strict-Transport-Security") == "" {
		t.Fatalf("expected HSTS header behind trusted proxy with X-Forwarded-Proto: https")
	}

	// Authenticated /api/auth/me includes top-level displayName
	meReq := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	meReq.AddCookie(cTrusted)
	meRec := httptest.NewRecorder()
	srv.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/auth/me, got %d %s", meRec.Code, meRec.Body.String())
	}
	var meBody map[string]any
	if err := json.Unmarshal(meRec.Body.Bytes(), &meBody); err != nil {
		t.Fatalf("decode /api/auth/me: %v", err)
	}
	if meBody["displayName"] != "Root Admin" {
		t.Fatalf("expected top-level displayName 'Root Admin', got %#v", meBody["displayName"])
	}

	// Old cookie should be revoked after rotation
	oldMeReq := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	oldMeReq.AddCookie(cUntrusted)
	oldMeRec := httptest.NewRecorder()
	srv.ServeHTTP(oldMeRec, oldMeReq)
	if oldMeRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected rotated-out cookie to return 401, got %d", oldMeRec.Code)
	}

	// Invalid Authorization: Bearer header MUST NOT fall back to valid session cookie
	badBearerReq := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	badBearerReq.Header.Set("Authorization", "Bearer bogus-token")
	badBearerReq.AddCookie(cTrusted)
	badBearerRec := httptest.NewRecorder()
	srv.ServeHTTP(badBearerRec, badBearerReq)
	if badBearerRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected invalid Bearer to fail closed (401), not fall back to cookie, got %d", badBearerRec.Code)
	}

	// CSRF enforcement: mutating request with session cookie missing X-AINE-CSRF -> 403
	noCSRFReq := httptest.NewRequest(http.MethodPut, "/api/drafts/d-csrf", strings.NewReader(`{"name":"No CSRF"}`))
	noCSRFReq.Host = "app.example.local"
	noCSRFReq.Header.Set("Origin", "http://app.example.local")
	noCSRFReq.AddCookie(cTrusted)
	noCSRFRec := httptest.NewRecorder()
	srv.ServeHTTP(noCSRFRec, noCSRFReq)
	if noCSRFRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on missing CSRF header, got %d", noCSRFRec.Code)
	}

	// CSRF enforcement: cross-origin Origin -> 403
	badOriginReq := newCSRFRequest(http.MethodPut, "/api/drafts/d-csrf", `{"name":"Evil"}`, cTrusted)
	badOriginReq.Header.Set("Origin", "https://evil.example")
	badOriginRec := httptest.NewRecorder()
	srv.ServeHTTP(badOriginRec, badOriginReq)
	if badOriginRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-origin Origin, got %d", badOriginRec.Code)
	}

	// CSRF enforcement: Origin: null -> 403
	nullOriginReq := newCSRFRequest(http.MethodPut, "/api/drafts/d-csrf", `{"name":"Null"}`, cTrusted)
	nullOriginReq.Header.Set("Origin", "null")
	nullOriginRec := httptest.NewRecorder()
	srv.ServeHTTP(nullOriginRec, nullOriginReq)
	if nullOriginRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on Origin: null, got %d", nullOriginRec.Code)
	}

	// Valid CSRF + session cookie succeeds
	okSaveReq := newCSRFRequest(http.MethodPut, "/api/drafts/d-csrf", `{"name":"Valid CSRF"}`, cTrusted)
	okSaveRec := httptest.NewRecorder()
	srv.ServeHTTP(okSaveRec, okSaveReq)
	if okSaveRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid CSRF + session, got %d: %s", okSaveRec.Code, okSaveRec.Body.String())
	}

	// Bearer token mutating request does NOT require CSRF header
	bearerSaveReq := httptest.NewRequest(http.MethodPut, "/api/drafts/d-bearer", strings.NewReader(`{"name":"Bearer"}`))
	bearerSaveReq.Header.Set("Authorization", "Bearer valid-bearer-token")
	bearerSaveRec := httptest.NewRecorder()
	srv.ServeHTTP(bearerSaveRec, bearerSaveReq)
	if bearerSaveRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for Bearer mutation without CSRF header, got %d", bearerSaveRec.Code)
	}

	// Logout revokes session and clears cookie
	logoutReq := newCSRFRequest(http.MethodPost, "/api/auth/logout", "", cTrusted)
	logoutRec := httptest.NewRecorder()
	srv.ServeHTTP(logoutRec, logoutReq)
	if logoutRec.Code != http.StatusOK {
		t.Fatalf("logout failed: %d", logoutRec.Code)
	}
	afterLogout := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	afterLogout.AddCookie(cTrusted)
	afterRec := httptest.NewRecorder()
	srv.ServeHTTP(afterRec, afterLogout)
	if afterRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", afterRec.Code)
	}
}

func TestInvitesLifecycleParallelAcceptAndHashing(t *testing.T) {
	srv, repo, dbPath := newTestLocalAuthServer(t, auth.Config{
		Enabled:   true,
		LocalAuth: auth.LocalAuthConfig{Enabled: true},
	})

	// Bootstrap admin
	setupRec := httptest.NewRecorder()
	srv.ServeHTTP(setupRec, newCSRFRequest(http.MethodPost, "/api/auth/setup", `{"email":"admin@example.com","password":"initial-admin-password","displayName":"Admin"}`))
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup failed: %d", setupRec.Code)
	}
	adminCookie := findCookie(setupRec, auth.SessionCookieName)

	// Negative ttlHours -> 400 Bad Request
	negTTLRec := httptest.NewRecorder()
	srv.ServeHTTP(negTTLRec, newCSRFRequest(http.MethodPost, "/api/users/invites", `{"role":"viewer","ttlHours":-5}`, adminCookie))
	if negTTLRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for negative ttlHours, got %d %s", negTTLRec.Code, negTTLRec.Body.String())
	}

	// Create email-bound editor invite
	invRec := httptest.NewRecorder()
	srv.ServeHTTP(invRec, newCSRFRequest(http.MethodPost, "/api/users/invites", `{"email":"bob@example.com","role":"editor","workspaces":["payments"],"ttlHours":48}`, adminCookie))
	if invRec.Code != http.StatusCreated {
		t.Fatalf("create invite failed: %d %s", invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		Invite     domain.UserInvite `json:"invite"`
		Token      string            `json:"token"`
		InvitePath string            `json:"invitePath"`
	}
	if err := json.Unmarshal(invRec.Body.Bytes(), &invResp); err != nil {
		t.Fatalf("decode invite response: %v", err)
	}
	if invResp.Token == "" || !strings.HasPrefix(invResp.InvitePath, "/?invite=") {
		t.Fatalf("unexpected invite response: %+v", invResp)
	}

	// Verify DB stores ONLY SHA-256 hash, never raw token
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	defer func() { _ = rawDB.Close() }()
	var storedHash string
	if err := rawDB.QueryRow(`SELECT token_hash FROM user_invites WHERE id = ?`, invResp.Invite.ID).Scan(&storedHash); err != nil {
		t.Fatalf("query invite hash: %v", err)
	}
	if storedHash == invResp.Token || storedHash != auth.HashToken(invResp.Token) {
		t.Fatalf("expected SHA-256 hash in DB, got %q", storedHash)
	}

	// Unknown invite -> 404
	unkRec := httptest.NewRecorder()
	srv.ServeHTTP(unkRec, httptest.NewRequest(http.MethodGet, "/api/auth/invites/does-not-exist", nil))
	if unkRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown invite, got %d", unkRec.Code)
	}

	// Preview valid invite -> 200
	prevRec := httptest.NewRecorder()
	srv.ServeHTTP(prevRec, httptest.NewRequest(http.MethodGet, "/api/auth/invites/"+invResp.Token, nil))
	if prevRec.Code != http.StatusOK || !strings.Contains(prevRec.Body.String(), `"role":"editor"`) {
		t.Fatalf("expected valid preview, got %d %s", prevRec.Code, prevRec.Body.String())
	}

	// Email mismatch -> 400
	mismatchRec := httptest.NewRecorder()
	srv.ServeHTTP(mismatchRec, newCSRFRequest(http.MethodPost, "/api/auth/invites/accept", `{"token":"`+invResp.Token+`","email":"eve@example.com","password":"eve-password-123"}`))
	if mismatchRec.Code != http.StatusBadRequest || !strings.Contains(mismatchRec.Body.String(), "invite_email_mismatch") {
		t.Fatalf("expected 400 invite_email_mismatch, got %d %s", mismatchRec.Code, mismatchRec.Body.String())
	}

	// Parallel accept: exactly 1 succeeds, others get 410 invite_used
	const racers = 4
	codes := make([]int, racers)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < racers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			body := `{"token":"` + invResp.Token + `","email":"bob@example.com","password":"bob-strong-password","displayName":"Bob","role":"admin"}`
			req := newCSRFRequest(http.MethodPost, "/api/auth/invites/accept", body)
			req.RemoteAddr = "198.51.100." + string(rune('1'+idx)) + ":6000"
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)
			codes[idx] = rec.Code
		}(i)
	}
	close(start)
	wg.Wait()

	okCount, goneCount := 0, 0
	for _, c := range codes {
		if c == http.StatusCreated {
			okCount++
		} else if c == http.StatusGone {
			goneCount++
		}
	}
	if okCount != 1 || goneCount != racers-1 {
		t.Fatalf("expected 1x201 and %dx410, got codes=%v", racers-1, codes)
	}

	// Ensure caller-supplied role=admin was ignored and invite role=editor enforced
	bob, err := repo.GetUserByEmail(context.Background(), "bob@example.com")
	if err != nil || bob.Role != "editor" || len(bob.Workspaces) != 1 || bob.Workspaces[0] != "payments" {
		t.Fatalf("invite role/workspaces not enforced: %+v (err=%v)", bob, err)
	}

	// Preview used invite -> 410 invite_used
	usedRec := httptest.NewRecorder()
	srv.ServeHTTP(usedRec, httptest.NewRequest(http.MethodGet, "/api/auth/invites/"+invResp.Token, nil))
	if usedRec.Code != http.StatusGone || !strings.Contains(usedRec.Body.String(), "invite_used") {
		t.Fatalf("expected 410 invite_used, got %d %s", usedRec.Code, usedRec.Body.String())
	}

	// Create and revoke an invite -> 410 invite_revoked
	inv2Rec := httptest.NewRecorder()
	srv.ServeHTTP(inv2Rec, newCSRFRequest(http.MethodPost, "/api/users/invites", `{"role":"viewer"}`, adminCookie))
	var inv2 struct {
		Invite domain.UserInvite `json:"invite"`
		Token  string            `json:"token"`
	}
	_ = json.Unmarshal(inv2Rec.Body.Bytes(), &inv2)
	revRec := httptest.NewRecorder()
	srv.ServeHTTP(revRec, newCSRFRequest(http.MethodDelete, "/api/users/invites/"+inv2.Invite.ID, "", adminCookie))
	if revRec.Code != http.StatusOK {
		t.Fatalf("revoke invite failed: %d", revRec.Code)
	}
	revPrevRec := httptest.NewRecorder()
	srv.ServeHTTP(revPrevRec, httptest.NewRequest(http.MethodGet, "/api/auth/invites/"+inv2.Token, nil))
	if revPrevRec.Code != http.StatusGone || !strings.Contains(revPrevRec.Body.String(), "invite_revoked") {
		t.Fatalf("expected 410 invite_revoked, got %d %s", revPrevRec.Code, revPrevRec.Body.String())
	}

	// Expired invite -> 410 invite_expired
	expToken := "expired-raw-token-abc"
	now := time.Now().UTC()
	if err := repo.CreateInvite(context.Background(), domain.UserInvite{
		ID:        "inv_expired",
		Role:      "viewer",
		TokenHash: auth.HashToken(expToken),
		CreatedAt: now.Add(-2 * time.Hour).Format(authTimeLayout),
		ExpiresAt: now.Add(-1 * time.Hour).Format(authTimeLayout),
	}); err != nil {
		t.Fatalf("create expired invite: %v", err)
	}
	expRec := httptest.NewRecorder()
	srv.ServeHTTP(expRec, httptest.NewRequest(http.MethodGet, "/api/auth/invites/"+expToken, nil))
	if expRec.Code != http.StatusGone || !strings.Contains(expRec.Body.String(), "invite_expired") {
		t.Fatalf("expected 410 invite_expired, got %d %s", expRec.Code, expRec.Body.String())
	}
}

func TestLastAdminProtectionAndDisableRevokesSessions(t *testing.T) {
	srv, repo, _ := newTestLocalAuthServer(t, auth.Config{
		Enabled:   true,
		LocalAuth: auth.LocalAuthConfig{Enabled: true},
	})

	// Setup first admin
	setupRec := httptest.NewRecorder()
	srv.ServeHTTP(setupRec, newCSRFRequest(http.MethodPost, "/api/auth/setup", `{"email":"admin1@example.com","password":"initial-admin-password","displayName":"Admin 1"}`))
	var setupResp struct {
		User domain.LocalUser `json:"user"`
	}
	_ = json.Unmarshal(setupRec.Body.Bytes(), &setupResp)
	admin1Cookie := findCookie(setupRec, auth.SessionCookieName)

	// Cannot demote, disable, or delete last active admin -> 409 last_admin
	demoteRec := httptest.NewRecorder()
	srv.ServeHTTP(demoteRec, newCSRFRequest(http.MethodPatch, "/api/users/"+setupResp.User.ID, `{"role":"editor"}`, admin1Cookie))
	if demoteRec.Code != http.StatusConflict || !strings.Contains(demoteRec.Body.String(), "last_admin") {
		t.Fatalf("expected 409 last_admin on demote, got %d %s", demoteRec.Code, demoteRec.Body.String())
	}
	disableRec := httptest.NewRecorder()
	srv.ServeHTTP(disableRec, newCSRFRequest(http.MethodPatch, "/api/users/"+setupResp.User.ID, `{"disabled":true}`, admin1Cookie))
	if disableRec.Code != http.StatusConflict || !strings.Contains(disableRec.Body.String(), "last_admin") {
		t.Fatalf("expected 409 last_admin on disable, got %d %s", disableRec.Code, disableRec.Body.String())
	}
	deleteRec := httptest.NewRecorder()
	srv.ServeHTTP(deleteRec, newCSRFRequest(http.MethodDelete, "/api/users/"+setupResp.User.ID, "", admin1Cookie))
	if deleteRec.Code != http.StatusConflict || !strings.Contains(deleteRec.Body.String(), "last_admin") {
		t.Fatalf("expected 409 last_admin on delete, got %d %s", deleteRec.Code, deleteRec.Body.String())
	}

	// Invite and accept a second admin
	invRec := httptest.NewRecorder()
	srv.ServeHTTP(invRec, newCSRFRequest(http.MethodPost, "/api/users/invites", `{"email":"admin2@example.com","role":"admin"}`, admin1Cookie))
	var inv struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(invRec.Body.Bytes(), &inv)
	accRec := httptest.NewRecorder()
	srv.ServeHTTP(accRec, newCSRFRequest(http.MethodPost, "/api/auth/invites/accept", `{"token":"`+inv.Token+`","email":"admin2@example.com","password":"second-admin-password"}`))
	var accResp struct {
		User domain.LocalUser `json:"user"`
	}
	_ = json.Unmarshal(accRec.Body.Bytes(), &accResp)
	admin2Cookie := findCookie(accRec, auth.SessionCookieName)

	// Disabling admin2 immediately invalidates admin2's active session
	dis2Rec := httptest.NewRecorder()
	srv.ServeHTTP(dis2Rec, newCSRFRequest(http.MethodPatch, "/api/users/"+accResp.User.ID, `{"disabled":true}`, admin1Cookie))
	if dis2Rec.Code != http.StatusOK {
		t.Fatalf("disable admin2 failed: %d %s", dis2Rec.Code, dis2Rec.Body.String())
	}
	check2 := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	check2.AddCookie(admin2Cookie)
	check2Rec := httptest.NewRecorder()
	srv.ServeHTTP(check2Rec, check2)
	if check2Rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected disabled user session to return 401 immediately, got %d", check2Rec.Code)
	}

	// Race disabling admin2 back to active vs checking store LastAdmin directly
	empty := ""
	if _, err := repo.UpdateUser(context.Background(), accResp.User.ID, store.UserUpdate{DisabledAt: &empty}); err != nil {
		t.Fatalf("re-enable admin2: %v", err)
	}
	var wg sync.WaitGroup
	disabledOK := make(chan bool, 2)
	for _, uid := range []string{setupResp.User.ID, accResp.User.ID} {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			nowStr := time.Now().UTC().Format(authTimeLayout)
			_, err := repo.UpdateUser(context.Background(), id, store.UserUpdate{DisabledAt: &nowStr})
			disabledOK <- err == nil
		}(uid)
	}
	wg.Wait()
	close(disabledOK)
	succeeded := 0
	for ok := range disabledOK {
		if ok {
			succeeded++
		}
	}
	if succeeded != 1 {
		t.Fatalf("expected exactly 1 admin disable to succeed in race, got %d", succeeded)
	}
}

func TestLoginBruteForceRateLimit(t *testing.T) {
	srv, _, _ := newTestLocalAuthServer(t, auth.Config{
		Enabled:   true,
		LocalAuth: auth.LocalAuthConfig{Enabled: true},
	})

	// Setup user
	setupRec := httptest.NewRecorder()
	srv.ServeHTTP(setupRec, newCSRFRequest(http.MethodPost, "/api/auth/setup", `{"email":"victim@example.com","password":"victim-strong-password"}`))
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup failed: %d", setupRec.Code)
	}

	// 5 failed attempts across distinct IPs trigger per-email 429 + Retry-After
	for i := 0; i < 5; i++ {
		req := newCSRFRequest(http.MethodPost, "/api/auth/login", `{"email":"victim@example.com","password":"wrong-password-123"}`)
		req.RemoteAddr = "198.51.100." + string(rune('1'+i)) + ":9000"
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d", i+1, rec.Code)
		}
	}
	lockedReq := newCSRFRequest(http.MethodPost, "/api/auth/login", `{"email":"victim@example.com","password":"victim-strong-password"}`)
	lockedReq.RemoteAddr = "198.51.100.99:9000"
	lockedRec := httptest.NewRecorder()
	srv.ServeHTTP(lockedRec, lockedReq)
	if lockedRec.Code != http.StatusTooManyRequests || lockedRec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After after 5 failures, got %d (Retry-After=%q)", lockedRec.Code, lockedRec.Header().Get("Retry-After"))
	}

	// Ensure bounded rate limiter evicts properly when full
	rl := newBoundedRateLimiter(1, 1, 3)
	for _, key := range []string{"a", "b", "c", "d", "e"} {
		_ = rl.Allow(key)
	}
	rl.mu.Lock()
	if len(rl.buckets) > 3 {
		rl.mu.Unlock()
		t.Fatalf("expected bounded rate limiter <= 3 buckets, got %d", len(rl.buckets))
	}
	rl.mu.Unlock()
}
