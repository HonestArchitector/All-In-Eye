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

func TestUpdateServiceOwnerLocking(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := WithWorkspace(context.Background(), domain.DefaultWorkspaceID)
	if err := repo.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:orders", Name: "orders", Owner: "auto-team", Source: domain.SourceCompose}},
	}); err != nil {
		t.Fatalf("apply initial batch: %v", err)
	}

	// Lock owner manually
	updated, err := repo.UpdateServiceOwner(ctx, "svc:orders", "manual-team", true)
	if err != nil {
		t.Fatalf("update service owner: %v", err)
	}
	if updated.Owner != "manual-team" || !updated.OwnerLocked {
		t.Fatalf("expected locked manual-team, got %+v", updated)
	}

	// Automated ingest must NOT overwrite locked owner
	if err := repo.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:orders", Name: "orders", Owner: "new-auto-team", Source: domain.SourceOTLP}},
	}); err != nil {
		t.Fatalf("apply second batch: %v", err)
	}
	topo, err := repo.GetTopology(ctx)
	if err != nil {
		t.Fatalf("get topology: %v", err)
	}
	if topo.Services[0].Owner != "manual-team" || !topo.Services[0].OwnerLocked {
		t.Fatalf("locked owner was overwritten: %+v", topo.Services[0])
	}

	// Clearing owner unlocks it for subsequent ingest
	cleared, err := repo.UpdateServiceOwner(ctx, "svc:orders", "", false)
	if err != nil {
		t.Fatalf("clear owner: %v", err)
	}
	if cleared.Owner != "" || cleared.OwnerLocked {
		t.Fatalf("expected cleared unlocked owner, got %+v", cleared)
	}
	if err := repo.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{{ID: "svc:orders", Name: "orders", Owner: "recovered-team", Source: domain.SourceK8s}},
	}); err != nil {
		t.Fatalf("apply third batch: %v", err)
	}
	topo, err = repo.GetTopology(ctx)
	if err != nil {
		t.Fatalf("get topology after unlock: %v", err)
	}
	if topo.Services[0].Owner != "recovered-team" || topo.Services[0].OwnerLocked {
		t.Fatalf("expected unlocked owner updated by ingest, got %+v", topo.Services[0])
	}

	if _, err := repo.UpdateServiceOwner(ctx, "svc:missing", "x", true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for unknown service, got %v", err)
	}
}

func TestApplyBatchMergesServiceCatalog(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := WithWorkspace(context.Background(), domain.DefaultWorkspaceID)
	if err := repo.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{{
			ID:     "svc:checkout",
			Name:   "checkout",
			Source: domain.SourceK8s,
			Catalog: &domain.ServiceCatalog{
				Description:  "Initial description",
				Tier:         "tier-2",
				RunbookURL:   "https://runbooks.example.com/checkout",
				DashboardURL: "https://grafana.example.com/d/checkout",
				OnCall:       "@checkout-oncall",
			},
		}},
	}); err != nil {
		t.Fatalf("initial catalog batch: %v", err)
	}

	// Incoming partial catalog updates only tier and description; other fields must survive.
	if err := repo.ApplyBatch(ctx, domain.IngestBatch{
		Services: []domain.Service{{
			ID:     "svc:checkout",
			Name:   "checkout",
			Source: domain.SourceManual,
			Catalog: &domain.ServiceCatalog{
				Description: "Updated description",
				Tier:        "tier-1",
			},
		}},
	}); err != nil {
		t.Fatalf("partial catalog batch: %v", err)
	}

	topo, err := repo.GetTopology(ctx)
	if err != nil {
		t.Fatalf("get topology: %v", err)
	}
	cat := topo.Services[0].Catalog
	if cat == nil {
		t.Fatal("expected merged catalog")
	}
	if cat.Description != "Updated description" || cat.Tier != "tier-1" {
		t.Fatalf("expected updated description/tier, got %+v", cat)
	}
	if cat.RunbookURL != "https://runbooks.example.com/checkout" ||
		cat.DashboardURL != "https://grafana.example.com/d/checkout" ||
		cat.OnCall != "@checkout-oncall" {
		t.Fatalf("existing catalog fields were clobbered: %+v", cat)
	}
}

