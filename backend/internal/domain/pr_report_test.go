package domain

import (
	"strings"
	"testing"
)

func TestBuildPRReportAndRenderMarkdown(t *testing.T) {
	base := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:orders", Name: "orders", Domain: "commerce", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID: "container:postgres", Name: "PostgreSQL", Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:container:postgres:orders_tbl", ContainerID: "container:postgres", Name: "orders_tbl", Kind: ResourceTable, OwnerServices: []string{"svc:orders"}},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:orders", To: "res:container:postgres:orders_tbl", Kind: EdgeDB, Direction: DirectionOut, Source: SourceOTLP},
		},
	}

	// PR adds a second service writing directly to the same PostgreSQL table (shared_db_table finding!)
	target := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:orders", Name: "orders", Domain: "commerce", Source: SourceOTLP},
			{ID: "svc:billing", Name: "billing", Domain: "finance", Source: SourceCompose},
		},
		Containers: []Container{
			{
				ID: "container:postgres", Name: "PostgreSQL", Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:container:postgres:orders_tbl", ContainerID: "container:postgres", Name: "orders_tbl", Kind: ResourceTable, OwnerServices: []string{"svc:orders", "svc:billing"}},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:orders", To: "res:container:postgres:orders_tbl", Kind: EdgeDB, Direction: DirectionOut, Source: SourceOTLP},
			{ID: "e2", From: "svc:billing", To: "res:container:postgres:orders_tbl", Kind: EdgeDB, Direction: DirectionOut, Source: SourceCompose},
		},
	}

	snaps := []ServiceSnapshot{
		{
			ServiceID: "svc:billing",
			Version:   "pr-123",
			Language:  "go",
			FactsJSON: []byte(`{
				"resourceBindings": [
					{"resource": "orders_tbl", "moduleId": "infra/db", "filePath": "internal/db/orders_repo.go", "operation": "write"}
				]
			}`),
		},
	}

	report := BuildPRReport(PRReportOptions{
		BaseLabel:   "Live",
		TargetLabel: "PR #42",
		Base:        base,
		Target:      target,
		Snapshots:   snaps,
		AtlasURL:    "https://atlas.internal",
	})

	if report.Diff.Summary.AddedServices != 1 {
		t.Fatalf("expected 1 added service, got %d", report.Diff.Summary.AddedServices)
	}
	if report.Diff.Summary.AddedEdges != 1 {
		t.Fatalf("expected 1 added edge, got %d", report.Diff.Summary.AddedEdges)
	}
	if len(report.NewFindings) == 0 {
		t.Fatalf("expected new shared_db_table finding, got none")
	}
	if len(report.BlastRadius) != 2 {
		t.Fatalf("expected blast radius of 2 services (billing, orders), got %+v", report.BlastRadius)
	}
	if len(report.CodeBindings) != 1 {
		t.Fatalf("expected 1 code binding from facts.json, got %d", len(report.CodeBindings))
	}

	md := RenderPRMarkdown(report)
	for _, needle := range []string{
		PRBotMarker,
		"All In Eye — Architectural Impact Report",
		"`billing`",
		"shared_db_table",
		"internal/db/orders_repo.go",
		"https://atlas.internal/?view=map",
	} {
		if !strings.Contains(md, needle) {
			t.Fatalf("expected markdown to contain %q, got:\n%s", needle, md)
		}
	}
}
