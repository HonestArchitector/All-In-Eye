package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRoleHierarchy(t *testing.T) {
	if !RoleAdmin.Allows(RoleViewer) || !RoleAdmin.Allows(RoleEditor) || !RoleAdmin.Allows(RoleAdmin) {
		t.Fatalf("admin should allow all roles")
	}
	if !RoleEditor.Allows(RoleViewer) || !RoleEditor.Allows(RoleEditor) || RoleEditor.Allows(RoleAdmin) {
		t.Fatalf("editor hierarchy mismatch")
	}
	if !RoleViewer.Allows(RoleViewer) || RoleViewer.Allows(RoleEditor) {
		t.Fatalf("viewer hierarchy mismatch")
	}
}

func TestAuthenticatorDisabledReturnsLocalAdmin(t *testing.T) {
	a := NewAuthenticator(Config{Enabled: false})
	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	p, err := a.Authenticate(req)
	if err != nil {
		t.Fatalf("expected no error when auth disabled, got %v", err)
	}
	if p.Role != RoleAdmin || p.AuthMethod != "none" {
		t.Fatalf("unexpected principal: %+v", p)
	}
}

func TestAuthenticatorStaticTokenAndWorkspaceScope(t *testing.T) {
	a := NewAuthenticator(Config{
		Enabled: true,
		Tokens: []TokenEntry{
			{Name: "ci-bot", Token: "secret-editor", Role: "editor", Workspaces: []string{"payments"}},
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	if _, err := a.Authenticate(req); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized without credentials, got %v", err)
	}

	req.Header.Set("Authorization", "Bearer secret-editor")
	p, err := a.Authenticate(req)
	if err != nil {
		t.Fatalf("expected valid token auth, got %v", err)
	}
	if p.Subject != "ci-bot" || p.Role != RoleEditor {
		t.Fatalf("unexpected principal: %+v", p)
	}
	if !p.AllowsWorkspace("payments") || p.AllowsWorkspace("default") {
		t.Fatalf("workspace scope mismatch for %+v", p)
	}
}

func TestAuthenticatorHS256JWT(t *testing.T) {
	secret := "super-secret-signing-key-32bytes!"
	a := NewAuthenticator(Config{
		Enabled:   true,
		JWTSecret: secret,
	})

	validTok := SignHS256JWT(secret, "alice", "alice@acme.io", RoleEditor, []string{"default"}, time.Now().Add(time.Hour))
	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.Header.Set("Authorization", "Bearer "+validTok)
	p, err := a.Authenticate(req)
	if err != nil {
		t.Fatalf("expected valid JWT, got %v", err)
	}
	if p.Subject != "alice" || p.Email != "alice@acme.io" || p.Role != RoleEditor {
		t.Fatalf("unexpected JWT principal: %+v", p)
	}

	expiredTok := SignHS256JWT(secret, "alice", "", RoleAdmin, nil, time.Now().Add(-time.Minute))
	reqExp := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqExp.Header.Set("Authorization", "Bearer "+expiredTok)
	if _, err := a.Authenticate(reqExp); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for expired JWT, got %v", err)
	}

	// Reject JWT missing exp
	noExpTok := SignHS256JWT(secret, "alice", "", RoleAdmin, nil, time.Time{})
	reqNoExp := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqNoExp.Header.Set("Authorization", "Bearer "+noExpTok)
	if _, err := a.Authenticate(reqNoExp); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for JWT missing exp, got %v", err)
	}

	signCustomClaims := func(claims map[string]any) string {
		hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
		pl, _ := json.Marshal(claims)
		input := hdr + "." + base64.RawURLEncoding.EncodeToString(pl)
		mac := hmac.New(sha256.New, []byte(secret))
		_, _ = mac.Write([]byte(input))
		return input + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	}

	// Reject future nbf
	futureNbf := signCustomClaims(map[string]any{
		"sub": "alice",
		"role": "viewer",
		"exp": time.Now().Add(time.Hour).Unix(),
		"nbf": time.Now().Add(10 * time.Minute).Unix(),
	})
	reqNbf := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqNbf.Header.Set("Authorization", "Bearer "+futureNbf)
	if _, err := a.Authenticate(reqNbf); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for future nbf, got %v", err)
	}

	// Enforce iss & aud (string and array)
	aStrict := NewAuthenticator(Config{
		Enabled:     true,
		JWTSecret:   secret,
		JWTIssuer:   "https://idp.internal",
		JWTAudience: "all-in-eye",
	})
	badIss := signCustomClaims(map[string]any{
		"sub": "alice", "role": "viewer",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iss": "https://evil.example",
		"aud": "all-in-eye",
	})
	reqBadIss := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqBadIss.Header.Set("Authorization", "Bearer "+badIss)
	if _, err := aStrict.Authenticate(reqBadIss); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for wrong iss, got %v", err)
	}

	badAud := signCustomClaims(map[string]any{
		"sub": "alice", "role": "viewer",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iss": "https://idp.internal",
		"aud": []string{"other-app"},
	})
	reqBadAud := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqBadAud.Header.Set("Authorization", "Bearer "+badAud)
	if _, err := aStrict.Authenticate(reqBadAud); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for wrong aud, got %v", err)
	}

	goodStrAud := signCustomClaims(map[string]any{
		"sub": "alice", "role": "editor",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iss": "https://idp.internal",
		"aud": "all-in-eye",
	})
	reqGoodStr := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqGoodStr.Header.Set("Authorization", "Bearer "+goodStrAud)
	if p, err := aStrict.Authenticate(reqGoodStr); err != nil || p.Role != RoleEditor {
		t.Fatalf("expected matching iss & string aud to succeed, got p=%+v err=%v", p, err)
	}

	goodArrAud := signCustomClaims(map[string]any{
		"sub": "alice", "role": "viewer",
		"exp": time.Now().Add(time.Hour).Unix(),
		"iss": "https://idp.internal",
		"aud": []string{"other", "all-in-eye"},
	})
	reqGoodArr := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	reqGoodArr.Header.Set("Authorization", "Bearer "+goodArrAud)
	if p, err := aStrict.Authenticate(reqGoodArr); err != nil || p.Role != RoleViewer {
		t.Fatalf("expected matching iss & array aud to succeed, got p=%+v err=%v", p, err)
	}
}

