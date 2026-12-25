package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/ingest"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func newTestPlaygroundServer(t *testing.T) *Server {
	t.Helper()
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open in-memory store: %v", err)
	}
	t.Cleanup(func() { _ = repo.Close() })

	srv := NewServer(repo)
	srv.SetPlaygroundMode(true)
	err = ingest.SeedPlayground(
		context.Background(),
		repo,
		func(wsID string, spans []domain.TraceSpan) {
			srv.RecordDemoTelemetry(wsID, spans, nil)
		},
		func(wsID string, logs []domain.LogRecord) {
			srv.RecordDemoTelemetry(wsID, nil, logs)
		},
	)
	if err != nil {
		t.Fatalf("seed playground: %v", err)
	}
	return srv
}

func TestPlaygroundReadEndpointsAndMetadata(t *testing.T) {
	srv := newTestPlaygroundServer(t)

	// /api/auth/me reports playground: true
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/auth/me", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/auth/me expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var me map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("decode auth/me: %v", err)
	}
	if me["playground"] != true {
		t.Fatalf("expected playground=true in /api/auth/me, got %v", me["playground"])
	}

	// /api/health reports playground: true
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/health expected 200, got %d", rec.Code)
	}
	var health map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health["playground"] != true {
		t.Fatalf("expected playground=true in /api/health, got %v", health["playground"])
	}

	// /api/workspaces returns all 4 showcase workspaces
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/workspaces", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/workspaces expected 200, got %d", rec.Code)
	}
	var wsResp struct {
		Workspaces []domain.Workspace `json:"workspaces"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &wsResp); err != nil {
		t.Fatalf("decode workspaces: %v", err)
	}
	wsSet := make(map[string]bool)
	for _, ws := range wsResp.Workspaces {
		wsSet[ws.ID] = true
	}
	for _, id := range ingest.PlaygroundWorkspaces {
		if !wsSet[id] {
			t.Fatalf("missing showcase workspace %q in /api/workspaces", id)
		}
	}

	// Read endpoints across all 4 showcase workspaces.
	for _, wsID := range ingest.PlaygroundWorkspaces {
		for _, p := range []string{
			"/api/topology",
			"/api/heuristics",
			"/api/flows",
			"/api/drafts",
			"/api/snapshots",
			"/api/telemetry/summary",
		} {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			req.Header.Set("X-Atlas-Workspace", wsID)
			rr := httptest.NewRecorder()
			srv.ServeHTTP(rr, req)
			if rr.Code != http.StatusOK {
				t.Errorf("GET %s (ws=%s) expected 200, got %d (%s)", p, wsID, rr.Code, rr.Body.String())
			}
		}
	}

	// Release Diff works out of the box in ecommerce-outbox.
	snapReq := httptest.NewRequest(http.MethodGet, "/api/snapshots", nil)
	snapReq.Header.Set("X-Atlas-Workspace", "ecommerce-outbox")
	snapRec := httptest.NewRecorder()
	srv.ServeHTTP(snapRec, snapReq)
	var snapResp struct {
		Snapshots []domain.TopologySnapshotMeta `json:"snapshots"`
	}
	if err := json.Unmarshal(snapRec.Body.Bytes(), &snapResp); err != nil || len(snapResp.Snapshots) == 0 {
		t.Fatalf("expected baseline snapshot in ecommerce-outbox, got %d (err=%v)", len(snapResp.Snapshots), err)
	}
	diffReq := httptest.NewRequest(http.MethodGet, "/api/diff?from="+snapResp.Snapshots[0].ID+"&to=live", nil)
	diffReq.Header.Set("X-Atlas-Workspace", "ecommerce-outbox")
	diffRec := httptest.NewRecorder()
	srv.ServeHTTP(diffRec, diffReq)
	if diffRec.Code != http.StatusOK {
		t.Fatalf("GET /api/diff expected 200, got %d (%s)", diffRec.Code, diffRec.Body.String())
	}

	// Drift feed works out of the box with v1.0.0 (baseline) -> Live in ecommerce-outbox.
	feedReq := httptest.NewRequest(http.MethodGet, "/api/drift/feed", nil)
	feedReq.Header.Set("X-Atlas-Workspace", "ecommerce-outbox")
	feedRec := httptest.NewRecorder()
	srv.ServeHTTP(feedRec, feedReq)
	if feedRec.Code != http.StatusOK {
		t.Fatalf("GET /api/drift/feed expected 200, got %d (%s)", feedRec.Code, feedRec.Body.String())
	}
	var feedResp struct {
		WorkspaceID string                   `json:"workspaceId"`
		Entries     []domain.ChangeFeedEntry `json:"entries"`
	}
	if err := json.Unmarshal(feedRec.Body.Bytes(), &feedResp); err != nil {
		t.Fatalf("decode drift feed: %v", err)
	}
	if len(feedResp.Entries) == 0 || feedResp.Entries[0].Kind != "live_drift" || feedResp.Entries[0].From.Label != "v1.0.0 (baseline)" || feedResp.Entries[0].To.Label != "Live" {
		t.Fatalf("unexpected ecommerce-outbox drift feed: %+v", feedResp)
	}

	// Digest preview works in playground with webhookCount=0.
	prevReq := httptest.NewRequest(http.MethodGet, "/api/drift/digest/preview", nil)
	prevReq.Header.Set("X-Atlas-Workspace", "ecommerce-outbox")
	prevRec := httptest.NewRecorder()
	srv.ServeHTTP(prevRec, prevReq)
	if prevRec.Code != http.StatusOK {
		t.Fatalf("GET /api/drift/digest/preview expected 200, got %d (%s)", prevRec.Code, prevRec.Body.String())
	}
	var prevResp domain.ArchitectureDigest
	if err := json.Unmarshal(prevRec.Body.Bytes(), &prevResp); err != nil {
		t.Fatalf("decode drift preview: %v", err)
	}
	if prevResp.WebhookCount != 0 {
		t.Fatalf("expected webhookCount=0 in playground, got %d", prevResp.WebhookCount)
	}

	// Telemetry summary in ecommerce-outbox has traces and logs.
	sumReq := httptest.NewRequest(http.MethodGet, "/api/telemetry/summary", nil)
	sumReq.Header.Set("X-Atlas-Workspace", "ecommerce-outbox")
	sumRec := httptest.NewRecorder()
	srv.ServeHTTP(sumRec, sumReq)
	var sum domain.TelemetrySummary
	if err := json.Unmarshal(sumRec.Body.Bytes(), &sum); err != nil {
		t.Fatalf("decode telemetry summary: %v", err)
	}
	if sum.TotalTraces == 0 || sum.TotalLogs == 0 {
		t.Fatalf("expected non-empty telemetry in ecommerce-outbox, got traces=%d logs=%d", sum.TotalTraces, sum.TotalLogs)
	}

	// Embed SVG respects ?workspace= query parameter.
	svgRec := httptest.NewRecorder()
	srv.ServeHTTP(svgRec, httptest.NewRequest(http.MethodGet, "/api/embed/svg?workspace=ecommerce-outbox", nil))
	if svgRec.Code != http.StatusOK {
		t.Fatalf("GET /api/embed/svg expected 200, got %d (%s)", svgRec.Code, svgRec.Body.String())
	}
	svgBody := svgRec.Body.String()
	if !bytes.Contains([]byte(svgBody), []byte("<svg")) || !bytes.Contains([]byte(svgBody), []byte("order-service")) {
		t.Fatalf("expected embed SVG to contain order-service, got: %s", svgBody)
	}
}

func TestPlaygroundBlocksMutationsAndSensitiveEndpoints(t *testing.T) {
	srv := newTestPlaygroundServer(t)

	mutations := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/ingest/compose", "services: {}"},
		{http.MethodPost, "/api/ingest/k8s", "kind: Service"},
		{http.MethodPost, "/v1/traces", `{"resourceSpans":[]}`},
		{http.MethodPatch, "/api/services/svc:order-service/owner", `{"owner":"attacker"}`},
		{http.MethodDelete, "/api/topology", ""},
		{http.MethodPost, "/api/demo/seed", ""},
		{http.MethodPost, "/api/workspaces", `{"id":"evil","name":"Evil"}`},
		{http.MethodPut, "/api/drafts/test", `{"name":"Hack"}`},
		{http.MethodPost, "/api/connect/probe", `{"kind":"postgres","host":"127.0.0.1"}`},
		{http.MethodPost, "/api/notifications/test", ""},
		{http.MethodPost, "/api/drift/digest/send", `{}`},
		{http.MethodPost, "/api/scrape/run", ""},
		{http.MethodPost, "//v1/traces", `{}`},
		{http.MethodPost, "/api/../api/workspaces", `{}`},
		{http.MethodPost, "/scim/v2/Users", `{}`},
		{http.MethodPost, "/api/auth/setup", `{}`},
		{http.MethodPost, "/api/auth/login", `{}`},
		{http.MethodPost, "/api/auth/logout", `{}`},
		{http.MethodPost, "/api/auth/invites/accept", `{}`},
		{http.MethodPost, "/api/drafts/d1/presence", `{"clientId":"c1"}`},
		{http.MethodDelete, "/api/drafts/d1/presence?clientId=c1", ""},
		{http.MethodPost, "/api/drafts/d1/lock", `{"clientId":"c1"}`},
		{http.MethodDelete, "/api/drafts/d1/lock?clientId=c1", ""},
		{http.MethodPost, "//api/auth/login", `{}`},
		{http.MethodPost, "/api/../api/users", `{}`},
	}
	for _, tc := range mutations {
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		req.Header.Set("Content-Type", "application/json")
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusForbidden {
			t.Errorf("%s %s expected 403, got %d (%s)", tc.method, tc.path, rr.Code, rr.Body.String())
		}
	}

	blockedReads := []string{
		"/metrics",
		"/api/tokens",
		"/api/tokens/tok-123",
		"/api/audit",
		"/api/audit/export",
		"/api/connect/targets",
		"/api/scrape/status",
		"//metrics",
		"/api/../api/tokens",
		"/api/./audit",
		"/api/../metrics",
		"/scim",
		"/scim/v2/Users",
		"/api/users",
		"/api/users/u1",
		"/api/users/invites",
		"/api/sessions",
		"/api/sessions/s1",
		"/api/invites",
		"/api/invites/i1",
		"/api/auth/setup",
		"/api/auth/login",
		"/api/auth/logout",
		"/api/auth/invites",
		"/api/auth/invites/tok123",
		"/api/drafts/d1/presence",
		"/api/drafts/d1/lock",
		"//api/users",
		"/api/../api/users",
		"/api/../api/auth/login",
		"/api/./sessions",
		"/api/drafts/d1/../d1/presence",
		"/api/drafts/d1/../d1/lock",
	}
	for _, p := range blockedReads {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			req := httptest.NewRequest(method, p, nil)
			rr := httptest.NewRecorder()
			srv.ServeHTTP(rr, req)
			if rr.Code != http.StatusForbidden {
				t.Errorf("%s %s expected 403, got %d (%s)", method, p, rr.Code, rr.Body.String())
			}
		}
	}
}
