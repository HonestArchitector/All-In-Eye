package store

import (
	"context"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestMigrationsRetentionAndLeaderLock(t *testing.T) {
	st, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = st.Close() }()

	ctx := context.Background()

	// 1. Versioned schema_migrations check
	ver, err := st.SchemaVersion(ctx)
	if err != nil {
		t.Fatalf("SchemaVersion failed: %v", err)
	}
	if ver != 6 {
		t.Fatalf("expected schema version 6, got %d", ver)
	}

	// 2. Leader lock on SQLite always succeeds
	acquired, release, err := st.TryAcquireLeaderLock(ctx, 12345)
	if err != nil || !acquired {
		t.Fatalf("expected SQLite leader lock acquired=true, got acquired=%v err=%v", acquired, err)
	}
	release()

	// 3. Seed one stale service + edge and one fresh service
	oldTime := time.Now().UTC().Add(-48 * time.Hour)
	freshTime := time.Now().UTC()
	err = st.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{
			{ID: "svc:old", Name: "Old Service", Source: domain.SourceOTLP, LastSeen: oldTime},
			{ID: "svc:fresh", Name: "Fresh Service", Source: domain.SourceOTLP, LastSeen: freshTime},
		},
		Edges: []domain.Edge{
			{ID: "edge:old:fresh", From: "svc:old", To: "svc:fresh", Kind: domain.EdgeHTTP, Direction: domain.DirectionOut, Count: 1, Source: domain.SourceOTLP},
		},
	})
	if err != nil {
		t.Fatalf("ApplyBatch failed: %v", err)
	}

	// Seed an old topology snapshot and an old audit event
	if err := st.SaveTopologySnapshot(ctx, domain.TopologySnapshot{
		TopologySnapshotMeta: domain.TopologySnapshotMeta{ID: "snap-old", Label: "Old", CreatedAt: oldTime},
	}); err != nil {
		t.Fatalf("SaveTopologySnapshot failed: %v", err)
	}
	if err := st.AppendAuditEvent(ctx, domain.AuditEvent{
		ID:        "aud-old",
		Timestamp: oldTime,
		Actor:     "admin",
		Action:    "topology.reset",
		Status:    200,
	}); err != nil {
		t.Fatalf("AppendAuditEvent failed: %v", err)
	}

	// 4. Apply 24h retention policy
	res, err := st.ApplyRetention(ctx, domain.RetentionPolicy{
		NodeTTL:     24 * time.Hour,
		SnapshotTTL: 24 * time.Hour,
		AuditTTL:    24 * time.Hour,
	})
	if err != nil {
		t.Fatalf("ApplyRetention failed: %v", err)
	}
	if res.DeletedServices != 1 || res.DeletedEdges != 1 || res.DeletedTopologySnapshots != 1 || res.DeletedAuditEvents != 1 {
		t.Fatalf("unexpected retention result: %+v", res)
	}

	// Verify fresh service remains intact
	topo, err := st.GetTopology(ctx)
	if err != nil {
		t.Fatalf("GetTopology failed: %v", err)
	}
	if len(topo.Services) != 1 || topo.Services[0].ID != "svc:fresh" {
		t.Fatalf("expected only svc:fresh to remain, got %+v", topo.Services)
	}
}