func TestDraftOverlaySimProfileAndEdgeFieldsRoundTrip(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := WithWorkspace(context.Background(), domain.DefaultWorkspaceID)
	syncFalse := false
	syncTrue := true
	redisBaseLat := 2.5
	redisHitRate := 0.8
	apiBaseLat := 15.0

	draft := domain.DraftOverlay{
		ID:           "board-sim-1",
		Name:         "Standalone Lab",
		Mode:         "standalone",
		RemovedEdges: []string{},
		AddedContainers: []domain.DraftContainer{
			{
				ID:   "c:redis",
				Name: "Redis",
				Kind: "redis",
				X:    100,
				Y:    100,
				W:    220,
				H:    120,
				SimProfile: &domain.NodeSimProfile{
					CapacityRPS:   5000,
					BaseLatencyMs: &redisBaseLat,
					Replicas:      2,
					CacheHitRate:  &redisHitRate,
				},
			},
		},
		AddedNodes: []domain.DraftNode{
			{
				ID:   "n:api",
				Name: "API Gateway",
				Kind: "service",
				X:    10,
				Y:    20,
				SimProfile: &domain.NodeSimProfile{
					CapacityRPS:   1000,
					BaseLatencyMs: &apiBaseLat,
					Replicas:      3,
				},
			},
			{ID: "n:q", Name: "jobs", Kind: "queue", X: 30, Y: 40},
			{ID: "n:ep", Name: "/orders", Kind: "endpoint", X: 50, Y: 60},
			{ID: "n:db", Name: "main_db", Kind: "database", X: 70, Y: 80},
		},
		AddedEdges: []domain.DraftEdge{
			{
				ID:        "e:sync",
				From:      "n:api",
				To:        "c:redis",
				Kind:      domain.EdgeCache,
				Label:     "GET",
				Protocol:  "Redis",
				Direction: domain.DirectionOut,
				Sync:      &syncTrue,
				TimeoutMs: 120,
			},
			{
				ID:        "e:async",
				From:      "n:api",
				To:        "n:q",
				Kind:      domain.EdgeQueue,
				Protocol:  "AMQP",
				Direction: domain.DirectionOut,
				Sync:      &syncFalse,
			},
		},
		Notes: []domain.DraftNote{},
	}

	if err := repo.SaveDraft(ctx, draft); err != nil {
		t.Fatalf("save draft: %v", err)
	}
	got, err := repo.GetDraft(ctx, "board-sim-1")
	if err != nil {
		t.Fatalf("get draft: %v", err)
	}
	if got.Mode != "standalone" {
		t.Fatalf("expected mode=standalone, got %q", got.Mode)
	}
	if got.AddedContainers[0].SimProfile == nil || got.AddedContainers[0].SimProfile.CacheHitRate == nil || *got.AddedContainers[0].SimProfile.CacheHitRate != 0.8 {
		t.Fatalf("container simProfile lost: %+v", got.AddedContainers[0].SimProfile)
	}
	if got.AddedNodes[0].SimProfile == nil || got.AddedNodes[0].SimProfile.Replicas != 3 {
		t.Fatalf("node simProfile lost: %+v", got.AddedNodes[0].SimProfile)
	}
	if len(got.AddedNodes) != 4 || got.AddedNodes[1].Kind != "queue" || got.AddedNodes[2].Kind != "endpoint" || got.AddedNodes[3].Kind != "database" {
		t.Fatalf("extended draft node kinds lost: %+v", got.AddedNodes)
	}
	if got.AddedEdges[0].Kind != domain.EdgeCache || got.AddedEdges[0].Sync == nil || !*got.AddedEdges[0].Sync || got.AddedEdges[0].TimeoutMs != 120 {
		t.Fatalf("edge sync fields lost: %+v", got.AddedEdges[0])
	}
	if got.AddedEdges[1].Kind != domain.EdgeQueue || got.AddedEdges[1].Sync == nil || *got.AddedEdges[1].Sync {
		t.Fatalf("edge async fields lost: %+v", got.AddedEdges[1])
	}
}