func TestAuthenticatorProxySSOHeaders(t *testing.T) {
	a := NewAuthenticator(Config{
		Enabled:             true,
		TrustedProxyHeaders: true,
		TrustedProxyCIDRs:   []string{"192.0.2.0/24"},
		DefaultRole:         "viewer",
		AdminGroups:         []string{"platform-admins"},
		EditorGroups:        []string{"architects"},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.Header.Set("X-Auth-Email", "bob@acme.io")
	req.Header.Set("X-Auth-Groups", "engineering, architects")
	p, err := a.Authenticate(req)
	if err != nil {
		t.Fatalf("expected SSO proxy auth to succeed, got %v", err)
	}
	if p.Subject != "bob@acme.io" || p.Role != RoleEditor || p.AuthMethod != "proxy-sso" {
		t.Fatalf("unexpected SSO principal: %+v", p)
	}
}

func TestAuthenticatorProxySSOFailsClosedWithoutCIDRs(t *testing.T) {
	a := NewAuthenticator(Config{
		Enabled:             true,
		TrustedProxyHeaders: true,
		TrustedProxyCIDRs:   nil,
	})

	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.Header.Set("X-Auth-Email", "attacker@acme.io")
	req.Header.Set("X-Auth-Role", "admin")
	if _, err := a.Authenticate(req); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized when TrustedProxyCIDRs is empty, got %v", err)
	}
}

func TestAuthenticatorProxySSORejectsUntrustedRemoteIP(t *testing.T) {
	a := NewAuthenticator(Config{
		Enabled:             true,
		TrustedProxyHeaders: true,
		TrustedProxyCIDRs:   []string{"10.0.0.0/8"},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.RemoteAddr = "203.0.113.5:1234"
	req.Header.Set("X-Auth-Email", "attacker@acme.io")
	req.Header.Set("X-Auth-Role", "admin")
	if _, err := a.Authenticate(req); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for untrusted remote IP, got %v", err)
	}
}

func TestAuthenticatorRejectsShortJWTSecret(t *testing.T) {
	shortSecret := "too-short-secret"
	cfg := Config{
		Enabled:   true,
		JWTSecret: shortSecret,
	}
	if err := cfg.Validate(); err != ErrWeakJWTSecret {
		t.Fatalf("expected ErrWeakJWTSecret from Validate(), got %v", err)
	}

	a := NewAuthenticator(cfg)
	tok := SignHS256JWT(shortSecret, "alice", "alice@acme.io", RoleAdmin, nil, time.Now().Add(time.Hour))
	req := httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	if _, err := a.Authenticate(req); err != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized for JWT signed with weak secret, got %v", err)
	}
}
