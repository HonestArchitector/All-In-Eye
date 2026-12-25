package store

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestDriftStoreMigrationClaimsPruningAndCleanup(t *testing.T) {
	st, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = st.Close() }()

	ctx := context.Background()
	ver, err := st.SchemaVersion(ctx)
	if err != nil {
		t.Fatalf("SchemaVersion failed: %v", err)
	}
	if ver != 9 {
		t.Fatalf("expected schema version 9, got %d", ver)
	}

	if err := st.CreateWorkspace(ctx, domain.Workspace{ID: "ws-a", Name: "Workspace A"}); err != nil {
		t.Fatalf("CreateWorkspace ws-a: %v", err)
	}
	wsCtx := WithWorkspace(ctx, "ws-a")

	// 1. ClaimDigestRun enforces unique (workspace_id, schedule_window) when non-null
	win := "2026-W17"
	claimed, err := st.ClaimDigestRun(wsCtx, domain.DriftDigestRun{
		ID:             "run-sched-1",
		WorkspaceID:    "ws-a",
		TriggerType:    "scheduled",
		ScheduleWindow: &win,
		CreatedAt:      time.Date(2026, 4, 20, 9, 0, 0, 0, time.UTC),
	})
	if err != nil || !claimed {
		t.Fatalf("expected first scheduled claim to succeed, got claimed=%v err=%v", claimed, err)
	}
	claimedDup, err := st.ClaimDigestRun(wsCtx, domain.DriftDigestRun{
		ID:             "run-sched-2",
		WorkspaceID:    "ws-a",
		TriggerType:    "scheduled",
		ScheduleWindow: &win,
		CreatedAt:      time.Date(2026, 4, 20, 9, 5, 0, 0, time.UTC),
	})
	if err != nil || claimedDup {
		t.Fatalf("expected duplicate scheduled claim to be rejected, got claimed=%v err=%v", claimedDup, err)
	}
	// Same schedule window in another workspace is allowed (fresh timestamp so retention doesn't purge it)
	claimedOtherWS, err := st.ClaimDigestRun(ctx, domain.DriftDigestRun{
		ID:             "run-sched-default",
		WorkspaceID:    domain.DefaultWorkspaceID,
		TriggerType:    "scheduled",
		ScheduleWindow: &win,
		CreatedAt:      time.Now().UTC(),
	})
	if err != nil || !claimedOtherWS {
		t.Fatalf("expected same schedule window in default ws to succeed, got claimed=%v err=%v", claimedOtherWS, err)
	}
	// Multiple manual runs with NULL schedule_window are allowed
	for i := 1; i <= 2; i++ {
		ok, err := st.ClaimDigestRun(wsCtx, domain.DriftDigestRun{
			ID:          fmt.Sprintf("run-manual-%d", i),
			WorkspaceID: "ws-a",
			TriggerType: "manual",
			CreatedAt:   time.Date(2026, 4, 20, 10, i, 0, 0, time.UTC),
		})
		if err != nil || !ok {
			t.Fatalf("expected manual run %d claim to succeed, got ok=%v err=%v", i, ok, err)
		}
	}
	if err := st.CompleteDigestRun(wsCtx, "run-sched-1", "sent", "snap-1", "snap-2", true, "Observed changes", ""); err != nil {
		t.Fatalf("CompleteDigestRun failed: %v", err)
	}
	runs, err := st.ListDigestRuns(wsCtx, 10)
	if err != nil {
		t.Fatalf("ListDigestRuns failed: %v", err)
	}
	if len(runs) != 3 {
		t.Fatalf("expected 3 runs in ws-a, got %d", len(runs))
	}

	// 2. ListRecentTopologySnapshots respects limit & ordering, PruneAutoDigestSnapshots keeps manual snapshots
	baseTime := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	if err := st.SaveTopologySnapshot(wsCtx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{ID: "snap-manual-1", Label: "v1.0.0", CreatedAt: baseTime},
		Topology:             domain.Topology{Services: []domain.Service{{ID: "svc:m", Name: "Manual"}}},
	}); err != nil {
		t.Fatalf("Save manual snapshot failed: %v", err)
	}
	for i := 1; i <= 5; i++ {
		id := fmt.Sprintf("%s2026040%d-090000", domain.AutoDigestSnapshotPrefix, i)
		if err := st.SaveTopologySnapshot(wsCtx, domain.TopologySnapshot{
			TopologySnapshotMeta: domain.TopologySnapshotMeta{
				ID:        id,
				Label:     fmt.Sprintf("Weekly %d", i),
				CreatedAt: baseTime.Add(time.Duration(i) * 24 * time.Hour),
			},
			Topology: domain.Topology{Services: []domain.Service{{ID: fmt.Sprintf("svc:%d", i), Name: "Svc"}}},
		}); err != nil {
			t.Fatalf("Save auto snapshot %d failed: %v", i, err)
		}
	}

	recent, err := st.ListRecentTopologySnapshots(wsCtx, 3)
	if err != nil {
		t.Fatalf("ListRecentTopologySnapshots failed: %v", err)
	}
	if len(recent) != 3 || recent[0].ID != domain.AutoDigestSnapshotPrefix+"20260405-090000" {
		t.Fatalf("unexpected recent snapshots: %+v", recent)
	}

	pruned, err := st.PruneAutoDigestSnapshots(wsCtx, domain.AutoDigestSnapshotPrefix, 2)
	if err != nil {
		t.Fatalf("PruneAutoDigestSnapshots failed: %v", err)
	}
	if pruned != 3 {
		t.Fatalf("expected 3 pruned auto snapshots, got %d", pruned)
	}
	allLeft, err := st.ListTopologySnapshots(wsCtx)
	if err != nil {
		t.Fatalf("ListTopologySnapshots failed: %v", err)
	}
	if len(allLeft) != 3 {
		t.Fatalf("expected 1 manual + 2 auto snapshots remaining, got %d (%+v)", len(allLeft), allLeft)
	}
	foundManual := false
	for _, s := range allLeft {
		if s.ID == "snap-manual-1" {
			foundManual = true
		}
	}
	if !foundManual {
		t.Fatalf("PruneAutoDigestSnapshots deleted manual snapshot!")
	}

	// 3. DeleteWorkspace removes drift_digest_runs for deleted workspace
	if err := st.DeleteWorkspace(ctx, "ws-a"); err != nil {
		t.Fatalf("DeleteWorkspace failed: %v", err)
	}
	leftRuns, err := st.ListDigestRuns(wsCtx, 10)
	if err != nil {
		t.Fatalf("ListDigestRuns after delete failed: %v", err)
	}
	if len(leftRuns) != 0 {
		t.Fatalf("expected 0 digest runs after DeleteWorkspace, got %d", len(leftRuns))
	}

	// 4. ApplyRetention enforces an 8-day minimum floor for drift_digest_runs using SnapshotTTL (or AuditTTL fallback)
	recentRunTime := time.Now().UTC().Add(-48 * time.Hour)
	_, err = st.ClaimDigestRun(ctx, domain.DriftDigestRun{
		ID:          "run-recent-protected",
		WorkspaceID: domain.DefaultWorkspaceID,
		TriggerType: "manual",
		CreatedAt:   recentRunTime,
	})
	if err != nil {
		t.Fatalf("Claim recent run failed: %v", err)
	}
	expiredRunTime := time.Now().UTC().Add(-9 * 24 * time.Hour)
	_, err = st.ClaimDigestRun(ctx, domain.DriftDigestRun{
		ID:          "run-old-retention",
		WorkspaceID: domain.DefaultWorkspaceID,
		TriggerType: "manual",
		CreatedAt:   expiredRunTime,
	})
	if err != nil {
		t.Fatalf("Claim old run failed: %v", err)
	}
	res, err := st.ApplyRetention(ctx, domain.RetentionPolicy{AuditTTL: 24 * time.Hour})
	if err != nil {
		t.Fatalf("ApplyRetention failed: %v", err)
	}
	if res.DeletedDigestRuns != 1 {
		t.Fatalf("expected DeletedDigestRuns=1 (8-day floor preserves 48h run), got %d", res.DeletedDigestRuns)
	}
	remainingRuns, err := st.ListDigestRuns(ctx, 10)
	if err != nil {
		t.Fatalf("ListDigestRuns after retention failed: %v", err)
	}
	foundProtected := false
	for _, r := range remainingRuns {
		if r.ID == "run-recent-protected" {
			foundProtected = true
		}
		if r.ID == "run-old-retention" {
			t.Fatalf("expired 9-day-old digest run was not deleted")
		}
	}
	if !foundProtected {
		t.Fatalf("48h-old digest run should have been protected by 8-day retention floor")
	}

	// 5. Same-second topology_snapshots ordering preserves nanosecond precision and handles legacy RFC3339 rows
	sameSec := time.Date(2026, 12, 25, 22, 12, 40, 0, time.UTC)
	if err := st.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{ID: "snap-a", Label: "Earlier", CreatedAt: sameSec.Add(100 * time.Millisecond)},
		Topology:             domain.Topology{Services: []domain.Service{{ID: "svc:a", Name: "A"}}},
	}); err != nil {
		t.Fatalf("Save snap-a failed: %v", err)
	}
	if err := st.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{ID: "snap-b", Label: "Later", CreatedAt: sameSec.Add(800 * time.Millisecond)},
		Topology:             domain.Topology{Services: []domain.Service{{ID: "svc:b", Name: "B"}}},
	}); err != nil {
		t.Fatalf("Save snap-b failed: %v", err)
	}
	// Simulate a legacy second-precision RFC3339 row in the same second (000ms)
	if _, err := st.db.ExecContext(ctx, st.q(`
		INSERT INTO topology_snapshots (workspace_id, id, label, topology_json, created_at)
		VALUES (?, ?, ?, ?, ?)
	`), domain.DefaultWorkspaceID, "snap-legacy", "Legacy", `{"services":[]}`, sameSec.Format(time.RFC3339)); err != nil {
		t.Fatalf("insert legacy snapshot failed: %v", err)
	}
	orderedRecent, err := st.ListRecentTopologySnapshots(ctx, 10)
	if err != nil {
		t.Fatalf("ListRecentTopologySnapshots same-sec failed: %v", err)
	}
	if len(orderedRecent) < 3 || orderedRecent[0].ID != "snap-b" || orderedRecent[1].ID != "snap-a" || orderedRecent[2].ID != "snap-legacy" {
		t.Fatalf("unexpected same-second snapshot order (recent): %+v", orderedRecent)
	}
	orderedMeta, err := st.ListTopologySnapshots(ctx)
	if err != nil {
		t.Fatalf("ListTopologySnapshots same-sec failed: %v", err)
	}
	if len(orderedMeta) < 3 || orderedMeta[0].ID != "snap-b" || orderedMeta[1].ID != "snap-a" || orderedMeta[2].ID != "snap-legacy" {
		t.Fatalf("unexpected same-second snapshot order (meta): %+v", orderedMeta)
	}
}
