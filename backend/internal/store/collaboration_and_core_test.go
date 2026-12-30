package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestStoreOpenPingAndCoreOperations(t *testing.T) {
	repo, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open(:memory:) failed: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := context.Background()
	if err := repo.Ping(ctx); err != nil {
		t.Fatalf("Ping failed: %v", err)
	}
	if ss, ok := repo.(*sqlStore); ok {
		ss.SetServiceAliases(map[string]string{"orders-api": "orders"})
	}

	// Leader lock on SQLite is always acquired with a no-op release.
	acquired, release, err := repo.TryAcquireLeaderLock(ctx, 42)
	if err != nil || !acquired {
		t.Fatalf("expected SQLite leader lock acquired=true, got %v, %v", acquired, err)
	}
	release()

	// Layout round-trip & overwrite
	if err := repo.SaveLayout(ctx, map[string]domain.NodePosition{
		"svc-a": {X: 10, Y: 20},
		"svc-b": {X: 300, Y: 400},
	}); err != nil {
		t.Fatalf("SaveLayout failed: %v", err)
	}
	if err := repo.SaveLayout(ctx, map[string]domain.NodePosition{
		"svc-a": {X: 55, Y: 66},
	}); err != nil {
		t.Fatalf("SaveLayout overwrite failed: %v", err)
	}
	layout, err := repo.GetLayout(ctx)
	if err != nil {
		t.Fatalf("GetLayout failed: %v", err)
	}
	if layout["svc-a"].X != 55 || layout["svc-a"].Y != 66 || layout["svc-b"].X != 300 {
		t.Fatalf("unexpected layout: %+v", layout)
	}

	// Service snapshots round-trip & ErrNotFound
	if _, err := repo.GetSnapshot(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing snapshot, got %v", err)
	}
	if err := repo.SaveSnapshot(ctx, domain.ServiceSnapshot{
		ServiceID: "orders",
		Version:   "v1.0.0",
		Language:  "go",
		FactsJSON: []byte(`{"modules":[]}`),
	}); err != nil {
		t.Fatalf("SaveSnapshot failed: %v", err)
	}
	snap, err := repo.GetSnapshot(ctx, "orders")
	if err != nil {
		t.Fatalf("GetSnapshot failed: %v", err)
	}
	if snap.ServiceID != "orders" || snap.Version != "v1.0.0" || snap.Language != "go" {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}
	snaps, err := repo.ListSnapshots(ctx)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("expected 1 snapshot, got %d (%v)", len(snaps), err)
	}

	// Topology snapshots round-trip & delete
	if _, err := repo.GetTopologySnapshot(ctx, "missing-snap"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing topology snapshot, got %v", err)
	}
	if err := repo.DeleteTopologySnapshot(ctx, "missing-snap"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting missing topology snapshot, got %v", err)
	}
	topo := domain.Topology{
		Services: []domain.Service{{ID: "svc-a", Name: "Service A", Language: "go", Source: "demo"}},
	}
	topoSnap := domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{
			ID:        "snap-1",
			Label:     "baseline",
			CreatedAt: time.Now().UTC(),
		},
		Topology: topo,
	}
	if err := repo.SaveTopologySnapshot(ctx, topoSnap); err != nil {
		t.Fatalf("SaveTopologySnapshot failed: %v", err)
	}
	gotTopoSnap, err := repo.GetTopologySnapshot(ctx, topoSnap.ID)
	if err != nil {
		t.Fatalf("GetTopologySnapshot failed: %v", err)
	}
	if gotTopoSnap.Label != "baseline" || len(gotTopoSnap.Topology.Services) != 1 {
		t.Fatalf("unexpected topology snapshot: %+v", gotTopoSnap)
	}
	if err := repo.DeleteTopologySnapshot(ctx, topoSnap.ID); err != nil {
		t.Fatalf("DeleteTopologySnapshot failed: %v", err)
	}

	// ResetTopology isolates active workspace from other workspaces.
	if err := repo.CreateWorkspace(ctx, domain.Workspace{ID: "ws2", Name: "WS2"}); err != nil {
		t.Fatalf("CreateWorkspace failed: %v", err)
	}
	ws2Ctx := WithWorkspace(ctx, "ws2")
	if err := repo.SaveSnapshot(ws2Ctx, domain.ServiceSnapshot{
		ServiceID: "ws2-svc",
		Version:   "v1",
		Language:  "ts",
		FactsJSON: []byte(`{}`),
	}); err != nil {
		t.Fatalf("SaveSnapshot ws2 failed: %v", err)
	}
	if err := repo.ResetTopology(ctx); err != nil {
		t.Fatalf("ResetTopology failed: %v", err)
	}
	if afterReset, _ := repo.ListSnapshots(ctx); len(afterReset) != 0 {
		t.Fatalf("expected default workspace cleared, got %d snapshots", len(afterReset))
	}
	if ws2Snaps, _ := repo.ListSnapshots(ws2Ctx); len(ws2Snaps) != 1 {
		t.Fatalf("expected ws2 preserved, got %d snapshots", len(ws2Snaps))
	}

	// Draft comments & DeleteDraft
	if _, err := repo.UpdateDraftComments(ctx, "missing", func(c []domain.BoardComment) ([]domain.BoardComment, error) {
		return c, nil
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound updating missing draft comments, got %v", err)
	}
	if err := repo.DeleteDraft(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting missing draft, got %v", err)
	}
	draft := domain.DraftOverlay{
		ID:       "draft-1",
		Name:     "Refactor",
		Revision: 1,
		Status:   domain.BoardStatusDraft,
	}
	if err := repo.SaveDraft(ctx, draft); err != nil {
		t.Fatalf("SaveDraft failed: %v", err)
	}
	savedDraft, err := repo.GetDraft(ctx, draft.ID)
	if err != nil {
		t.Fatalf("GetDraft failed: %v", err)
	}
	updatedDraft, err := repo.UpdateDraftComments(ctx, savedDraft.ID, func(c []domain.BoardComment) ([]domain.BoardComment, error) {
		return append(c, domain.BoardComment{ID: "c1", TargetID: "board", Text: "Split DB", Author: "alice"}), nil
	})
	if err != nil {
		t.Fatalf("UpdateDraftComments failed: %v", err)
	}
	if updatedDraft.Revision != savedDraft.Revision || len(updatedDraft.Comments) != 1 {
		t.Fatalf("expected comment appended without revision bump, got rev=%d comments=%d", updatedDraft.Revision, len(updatedDraft.Comments))
	}

	// Draft versions round-trip & ordering
	v1, err := repo.SaveDraftVersion(ctx, domain.DraftVersion{
		DraftID:  savedDraft.ID,
		Author:   "alice",
		Summary:  "initial",
		Snapshot: updatedDraft,
	})
	if err != nil {
		t.Fatalf("SaveDraftVersion v1 failed: %v", err)
	}
	v2, err := repo.SaveDraftVersion(ctx, domain.DraftVersion{
		DraftID:  savedDraft.ID,
		Author:   "bob",
		Summary:  "second",
		Snapshot: updatedDraft,
	})
	if err != nil {
		t.Fatalf("SaveDraftVersion v2 failed: %v", err)
	}
	if v1.Version != 1 || v2.Version != 2 {
		t.Fatalf("expected auto versions 1 and 2, got %d and %d", v1.Version, v2.Version)
	}
	vers, err := repo.ListDraftVersions(ctx, savedDraft.ID)
	if err != nil || len(vers) != 2 || vers[0].Version != 2 || vers[1].Version != 1 {
		t.Fatalf("unexpected draft versions list: %+v (%v)", vers, err)
	}
	gotVer, err := repo.GetDraftVersion(ctx, savedDraft.ID, v1.ID)
	if err != nil || gotVer.Summary != "initial" {
		t.Fatalf("unexpected GetDraftVersion: %+v (%v)", gotVer, err)
	}
	if _, err := repo.GetDraftVersion(ctx, savedDraft.ID, "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing version, got %v", err)
	}

	if err := repo.DeleteDraft(ctx, savedDraft.ID); err != nil {
		t.Fatalf("DeleteDraft failed: %v", err)
	}

	// User flows CRUD
	flow := domain.UserFlow{
		ID:          "flow-1",
		Name:        "Checkout",
		Description: "End-to-end payment",
		Steps:       []domain.UserFlowStep{{Order: 1, Title: "Submit", NodeID: "orders"}},
	}
	if err := repo.SaveUserFlow(ctx, flow); err != nil {
		t.Fatalf("SaveUserFlow failed: %v", err)
	}
	flows, err := repo.ListUserFlows(ctx)
	if err != nil || len(flows) != 1 || flows[0].Name != "Checkout" {
		t.Fatalf("unexpected ListUserFlows: %+v (%v)", flows, err)
	}
	if err := repo.DeleteUserFlow(ctx, flow.ID); err != nil {
		t.Fatalf("DeleteUserFlow failed: %v", err)
	}
	if err := repo.DeleteUserFlow(ctx, flow.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting missing flow, got %v", err)
	}

	// API tokens & Audit events
	exp := time.Now().UTC().Add(24 * time.Hour)
	if err := repo.CreateAPIToken(ctx, domain.APIToken{
		ID:         "tok-1",
		Name:       "CI",
		Prefix:     "aine_ci",
		TokenHash:  "hash-abc",
		Role:       "viewer",
		Workspaces: []string{"default"},
		CreatedBy:  "admin",
		ExpiresAt:  &exp,
	}); err != nil {
		t.Fatalf("CreateAPIToken failed: %v", err)
	}
	toks, err := repo.ListAPITokens(ctx)
	if err != nil || len(toks) != 1 || toks[0].Name != "CI" || toks[0].ExpiresAt == nil {
		t.Fatalf("unexpected ListAPITokens: %+v (%v)", toks, err)
	}
	lookedUp, err := repo.LookupAPITokenByHash(ctx, "hash-abc")
	if err != nil || lookedUp.ID != "tok-1" {
		t.Fatalf("unexpected LookupAPITokenByHash: %+v (%v)", lookedUp, err)
	}
	if _, err := repo.LookupAPITokenByHash(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing token hash, got %v", err)
	}
	if err := repo.RevokeAPIToken(ctx, "tok-1"); err != nil {
		t.Fatalf("RevokeAPIToken failed: %v", err)
	}
	if err := repo.RevokeAPIToken(ctx, "tok-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound revoking already-revoked token, got %v", err)
	}

	if err := repo.AppendAuditEvent(ctx, domain.AuditEvent{
		Actor:  "alice",
		Action: "draft.save",
		Target: "draft-1",
		Status: 200,
	}); err != nil {
		t.Fatalf("AppendAuditEvent failed: %v", err)
	}
	if err := repo.AppendAuditEvent(ctx, domain.AuditEvent{
		WorkspaceID: "ws2",
		Actor:       "bob",
		Action:      "user.login",
		Target:      "bob",
		Status:      200,
	}); err != nil {
		t.Fatalf("AppendAuditEvent 2 failed: %v", err)
	}
	audAll, err := repo.ListAuditEvents(ctx, domain.AuditQuery{})
	if err != nil || len(audAll) != 2 {
		t.Fatalf("expected 2 audit events, got %d (%v)", len(audAll), err)
	}
	audFiltered, err := repo.ListAuditEvents(ctx, domain.AuditQuery{
		WorkspaceID: "default",
		Action:      "draft.save",
		Actor:       "alice",
		Limit:       10,
	})
	if err != nil || len(audFiltered) != 1 || audFiltered[0].Actor != "alice" {
		t.Fatalf("unexpected filtered audit events: %+v (%v)", audFiltered, err)
	}

	// mergeDirection helper edge cases
	if mergeDirection(domain.DirectionOut, domain.DirectionOut) != domain.DirectionOut {
		t.Fatalf("same directions should stay equal")
	}
	if mergeDirection("", domain.DirectionIn) != domain.DirectionIn {
		t.Fatalf("empty left direction should adopt right")
	}
	if mergeDirection(domain.DirectionOut, "") != domain.DirectionOut {
		t.Fatalf("empty right direction should keep left")
	}
	if mergeDirection(domain.DirectionOut, domain.DirectionIn) != domain.DirectionBoth {
		t.Fatalf("opposite directions should merge to both")
	}
}
