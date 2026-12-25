package api

import (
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

func TestPresenceWorkspaceIsolationExpiryAndBounds(t *testing.T) {
	hub := newBoardPresenceHub()
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	hub.nowFunc = func() time.Time { return now }

	// Same draftID in two different workspaces must stay strictly isolated.
	p1, _, ok := hub.Heartbeat("ws-a", "plan-1", "client-1", "alice", "Alice")
	if !ok || len(p1) != 1 {
		t.Fatalf("expected 1 participant in ws-a, got ok=%v len=%d", ok, len(p1))
	}
	p2, _, ok := hub.Heartbeat("ws-b", "plan-1", "client-2", "bob", "Bob")
	if !ok || len(p2) != 1 || p2[0].ClientID != "client-2" {
		t.Fatalf("presence leaked across workspaces: %+v", p2)
	}

	// TTL expiry removes stale participants.
	now = now.Add(presenceEntryTTL + time.Second)
	p3, _, ok := hub.Heartbeat("ws-a", "plan-1", "client-3", "carol", "Carol")
	if !ok || len(p3) != 1 || p3[0].ClientID != "client-3" {
		t.Fatalf("expected expired participant to be evicted, got %+v", p3)
	}

	// Participant cap per board is enforced (64).
	for i := 0; i < presenceMaxParticipants+10; i++ {
		hub.Heartbeat("ws-cap", "board-cap", "c-"+string(rune('A'+i)), "u", "User")
	}
	participants, _, ok := hub.Heartbeat("ws-cap", "board-cap", "overflow", "u", "Overflow")
	if !ok || len(participants) != presenceMaxParticipants {
		t.Fatalf("expected participant cap %d, got %d", presenceMaxParticipants, len(participants))
	}
}

func TestBoardSoftLockConflictsRoleAndTakeoverAudit(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer-user", Token: "tok-v", Role: "viewer"},
			{Name: "editor-a", Token: "tok-a", Role: "editor"},
			{Name: "editor-b", Token: "tok-b", Role: "editor"},
		},
	}))

	// Save initial draft
	reqSave := httptest.NewRequest(http.MethodPut, "/api/drafts/board-1", strings.NewReader(`{"name":"Board 1"}`))
	reqSave.Header.Set("Authorization", "Bearer tok-a")
	recSave := httptest.NewRecorder()
	srv.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save draft failed: %d %s", recSave.Code, recSave.Body.String())
	}

	// Viewer cannot acquire edit lock -> 403
	reqVLock := httptest.NewRequest(http.MethodPost, "/api/drafts/board-1/lock", strings.NewReader(`{"clientId":"cv"}`))
	reqVLock.Header.Set("Authorization", "Bearer tok-v")
	recVLock := httptest.NewRecorder()
	srv.ServeHTTP(recVLock, reqVLock)
	if recVLock.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer lock acquire, got %d", recVLock.Code)
	}

	// Viewer can send presence heartbeat, and auth identity overrides spoofed displayName
	reqVPres := httptest.NewRequest(http.MethodPost, "/api/drafts/board-1/presence", strings.NewReader(`{"clientId":"cv","displayName":"Spoofed Admin"}`))
	reqVPres.Header.Set("Authorization", "Bearer tok-v")
	recVPres := httptest.NewRecorder()
	srv.ServeHTTP(recVPres, reqVPres)
	if recVPres.Code != http.StatusOK {
		t.Fatalf("presence heartbeat failed: %d %s", recVPres.Code, recVPres.Body.String())
	}
	if strings.Contains(recVPres.Body.String(), "Spoofed Admin") || !strings.Contains(recVPres.Body.String(), "viewer-user") {
		t.Fatalf("expected presence displayName derived from Principal, got %s", recVPres.Body.String())
	}

	// Editor A acquires lock -> 200
	reqLockA := httptest.NewRequest(http.MethodPost, "/api/drafts/board-1/lock", strings.NewReader(`{"clientId":"ca"}`))
	reqLockA.Header.Set("Authorization", "Bearer tok-a")
	recLockA := httptest.NewRecorder()
	srv.ServeHTTP(recLockA, reqLockA)
	if recLockA.Code != http.StatusOK {
		t.Fatalf("editor A lock failed: %d %s", recLockA.Code, recLockA.Body.String())
	}

	// Editor B without force -> 409 board_locked
	reqLockB := httptest.NewRequest(http.MethodPost, "/api/drafts/board-1/lock", strings.NewReader(`{"clientId":"cb"}`))
	reqLockB.Header.Set("Authorization", "Bearer tok-b")
	recLockB := httptest.NewRecorder()
	srv.ServeHTTP(recLockB, reqLockB)
	if recLockB.Code != http.StatusConflict || !strings.Contains(recLockB.Body.String(), "board_locked") {
		t.Fatalf("expected 409 board_locked, got %d %s", recLockB.Code, recLockB.Body.String())
	}

	// Editor B with force: true -> 200, returns draft + revision, audits draft.lock.takeover
	reqTakeover := httptest.NewRequest(http.MethodPost, "/api/drafts/board-1/lock", strings.NewReader(`{"clientId":"cb","force":true}`))
	reqTakeover.Header.Set("Authorization", "Bearer tok-b")
	recTakeover := httptest.NewRecorder()
	srv.ServeHTTP(recTakeover, reqTakeover)
	if recTakeover.Code != http.StatusOK {
		t.Fatalf("force takeover failed: %d %s", recTakeover.Code, recTakeover.Body.String())
	}
	var takeoverResp struct {
		Acquired bool                 `json:"acquired"`
		Revision int                  `json:"revision"`
		Draft    *domain.DraftOverlay `json:"draft"`
	}
	if err := json.Unmarshal(recTakeover.Body.Bytes(), &takeoverResp); err != nil {
		t.Fatalf("decode takeover: %v", err)
	}
	if !takeoverResp.Acquired || takeoverResp.Revision != 1 || takeoverResp.Draft == nil {
		t.Fatalf("unexpected takeover response: %+v", takeoverResp)
	}

	events, err := repo.ListAuditEvents(context.Background(), domain.AuditQuery{Action: "draft.lock.takeover", Limit: 10})
	if err != nil || len(events) != 1 || events[0].Target != "board-1:editor-a" {
		t.Fatalf("expected draft.lock.takeover audit event for board-1:editor-a, got %+v (err=%v)", events, err)
	}

	// Release lock by owner succeeds
	reqRel := httptest.NewRequest(http.MethodDelete, "/api/drafts/board-1/lock?clientId=cb", nil)
	reqRel.Header.Set("Authorization", "Bearer tok-b")
	recRel := httptest.NewRecorder()
	srv.ServeHTTP(recRel, reqRel)
	if recRel.Code != http.StatusOK || !strings.Contains(recRel.Body.String(), `"released":true`) {
		t.Fatalf("expected lock released=true, got %d %s", recRel.Code, recRel.Body.String())
	}
}

