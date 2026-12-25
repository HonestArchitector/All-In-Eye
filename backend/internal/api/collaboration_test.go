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

func TestCollaborationFlowsVersionsCommentsAndEmbed(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetSecurityOptions(SecurityOptions{
		EmbedAllowedOrigins: []string{"https://docs.company.internal"},
	})

	// 1. Seed demo -> includes default "Order Checkout Flow"
	recSeed := httptest.NewRecorder()
	srv.ServeHTTP(recSeed, httptest.NewRequest(http.MethodPost, "/api/demo/seed", nil))
	if recSeed.Code != http.StatusOK {
		t.Fatalf("demo seed failed: %d", recSeed.Code)
	}

	recFlows := httptest.NewRecorder()
	srv.ServeHTTP(recFlows, httptest.NewRequest(http.MethodGet, "/api/flows", nil))
	if recFlows.Code != http.StatusOK {
		t.Fatalf("list flows failed: %d", recFlows.Code)
	}
	var flowsResp struct {
		Flows []domain.UserFlow `json:"flows"`
	}
	_ = json.Unmarshal(recFlows.Body.Bytes(), &flowsResp)
	if len(flowsResp.Flows) != 1 || len(flowsResp.Flows[0].Steps) != 4 {
		t.Fatalf("expected 1 seeded flow with 4 steps, got %+v", flowsResp.Flows)
	}

	// 2. Save board -> status change -> comment -> resolve -> list versions -> restore v1
	draftBody, _ := json.Marshal(domain.DraftOverlay{Name: "Checkout V2"})
	recSave := httptest.NewRecorder()
	srv.ServeHTTP(recSave, httptest.NewRequest(http.MethodPut, "/api/drafts/b1", bytes.NewReader(draftBody)))
	if recSave.Code != http.StatusOK {
		t.Fatalf("save draft failed: %d", recSave.Code)
	}

	recStatus := httptest.NewRecorder()
	srv.ServeHTTP(recStatus, httptest.NewRequest(http.MethodPost, "/api/drafts/b1/status", strings.NewReader(`{"status":"in_review","summary":"Ready for architecture review"}`)))
	if recStatus.Code != http.StatusOK {
		t.Fatalf("update status failed: %d", recStatus.Code)
	}
	var updatedDraft domain.DraftOverlay
	_ = json.Unmarshal(recStatus.Body.Bytes(), &updatedDraft)
	if updatedDraft.Status != domain.BoardStatusInReview {
		t.Fatalf("expected status in_review, got %q", updatedDraft.Status)
	}

	// Add comment
	recCmt := httptest.NewRecorder()
	srv.ServeHTTP(recCmt, httptest.NewRequest(http.MethodPost, "/api/drafts/b1/comments", strings.NewReader(`{"targetId":"svc:service-a","text":"Consider adding retry DLQ here"}`)))
	if recCmt.Code != http.StatusCreated {
		t.Fatalf("add comment failed: %d", recCmt.Code)
	}
	var cmtResp struct {
		Comment domain.BoardComment `json:"comment"`
	}
	_ = json.Unmarshal(recCmt.Body.Bytes(), &cmtResp)

	// Resolve comment
	recRes := httptest.NewRecorder()
	srv.ServeHTTP(recRes, httptest.NewRequest(http.MethodPatch, "/api/drafts/b1/comments/"+cmtResp.Comment.ID, strings.NewReader(`{"resolved":true}`)))
	if recRes.Code != http.StatusOK {
		t.Fatalf("resolve comment failed: %d", recRes.Code)
	}

	// List versions (>= 2: initial save + status change)
	recVers := httptest.NewRecorder()
	srv.ServeHTTP(recVers, httptest.NewRequest(http.MethodGet, "/api/drafts/b1/versions", nil))
	var versResp struct {
		Versions []domain.DraftVersion `json:"versions"`
	}
	_ = json.Unmarshal(recVers.Body.Bytes(), &versResp)
	if len(versResp.Versions) < 2 {
		t.Fatalf("expected >= 2 board versions, got %d", len(versResp.Versions))
	}

	// Restore first version (oldest is at end of DESC list)
	v1 := versResp.Versions[len(versResp.Versions)-1]
	recRestore := httptest.NewRecorder()
	srv.ServeHTTP(recRestore, httptest.NewRequest(http.MethodPost, "/api/drafts/b1/versions/"+v1.ID+"/restore", nil))
	if recRestore.Code != http.StatusOK {
		t.Fatalf("restore version failed: %d", recRestore.Code)
	}
	var restored domain.DraftOverlay
	_ = json.Unmarshal(recRestore.Body.Bytes(), &restored)
	if restored.Status != domain.BoardStatusDraft {
		t.Fatalf("expected restored status draft, got %q", restored.Status)
	}

	// 3. Live Embed SVG & CSP frame-ancestors
	recSVG := httptest.NewRecorder()
	srv.ServeHTTP(recSVG, httptest.NewRequest(http.MethodGet, "/api/embed/svg?theme=light", nil))
	if recSVG.Code != http.StatusOK {
		t.Fatalf("embed svg failed: %d", recSVG.Code)
	}
	if !strings.Contains(recSVG.Header().Get("Content-Type"), "image/svg+xml") {
		t.Fatalf("expected image/svg+xml, got %q", recSVG.Header().Get("Content-Type"))
	}
	if !strings.Contains(recSVG.Header().Get("Content-Security-Policy"), "https://docs.company.internal") {
		t.Fatalf("expected frame-ancestors allowlist in CSP, got %q", recSVG.Header().Get("Content-Security-Policy"))
	}
	if !strings.Contains(recSVG.Body.String(), "<svg") || !strings.Contains(recSVG.Body.String(), "Service A") {
		t.Fatalf("expected valid SVG with Service A, got: %s", recSVG.Body.String())
	}
}

