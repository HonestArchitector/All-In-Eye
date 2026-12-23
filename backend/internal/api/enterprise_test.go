package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func TestEnterpriseRBACWorkspacesAndShareLinks(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer-user", Token: "tok-viewer", Role: "viewer"},
			{Name: "editor-user", Token: "tok-editor", Role: "editor"},
			{Name: "admin-user", Token: "tok-admin", Role: "admin"},
		},
	}))

	// 1. Unauthenticated request to /api/topology is rejected
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/topology", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// 2. Viewer can read /api/auth/me and /api/topology, but cannot create workspace or save draft
	req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	req.Header.Set("Authorization", "Bearer tok-viewer")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"role":"viewer"`) {
		t.Fatalf("expected viewer auth/me, got %d: %s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodPost, "/api/workspaces", strings.NewReader(`{"name":"Checkout"}`))
	req.Header.Set("Authorization", "Bearer tok-viewer")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer creating workspace, got %d", rec.Code)
	}

	// 3. Admin creates a new workspace "checkout"
	req = httptest.NewRequest(http.MethodPost, "/api/workspaces", strings.NewReader(`{"id":"checkout","name":"Checkout"}`))
	req.Header.Set("Authorization", "Bearer tok-admin")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 creating workspace, got %d: %s", rec.Code, rec.Body.String())
	}

	// 4. Admin seeds demo into "checkout" workspace (leaving "default" empty)
	req = httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil)
	req.Header.Set("Authorization", "Bearer tok-admin")
	req.Header.Set("X-Atlas-Workspace", "checkout")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 seeding checkout workspace, got %d", rec.Code)
	}

	// Verify default workspace is still empty
	req = httptest.NewRequest(http.MethodGet, "/api/topology", nil)
	req.Header.Set("Authorization", "Bearer tok-viewer")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	var defTopo domain.Topology
	_ = json.Unmarshal(rec.Body.Bytes(), &defTopo)
	if len(defTopo.Services) != 0 {
		t.Fatalf("expected empty default workspace, got %d services", len(defTopo.Services))
	}

	// 5. Editor saves a draft in "checkout" and creates a share link
	draftBody := `{"id":"plan-1","name":"Async Checkout Plan","removedEdges":[],"addedNodes":[],"addedEdges":[],"notes":[{"id":"n1","text":"Decouple via Kafka","x":100,"y":120}]}`
	req = httptest.NewRequest(http.MethodPut, "/api/drafts/plan-1", bytes.NewBufferString(draftBody))
	req.Header.Set("Authorization", "Bearer tok-editor")
	req.Header.Set("X-Atlas-Workspace", "checkout")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 saving draft, got %d: %s", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodPost, "/api/drafts/plan-1/share", nil)
	req.Header.Set("Authorization", "Bearer tok-editor")
	req.Header.Set("X-Atlas-Workspace", "checkout")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 sharing draft, got %d: %s", rec.Code, rec.Body.String())
	}
	var shareResp struct {
		ShareToken string `json:"shareToken"`
		ShareURL   string `json:"shareUrl"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &shareResp); err != nil || shareResp.ShareToken == "" {
		t.Fatalf("expected non-empty shareToken, got %s", rec.Body.String())
	}

	// 6. Public read-only access to /api/share/{token} works WITHOUT authentication
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/share/"+shareResp.ShareToken, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for public share link, got %d: %s", rec.Code, rec.Body.String())
	}
	var sharedView domain.SharedDraftView
	if err := json.Unmarshal(rec.Body.Bytes(), &sharedView); err != nil {
		t.Fatalf("decode shared view: %v", err)
	}
	if sharedView.WorkspaceID != "checkout" || sharedView.Draft.Name != "Async Checkout Plan" || len(sharedView.Topology.Services) == 0 {
		t.Fatalf("unexpected shared view: %+v", sharedView)
	}

	// 7. Editor revokes share link -> public link now returns 404
	req = httptest.NewRequest(http.MethodDelete, "/api/drafts/plan-1/share", nil)
	req.Header.Set("Authorization", "Bearer tok-editor")
	req.Header.Set("X-Atlas-Workspace", "checkout")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 revoking share link, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/share/"+shareResp.ShareToken, nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after revoking share link, got %d", rec.Code)
	}
}
