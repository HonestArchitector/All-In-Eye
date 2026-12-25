package ingest

import (
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseCompose(t *testing.T) {
	yamlData := []byte(`
services:
  postgres:
    image: postgres:16-alpine
  redis:
    image: redis:7
  kafka:
    image: bitnami/kafka:3.7
  order-api:
    image: myorg/order-api:latest
    depends_on:
      - postgres
      - kafka
    environment:
      - REDIS_URL=redis://redis:6379
  worker-b:
    image: myorg/worker-b:latest
    depends_on:
      kafka:
        condition: service_healthy
      postgres:
        condition: service_started
`)

	batch, err := ParseCompose(yamlData)
	if err != nil {
		t.Fatalf("ParseCompose failed: %v", err)
	}
	if len(batch.Services) != 2 {
		t.Fatalf("expected 2 custom services, got %d", len(batch.Services))
	}
	if len(batch.Containers) != 3 {
		t.Fatalf("expected 3 infrastructure containers, got %d", len(batch.Containers))
	}
	if len(batch.Edges) != 5 {
		t.Fatalf("expected 5 edges (order-api->postgres,kafka,redis; worker-b->kafka,postgres), got %d", len(batch.Edges))
	}

	var hasRedisEdge bool
	for _, e := range batch.Edges {
		if e.From == "svc:order-api" && e.To == "container:redis" && e.Kind == domain.EdgeCache {
			hasRedisEdge = true
		}
	}
	if !hasRedisEdge {
		t.Errorf("expected env-discovered edge svc:order-api -> container:redis (cache)")
	}
}

func TestParseComposeOwnershipAndCatalog(t *testing.T) {
	yamlData := []byte(`
services:
  alpha:
    image: acme/alpha:1
    labels:
      aine.dev/owner: "platform-team"
      owner: "fallback-owner"
      aine.dev/domain: "checkout"
      aine.dev/description: "Alpha API"
      aine.dev/tier: "tier-1"
      aine.dev/repo: "url:https://github.com/acme/alpha"
      aine.dev/runbook: "javascript:alert(1)"
      aine.dev/dashboard: "https://grafana.acme.internal/d/alpha"
      aine.dev/oncall: "#alpha-oncall"
  beta:
    image: acme/beta:1
    labels:
      - "com.aine.owner=billing-squad"
      - "org.opencontainers.image.authors=Ignored Authors"
      - "domain=billing"
  gamma:
    image: acme/gamma:1
    labels:
      - "org.opencontainers.image.authors=gamma-maintainers@example.com"
      - "app.kubernetes.io/part-of=part-of-fallback"
  delta:
    image: acme/delta:1
    labels:
      team: "data-team"
      com.aine.owner: "ignored-com-aine"
`)

	batch, err := ParseCompose(yamlData)
	if err != nil {
		t.Fatalf("ParseCompose failed: %v", err)
	}

	byName := make(map[string]domain.Service, len(batch.Services))
	for _, s := range batch.Services {
		byName[s.Name] = s
	}

	alpha := byName["alpha"]
	if alpha.Owner != "platform-team" {
		t.Fatalf("alpha.Owner = %q, want platform-team", alpha.Owner)
	}
	if alpha.Domain != "checkout" {
		t.Fatalf("alpha.Domain = %q, want checkout", alpha.Domain)
	}
	if alpha.Catalog == nil {
		t.Fatal("expected alpha.Catalog to be populated")
	}
	if alpha.Catalog.Description != "Alpha API" || alpha.Catalog.Tier != "tier-1" || alpha.Catalog.OnCall != "#alpha-oncall" {
		t.Fatalf("unexpected alpha.Catalog: %+v", alpha.Catalog)
	}
	if alpha.Catalog.RepoURL != "https://github.com/acme/alpha" {
		t.Fatalf("alpha.Catalog.RepoURL = %q", alpha.Catalog.RepoURL)
	}
	if alpha.Catalog.RunbookURL != "" {
		t.Fatalf("expected unsafe runbook URL stripped, got %q", alpha.Catalog.RunbookURL)
	}
	if alpha.Catalog.DashboardURL != "https://grafana.acme.internal/d/alpha" {
		t.Fatalf("alpha.Catalog.DashboardURL = %q", alpha.Catalog.DashboardURL)
	}

	if byName["beta"].Owner != "billing-squad" || byName["beta"].Domain != "billing" {
		t.Fatalf("unexpected beta: %+v", byName["beta"])
	}
	if byName["gamma"].Owner != "gamma-maintainers@example.com" {
		t.Fatalf("unexpected gamma owner: %q", byName["gamma"].Owner)
	}
	if byName["delta"].Owner != "data-team" {
		t.Fatalf("unexpected delta owner: %q", byName["delta"].Owner)
	}
}

func TestParseCompose_CanonicalContainerAliases(t *testing.T) {
	t.Run("normalizes generic aliases and preserves named containers", func(t *testing.T) {
		yamlData := []byte(`
services:
  db:
    image: postgres:16
  cache:
    image: redis:7
  orders-db:
    image: postgres:16
  api:
    image: acme/api:1
    depends_on:
      - db
      - cache
      - orders-db
`)
		batch, err := ParseCompose(yamlData)
		if err != nil {
			t.Fatalf("ParseCompose failed: %v", err)
		}
		byID := make(map[string]domain.Container, len(batch.Containers))
		for _, c := range batch.Containers {
			byID[c.ID] = c
		}
		pg, ok := byID["container:postgres"]
		if !ok || pg.Name != "PostgreSQL" || pg.Kind != domain.ContainerPostgres {
			t.Fatalf("expected db to normalize to container:postgres (PostgreSQL), got %+v", batch.Containers)
		}
		redis, ok := byID["container:redis"]
		if !ok || redis.Name != "Redis" || redis.Kind != domain.ContainerRedis {
			t.Fatalf("expected cache to normalize to container:redis (Redis), got %+v", batch.Containers)
		}
		ordersDB, ok := byID["container:orders-db"]
		if !ok || ordersDB.Name != "orders-db" || ordersDB.Kind != domain.ContainerPostgres {
			t.Fatalf("expected orders-db to keep container:orders-db, got %+v", batch.Containers)
		}
	})

	t.Run("two generic aliases do not collide", func(t *testing.T) {
		yamlData := []byte(`
services:
  db:
    image: postgres:16
  postgres:
    image: postgres:16
`)
		batch, err := ParseCompose(yamlData)
		if err != nil {
			t.Fatalf("ParseCompose failed: %v", err)
		}
		if len(batch.Containers) != 2 {
			t.Fatalf("expected 2 containers, got %+v", batch.Containers)
		}
		ids := make(map[string]bool, 2)
		for _, c := range batch.Containers {
			ids[c.ID] = true
		}
		if !ids["container:postgres"] || !ids["container:db"] {
			t.Fatalf("expected container:postgres and container:db without collision, got %+v", batch.Containers)
		}
	})
}
