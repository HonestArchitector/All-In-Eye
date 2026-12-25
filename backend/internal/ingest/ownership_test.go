package ingest

import (
	"bytes"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseCodeowners(t *testing.T) {
	seen := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	existing := []domain.Service{
		{ID: "svc:order-api", Name: "order-api", Source: domain.SourceK8s, LastSeen: seen},
		{ID: "svc:payment-service", Name: "payment-service", Source: domain.SourceCompose, LastSeen: seen},
		{ID: "svc:fraud-engine", Name: "fraud-engine", Source: domain.SourceOTLP, LastSeen: seen},
		{ID: "svc:unmatched-svc", Name: "unmatched-svc", Source: domain.SourceOTLP, LastSeen: seen},
	}

	codeowners := `
# Global comment and blank lines

/services/order-api/ @initial-team
/services/order-api/ @orders-team @sre-team
cmd/payment-service/** @payments
*fraud-engine* @risk-team
/services/does-not-exist/ @ghost-team
`
	batch, matched, skippedLocked, err := ParseCodeowners([]byte(codeowners), existing)
	if err != nil {
		t.Fatalf("ParseCodeowners failed: %v", err)
	}
	if matched != 3 || skippedLocked != 0 || len(batch.Services) != 3 {
		t.Fatalf("expected 3 matched/updated services, got matched=%d skipped=%d len=%d (%+v)", matched, skippedLocked, len(batch.Services), batch.Services)
	}

	got := make(map[string]domain.Service, len(batch.Services))
	for _, s := range batch.Services {
		got[s.ID] = s
	}
	if got["svc:order-api"].Owner != "@orders-team, @sre-team" {
		t.Fatalf("order-api owner = %q", got["svc:order-api"].Owner)
	}
	if got["svc:order-api"].Source != domain.SourceK8s || !got["svc:order-api"].LastSeen.Equal(seen) {
		t.Fatalf("expected order-api metadata preserved, got %+v", got["svc:order-api"])
	}
	if got["svc:payment-service"].Owner != "@payments" {
		t.Fatalf("payment-service owner = %q", got["svc:payment-service"].Owner)
	}
	if got["svc:fraud-engine"].Owner != "@risk-team" {
		t.Fatalf("fraud-engine owner = %q", got["svc:fraud-engine"].Owner)
	}
}

func TestParseCodeownersLimitsAndTruncation(t *testing.T) {
	existing := []domain.Service{{ID: "svc:api", Name: "api", Source: domain.SourceCompose}}

	longOwner := "@" + strings.Repeat("a", 200)
	batch, matched, skippedLocked, err := ParseCodeowners([]byte("/api/ "+longOwner+"\n"), existing)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if matched != 1 || skippedLocked != 0 {
		t.Fatalf("expected 1 match and 0 skipped, got matched=%d skipped=%d", matched, skippedLocked)
	}
	if n := utf8.RuneCountInString(batch.Services[0].Owner); n != 128 {
		t.Fatalf("expected owner capped at 128 runes, got %d", n)
	}

	tooBig := bytes.Repeat([]byte("a"), MaxOwnershipBytes+1)
	if _, _, _, err := ParseCodeowners(tooBig, existing); err == nil {
		t.Fatal("expected byte cap error for oversized CODEOWNERS")
	}

	var manyLines strings.Builder
	for i := 0; i <= maxCodeownersLines; i++ {
		manyLines.WriteString("# comment\n")
	}
	if _, _, _, err := ParseCodeowners([]byte(manyLines.String()), existing); err == nil {
		t.Fatal("expected line cap error for >10000 lines")
	}
}

func TestParseCodeownersSpecificityCommentsRunesAndLocked(t *testing.T) {
	existing := []domain.Service{
		{ID: "svc:services", Name: "services", Source: domain.SourceCompose},
		{ID: "svc:order-api", Name: "order-api", Source: domain.SourceCompose, OwnerLocked: true},
		{ID: "svc:api", Name: "api", Source: domain.SourceCompose},
		{ID: "svc:v1", Name: "v1", Source: domain.SourceCompose},
		{ID: "svc:pkg", Name: "pkg", Source: domain.SourceCompose},
		{ID: "svc:payments", Name: "payments", Source: domain.SourceCompose},
		{ID: "svc:billing", Name: "billing", Source: domain.SourceCompose},
		{ID: "svc:cafe", Name: "café", Source: domain.SourceCompose},
	}

	codeowners := `
/services/order-api/ @orders-team # primary owner
/api/v1/payments/handler.go @payments-team # file rule
/pkg/auth/billing.go @billing-team
caf? @unicode-team
`
	batch, matched, skippedLocked, err := ParseCodeowners([]byte(codeowners), existing)
	if err != nil {
		t.Fatalf("ParseCodeowners failed: %v", err)
	}
	if matched != 4 || skippedLocked != 1 || len(batch.Services) != 3 {
		t.Fatalf("expected matched=4 skippedLocked=1 updated=3, got matched=%d skipped=%d len=%d (%+v)",
			matched, skippedLocked, len(batch.Services), batch.Services)
	}

	got := make(map[string]string, len(batch.Services))
	for _, s := range batch.Services {
		got[s.ID] = s.Owner
	}
	if _, bad := got["svc:services"]; bad {
		t.Fatalf("generic ancestor 'services' must not match /services/order-api/: %+v", got)
	}
	if _, bad := got["svc:api"]; bad {
		t.Fatalf("generic ancestor 'api' must not match /api/v1/payments/handler.go: %+v", got)
	}
	if _, bad := got["svc:v1"]; bad {
		t.Fatalf("generic ancestor 'v1' must not match /api/v1/payments/handler.go: %+v", got)
	}
	if _, bad := got["svc:pkg"]; bad {
		t.Fatalf("generic ancestor 'pkg' must not match /pkg/auth/billing.go: %+v", got)
	}
	if _, bad := got["svc:order-api"]; bad {
		t.Fatalf("locked order-api must be excluded from batch.Services: %+v", got)
	}
	if got["svc:payments"] != "@payments-team" {
		t.Fatalf("payments owner = %q, want @payments-team (inline comment stripped)", got["svc:payments"])
	}
	if got["svc:billing"] != "@billing-team" {
		t.Fatalf("billing owner = %q, want @billing-team", got["svc:billing"])
	}
	if got["svc:cafe"] != "@unicode-team" {
		t.Fatalf("café owner = %q, want @unicode-team (UTF-8 rune '?' match)", got["svc:cafe"])
	}

	// Standalone generic path /api/ should still match service named api.
	apiOnly := []domain.Service{{ID: "svc:api", Name: "api", Source: domain.SourceCompose}}
	apiBatch, apiMatched, apiSkipped, err := ParseCodeowners([]byte("/api/ @core-api # fallback\n"), apiOnly)
	if err != nil || apiMatched != 1 || apiSkipped != 0 || apiBatch.Services[0].Owner != "@core-api" {
		t.Fatalf("expected standalone /api/ match, got matched=%d skipped=%d batch=%+v err=%v",
			apiMatched, apiSkipped, apiBatch.Services, err)
	}
}

func TestParseBackstageCatalog(t *testing.T) {
	catalogYAML := `
apiVersion: backstage.io/v1alpha1
kind: Group
metadata:
  name: payments-team
spec:
  type: team
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: checkout-api
  description: "Handles checkout orchestration"
  annotations:
    backstage.io/source-location: "url:https://github.com/acme/checkout-api"
    aine.dev/runbook: "javascript:alert(1)"
    aine.dev/oncall: "@checkout-oncall"
  links:
    - url: "https://runbooks.acme.internal/checkout"
      title: "Checkout Runbook"
      type: runbook
    - url: "https://grafana.acme.internal/d/checkout"
      title: "Latency Dashboard"
      type: dashboard
spec:
  type: service
  lifecycle: production
  owner: group:default/payments-team
  system: system:default/commerce
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: ledger-svc
  annotations:
    aine.dev/tier: "tier-0"
spec:
  owner: group:fin/payments
  system: finance
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: personal-tool
spec:
  owner: user:default/alice
`
	batch, imported, err := ParseBackstageCatalog([]byte(catalogYAML))
	if err != nil {
		t.Fatalf("ParseBackstageCatalog failed: %v", err)
	}
	if imported != 3 || len(batch.Services) != 3 {
		t.Fatalf("expected 3 imported components, got %d (%+v)", imported, batch.Services)
	}

	byID := make(map[string]domain.Service, len(batch.Services))
	for _, s := range batch.Services {
		byID[s.ID] = s
	}

	checkout := byID["svc:checkout-api"]
	if checkout.Owner != "payments-team" || checkout.Domain != "commerce" || checkout.Source != domain.SourceManual {
		t.Fatalf("unexpected checkout service: %+v", checkout)
	}
	if checkout.Catalog == nil {
		t.Fatal("expected checkout catalog metadata")
	}
	if checkout.Catalog.Tier != "production" {
		t.Fatalf("expected lifecycle fallback tier=production, got %q", checkout.Catalog.Tier)
	}
	if checkout.Catalog.RepoURL != "https://github.com/acme/checkout-api" {
		t.Fatalf("unexpected RepoURL: %q", checkout.Catalog.RepoURL)
	}
	if checkout.Catalog.RunbookURL != "https://runbooks.acme.internal/checkout" {
		t.Fatalf("expected safe runbook link fallback after stripping javascript:, got %q", checkout.Catalog.RunbookURL)
	}
	if checkout.Catalog.DashboardURL != "https://grafana.acme.internal/d/checkout" {
		t.Fatalf("unexpected DashboardURL: %q", checkout.Catalog.DashboardURL)
	}

	if byID["svc:ledger-svc"].Owner != "fin/payments" || byID["svc:ledger-svc"].Catalog.Tier != "tier-0" {
		t.Fatalf("unexpected ledger-svc: %+v", byID["svc:ledger-svc"])
	}
	if byID["svc:personal-tool"].Owner != "alice" {
		t.Fatalf("unexpected personal-tool owner: %q", byID["svc:personal-tool"].Owner)
	}
}

func TestParseBackstageCatalogRejectsYAMLBomb(t *testing.T) {
	bomb := `
a: &a ["x", "x", "x", "x", "x"]
b: &b [*a, *a, *a, *a, *a]
kind: Component
metadata:
  name: boom
`
	if _, _, err := ParseBackstageCatalog([]byte(bomb)); err == nil {
		t.Fatal("expected YAML bomb payload to be rejected")
	}
}