func TestDraftRevisionConflictAndCommentPinsNoRevisionBump(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)

	// Initial save -> revision 1
	rec1 := httptest.NewRecorder()
	srv.ServeHTTP(rec1, httptest.NewRequest(http.MethodPut, "/api/drafts/rev-1", strings.NewReader(`{"name":"Plan Rev 1"}`)))
	if rec1.Code != http.StatusOK {
		t.Fatalf("initial save failed: %d", rec1.Code)
	}
	var d1 domain.DraftOverlay
	_ = json.Unmarshal(rec1.Body.Bytes(), &d1)
	if d1.Revision != 1 {
		t.Fatalf("expected initial revision 1, got %d", d1.Revision)
	}

	// Comment validation: single axis, out-of-bounds, targetId > 256 -> 400
	badComments := []string{
		`{"targetId":"board","text":"Only X","x":10}`,
		`{"targetId":"board","text":"Only Y","y":20}`,
		`{"targetId":"board","text":"Too far","x":100001,"y":0}`,
		`{"targetId":"board","text":"Too negative","x":0,"y":-100001}`,
		`{"targetId":"` + strings.Repeat("t", 257) + `","text":"Long target"}`,
	}
	for _, body := range badComments {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/drafts/rev-1/comments", strings.NewReader(body)))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("expected 400 for comment payload %s, got %d (%s)", body, rec.Code, rec.Body.String())
		}
	}

	// Valid pinned comment MUST NOT increment draft revision
	recCmt := httptest.NewRecorder()
	srv.ServeHTTP(recCmt, httptest.NewRequest(http.MethodPost, "/api/drafts/rev-1/comments", strings.NewReader(`{"targetId":"svc:a","text":"Pin here","x":123.5,"y":-45.25}`)))
	if recCmt.Code != http.StatusCreated {
		t.Fatalf("add pinned comment failed: %d %s", recCmt.Code, recCmt.Body.String())
	}
	var cmtResp struct {
		Comment domain.BoardComment `json:"comment"`
		Draft   domain.DraftOverlay `json:"draft"`
	}
	_ = json.Unmarshal(recCmt.Body.Bytes(), &cmtResp)
	if cmtResp.Comment.X == nil || *cmtResp.Comment.X != 123.5 || cmtResp.Comment.Y == nil || *cmtResp.Comment.Y != -45.25 {
		t.Fatalf("expected pin coordinates preserved, got %+v", cmtResp.Comment)
	}
	if cmtResp.Draft.Revision != 1 {
		t.Fatalf("comment MUST NOT bump draft revision, got %d", cmtResp.Draft.Revision)
	}

	// Resolving comment also MUST NOT increment draft revision
	recRes := httptest.NewRecorder()
	srv.ServeHTTP(recRes, httptest.NewRequest(http.MethodPatch, "/api/drafts/rev-1/comments/"+cmtResp.Comment.ID, strings.NewReader(`{"resolved":true}`)))
	if recRes.Code != http.StatusOK {
		t.Fatalf("resolve comment failed: %d", recRes.Code)
	}
	var afterResolve domain.DraftOverlay
	_ = json.Unmarshal(recRes.Body.Bytes(), &afterResolve)
	if afterResolve.Revision != 1 {
		t.Fatalf("resolving comment MUST NOT bump draft revision, got %d", afterResolve.Revision)
	}

	// Editor saving with revision 1 succeeds even after comment was added -> revision 2,
	// and preserves existing comments (ignoring any client-supplied comments array).
	rec2 := httptest.NewRecorder()
	srv.ServeHTTP(rec2, httptest.NewRequest(http.MethodPut, "/api/drafts/rev-1", strings.NewReader(`{"name":"Plan Rev 2","revision":1,"comments":[{"id":"forged","targetId":"board","text":"Forged"}]}`)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("save with current revision 1 should succeed, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var d2 domain.DraftOverlay
	_ = json.Unmarshal(rec2.Body.Bytes(), &d2)
	if d2.Revision != 2 {
		t.Fatalf("expected revision 2, got %d", d2.Revision)
	}
	if len(d2.Comments) != 1 || d2.Comments[0].ID != cmtResp.Comment.ID || !d2.Comments[0].Resolved {
		t.Fatalf("expected PUT /api/drafts/{id} to preserve existing comments and ignore client comments, got %+v", d2.Comments)
	}
	persisted, err := repo.GetDraft(context.Background(), "rev-1")
	if err != nil || len(persisted.Comments) != 1 || persisted.Comments[0].ID != cmtResp.Comment.ID {
		t.Fatalf("expected persisted draft to retain existing comment, got %+v (err=%v)", persisted.Comments, err)
	}

	// Saving again with stale revision 1 (or missing revision 0) -> 409 revision_conflict
	for _, body := range []string{`{"name":"Stale","revision":1}`, `{"name":"Missing Rev"}`} {
		recConflict := httptest.NewRecorder()
		srv.ServeHTTP(recConflict, httptest.NewRequest(http.MethodPut, "/api/drafts/rev-1", strings.NewReader(body)))
		if recConflict.Code != http.StatusConflict {
			t.Fatalf("expected 409 for %s, got %d: %s", body, recConflict.Code, recConflict.Body.String())
		}
		var conflictResp struct {
			Code            string              `json:"code"`
			CurrentRevision int                 `json:"currentRevision"`
			Draft           domain.DraftOverlay `json:"draft"`
		}
		_ = json.Unmarshal(recConflict.Body.Bytes(), &conflictResp)
		if conflictResp.Code != "revision_conflict" || conflictResp.CurrentRevision != 2 || conflictResp.Draft.Name != "Plan Rev 2" {
			t.Fatalf("unexpected conflict response: %+v", conflictResp)
		}
	}
}

func TestPresenceAndLockNonExistentDraftAndForceReleaseAudit(t *testing.T) {
	repo, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	srv := NewServer(repo)
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "editor-a", Token: "tok-a", Role: "editor"},
			{Name: "editor-b", Token: "tok-b", Role: "editor"},
		},
	}))

	// Oversized draftID (>128 bytes) -> 400
	longID := strings.Repeat("x", maxDraftIDBytes+1)
	reqLongPres := httptest.NewRequest(http.MethodPost, "/api/drafts/"+longID+"/presence", strings.NewReader(`{"clientId":"c1"}`))
	reqLongPres.Header.Set("Authorization", "Bearer tok-a")
	recLongPres := httptest.NewRecorder()
	srv.ServeHTTP(recLongPres, reqLongPres)
	if recLongPres.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized draftID on presence, got %d", recLongPres.Code)
	}
	reqLongLock := httptest.NewRequest(http.MethodPost, "/api/drafts/"+longID+"/lock", strings.NewReader(`{"clientId":"c1"}`))
	reqLongLock.Header.Set("Authorization", "Bearer tok-a")
	recLongLock := httptest.NewRecorder()
	srv.ServeHTTP(recLongLock, reqLongLock)
	if recLongLock.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized draftID on lock, got %d", recLongLock.Code)
	}

	// Non-existent draftID returns 404 and does NOT allocate presence rooms.
	reqMissPres := httptest.NewRequest(http.MethodPost, "/api/drafts/no-such-draft/presence", strings.NewReader(`{"clientId":"c1"}`))
	reqMissPres.Header.Set("Authorization", "Bearer tok-a")
	recMissPres := httptest.NewRecorder()
	srv.ServeHTTP(recMissPres, reqMissPres)
	if recMissPres.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for presence on missing draft, got %d %s", recMissPres.Code, recMissPres.Body.String())
	}
	reqMissLock := httptest.NewRequest(http.MethodPost, "/api/drafts/no-such-draft/lock", strings.NewReader(`{"clientId":"c1"}`))
	reqMissLock.Header.Set("Authorization", "Bearer tok-a")
	recMissLock := httptest.NewRecorder()
	srv.ServeHTTP(recMissLock, reqMissLock)
	if recMissLock.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for lock on missing draft, got %d %s", recMissLock.Code, recMissLock.Body.String())
	}
	srv.presence.mu.Lock()
	roomCount := len(srv.presence.rooms)
	srv.presence.mu.Unlock()
	if roomCount != 0 {
		t.Fatalf("expected 0 presence rooms allocated for missing drafts, got %d", roomCount)
	}

	// Create draft, editor A acquires lock, editor B force-releases -> audits draft.lock.force_release.
	reqSave := httptest.NewRequest(http.MethodPut, "/api/drafts/board-force", strings.NewReader(`{"name":"Board Force"}`))
	reqSave.Header.Set("Authorization", "Bearer tok-a")
	recSave := httptest.NewRecorder()
	srv.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save draft failed: %d %s", recSave.Code, recSave.Body.String())
	}

	reqLockA := httptest.NewRequest(http.MethodPost, "/api/drafts/board-force/lock", strings.NewReader(`{"clientId":"ca"}`))
	reqLockA.Header.Set("Authorization", "Bearer tok-a")
	recLockA := httptest.NewRecorder()
	srv.ServeHTTP(recLockA, reqLockA)
	if recLockA.Code != http.StatusOK {
		t.Fatalf("editor A lock failed: %d %s", recLockA.Code, recLockA.Body.String())
	}

	reqForceRel := httptest.NewRequest(http.MethodDelete, "/api/drafts/board-force/lock?force=true&clientId=cb", nil)
	reqForceRel.Header.Set("Authorization", "Bearer tok-b")
	recForceRel := httptest.NewRecorder()
	srv.ServeHTTP(recForceRel, reqForceRel)
	if recForceRel.Code != http.StatusOK || !strings.Contains(recForceRel.Body.String(), `"released":true`) {
		t.Fatalf("expected force release 200 released=true, got %d %s", recForceRel.Code, recForceRel.Body.String())
	}

	events, err := repo.ListAuditEvents(context.Background(), domain.AuditQuery{Action: "draft.lock.force_release", Limit: 10})
	if err != nil || len(events) != 1 || events[0].Target != "board-force:editor-a" {
		t.Fatalf("expected draft.lock.force_release audit event for board-force:editor-a, got %+v (err=%v)", events, err)
	}
}
