package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseManifestsAndEnrichOwnership(t *testing.T) {
	dir := t.TempDir()

	composePath := filepath.Join(dir, "docker-compose.yml")
	composeYAML := `
services:
  postgres:
    image: postgres:16
  orders:
    image: example/orders:latest
    depends_on:
      - postgres
    environment:
      - DATABASE_URL=postgres://postgres:5432/orders
  billing:
    image: example/billing:latest
    labels:
      aine.dev/owner: "@explicit-billing"
    depends_on:
      - postgres
`
	if err := os.WriteFile(composePath, []byte(composeYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	k8sDir := filepath.Join(dir, "k8s")
	if err := os.MkdirAll(filepath.Join(k8sDir, "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	k8sYAML := `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notifications
spec:
  template:
    spec:
      containers:
        - name: notifications
          image: example/notifications:1.0
`
	if err := os.WriteFile(filepath.Join(k8sDir, "nested", "deploy.yaml"), []byte(k8sYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	// Non-YAML file should be ignored by directory scan.
	if err := os.WriteFile(filepath.Join(k8sDir, "README.txt"), []byte("ignore me"), 0o644); err != nil {
		t.Fatal(err)
	}

	catalogPath := filepath.Join(dir, "catalog-info.yaml")
	catalogYAML := `
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: orders
  description: Orders service
spec:
  owner: group:default/commerce-team
  system: checkout
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: billing
spec:
  owner: group:default/should-not-override-label
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: catalog-only-svc
spec:
  owner: group:default/ghost
`
	if err := os.WriteFile(catalogPath, []byte(catalogYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	codeownersPath := filepath.Join(dir, "CODEOWNERS")
	codeowners := `
/services/notifications/ @platform-messaging
/services/orders/ @fallback-team
`
	if err := os.WriteFile(codeownersPath, []byte(codeowners), 0o644); err != nil {
		t.Fatal(err)
	}

	topo, err := parseManifestsToTopology(composePath, k8sDir)
	if err != nil {
		t.Fatalf("parseManifestsToTopology failed: %v", err)
	}
	if err := enrichOwnership(&topo, codeownersPath, catalogPath); err != nil {
		t.Fatalf("enrichOwnership failed: %v", err)
	}

	byName := make(map[string]domain.Service, len(topo.Services))
	for _, s := range topo.Services {
		byName[s.Name] = s
	}

	if _, exists := byName["catalog-only-svc"]; exists {
		t.Fatalf("catalog-only service must not be added during ownership enrichment")
	}
	if got := byName["billing"].Owner; got != "@explicit-billing" {
		t.Fatalf("expected explicit label owner to win for billing, got %q", got)
	}
	if got := byName["orders"].Owner; got != "commerce-team" {
		t.Fatalf("expected Backstage catalog owner for orders, got %q", got)
	}
	if got := byName["orders"].Domain; got != "checkout" {
		t.Fatalf("expected Backstage system domain for orders, got %q", got)
	}
	if got := byName["notifications"].Owner; got != "@platform-messaging" {
		t.Fatalf("expected CODEOWNERS owner for notifications, got %q", got)
	}
}

func TestReadFileCappedRejectsOversizedFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "big.yaml")
	if err := os.WriteFile(p, make([]byte, maxManifestFileBytes+10), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readFileCapped(p, maxManifestFileBytes); err == nil {
		t.Fatalf("expected error for oversized file")
	}
}

func TestWriteGitHubOutputsAndSanitization(t *testing.T) {
	dir := t.TempDir()
	outPath := filepath.Join(dir, "github_output")

	report := domain.PRReport{
		HasChanges: true,
		Diff: domain.TopologyDiff{
			Summary: domain.TopologyDiffSummary{
				AddedServices:   2,
				RemovedServices: 1,
				AddedEdges:      3,
				RemovedEdges:    0,
			},
		},
		BlastRadiusDetails: []domain.PRBlastRadiusEntry{
			{ServiceID: "svc:a", ServiceName: "a"},
			{ServiceID: "svc:b", ServiceName: "b"},
		},
		AffectedTeams: []string{"@core", "@payments\nevil=true"},
		NewFindings:   []domain.HeuristicFinding{{ID: "f1"}},
	}

	if err := writeGitHubOutputs(outPath, report, "/tmp/report.md\ninjected=1"); err != nil {
		t.Fatalf("writeGitHubOutputs failed: %v", err)
	}
	raw, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	got := string(raw)
	for _, want := range []string{
		"has_changes=true\n",
		"added_services=2\n",
		"removed_services=1\n",
		"added_edges=3\n",
		"removed_edges=0\n",
		"blast_radius_count=2\n",
		"affected_teams=@core,@payments evil=true\n",
		"new_findings_count=1\n",
		"report_path=/tmp/report.md injected=1\n",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("expected output to contain %q, got:\n%s", want, got)
		}
	}
}

func TestShouldFailOnFindings(t *testing.T) {
	if _, err := validateFailOnFindings("invalid"); err == nil {
		t.Fatalf("expected error for invalid fail-on-findings value")
	}
	for _, valid := range []string{"", "none", "high", "any", "HIGH"} {
		if _, err := validateFailOnFindings(valid); err != nil {
			t.Fatalf("expected %q to be valid, got %v", valid, err)
		}
	}

	lowFinding := []domain.HeuristicFinding{
		{ID: "f1", Kind: domain.HeuristicOrphanResource, Confidence: 0.68, ConfidenceLevel: domain.ConfidenceMedium},
	}
	highConf := []domain.HeuristicFinding{
		{ID: "f2", Kind: domain.HeuristicOrphanResource, Confidence: 0.86, ConfidenceLevel: domain.ConfidenceHigh},
	}
	sharedDB := []domain.HeuristicFinding{
		{ID: "f3", Kind: domain.HeuristicSharedDBTable, Confidence: 0.72, ConfidenceLevel: domain.ConfidenceMedium},
	}
	cycle := []domain.HeuristicFinding{
		{ID: "f4", Kind: domain.HeuristicDistributedCycle, Confidence: 0.75, ConfidenceLevel: domain.ConfidenceMedium},
	}

	if shouldFailOnFindings("none", highConf) {
		t.Fatalf("none should never fail")
	}
	if shouldFailOnFindings("high", lowFinding) {
		t.Fatalf("high should not fail on medium-confidence orphan_resource")
	}
	if !shouldFailOnFindings("any", lowFinding) {
		t.Fatalf("any should fail on low/medium finding")
	}
	if !shouldFailOnFindings("high", highConf) {
		t.Fatalf("high should fail on confidence >= 0.8")
	}
	if !shouldFailOnFindings("high", sharedDB) {
		t.Fatalf("high should fail on shared_db_table")
	}
	if !shouldFailOnFindings("high", cycle) {
		t.Fatalf("high should fail on distributed_cycle")
	}
	if shouldFailOnFindings("any", nil) {
		t.Fatalf("any should not fail when there are no findings")
	}
}

func TestUpsertGitHubCommentBehaviorAndValidation(t *testing.T) {
	// Validation checks.
	if _, err := upsertGitHubComment("javascript://bad", "owner/repo", "1", "tok", "hi", false); err == nil {
		t.Fatalf("expected error for invalid API URL scheme")
	}
	if _, err := upsertGitHubComment("https://api.github.com", "bad/../repo", "1", "tok", "hi", false); err == nil {
		t.Fatalf("expected error for invalid repo")
	}
	if _, err := upsertGitHubComment("https://api.github.com", "owner/repo", "abc", "tok", "hi", false); err == nil {
		t.Fatalf("expected error for invalid PR number")
	}
	if _, err := upsertGitHubComment("https://api.github.com", "owner/repo", "0", "tok", "hi", false); err == nil {
		t.Fatalf("expected error for zero PR number")
	}

	// Case 1: create new comment when missing.
	var methodUsed, pathUsed string
	srvCreate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != userAgentHeader {
			t.Errorf("expected User-Agent %q, got %q", userAgentHeader, r.Header.Get("User-Agent"))
		}
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode([]map[string]any{})
			return
		}
		methodUsed = r.Method
		pathUsed = r.URL.Path
		w.WriteHeader(http.StatusCreated)
	}))
	defer srvCreate.Close()

	posted, err := upsertGitHubComment(srvCreate.URL, "org/app", "42", "secret", domain.PRBotMarker+"\nhello", false)
	if err != nil || !posted {
		t.Fatalf("expected create to succeed, posted=%v err=%v", posted, err)
	}
	if methodUsed != http.MethodPost || pathUsed != "/repos/org/app/issues/42/comments" {
		t.Fatalf("unexpected create request: %s %s", methodUsed, pathUsed)
	}

	// Case 2: skipCreateIfMissing=true skips POST when no existing bot comment.
	methodUsed = ""
	posted, err = upsertGitHubComment(srvCreate.URL, "org/app", "42", "secret", domain.PRBotMarker+"\nempty", true)
	if err != nil || posted || methodUsed != "" {
		t.Fatalf("expected create to be skipped, posted=%v method=%q err=%v", posted, methodUsed, err)
	}

	// Case 3: skipCreateIfMissing=true still PATCHes an existing bot comment.
	var patchMethod, patchPath string
	srvUpdate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": 999, "body": "unrelated"},
				{"id": 1234, "body": domain.PRBotMarker + "\nold report"},
			})
			return
		}
		patchMethod = r.Method
		patchPath = r.URL.Path
		w.WriteHeader(http.StatusOK)
	}))
	defer srvUpdate.Close()

	posted, err = upsertGitHubComment(srvUpdate.URL, "org/app", "42", "secret", domain.PRBotMarker+"\nno changes", true)
	if err != nil || !posted {
		t.Fatalf("expected update to succeed, posted=%v err=%v", posted, err)
	}
	if patchMethod != http.MethodPatch || patchPath != "/repos/org/app/issues/comments/1234" {
		t.Fatalf("unexpected update request: %s %s", patchMethod, patchPath)
	}
}

func TestDetectGitHubPRNumber(t *testing.T) {
	dir := t.TempDir()
	eventPath := filepath.Join(dir, "event.json")
	if err := os.WriteFile(eventPath, []byte(`{"pull_request":{"number":77}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := detectGitHubPRNumber(eventPath); got != "77" {
		t.Fatalf("expected PR number 77, got %q", got)
	}
	if got := detectGitHubPRNumber(filepath.Join(dir, "missing.json")); got != "" {
		t.Fatalf("expected empty string for missing event file, got %q", got)
	}
}

func TestHardeningChecks(t *testing.T) {
	// newHTTPClient must refuse redirects.
	client := newHTTPClient()
	if err := client.CheckRedirect(nil, nil); err != http.ErrUseLastResponse {
		t.Fatalf("expected http.ErrUseLastResponse, got %v", err)
	}

	// validateHTTPBaseURL rejects userinfo, query params, and fragments.
	for _, bad := range []string{
		"https://user:pass@example.com",
		"https://example.com?token=abc",
		"https://example.com#section",
	} {
		if _, err := validateHTTPBaseURL(bad); err == nil {
			t.Fatalf("expected error for %q", bad)
		}
	}

	// upsertGitLabNote rejects mrIID=0.
	if _, err := upsertGitLabNote("https://gitlab.example.com/api/v4", "123", "0", "tok", "body", false); err == nil {
		t.Fatalf("expected error for gitlab mrIID=0")
	}

	// readFileCapped rejects directory (non-regular file) and symlink if creation is permitted.
	dir := t.TempDir()
	if _, err := readFileCapped(dir, maxManifestFileBytes); err == nil {
		t.Fatalf("expected error when reading directory as regular file")
	}
	target := filepath.Join(dir, "real.yaml")
	if err := os.WriteFile(target, []byte("services: {}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.yaml")
	if err := os.Symlink(target, link); err == nil {
		if _, err := readFileCapped(link, maxManifestFileBytes); err == nil {
			t.Fatalf("expected readFileCapped to reject symlink")
		}
	}

	// upsertGitHubComment must match marker strictly as a prefix (ignoring quoted markers).
	var postedMethod string
	srvPrefix := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": 55, "body": "User quoted " + domain.PRBotMarker + " in reply"},
			})
			return
		}
		postedMethod = r.Method
		w.WriteHeader(http.StatusCreated)
	}))
	defer srvPrefix.Close()

	posted, err := upsertGitHubComment(srvPrefix.URL, "org/app", "42", "tok", domain.PRBotMarker+"\nnew", false)
	if err != nil || !posted || postedMethod != http.MethodPost {
		t.Fatalf("expected POST when marker is not a prefix, posted=%v method=%q err=%v", posted, postedMethod, err)
	}

	// upsertGitHubComment surfaces HTTP errors on GET list instead of silently POSTing duplicates.
	srvErr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte("rate limited"))
	}))
	defer srvErr.Close()

	if _, err := upsertGitHubComment(srvErr.URL, "org/app", "42", "tok", domain.PRBotMarker+"\nnew", false); err == nil {
		t.Fatalf("expected error when list comments returns 403")
	}
}
