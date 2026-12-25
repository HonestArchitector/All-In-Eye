package ingest

import (
	"context"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
	"github.com/HonestArchitector/All-In-Eye/backend/internal/store"
)

func TestSeedPlayground(t *testing.T) {
	repo, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open in-memory store: %v", err)
	}
	defer func() { _ = repo.Close() }()

	spansByWS := make(map[string][]domain.TraceSpan)
	logsByWS := make(map[string][]domain.LogRecord)
	recSpans := func(wsID string, spans []domain.TraceSpan) {
		spansByWS[wsID] = append(spansByWS[wsID], spans...)
	}
	recLogs := func(wsID string, logs []domain.LogRecord) {
		logsByWS[wsID] = append(logsByWS[wsID], logs...)
	}

	ctx := context.Background()
	if err := SeedPlayground(ctx, repo, recSpans, recLogs); err != nil {
		t.Fatalf("SeedPlayground failed: %v", err)
	}

	wsList, err := repo.ListWorkspaces(ctx)
	if err != nil {
		t.Fatalf("list workspaces: %v", err)
	}
	wsSet := make(map[string]bool, len(wsList))
	for _, ws := range wsList {
		wsSet[ws.ID] = true
	}

	now := time.Now().UTC()
	cutoff := now.Add(-1 * time.Hour)

	for _, wsID := range PlaygroundWorkspaces {
		if !wsSet[wsID] {
			t.Fatalf("expected playground workspace %q to be created", wsID)
		}
		wsCtx := store.WithWorkspace(ctx, wsID)
		topo, err := repo.GetTopology(wsCtx)
		if err != nil {
			t.Fatalf("%s: GetTopology: %v", wsID, err)
		}
		if len(topo.Services) == 0 {
			t.Errorf("%s: expected non-empty services", wsID)
		}
		if len(topo.Containers) == 0 {
			t.Errorf("%s: expected non-empty containers", wsID)
		}
		if len(topo.Edges) == 0 {
			t.Errorf("%s: expected non-empty edges", wsID)
		}
		findings := domain.AnalyzeHeuristics(topo)
		if wsID == "ecommerce-outbox" && len(findings) == 0 {
			t.Errorf("%s: expected non-empty heuristic findings", wsID)
		}
	}

	// Verify telemetry freshness across instrumented showcase workspaces.
	for _, wsID := range []string{"ecommerce-outbox", "fintech-k8s", "ai-streaming"} {
		spans := spansByWS[wsID]
		logs := logsByWS[wsID]
		if len(spans) == 0 {
			t.Errorf("%s: expected non-empty trace spans", wsID)
		}
		if len(logs) == 0 {
			t.Errorf("%s: expected non-empty logs", wsID)
		}
		for _, sp := range spans {
			if sp.StartTime.Before(cutoff) || sp.StartTime.After(now.Add(1*time.Minute)) {
				t.Errorf("%s: span %s timestamp %v not within last hour (now=%v)", wsID, sp.SpanID, sp.StartTime, now)
				break
			}
		}
		for _, lr := range logs {
			if lr.Timestamp.Before(cutoff) || lr.Timestamp.After(now.Add(1*time.Minute)) {
				t.Errorf("%s: log %s timestamp %v not within last hour (now=%v)", wsID, lr.ID, lr.Timestamp, now)
				break
			}
		}
	}

	// Workspace 1: baseline snapshot, Iris snapshots, checkout flow.
	ecomCtx := store.WithWorkspace(ctx, "ecommerce-outbox")
	snaps, err := repo.ListTopologySnapshots(ecomCtx)
	if err != nil || len(snaps) == 0 {
		t.Fatalf("ecommerce-outbox: expected baseline topology snapshot, got %d (err=%v)", len(snaps), err)
	}
	if _, err := repo.GetSnapshot(ecomCtx, "svc:order-service"); err != nil {
		t.Errorf("ecommerce-outbox: missing Iris snapshot for svc:order-service: %v", err)
	}
	if _, err := repo.GetSnapshot(ecomCtx, "svc:payment-service"); err != nil {
		t.Errorf("ecommerce-outbox: missing Iris snapshot for svc:payment-service: %v", err)
	}
	ecomFlows, err := repo.ListUserFlows(ecomCtx)
	if err != nil || len(ecomFlows) == 0 {
		t.Errorf("ecommerce-outbox: expected checkout flow, got %d (err=%v)", len(ecomFlows), err)
	}
	baseSnap, err := repo.GetTopologySnapshot(ecomCtx, snaps[0].ID)
	if err != nil {
		t.Fatalf("ecommerce-outbox: load baseline snapshot: %v", err)
	}
	liveTopo, err := repo.GetTopology(ecomCtx)
	if err != nil {
		t.Fatalf("ecommerce-outbox: load live topology: %v", err)
	}
	diff := domain.DiffTopologies(
		domain.TopologyDiffRef{ID: baseSnap.ID, Label: baseSnap.Label},
		domain.TopologyDiffRef{ID: "live", Label: "Live"},
		baseSnap.Topology,
		liveTopo,
	)
	if diff.Summary.AddedServices+diff.Summary.AddedEdges+diff.Summary.RemovedServices+diff.Summary.RemovedEdges == 0 {
		t.Errorf("ecommerce-outbox: expected non-empty release diff between v1.0.0 baseline and v2")
	}

	// Workspace 3: Iris snapshot and 2 drafts.
	monoCtx := store.WithWorkspace(ctx, "monolith-migration")
	if _, err := repo.GetSnapshot(monoCtx, "svc:shop-monolith"); err != nil {
		t.Errorf("monolith-migration: missing Iris snapshot for svc:shop-monolith: %v", err)
	}
	drafts, err := repo.ListDrafts(monoCtx)
	if err != nil || len(drafts) != 2 {
		t.Errorf("monolith-migration: expected 2 drafts, got %d (err=%v)", len(drafts), err)
	}

	// Workspace 4: RAG flow.
	aiCtx := store.WithWorkspace(ctx, "ai-streaming")
	aiFlows, err := repo.ListUserFlows(aiCtx)
	if err != nil || len(aiFlows) == 0 {
		t.Errorf("ai-streaming: expected RAG flow, got %d (err=%v)", len(aiFlows), err)
	}

	// Idempotency: calling SeedPlayground a second time succeeds without duplicating snapshots/drafts.
	if err := SeedPlayground(ctx, repo, nil, nil); err != nil {
		t.Fatalf("second SeedPlayground call failed: %v", err)
	}
	snapsAfter, _ := repo.ListTopologySnapshots(ecomCtx)
	if len(snapsAfter) != len(snaps) {
		t.Errorf("expected idempotent topology snapshots count %d, got %d", len(snaps), len(snapsAfter))
	}
}