func TestDraftTeamTopologiesRoundTrip(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := WithWorkspace(context.Background(), domain.DefaultWorkspaceID)
	draft := domain.DraftOverlay{
		ID:           "board-teams-1",
		Name:         "Team Topologies Board",
		Mode:         "standalone",
		RemovedEdges: []string{},
		AddedNodes:   []domain.DraftNode{},
		AddedEdges:   []domain.DraftEdge{},
		Notes:        []domain.DraftNote{},
		Teams: []domain.Team{
			{
				ID:          "team:checkout",
				Name:        "Checkout",
				Description: "Owns checkout flow",
				Kind:        domain.TeamStreamAligned,
				ColorToken:  "#3b82f6",
				ServiceIDs:  []string{"svc:orders", "svc:cart"},
				ResourceIDs: []string{"res:orders_tbl"},
			},
			{
				ID:         "team:platform",
				Name:       "Core Platform",
				Kind:       domain.TeamPlatform,
				ServiceIDs: []string{"svc:auth"},
			},
			{
				ID:         "team:enablement",
				Name:       "DevEx",
				Kind:       domain.TeamEnabling,
				ServiceIDs: []string{},
			},
			{
				ID:         "team:pricing",
				Name:       "Pricing Engine",
				Kind:       domain.TeamComplicatedSubsystem,
				ServiceIDs: []string{"svc:ml-pricing"},
			},
		},
		TeamInteractions: []domain.TeamInteraction{
			{
				ID:         "ti:1",
				FromTeamID: "team:checkout",
				ToTeamID:   "team:platform",
				Kind:       domain.InteractionXAsAService,
				Notes:      "Auth tokens API",
			},
			{
				ID:         "ti:2",
				FromTeamID: "team:checkout",
				ToTeamID:   "team:pricing",
				Kind:       domain.InteractionCollaboration,
				Notes:      "Q1 dynamic discount rollout",
			},
			{
				ID:         "ti:3",
				FromTeamID: "team:enablement",
				ToTeamID:   "team:checkout",
				Kind:       domain.InteractionFacilitating,
				Notes:      "Observability onboarding",
			},
		},
	}

	if err := repo.SaveDraft(ctx, draft); err != nil {
		t.Fatalf("save draft with teams: %v", err)
	}
	got, err := repo.GetDraft(ctx, "board-teams-1")
	if err != nil {
		t.Fatalf("get draft with teams: %v", err)
	}
	if len(got.Teams) != 4 {
		t.Fatalf("expected 4 teams, got %d: %+v", len(got.Teams), got.Teams)
	}
	if got.Teams[0].Kind != domain.TeamStreamAligned || got.Teams[0].ColorToken != "#3b82f6" || len(got.Teams[0].ServiceIDs) != 2 || len(got.Teams[0].ResourceIDs) != 1 {
		t.Fatalf("stream-aligned team fields lost: %+v", got.Teams[0])
	}
	if got.Teams[1].Kind != domain.TeamPlatform || got.Teams[2].Kind != domain.TeamEnabling || got.Teams[3].Kind != domain.TeamComplicatedSubsystem {
		t.Fatalf("team kinds lost: %+v", got.Teams)
	}
	if len(got.TeamInteractions) != 3 {
		t.Fatalf("expected 3 team interactions, got %d: %+v", len(got.TeamInteractions), got.TeamInteractions)
	}
	if got.TeamInteractions[0].Kind != domain.InteractionXAsAService || got.TeamInteractions[0].Notes != "Auth tokens API" {
		t.Fatalf("interaction 0 lost: %+v", got.TeamInteractions[0])
	}
	if got.TeamInteractions[1].Kind != domain.InteractionCollaboration || got.TeamInteractions[2].Kind != domain.InteractionFacilitating {
		t.Fatalf("interaction kinds lost: %+v", got.TeamInteractions)
	}
}

