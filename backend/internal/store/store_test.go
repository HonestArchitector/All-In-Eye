package store

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestRebindQueryPostgres(t *testing.T) {
	in := `SELECT id FROM drafts WHERE workspace_id = ? AND id = ? AND share_token = ?`
	got := rebindQuery(in, dialectPostgres)
	want := `SELECT id FROM drafts WHERE workspace_id = $1 AND id = $2 AND share_token = $3`
	if got != want {
		t.Fatalf("rebindQuery mismatch:\ngot:  %s\nwant: %s", got, want)
	}

	if rebindQuery(in, dialectSQLite) != in {
		t.Fatalf("sqlite dialect should preserve '?' placeholders")
	}
}

func TestIsPostgresDSN(t *testing.T) {
	if !IsPostgresDSN("postgres://atlas:secret@localhost:5432/atlas?sslmode=disable") {
		t.Fatalf("expected postgres:// DSN to be detected")
	}
	if !IsPostgresDSN("POSTGRESQL://localhost/atlas") {
		t.Fatalf("expected postgresql:// DSN to be detected")
	}
	if IsPostgresDSN("./data/atlas.db") || IsPostgresDSN(":memory:") {
		t.Fatalf("SQLite paths must not be detected as Postgres")
	}
}

func TestPostgresSchemaContainsMultiTenantTables(t *testing.T) {
	for _, required := range []string{
		"CREATE TABLE IF NOT EXISTS workspaces",
		"CREATE TABLE IF NOT EXISTS services",
		"CREATE TABLE IF NOT EXISTS drafts",
		"share_token TEXT",
		"facts_json BYTEA",
		"PRIMARY KEY (workspace_id, id)",
	} {
		if !strings.Contains(postgresSchemaSQL, required) {
			t.Fatalf("postgresSchemaSQL missing %q", required)
		}
	}
}

func TestMultiTenantWorkspaceIsolationAndSharing(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := context.Background()

	// Default workspace is auto-seeded
	workspaces, err := repo.ListWorkspaces(ctx)
	if err != nil {
		t.Fatalf("list workspaces: %v", err)
	}
	if len(workspaces) != 1 || workspaces[0].ID != domain.DefaultWorkspaceID {
		t.Fatalf("expected default workspace, got %+v", workspaces)
	}

	// Create a second workspace
	if err := repo.CreateWorkspace(ctx, domain.Workspace{
		ID:          "payments",
		Name:        "Payments Squad",
		Description: "Core billing & checkout services",
	}); err != nil {
		t.Fatalf("create workspace: %v", err)
	}
	if err := repo.CreateWorkspace(ctx, domain.Workspace{ID: "payments", Name: "Dup"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on duplicate workspace, got %v", err)
	}

	// Write separate topologies to default vs payments
	defaultCtx := WithWorkspace(ctx, domain.DefaultWorkspaceID)
	paymentsCtx := WithWorkspace(ctx, "payments")

	if err := repo.ApplyBatch(defaultCtx, domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:gateway", Name: "Gateway", Source: domain.SourceCompose}},
	}); err != nil {
		t.Fatalf("apply default batch: %v", err)
	}
	if err := repo.ApplyBatch(paymentsCtx, domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:billing", Name: "Billing", Source: domain.SourceK8s}},
	}); err != nil {
		t.Fatalf("apply payments batch: %v", err)
	}

	defTopo, err := repo.GetTopology(defaultCtx)
	if err != nil {
		t.Fatalf("get default topo: %v", err)
	}
	if len(defTopo.Services) != 1 || defTopo.Services[0].ID != "svc:gateway" {
		t.Fatalf("default workspace leaked or missing service: %+v", defTopo.Services)
	}

	payTopo, err := repo.GetTopology(paymentsCtx)
	if err != nil {
		t.Fatalf("get payments topo: %v", err)
	}
	if len(payTopo.Services) != 1 || payTopo.Services[0].ID != "svc:billing" {
		t.Fatalf("payments workspace leaked or missing service: %+v", payTopo.Services)
	}

	// Save a draft in payments workspace and create a share token
	draft := domain.DraftOverlay{
		ID:   "draft-q4",
		Name: "Q4 Ledger Migration",
		Notes: []domain.DraftNote{
			{ID: "n1", Text: "Split ledger table", X: 10, Y: 20},
		},
	}
	if err := repo.SaveDraft(paymentsCtx, draft); err != nil {
		t.Fatalf("save draft: %v", err)
	}

	// Default workspace must not see payments draft
	defDrafts, _ := repo.ListDrafts(defaultCtx)
	if len(defDrafts) != 0 {
		t.Fatalf("expected 0 drafts in default workspace, got %d", len(defDrafts))
	}

	shared, err := repo.SetDraftShareToken(paymentsCtx, "draft-q4", "tok-abc123")
	if err != nil {
		t.Fatalf("set share token: %v", err)
	}
	if !shared.IsShared || shared.ShareToken != "" {
		t.Fatalf("expected IsShared=true and empty ShareToken, got isShared=%v shareToken=%q", shared.IsShared, shared.ShareToken)
	}

	// Lookup shared draft without workspace context (public link)
	view, err := repo.GetSharedDraft(ctx, "tok-abc123")
	if err != nil {
		t.Fatalf("get shared draft: %v", err)
	}
	if !view.Draft.IsShared || view.Draft.ShareToken != "" {
		t.Fatalf("expected shared draft view to hide ShareToken, got isShared=%v shareToken=%q", view.Draft.IsShared, view.Draft.ShareToken)
	}
	if view.WorkspaceID != "payments" || view.WorkspaceName != "Payments Squad" {
		t.Fatalf("unexpected workspace in shared view: %+v", view)
	}
	if view.Draft.Name != "Q4 Ledger Migration" || len(view.Topology.Services) != 1 || view.Topology.Services[0].ID != "svc:billing" {
		t.Fatalf("unexpected shared draft payload: %+v", view)
	}

	// Revoke share token
	if _, err := repo.SetDraftShareToken(paymentsCtx, "draft-q4", ""); err != nil {
		t.Fatalf("revoke share token: %v", err)
	}
	if _, err := repo.GetSharedDraft(ctx, "tok-abc123"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after revoking share token, got %v", err)
	}

	// Delete payments workspace cleans up its data
	if err := repo.DeleteWorkspace(ctx, "payments"); err != nil {
		t.Fatalf("delete workspace: %v", err)
	}
	if err := repo.DeleteWorkspace(ctx, domain.DefaultWorkspaceID); err == nil {
		t.Fatalf("expected error deleting default workspace")
	}
}
