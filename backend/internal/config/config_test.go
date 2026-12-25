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

func TestDigestConfigDefaultsAndValidation(t *testing.T) {
	// Defaults when omitted
	cfg, err := Parse([]byte(`{}`))
	if err != nil {
		t.Fatalf("Parse empty failed: %v", err)
	}
	d := cfg.Notifications.Digest
	if d.Enabled {
		t.Fatalf("expected digest.enabled default false")
	}
	if !d.SkipEmpty() {
		t.Fatalf("expected SkipEmpty default true")
	}
	if d.EffectiveMaxAutoSnapshots() != 8 {
		t.Fatalf("expected EffectiveMaxAutoSnapshots default 8, got %d", d.EffectiveMaxAutoSnapshots())
	}
	if d.EffectiveHourUTC() != 9 {
		t.Fatalf("expected EffectiveHourUTC default 9, got %d", d.EffectiveHourUTC())
	}
	if wd, err := d.ParseWeekday(); err != nil || wd != time.Monday {
		t.Fatalf("expected default weekday Monday, got %v (err=%v)", wd, err)
	}

	// Explicit hourUtc: 0, skipIfNoChanges: false, trailing slash normalized, clamping
	raw := []byte(`
notifications:
  digest:
    enabled: true
    dayOfWeek: friday
    hourUtc: 0
    publicBaseUrl: https://aine.example.com/ui/
    workspaces: ["prod", "staging"]
    skipIfNoChanges: false
    maxAutoSnapshots: 99
`)
	cfg2, err := Parse(raw)
	if err != nil {
		t.Fatalf("Parse valid digest config failed: %v", err)
	}
	d2 := cfg2.Notifications.Digest
	if !d2.Enabled || d2.SkipEmpty() || d2.EffectiveHourUTC() != 0 {
		t.Fatalf("unexpected digest flags: %+v", d2)
	}
	if d2.PublicBaseURL != "https://aine.example.com/ui" {
		t.Fatalf("expected normalized publicBaseUrl, got %q", d2.PublicBaseURL)
	}
	if d2.EffectiveMaxAutoSnapshots() != 12 {
		t.Fatalf("expected maxAutoSnapshots clamped to 12, got %d", d2.EffectiveMaxAutoSnapshots())
	}
	if wd, err := d2.ParseWeekday(); err != nil || wd != time.Friday {
		t.Fatalf("expected Friday, got %v (err=%v)", wd, err)
	}

	// Lower bound clamp
	cfgLow, err := Parse([]byte(`notifications: { digest: { maxAutoSnapshots: 1 } }`))
	if err != nil {
		t.Fatalf("Parse low clamp failed: %v", err)
	}
	if cfgLow.Notifications.Digest.EffectiveMaxAutoSnapshots() != 2 {
		t.Fatalf("expected maxAutoSnapshots clamped to 2, got %d", cfgLow.Notifications.Digest.EffectiveMaxAutoSnapshots())
	}

	// Invalid publicBaseUrl rejected
	if _, err := Parse([]byte(`notifications: { digest: { publicBaseUrl: "javascript:alert(1)" } }`)); err == nil {
		t.Fatalf("expected invalid publicBaseUrl error")
	}
	// Invalid dayOfWeek rejected
	if _, err := Parse([]byte(`notifications: { digest: { dayOfWeek: "funday" } }`)); err == nil {
		t.Fatalf("expected invalid dayOfWeek error")
	}
	// Invalid hourUtc rejected
	if _, err := Parse([]byte(`notifications: { digest: { hourUtc: 24 } }`)); err == nil {
		t.Fatalf("expected invalid hourUtc=24 error")
	}
	if _, err := Parse([]byte(`notifications: { digest: { hourUtc: -1 } }`)); err == nil {
		t.Fatalf("expected invalid hourUtc=-1 error")
	}
}
