package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/auth"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/notify"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func seedBasicTopo(t *testing.T, srv *Server, wsID string, svcIDs ...string) {
	t.Helper()
	ctx := store.WithWorkspace(context.Background(), wsID)
	svcs := make([]domain.Service, 0, len(svcIDs))
	for _, id := range svcIDs {
		svcs = append(svcs, domain.Service{ID: "svc:" + id, Name: id, Source: domain.SourceOTLP})
	}
	if err := srv.repo.ApplyBatch(ctx, domain.IngestBatch{Services: svcs}); err != nil {
		t.Fatalf("ApplyBatch failed: %v", err)
	}
}

func TestDriftEndpointsRBACCSRFWorkspaceAndNoSecretLeak(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	var webhookHits atomic.Int32
	var lastPayload string
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		webhookHits.Add(1)
		buf := new(bytes.Buffer)
		_, _ = buf.ReadFrom(r.Body)
		lastPayload = buf.String()
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	secretToken := "super-secret-bot-token-999"
	srv.SetNotifier(notify.NewDispatcherWithOptions([]notify.WebhookConfig{
		{
			Name:       "ops-secret-slack",
			Format:     "slack",
			URL:        hookSrv.URL + "/hooks/" + secretToken,
			ChatID:     "-100999888777",
			Events:     []string{"topology.drift"},
			Workspaces: []string{"default"},
		},
	}, notify.Options{AllowPrivateNetworks: true, AllowLoopback: true}))
	srv.SetDigestOptions(DigestOptions{
		Enabled:          true,
		DayOfWeek:        time.Monday,
		HourUTC:          9,
		PublicBaseURL:    "https://aine.example.com",
		SkipIfNoChanges:  true,
		MaxAutoSnapshots: 8,
	})

	// Configure RBAC tokens + local session auth for CSRF test
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
		Tokens: []auth.TokenEntry{
			{Name: "viewer", Token: "viewer-tok", Role: "viewer", Workspaces: []string{"default"}},
			{Name: "editor", Token: "editor-tok", Role: "editor", Workspaces: []string{"default"}},
			{Name: "admin", Token: "admin-tok", Role: "admin", Workspaces: []string{"default"}},
		},
	}))

	// Create session-based admin user to test CSRF enforcement
	sessionAdmin := domain.LocalUser{
		ID:           "usr-csrf-admin",
		Email:        "admin@example.com",
		DisplayName:  "Admin",
		PasswordHash: "hashed",
		Role:         "admin",
		Workspaces:   []string{"default"},
	}
	if err := srv.repo.BootstrapFirstAdmin(context.Background(), sessionAdmin); err != nil {
		t.Fatalf("BootstrapFirstAdmin: %v", err)
	}
	rawSess := "sess-raw-token-for-csrf-test"
	nowUTC := time.Now().UTC()
	if err := srv.repo.CreateSession(context.Background(), domain.UserSession{
		ID:         "sid-1",
		UserID:     sessionAdmin.ID,
		TokenHash:  auth.HashToken(rawSess),
		CreatedAt:  nowUTC.Format(time.RFC3339Nano),
		ExpiresAt:  nowUTC.Add(time.Hour).Format(time.RFC3339Nano),
		LastSeenAt: nowUTC.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	srv.SetLocalAuthEnabled(true)

	// Empty workspace preview returns 200 hasBaseline: false and leaks zero webhook metadata
	seedBasicTopo(t, srv, "default", "orders")
	prevReq := httptest.NewRequest(http.MethodGet, "/api/drift/digest/preview", nil)
	prevReq.Header.Set("Authorization", "Bearer viewer-tok")
	prevRec := httptest.NewRecorder()
	srv.ServeHTTP(prevRec, prevReq)
	if prevRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on empty preview, got %d (%s)", prevRec.Code, prevRec.Body.String())
	}
	prevBody := prevRec.Body.String()
	for _, leak := range []string{secretToken, "ops-secret-slack", "-100999888777", hookSrv.URL} {
		if strings.Contains(prevBody, leak) {
			t.Fatalf("preview leaked webhook info %q: %s", leak, prevBody)
		}
	}
	var emptyPreview domain.ArchitectureDigest
	if err := json.Unmarshal(prevRec.Body.Bytes(), &emptyPreview); err != nil {
		t.Fatalf("decode empty preview: %v", err)
	}
	if emptyPreview.HasBaseline || emptyPreview.WebhookCount != 1 {
		t.Fatalf("unexpected empty preview: hasBaseline=%v webhookCount=%d", emptyPreview.HasBaseline, emptyPreview.WebhookCount)
	}

	// Save a manual baseline snapshot, then add a new service so drift exists
	ctx := store.WithWorkspace(context.Background(), "default")
	baseTopo, _ := srv.repo.GetTopology(ctx)
	if err := srv.repo.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta("snap-v1", "v1.0.0", time.Date(2026, 4, 1, 9, 0, 0, 0, time.UTC), baseTopo),
		Topology:             baseTopo,
	}); err != nil {
		t.Fatalf("SaveTopologySnapshot: %v", err)
	}
	seedBasicTopo(t, srv, "default", "payments")

	// Missing snapshot returns 404 without echoing raw unbounded query param
	longMissing := strings.Repeat("x", 200)
	missReq := httptest.NewRequest(http.MethodGet, "/api/drift/digest/preview?from="+longMissing, nil)
	missReq.Header.Set("Authorization", "Bearer viewer-tok")
	missRec := httptest.NewRecorder()
	srv.ServeHTTP(missRec, missReq)
	if missRec.Code != http.StatusNotFound || strings.Contains(missRec.Body.String(), longMissing) {
		t.Fatalf("expected clean 404 without echoing query param, got %d (%s)", missRec.Code, missRec.Body.String())
	}

	// Cross-workspace 403 for workspace-scoped principals on all 3 endpoints
	for _, ep := range []struct{ method, path string }{
		{http.MethodGet, "/api/drift/feed"},
		{http.MethodGet, "/api/drift/digest/preview"},
		{http.MethodPost, "/api/drift/digest/send"},
	} {
		req := httptest.NewRequest(ep.method, ep.path, nil)
		req.Header.Set("Authorization", "Bearer viewer-tok")
		req.Header.Set("X-Atlas-Workspace", "other-ws")
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s cross-workspace expected 403, got %d (%s)", ep.method, ep.path, rec.Code, rec.Body.String())
		}
	}

	// Viewer & Editor get 403 on POST /api/drift/digest/send
	for _, tok := range []string{"viewer-tok", "editor-tok"} {
		req := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{}`))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("POST /send with %s expected 403, got %d", tok, rec.Code)
		}
	}

	// Session cookie without CSRF header gets 403 on POST /api/drift/digest/send
	csrfReq := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{}`))
	csrfReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: rawSess})
	csrfRec := httptest.NewRecorder()
	srv.ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusForbidden {
		t.Fatalf("expected CSRF 403 for session POST /send without CSRF header, got %d (%s)", csrfRec.Code, csrfRec.Body.String())
	}

	// Admin succeeds with saveBaseline: true -> creates auto snapshot and rebuilds deep link
	sendReq := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{"saveBaseline":true}`))
	sendReq.Header.Set("Authorization", "Bearer admin-tok")
	sendReq.Header.Set("Content-Type", "application/json")
	sendRec := httptest.NewRecorder()
	srv.ServeHTTP(sendRec, sendReq)
	if sendRec.Code != http.StatusOK {
		t.Fatalf("admin POST /send expected 200, got %d (%s)", sendRec.Code, sendRec.Body.String())
	}
	if webhookHits.Load() != 1 {
		t.Fatalf("expected 1 webhook delivery, got %d", webhookHits.Load())
	}
	if !strings.Contains(lastPayload, "diffFrom=snap-v1") || !strings.Contains(lastPayload, "diffTo="+domain.AutoDigestSnapshotPrefix) {
		t.Fatalf("expected saveBaseline deep link with diffFrom & diffTo in webhook payload, got: %s", lastPayload)
	}

	// Immediate second send returns 429 with Retry-After
	cdReq := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{}`))
	cdReq.Header.Set("Authorization", "Bearer admin-tok")
	cdRec := httptest.NewRecorder()
	srv.ServeHTTP(cdRec, cdReq)
	if cdRec.Code != http.StatusTooManyRequests || cdRec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After on cooldown, got %d retry=%q", cdRec.Code, cdRec.Header().Get("Retry-After"))
	}

	// GET /api/drift/feed returns live_drift + weekly_digest entries and leaks zero webhook data
	feedReq := httptest.NewRequest(http.MethodGet, "/api/drift/feed?limit=10", nil)
	feedReq.Header.Set("Authorization", "Bearer viewer-tok")
	feedRec := httptest.NewRecorder()
	srv.ServeHTTP(feedRec, feedReq)
	if feedRec.Code != http.StatusOK {
		t.Fatalf("GET /api/drift/feed expected 200, got %d (%s)", feedRec.Code, feedRec.Body.String())
	}
	var feed struct {
		WorkspaceID      string                   `json:"workspaceId"`
		LatestSnapshotID string                   `json:"latestSnapshotId"`
		Entries          []domain.ChangeFeedEntry `json:"entries"`
	}
	if err := json.Unmarshal(feedRec.Body.Bytes(), &feed); err != nil {
		t.Fatalf("decode feed: %v", err)
	}
	if len(feed.Entries) != 2 || feed.Entries[0].Kind != "live_drift" || feed.Entries[1].Kind != "weekly_digest" {
		t.Fatalf("unexpected feed entries: %+v", feed.Entries)
	}
	if strings.Contains(feedRec.Body.String(), secretToken) || strings.Contains(feedRec.Body.String(), "ops-secret-slack") {
		t.Fatalf("feed leaked webhook metadata: %s", feedRec.Body.String())
	}
}