func TestAddDraftCommentBindsAuthorWhenAuthEnabled(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "alice-real", Token: "tok-alice", Role: "viewer"},
			{Name: "editor", Token: "tok-editor", Role: "editor"},
		},
	}))

	// Create draft as editor
	reqSave := httptest.NewRequest(http.MethodPut, "/api/drafts/b-auth", strings.NewReader(`{"name":"Auth Plan"}`))
	reqSave.Header.Set("Authorization", "Bearer tok-editor")
	recSave := httptest.NewRecorder()
	srv.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save draft status = %d", recSave.Code)
	}

	// Viewer attempts to spoof req.Author = "ceo-admin"
	reqCmt := httptest.NewRequest(http.MethodPost, "/api/drafts/b-auth/comments", strings.NewReader(`{"targetId":"board","author":"ceo-admin","text":"LGTM"}`))
	reqCmt.Header.Set("Authorization", "Bearer tok-alice")
	recCmt := httptest.NewRecorder()
	srv.ServeHTTP(recCmt, reqCmt)
	if recCmt.Code != http.StatusCreated {
		t.Fatalf("add comment status = %d: %s", recCmt.Code, recCmt.Body.String())
	}
	var cmtResp struct {
		Comment domain.BoardComment `json:"comment"`
	}
	if err := json.Unmarshal(recCmt.Body.Bytes(), &cmtResp); err != nil {
		t.Fatalf("decode comment response: %v", err)
	}
	if cmtResp.Comment.Author != "alice-real" {
		t.Fatalf("expected author bound to authenticated subject 'alice-real', got %q", cmtResp.Comment.Author)
	}

	// Oversized comment text (>4096 chars) returns 400 Bad Request
	tooLong := strings.Repeat("a", 4097)
	reqLong := httptest.NewRequest(http.MethodPost, "/api/drafts/b-auth/comments", strings.NewReader(`{"targetId":"board","text":"`+tooLong+`"}`))
	reqLong.Header.Set("Authorization", "Bearer tok-alice")
	recLong := httptest.NewRecorder()
	srv.ServeHTTP(recLong, reqLong)
	if recLong.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized comment text, got %d", recLong.Code)
	}
}
