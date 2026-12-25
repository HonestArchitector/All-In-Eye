package domain

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestValidatePublicBaseURL(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   ", ""},
		{"https://aine.example.com", "https://aine.example.com"},
		{"https://aine.example.com/", "https://aine.example.com"},
		{"https://aine.example.com/app/", "https://aine.example.com/app"},
		{"http://localhost:8080/ui", "http://localhost:8080/ui"},
	}
	for _, tc := range valid {
		got, err := ValidatePublicBaseURL(tc.in)
		if err != nil {
			t.Errorf("ValidatePublicBaseURL(%q) unexpected error: %v", tc.in, err)
		}
		if got != tc.want {
			t.Errorf("ValidatePublicBaseURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	invalid := []string{
		"javascript:alert(1)",
		"ftp://example.com",
		"https://user:pass@example.com",
		"https://example.com?a=1",
		"https://aine.example.com?",
		"https://example.com#frag",
		"https://aine.example.com#",
		"https://example.com//evil",
		"https://aine.example.com/a//b",
		"https://example.com/a/../b",
		"https://example.com/a/%2e%2e/b",
		"https://example.com\\path",
		"https://example.com/bad path",
		"https://example.com/bad\tpath",
		"https://example.com/bad\npath",
		"https:///nohost",
		"http:opaque",
	}
	for _, raw := range invalid {
		if got, err := ValidatePublicBaseURL(raw); err == nil {
			t.Errorf("ValidatePublicBaseURL(%q) expected error, got %q", raw, got)
		}
	}
}

func TestBuildDiffDeepLink(t *testing.T) {
	p, u := BuildDiffDeepLink("https://aine.example.com/ui/", "prod ws", "snap-1", "live")
	if p != "?diffFrom=snap-1&workspace=prod+ws" {
		t.Fatalf("unexpected diffPath for live: %q", p)
	}
	if u != "https://aine.example.com/ui/?diffFrom=snap-1&workspace=prod+ws" {
		t.Fatalf("unexpected diffURL for live: %q", u)
	}

	p2, u2 := BuildDiffDeepLink("javascript:alert(1)", "prod", "snap-1", "snap-2")
	if p2 != "?diffFrom=snap-1&diffTo=snap-2&workspace=prod" {
		t.Fatalf("unexpected diffPath for snapshot compare: %q", p2)
	}
	if u2 != "" {
		t.Fatalf("expected empty diffURL for invalid base URL, got %q", u2)
	}
}

func TestBuildArchitectureDigestZeroChangesAndCredentialScrub(t *testing.T) {
	ts := time.Date(2026, 4, 20, 9, 0, 0, 0, time.UTC)
	base := Topology{
		Services: []Service{{ID: "svc:a", Name: "A"}},
	}
	digest := BuildArchitectureDigest(
		"prod",
		"Prod postgres://admin:s3cr3t@db.local/app?token=abc123 Bearer eyJhbGciOiJIUzI1NiJ9",
		"https://aine.example.com",
		ts,
		TopologyDiffRef{ID: "snap-1", Label: "v1.0.0"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		base,
		base,
	)
	if digest.HasChanges {
		t.Fatalf("expected HasChanges=false")
	}
	if digest.Summary != "No structural or heuristic changes observed between v1.0.0 and Live." {
		t.Fatalf("unexpected zero-change copy: %q", digest.Summary)
	}
	for _, secret := range []string{"s3cr3t", "abc123", "eyJhbGciOiJIUzI1NiJ9"} {
		if strings.Contains(digest.WorkspaceName, secret) || strings.Contains(digest.Title, secret) || strings.Contains(digest.Summary, secret) {
			t.Fatalf("digest leaked secret %q in workspaceName=%q title=%q summary=%q", secret, digest.WorkspaceName, digest.Title, digest.Summary)
		}
	}
	if len([]rune(strings.TrimPrefix(digest.Title, "Architecture Digest — "))) > maxDigestEntityRunes {
		t.Fatalf("expected capped entity label in title: %q", digest.Title)
	}
}

func TestBuildArchitectureDigestScrubsFindings(t *testing.T) {
	ts := time.Date(2026, 4, 20, 9, 0, 0, 0, time.UTC)
	oldSecretRes := Resource{ID: "res:old-db", Name: "postgres://user:oldpass123@db.local/app?token=oldtok", Kind: ResourceQueue}
	newSecretRes := Resource{ID: "res:new-db", Name: "postgres://user:newpass456@db.local/app?api_key=newtok Bearer superjwt", Kind: ResourceQueue}

	base := Topology{
		Services: []Service{{ID: "svc:a", Name: "svc-a"}},
		Containers: []Container{
			{ID: "cont:mq", Name: "MQ", Kind: ContainerRabbitMQ, Resources: []Resource{oldSecretRes}},
		},
	}
	target := Topology{
		Services: []Service{{ID: "svc:a", Name: "svc-a"}},
		Containers: []Container{
			{ID: "cont:mq", Name: "MQ", Kind: ContainerRabbitMQ, Resources: []Resource{newSecretRes}},
		},
	}

	digest := BuildArchitectureDigest(
		"prod",
		"Prod postgres://admin:wspass@host/db",
		"https://aine.example.com",
		ts,
		TopologyDiffRef{ID: "snap-1", Label: "Baseline"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		base,
		target,
	)

	if strings.Contains(digest.WorkspaceName, "wspass") {
		t.Fatalf("WorkspaceName leaked credential: %q", digest.WorkspaceName)
	}
	if len(digest.NewFindings) == 0 || len(digest.ResolvedFindings) == 0 {
		t.Fatalf("expected both new and resolved findings, got new=%d resolved=%d", len(digest.NewFindings), len(digest.ResolvedFindings))
	}
	for _, f := range digest.NewFindings {
		blob := f.Title + "\n" + f.Fact + "\n" + strings.Join(f.Evidence, "\n")
		for _, secret := range []string{"newpass456", "newtok", "superjwt"} {
			if strings.Contains(blob, secret) {
				t.Fatalf("NewFindings leaked secret %q: %s", secret, blob)
			}
		}
	}
	for _, f := range digest.ResolvedFindings {
		blob := f.Title + "\n" + f.Fact + "\n" + strings.Join(f.Evidence, "\n")
		for _, secret := range []string{"oldpass123", "oldtok"} {
			if strings.Contains(blob, secret) {
				t.Fatalf("ResolvedFindings leaked secret %q: %s", secret, blob)
			}
		}
	}
}

func TestBuildArchitectureDigestHeuristicDeltasAllKindsAndBulletCaps(t *testing.T) {
	ts := time.Date(2026, 4, 20, 9, 0, 0, 0, time.UTC)

	// Base has 4 orphan queues that will be resolved in target.
	baseContainers := []Container{
		{
			ID:   "cont:mq",
			Name: "RabbitMQ",
			Kind: ContainerRabbitMQ,
			Resources: []Resource{
				{ID: "res:q1", Name: "old-q1", Kind: ResourceQueue},
				{ID: "res:q2", Name: "old-q2", Kind: ResourceQueue},
				{ID: "res:q3", Name: "old-q3", Kind: ResourceQueue},
				{ID: "res:q4", Name: "old-q4", Kind: ResourceQueue},
			},
		},
	}
	base := Topology{
		Services:   []Service{{ID: "svc:a", Name: "svc-a"}},
		Containers: baseContainers,
	}

	// Target removes old queues and introduces:
	// - shared_db_table (orders written by svc-a & svc-b)
	// - high_blast_radius (orders + pg container shared by svc-a & svc-b)
	// - distributed_cycle (svc-a <-> svc-b)
	// - orphan_resource (new orphan topics)
	target := Topology{
		Services: []Service{
			{ID: "svc:a", Name: "svc-a", Catalog: &ServiceCatalog{Description: "SECRET_CATALOG_SHOULD_NOT_APPEAR"}},
			{ID: "svc:b", Name: "svc-b"},
			{ID: "svc:c", Name: "svc-c"},
		},
		Containers: []Container{
			{
				ID:   "cont:pg",
				Name: "Postgres",
				Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:orders", Name: "orders", Kind: ResourceTable},
				},
			},
			{
				ID:   "cont:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:t1", Name: "topic-1", Kind: ResourceTopic},
					{ID: "res:t2", Name: "topic-2", Kind: ResourceTopic},
					{ID: "res:t3", Name: "topic-3", Kind: ResourceTopic},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:orders", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"INSERT"}},
			{ID: "e2", From: "svc:b", To: "res:orders", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"UPDATE"}},
			{ID: "e3", From: "svc:a", To: "svc:b", Kind: EdgeHTTP, Direction: DirectionOut},
			{ID: "e4", From: "svc:b", To: "svc:a", Kind: EdgeHTTP, Direction: DirectionOut},
			{ID: "e5", From: "svc:a", To: "cont:pg", Kind: EdgeDB, Direction: DirectionOut},
			{ID: "e6", From: "svc:b", To: "cont:pg", Kind: EdgeDB, Direction: DirectionOut},
		},
	}

	digest := BuildArchitectureDigest(
		"prod",
		"Production",
		"https://aine.example.com",
		ts,
		TopologyDiffRef{ID: "snap-base", Label: "Baseline"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		base,
		target,
	)

	if !digest.HasChanges {
		t.Fatalf("expected HasChanges=true")
	}
	for _, kind := range []HeuristicKind{
		HeuristicSharedDBTable,
		HeuristicOrphanResource,
		HeuristicDistributedCycle,
		HeuristicHighBlastRadius,
	} {
		if digest.Heuristics.AddedByKind[kind] < 1 {
			t.Errorf("expected AddedByKind[%s] >= 1, got %v", kind, digest.Heuristics.AddedByKind)
		}
	}
	if digest.Heuristics.ResolvedByKind[HeuristicOrphanResource] != 4 {
		t.Fatalf("expected 4 resolved orphan_resource findings, got %v", digest.Heuristics.ResolvedByKind)
	}
	if strings.Contains(digest.Summary, "SECRET_CATALOG_SHOULD_NOT_APPEAR") {
		t.Fatalf("digest leaked Service.Catalog content")
	}
	if !strings.Contains(digest.Summary, "Observed:") || !strings.Contains(digest.Summary, "No longer observed (4):") {
		t.Fatalf("expected neutral wording in summary, got:\n%s", digest.Summary)
	}
	expectedOmitted := (digest.Heuristics.AddedCount - maxDigestNewBullets) + (digest.Heuristics.ResolvedCount - maxDigestResolvedTexts)
	if expectedOmitted > 0 && !strings.Contains(digest.Summary, fmt.Sprintf("...and %d more observed changes in Release Diff", expectedOmitted)) {
		t.Fatalf("expected omitted count %d in summary, got:\n%s", expectedOmitted, digest.Summary)
	}

	for _, banned := range []string{"violation", "non-compliant", "passed", "failed", "degraded score"} {
		if strings.Contains(strings.ToLower(digest.Summary), banned) {
			t.Fatalf("digest summary contains banned non-OSS wording %q:\n%s", banned, digest.Summary)
		}
	}

	entry := BuildChangeFeedEntry(
		"feed-1",
		"live_drift",
		"prod",
		ts,
		TopologyDiffRef{ID: "snap-base", Label: "Baseline"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		base,
		target,
	)
	if entry.ID != "feed-1" || entry.Kind != "live_drift" || !entry.HasChanges || entry.DiffPath != "?diffFrom=snap-base&workspace=prod" {
		t.Fatalf("unexpected change feed entry: %+v", entry)
	}
}