func TestDraftWave1AndResiliencePoliciesRoundTrip(t *testing.T) {
	repo, err := OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = repo.Close() }()

	ctx := WithWorkspace(context.Background(), domain.DefaultWorkspaceID)
	zero := 0.0
	cbThresh := 35.0
	budget := 0.25
	maxAttempts2 := 2
	maxAttempts0 := 0

	draft := domain.DraftOverlay{
		ID:           "board-wave21",
		Name:         "Wave 1 & 2.1 RoundTrip",
		Mode:         "blank",
		RemovedEdges: []string{},
		AddedContainers: []domain.DraftContainer{
			{
				ID:       "c:pg",
				Name:     "Orders PG",
				Kind:     "postgres",
				X:        0,
				Y:        0,
				W:        260,
				H:        160,
				PresetID: "object-storage",
				Zone:     "AZ-1",
				SimProfile: &domain.NodeSimProfile{
					CapacityRPS:  2000,
					Shards:       4,
					HotShardSkew: &zero,
					ReadRatio:    &zero,
					Role:         "primary",
				},
			},
		},
		AddedNodes: []domain.DraftNode{
			{
				ID:       "n:api",
				Name:     "API",
				Kind:     "service",
				X:        10,
				Y:        10,
				PresetID: "api-gateway",
				Zone:     "AZ-1",
				SimProfile: &domain.NodeSimProfile{
					CapacityRPS: 1200,
					Replicas:    2,
				},
			},
			{
				ID:   "n:replica",
				Name: "PG Replica",
				Kind: "database",
				X:    300,
				Y:    10,
				Zone: "AZ-2",
				SimProfile: &domain.NodeSimProfile{
					Role: "replica",
				},
			},
		},
		AddedEdges: []domain.DraftEdge{
			{
				ID:   "e:all-res",
				From: "n:api",
				To:   "c:pg",
				Kind: domain.EdgeDB,
				Resilience: &domain.EdgeResiliencePolicy{
					CircuitBreaker: &domain.CircuitBreakerPolicy{
						Enabled:               true,
						ErrorThresholdPercent: &cbThresh,
						Fallback:              "degraded_ok",
					},
					RateLimit: &domain.RateLimitPolicy{
						Enabled: true,
						MaxRPS:  500,
					},
					Retry: &domain.RetryPolicy{
						MaxAttempts:    &maxAttempts2,
						BudgetFraction: &budget,
					},
					Bulkhead: &domain.BulkheadPolicy{
						Enabled:       true,
						MaxConcurrent: 64,
					},
				},
			},
			{
				ID:   "e:repl-rt0",
				From: "c:pg",
				To:   "n:replica",
				Kind: domain.EdgeReplication,
				Resilience: &domain.EdgeResiliencePolicy{
					CircuitBreaker: &domain.CircuitBreakerPolicy{
						Enabled: false,
					},
					RateLimit: &domain.RateLimitPolicy{
						Enabled: false,
						MaxRPS:  200,
					},
					Retry: &domain.RetryPolicy{
						MaxAttempts: &maxAttempts0,
					},
					Bulkhead: &domain.BulkheadPolicy{
						Enabled:       false,
						MaxConcurrent: 16,
					},
				},
			},
		},
		Notes: []domain.DraftNote{},
	}

	if err := repo.SaveDraft(ctx, draft); err != nil {
		t.Fatalf("save draft: %v", err)
	}
	got, err := repo.GetDraft(ctx, "board-wave21")
	if err != nil {
		t.Fatalf("get draft: %v", err)
	}

	c := got.AddedContainers[0]
	if c.PresetID != "object-storage" || c.Zone != "AZ-1" {
		t.Fatalf("container metadata lost: %+v", c)
	}
	if c.SimProfile == nil || c.SimProfile.Shards != 4 || c.SimProfile.Role != "primary" {
		t.Fatalf("container simProfile lost: %+v", c.SimProfile)
	}
	if c.SimProfile.HotShardSkew == nil || *c.SimProfile.HotShardSkew != 0 {
		t.Fatalf("hotShardSkew 0 pointer lost: %+v", c.SimProfile.HotShardSkew)
	}
	if c.SimProfile.ReadRatio == nil || *c.SimProfile.ReadRatio != 0 {
		t.Fatalf("readRatio 0 pointer lost: %+v", c.SimProfile.ReadRatio)
	}

	r1 := got.AddedEdges[0].Resilience
	if r1 == nil || r1.CircuitBreaker == nil || !r1.CircuitBreaker.Enabled || r1.CircuitBreaker.ErrorThresholdPercent == nil || *r1.CircuitBreaker.ErrorThresholdPercent != 35 || r1.CircuitBreaker.Fallback != "degraded_ok" {
		t.Fatalf("edge 0 circuitBreaker lost: %+v", r1)
	}
	if r1.RateLimit == nil || !r1.RateLimit.Enabled || r1.RateLimit.MaxRPS != 500 {
		t.Fatalf("edge 0 rateLimit lost: %+v", r1)
	}
	if r1.Retry == nil || r1.Retry.MaxAttempts == nil || *r1.Retry.MaxAttempts != 2 || r1.Retry.BudgetFraction == nil || *r1.Retry.BudgetFraction != 0.25 {
		t.Fatalf("edge 0 retry lost: %+v", r1)
	}
	if r1.Bulkhead == nil || !r1.Bulkhead.Enabled || r1.Bulkhead.MaxConcurrent != 64 {
		t.Fatalf("edge 0 bulkhead lost: %+v", r1)
	}

	if got.AddedEdges[1].Kind != domain.EdgeReplication {
		t.Fatalf("replication edge kind lost: %q", got.AddedEdges[1].Kind)
	}
	r2 := got.AddedEdges[1].Resilience
	if r2 == nil || r2.CircuitBreaker == nil || r2.CircuitBreaker.Enabled {
		t.Fatalf("edge 1 disabled circuitBreaker lost: %+v", r2)
	}
	if r2.RateLimit == nil || r2.RateLimit.Enabled || r2.RateLimit.MaxRPS != 200 {
		t.Fatalf("edge 1 disabled rateLimit lost: %+v", r2)
	}
	if r2.Retry == nil || r2.Retry.MaxAttempts == nil || *r2.Retry.MaxAttempts != 0 {
		t.Fatalf("edge 1 retry.maxAttempts=0 lost: %+v", r2)
	}
	if r2.Bulkhead == nil || r2.Bulkhead.Enabled || r2.Bulkhead.MaxConcurrent != 16 {
		t.Fatalf("edge 1 disabled bulkhead lost: %+v", r2)
	}
}
