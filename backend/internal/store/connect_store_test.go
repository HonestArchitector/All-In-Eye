package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestScrapeTargetsCRUDAndWorkspaceIsolation(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctxDefault := WithWorkspace(context.Background(), "default")
	ctxOther := WithWorkspace(context.Background(), "team-b")
	if err := repo.CreateWorkspace(context.Background(), domain.Workspace{ID: "team-b", Name: "Team B"}); err != nil {
		t.Fatalf("create workspace: %v", err)
	}

	ver, err := repo.SchemaVersion(ctxDefault)
	if err != nil || ver < 7 {
		t.Fatalf("expected schema version >= 7, got %d (err=%v)", ver, err)
	}

	targetA := domain.ScrapeTarget{
		ID:       "conn-pg-1",
		Name:     "Orders DB",
		Kind:     "postgres",
		Endpoint: "db.internal:5432/orders",
		Config: domain.ScrapeTargetConfig{
			Host:     "db.internal",
			Port:     5432,
			Database: "orders",
			Username: "ro_user",
			SSLMode:  "require",
			Schemas:  []string{"public"},
		},
		SecretEnc: "enc:v1:abc",
		CreatedBy: "admin",
	}
	if err := repo.SaveScrapeTarget(ctxDefault, targetA); err != nil {
		t.Fatalf("SaveScrapeTarget default: %v", err)
	}

	targetB := domain.ScrapeTarget{
		ID:       "conn-redis-1",
		Name:     "Cache Redis",
		Kind:     "redis",
		Endpoint: "redis.internal:6379",
		Config: domain.ScrapeTargetConfig{
			Host: "redis.internal",
			Port: 6379,
		},
		CreatedBy: "admin",
	}
	if err := repo.SaveScrapeTarget(ctxOther, targetB); err != nil {
		t.Fatalf("SaveScrapeTarget team-b: %v", err)
	}

	defaultList, err := repo.ListScrapeTargets(ctxDefault)
	if err != nil || len(defaultList) != 1 || defaultList[0].ID != "conn-pg-1" || !defaultList[0].HasSecret {
		t.Fatalf("unexpected default targets: %+v (err=%v)", defaultList, err)
	}

	allList, err := repo.ListAllScrapeTargets(context.Background())
	if err != nil || len(allList) != 2 {
		t.Fatalf("expected 2 total targets across workspaces, got %d (err=%v)", len(allList), err)
	}

	if _, err := repo.GetScrapeTarget(ctxOther, "conn-pg-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected workspace isolation ErrNotFound, got %v", err)
	}

	now := time.Now().UTC()
	if err := repo.UpdateScrapeTargetStatus(ctxDefault, "conn-pg-1", &now, &now, "", 12); err != nil {
		t.Fatalf("UpdateScrapeTargetStatus: %v", err)
	}
	got, err := repo.GetScrapeTarget(ctxDefault, "conn-pg-1")
	if err != nil {
		t.Fatalf("GetScrapeTarget: %v", err)
	}
	if got.DiscoveredResources != 12 || got.LastSuccessAt == nil || got.LastRunAt == nil {
		t.Fatalf("unexpected updated status: %+v", got)
	}

	if err := repo.DeleteScrapeTarget(ctxDefault, "conn-pg-1"); err != nil {
		t.Fatalf("DeleteScrapeTarget: %v", err)
	}
	if err := repo.DeleteScrapeTarget(ctxDefault, "conn-pg-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected second delete ErrNotFound, got %v", err)
	}
}
