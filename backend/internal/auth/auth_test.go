package auth

import (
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
	secret := "super-secret-signing-key"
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
}

func TestAuthenticatorProxySSOHeaders(t *testing.T) {
	a := NewAuthenticator(Config{
		Enabled:             true,
		TrustedProxyHeaders: true,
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
