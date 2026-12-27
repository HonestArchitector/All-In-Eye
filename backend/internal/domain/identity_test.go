package domain

import (
	"testing"
	"time"
)

func TestApplyServiceAliases(t *testing.T) {
	t1 := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

	batch := IngestBatch{
		Services: []Service{
			{
				ID:       "svc:payments-prod",
				Name:     "payments-prod",
				Owner:    "payments-team",
				Domain:   "fin",
				Source:   SourceK8s,
				LastSeen: t1,
				Catalog:  &ServiceCatalog{RunbookURL: "https://wiki.internal/payments"},
			},
			{
				ID:       "svc:payment-api",
				Name:     "payment-api",
				Language: "go",
				Source:   SourceOTLP,
				LastSeen: t2,
				Catalog:  &ServiceCatalog{Tier: "tier-1"},
			},
			{
				ID:     "svc:orders",
				Name:   "orders",
				Source: SourceOTLP,
			},
		},
		Resources: []Resource{
			{
				ID:            "res:container:postgres:pg:orders",
				ContainerID:   "container:postgres:pg",
				Name:          "orders",
				Kind:          ResourceTable,
				OwnerServices: []string{"svc:payment-api", "svc:payments-prod"},
			},
		},
		Edges: []Edge{
			{
				ID:         "edge:svc:orders:svc:payment-api",
				From:       "svc:orders",
				To:         "svc:payment-api",
				Kind:       EdgeHTTP,
				Direction:  DirectionOut,
				Operations: []string{"POST /charge"},
				Count:      10,
				ErrorCount: 1,
				Source:     SourceOTLP,
			},
			{
				ID:         "edge:svc:orders:svc:payments-prod",
				From:       "svc:orders",
				To:         "svc:payments-prod",
				Kind:       EdgeHTTP,
				Direction:  DirectionOut,
				Operations: []string{"GET /status"},
				Count:      5,
				Source:     SourceK8s,
			},
			{
				ID:        "edge:svc:payment-api:svc:payments-prod",
				From:      "svc:payment-api",
				To:        "svc:payments-prod",
				Kind:      EdgeHTTP,
				Direction: DirectionOut,
				Count:     1,
				Source:    SourceOTLP,
			},
		},
	}

	out := ApplyServiceAliases(batch, map[string]string{
		"payments-prod": "payment-api",
	})

	if len(out.Services) != 2 {
		t.Fatalf("expected 2 merged services, got %+v", out.Services)
	}
	var merged Service
	for _, s := range out.Services {
		if s.ID == "svc:payment-api" {
			merged = s
		}
	}
	if merged.Owner != "payments-team" || merged.Domain != "fin" || merged.Language != "go" || merged.Source != SourceOTLP {
		t.Fatalf("expected merged metadata & OTLP source, got %+v", merged)
	}
	if merged.Catalog == nil || merged.Catalog.Tier != "tier-1" || merged.Catalog.RunbookURL != "https://wiki.internal/payments" {
		t.Fatalf("expected merged catalog fields, got %+v", merged.Catalog)
	}
	if !merged.LastSeen.Equal(t2) {
		t.Fatalf("expected latest LastSeen %v, got %v", t2, merged.LastSeen)
	}

	// Collapsing edges must merge into 1 edge orders -> payment-api and drop collapsed self-edge.
	if len(out.Edges) != 1 {
		t.Fatalf("expected 1 deduplicated edge, got %+v", out.Edges)
	}
	if out.Edges[0].Count != 15 || out.Edges[0].ErrorCount != 1 || len(out.Edges[0].Operations) != 2 {
		t.Fatalf("unexpected merged edge stats: %+v", out.Edges[0])
	}

	// Resource ownerServices deduplicated to canonical svc:payment-api.
	if len(out.Resources[0].OwnerServices) != 1 || out.Resources[0].OwnerServices[0] != "svc:payment-api" {
		t.Fatalf("unexpected resource ownerServices: %+v", out.Resources[0].OwnerServices)
	}
}