func TestDriftSendReturns400WhenNoWebhookMatchesWorkspace(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	srv.SetNotifier(notify.NewDispatcherWithOptions([]notify.WebhookConfig{
		{Name: "other-ws-hook", Format: "slack", URL: "https://hooks.example.com/1", Workspaces: []string{"other"}},
	}, notify.Options{AllowPrivateNetworks: true, AllowLoopback: true}))

	req := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{}`))
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when no matching webhook configured, got %d (%s)", rec.Code, rec.Body.String())
	}
}

func TestScheduledDigestBootstrapIdempotencyAndPruning(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	var sent atomic.Int32
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		sent.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	srv.SetNotifier(notify.NewDispatcherWithOptions([]notify.WebhookConfig{
		{Name: "digest-hook", Format: "slack", URL: hookSrv.URL, Events: []string{"topology.drift"}},
	}, notify.Options{AllowPrivateNetworks: true, AllowLoopback: true}))
	srv.SetDigestOptions(DigestOptions{
		Enabled:          true,
		DayOfWeek:        time.Monday,
		HourUTC:          9,
		PublicBaseURL:    "https://aine.example.com",
		SkipIfNoChanges:  true,
		MaxAutoSnapshots: 2,
	})

	ctx := context.Background()
	seedBasicTopo(t, srv, "default", "svc-1")

	// Save a manual snapshot? No, first test quiet bootstrap with zero snapshots!
	monday1 := time.Date(2026, 4, 20, 9, 30, 0, 0, time.UTC)
	srv.RunScheduledDigestTick(ctx, monday1)
	if sent.Load() != 0 {
		t.Fatalf("expected quiet bootstrap with 0 webhook sends, got %d", sent.Load())
	}
	snaps, _ := srv.repo.ListTopologySnapshots(ctx)
	if len(snaps) != 1 || !strings.HasPrefix(snaps[0].ID, domain.AutoDigestSnapshotPrefix) {
		t.Fatalf("expected 1 auto baseline snapshot after bootstrap, got %+v", snaps)
	}

	// Double tick in same ISO week is strictly idempotent
	seedBasicTopo(t, srv, "default", "svc-2")
	srv.RunScheduledDigestTick(ctx, monday1.Add(10*time.Minute))
	if sent.Load() != 0 {
		t.Fatalf("expected idempotent double-tick to skip, got %d sends", sent.Load())
	}

	// Save a manual snapshot to verify pruning preserves it
	if err := srv.repo.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{
			ID:        "snap-manual-keep",
			Label:     "Release v1.0",
			CreatedAt: time.Date(2026, 4, 15, 0, 0, 0, 0, time.UTC),
		},
	}); err != nil {
		t.Fatalf("save manual snap: %v", err)
	}

	// Week 2 (with change) -> sends webhook #1, creates auto snap #2
	monday2 := monday1.AddDate(0, 0, 7)
	srv.RunScheduledDigestTick(ctx, monday2)
	if sent.Load() != 1 {
		t.Fatalf("expected 1 send on week 2, got %d", sent.Load())
	}

	// Week 3 (no change, SkipIfNoChanges=true) -> skipped cleanly
	monday3 := monday2.AddDate(0, 0, 7)
	srv.RunScheduledDigestTick(ctx, monday3)
	if sent.Load() != 1 {
		t.Fatalf("expected zero-change week 3 to be skipped, got %d sends", sent.Load())
	}

	// Week 4 (with change) -> sends webhook #2, creates auto snap #3, prunes oldest auto snap (keepMax=2)
	seedBasicTopo(t, srv, "default", fmt.Sprintf("svc-%d", 4))
	monday4 := monday3.AddDate(0, 0, 7)
	srv.RunScheduledDigestTick(ctx, monday4)
	if sent.Load() != 2 {
		t.Fatalf("expected 2 sends after week 4, got %d", sent.Load())
	}

	finalSnaps, _ := srv.repo.ListTopologySnapshots(ctx)
	manualKept := false
	autoCount := 0
	for _, s := range finalSnaps {
		if s.ID == "snap-manual-keep" {
			manualKept = true
		}
		if strings.HasPrefix(s.ID, domain.AutoDigestSnapshotPrefix) {
			autoCount++
		}
	}
	if !manualKept {
		t.Fatalf("scheduler pruning removed manual snapshot!")
	}
	if autoCount != 2 {
		t.Fatalf("expected exactly 2 auto snapshots after pruning, got %d (%+v)", autoCount, finalSnaps)
	}
}

func TestDriftSameSecondAutoDigestFeedOrderAndEmailActorMasking(t *testing.T) {
	srv, cleanup := newTestServer(t)
	defer cleanup()

	var receivedActor string
	var receivedBody string
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		buf := new(bytes.Buffer)
		_, _ = buf.ReadFrom(r.Body)
		receivedBody = buf.String()
		_ = json.Unmarshal(buf.Bytes(), &payload)
		if a, ok := payload["actor"].(string); ok {
			receivedActor = a
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	srv.SetNotifier(notify.NewDispatcherWithOptions([]notify.WebhookConfig{
		{Name: "generic-hook", Format: "generic", URL: hookSrv.URL, Events: []string{"topology.drift"}},
	}, notify.Options{AllowPrivateNetworks: true, AllowLoopback: true}))
	srv.SetAuthenticator(auth.NewAuthenticator(auth.Config{
		Enabled: true,
	}))
	srv.SetLocalAuthEnabled(true)

	admin := domain.LocalUser{
		ID:           "usr-email-admin",
		Email:        "admin@example.com",
		DisplayName:  "admin@example.com",
		PasswordHash: "hashed",
		Role:         "admin",
		Workspaces:   []string{"default"},
	}
	if err := srv.repo.BootstrapFirstAdmin(context.Background(), admin); err != nil {
		t.Fatalf("BootstrapFirstAdmin: %v", err)
	}
	rawSess := "sess-email-actor-test"
	nowUTC := time.Now().UTC()
	if err := srv.repo.CreateSession(context.Background(), domain.UserSession{
		ID:         "sid-email-1",
		UserID:     admin.ID,
		TokenHash:  auth.HashToken(rawSess),
		CreatedAt:  nowUTC.Format(time.RFC3339Nano),
		ExpiresAt:  nowUTC.Add(time.Hour).Format(time.RFC3339Nano),
		LastSeenAt: nowUTC.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	ctx := store.WithWorkspace(context.Background(), "default")
	seedBasicTopo(t, srv, "default", "orders")
	baseTopo, _ := srv.repo.GetTopology(ctx)
	nowSnap := time.Now().UTC()
	if nowSnap.Nanosecond() < int(100*time.Millisecond) {
		time.Sleep(100 * time.Millisecond)
		nowSnap = time.Now().UTC()
	}
	baseTime := nowSnap.Add(-50 * time.Millisecond)
	if err := srv.repo.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.BuildSnapshotMeta("snap-base", "Base", baseTime, baseTopo),
		Topology:             baseTopo,
	}); err != nil {
		t.Fatalf("SaveTopologySnapshot: %v", err)
	}
	seedBasicTopo(t, srv, "default", "billing")

	// Oversized request body returns 413
	bigBody := bytes.NewBufferString(`{"from":"` + strings.Repeat("a", 17<<10) + `"}`)
	bigReq := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bigBody)
	bigReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: rawSess})
	bigReq.Header.Set("X-AINE-CSRF", "1")
	bigReq.Header.Set("Origin", "http://example.com")
	bigRec := httptest.NewRecorder()
	srv.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized body, got %d (%s)", bigRec.Code, bigRec.Body.String())
	}

	// Same-second saveBaseline: true does not collide with snap-base and masks admin email
	sendReq := httptest.NewRequest(http.MethodPost, "/api/drift/digest/send", bytes.NewBufferString(`{"saveBaseline":true}`))
	sendReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: rawSess})
	sendReq.Header.Set("X-AINE-CSRF", "1")
	sendReq.Header.Set("Origin", "http://example.com")
	sendReq.Header.Set("Content-Type", "application/json")
	sendRec := httptest.NewRecorder()
	srv.ServeHTTP(sendRec, sendReq)
	if sendRec.Code != http.StatusOK {
		t.Fatalf("POST /send expected 200, got %d (%s)", sendRec.Code, sendRec.Body.String())
	}
	if strings.Contains(receivedBody, "admin@example.com") {
		t.Fatalf("outbound webhook payload leaked admin email: %s", receivedBody)
	}
	if receivedActor != "manual-admin" {
		t.Fatalf("expected actor=manual-admin when subject/displayName are emails, got %q", receivedActor)
	}

	feedReq := httptest.NewRequest(http.MethodGet, "/api/drift/feed?limit=10", nil)
	feedReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: rawSess})
	feedRec := httptest.NewRecorder()
	srv.ServeHTTP(feedRec, feedReq)
	if feedRec.Code != http.StatusOK {
		t.Fatalf("GET /feed expected 200, got %d (%s)", feedRec.Code, feedRec.Body.String())
	}
	var feed struct {
		Entries []domain.ChangeFeedEntry `json:"entries"`
	}
	if err := json.Unmarshal(feedRec.Body.Bytes(), &feed); err != nil {
		t.Fatalf("decode feed: %v", err)
	}
	if len(feed.Entries) < 2 || feed.Entries[1].Kind != "weekly_digest" || feed.Entries[1].From.ID != "snap-base" || !strings.HasPrefix(feed.Entries[1].To.ID, domain.AutoDigestSnapshotPrefix) {
		t.Fatalf("expected weekly_digest (snap-base -> snap-auto-digest-...), got: %+v", feed.Entries)
	}
}

func TestDigestHelpersUTF8AndPlaygroundSetNotifier(t *testing.T) {
	// Rune-safe truncation on multi-byte UTF-8 error message
	longUTF8 := strings.Repeat("é", 260)
	redacted := redactDigestError(errors.New(longUTF8))
	if !utf8.ValidString(redacted) {
		t.Fatalf("redactDigestError produced invalid UTF-8: %q", redacted)
	}
	if len([]rune(redacted)) != 240 || !strings.HasSuffix(redacted, "...") {
		t.Fatalf("expected 240 runes ending with ..., got %d runes (%q)", len([]rune(redacted)), redacted)
	}

	// SetNotifier is a no-op in playground mode
	srv := newTestPlaygroundServer(t)
	srv.SetNotifier(notify.NewDispatcher([]notify.WebhookConfig{
		{Name: "pg-hook", Format: "generic", URL: "https://hooks.example.com/1"},
	}))
	if srv.notifier != nil {
		t.Fatalf("expected SetNotifier to be ignored in playground mode")
	}
}
