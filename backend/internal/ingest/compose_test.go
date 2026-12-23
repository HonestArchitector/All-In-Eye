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
