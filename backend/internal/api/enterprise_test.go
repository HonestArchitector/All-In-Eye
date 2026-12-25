package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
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

func TestShareTokenHashedInDBAndScopedSharedView(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "share.db")
	repo, err := store.OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	// Seed a service with sensitive Catalog URLs
	if err := repo.ApplyBatch(context.Background(), domain.IngestBatch{
		Services: []domain.Service{{
			ID:              "svc:billing",
			Name:            "Billing",
			HasSnapshot:     true,
			SnapshotVersion: "v1.2.3",
			Source:          domain.SourceOTLP,
			Catalog: &domain.ServiceCatalog{
				RepoURL:      "https://git.internal/org/billing",
				RunbookURL:   "https://wiki.internal/billing",
				DashboardURL: "https://grafana.internal/d/billing",
				OnCall:       "@billing-oncall",
			},
		}},
		Containers: []domain.Container{{ID: "container:pg", Name: "Postgres", Kind: domain.ContainerPostgres}},
		Edges:      []domain.Edge{{ID: "edge:1", From: "svc:billing", To: "container:pg", Kind: domain.EdgeDB, Direction: domain.DirectionOut, Source: domain.SourceOTLP}},
	}); err != nil {
		t.Fatalf("apply batch: %v", err)
	}

	srv := NewServer(repo)

	// 1. Fork draft -> share -> verify hashed in DB and Catalog stripped on public view
	saveDraft := func(id, body string) string {
		t.Helper()
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/drafts/"+id, strings.NewReader(body)))
		if rec.Code != http.StatusOK {
			t.Fatalf("save draft %s status = %d: %s", id, rec.Code, rec.Body.String())
		}
		recShare := httptest.NewRecorder()
		srv.ServeHTTP(recShare, httptest.NewRequest(http.MethodPost, "/api/drafts/"+id+"/share", nil))
		if recShare.Code != http.StatusOK {
			t.Fatalf("share draft %s status = %d: %s", id, recShare.Code, recShare.Body.String())
		}
		var resp struct {
			ShareToken string              `json:"shareToken"`
			Draft      domain.DraftOverlay `json:"draft"`
		}
		if err := json.Unmarshal(recShare.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode share response: %v", err)
		}
		if len(resp.ShareToken) != 48 {
			t.Fatalf("expected 48-hex-char (24-byte) share token, got len=%d (%q)", len(resp.ShareToken), resp.ShareToken)
		}
		if !resp.Draft.IsShared || resp.Draft.ShareToken != "" {
			t.Fatalf("expected draft.IsShared=true and empty ShareToken, got %+v", resp.Draft)
		}
		return resp.ShareToken
	}

	forkTok := saveDraft("fork-1", `{"name":"Fork Plan","mode":"fork"}`)
	blankTok := saveDraft("blank-1", `{"name":"Blank Plan","mode":"blank"}`)

	// Inspect raw SQLite rows: share_token must start with sha256: and raw token must NOT exist in DB
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	defer func() { _ = rawDB.Close() }()
	var storedToken, storedPayload string
	if err := rawDB.QueryRow(`SELECT share_token, payload_json FROM drafts WHERE id = 'fork-1'`).Scan(&storedToken, &storedPayload); err != nil {
		t.Fatalf("query drafts row: %v", err)
	}
	if !strings.HasPrefix(storedToken, "sha256:") {
		t.Fatalf("expected hashed share_token with sha256: prefix, got %q", storedToken)
	}
	if strings.Contains(storedToken, forkTok) || strings.Contains(storedPayload, forkTok) {
		t.Fatalf("raw share token leaked into database!")
	}

	// GET /api/drafts must not expose raw token or hash
	recList := httptest.NewRecorder()
	srv.ServeHTTP(recList, httptest.NewRequest(http.MethodGet, "/api/drafts", nil))
	if strings.Contains(recList.Body.String(), forkTok) || strings.Contains(recList.Body.String(), "sha256:") {
		t.Fatalf("GET /api/drafts leaked token/hash: %s", recList.Body.String())
	}

	// GET /api/share/{forkTok}: strips Catalog, HasSnapshot, SnapshotVersion and hides token
	recFork := httptest.NewRecorder()
	srv.ServeHTTP(recFork, httptest.NewRequest(http.MethodGet, "/api/share/"+forkTok, nil))
	if recFork.Code != http.StatusOK {
		t.Fatalf("GET fork share status = %d", recFork.Code)
	}
	if strings.Contains(recFork.Body.String(), forkTok) || strings.Contains(recFork.Body.String(), "git.internal") || strings.Contains(recFork.Body.String(), "sha256:") {
		t.Fatalf("fork shared view leaked token or internal catalog URLs: %s", recFork.Body.String())
	}
	var forkView domain.SharedDraftView
	_ = json.Unmarshal(recFork.Body.Bytes(), &forkView)
	if len(forkView.Topology.Services) != 1 || forkView.Topology.Services[0].Catalog != nil || forkView.Topology.Services[0].HasSnapshot {
		t.Fatalf("expected sanitized fork topology, got %+v", forkView.Topology.Services)
	}

	// Pass-the-hash MUST be blocked: GET /api/share/sha256:<stored-hash> returns 404
	recPTH := httptest.NewRecorder()
	srv.ServeHTTP(recPTH, httptest.NewRequest(http.MethodGet, "/api/share/"+storedToken, nil))
	if recPTH.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for pass-the-hash lookup %q, got %d", storedToken, recPTH.Code)
	}

	// Saving a draft that includes shareToken in PUT body must NOT leak it into draft_versions
	leakedBody := `{"name":"Fork Plan Updated","mode":"fork","revision":1,"isShared":true,"shareToken":"` + forkTok + `"}`
	recPut := httptest.NewRecorder()
	srv.ServeHTTP(recPut, httptest.NewRequest(http.MethodPut, "/api/drafts/fork-1", strings.NewReader(leakedBody)))
	if recPut.Code != http.StatusOK {
		t.Fatalf("PUT draft status = %d: %s", recPut.Code, recPut.Body.String())
	}
	if strings.Contains(recPut.Body.String(), forkTok) {
		t.Fatalf("PUT /api/drafts echoed shareToken back: %s", recPut.Body.String())
	}
	var verPayload string
	if err := rawDB.QueryRow(`SELECT payload_json FROM draft_versions WHERE draft_id = 'fork-1' ORDER BY version DESC LIMIT 1`).Scan(&verPayload); err != nil {
		t.Fatalf("query draft_versions: %v", err)
	}
	if strings.Contains(verPayload, forkTok) || strings.Contains(verPayload, `"isShared":true`) {
		t.Fatalf("draft_versions.payload_json leaked shareToken/isShared: %s", verPayload)
	}
	recVers := httptest.NewRecorder()
	srv.ServeHTTP(recVers, httptest.NewRequest(http.MethodGet, "/api/drafts/fork-1/versions", nil))
	if recVers.Code != http.StatusOK {
		t.Fatalf("GET draft versions status = %d", recVers.Code)
	}
	if strings.Contains(recVers.Body.String(), forkTok) {
		t.Fatalf("GET /api/drafts/{id}/versions leaked shareToken: %s", recVers.Body.String())
	}

	// GET /api/share/{blankTok}: returns empty topology
	recBlank := httptest.NewRecorder()
	srv.ServeHTTP(recBlank, httptest.NewRequest(http.MethodGet, "/api/share/"+blankTok, nil))
	if recBlank.Code != http.StatusOK {
		t.Fatalf("GET blank share status = %d", recBlank.Code)
	}
	var blankView domain.SharedDraftView
	_ = json.Unmarshal(recBlank.Body.Bytes(), &blankView)
	if len(blankView.Topology.Services) != 0 || len(blankView.Topology.Containers) != 0 || len(blankView.Topology.Edges) != 0 {
		t.Fatalf("expected blank shared view topology to be empty, got %+v", blankView.Topology)
	}
}
