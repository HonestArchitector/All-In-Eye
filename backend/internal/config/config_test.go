package config

import (
	"testing"
	"time"
)

func TestParseAtlasConfig(t *testing.T) {
	t.Setenv("TEST_RMQ_PASS", "s3cr3t")
	raw := []byte(`
scrape:
  interval: 30s
  kafka:
    - name: Kafka
      brokers: ["localhost:9092"]
  rabbitmq:
    - name: RabbitMQ
      managementUrl: http://localhost:15672
      username: guest
      password: ${TEST_RMQ_PASS}
  postgres:
    - name: Orders DB
      host: localhost
      database: orders
      user: readonly
      password: pw
  docker:
    - name: Local Docker
      host: unix:///var/run/docker.sock
`)

	cfg, err := Parse(raw)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if cfg.Scrape.ParseInterval() != 30*time.Second {
		t.Fatalf("expected 30s interval, got %s", cfg.Scrape.ParseInterval())
	}
	if !cfg.Scrape.HasTargets() {
		t.Fatalf("expected targets to be present")
	}
	if cfg.Scrape.RabbitMQ[0].Password != "s3cr3t" {
		t.Fatalf("expected expanded password, got %q", cfg.Scrape.RabbitMQ[0].Password)
	}
	if cfg.Scrape.Postgres[0].Port != 5432 {
		t.Fatalf("expected default postgres port 5432, got %d", cfg.Scrape.Postgres[0].Port)
	}
	if len(cfg.Scrape.Postgres[0].Schemas) != 1 || cfg.Scrape.Postgres[0].Schemas[0] != "public" {
		t.Fatalf("expected default schema [public], got %v", cfg.Scrape.Postgres[0].Schemas)
	}
}
