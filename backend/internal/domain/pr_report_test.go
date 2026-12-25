package domain

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestBuildPRReportAndRenderMarkdown(t *testing.T) {
	base := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:orders", Name: "orders", Owner: "@commerce", Domain: "commerce", Source: SourceOTLP},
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
			{ID: "svc:orders", Name: "orders", Owner: "@commerce", Domain: "commerce", Source: SourceOTLP},
			{ID: "svc:billing", Name: "billing", Owner: "@finance", Domain: "finance", Source: SourceCompose},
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

	if !report.HasChanges {
		t.Fatalf("expected HasChanges=true")
	}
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
	if len(report.BlastRadiusDetails) != 2 {
		t.Fatalf("expected 2 BlastRadiusDetails entries, got %+v", report.BlastRadiusDetails)
	}
	if len(report.AffectedTeams) != 2 || report.AffectedTeams[0] != "@commerce" || report.AffectedTeams[1] != "@finance" {
		t.Fatalf("unexpected AffectedTeams: %+v", report.AffectedTeams)
	}
	if len(report.AffectedResources) != 1 || report.AffectedResources[0].Change != "touched" || report.AffectedResources[0].ResourceName != "orders_tbl" {
		t.Fatalf("unexpected AffectedResources: %+v", report.AffectedResources)
	}
	if len(report.CodeBindings) != 1 {
		t.Fatalf("expected 1 code binding from facts.json, got %d", len(report.CodeBindings))
	}
	if !strings.HasPrefix(report.MermaidDiff, "flowchart LR\n") {
		t.Fatalf("expected Mermaid flowchart LR, got:\n%s", report.MermaidDiff)
	}
	if !strings.Contains(report.MermaidDiff, ":::added") || !strings.Contains(report.MermaidDiff, "-->|\"+ db\"|") {
		t.Fatalf("expected added class and edge label in Mermaid diff, got:\n%s", report.MermaidDiff)
	}

	md := RenderPRMarkdown(report)
	for _, needle := range []string{
		PRBotMarker,
		"All In Eye — Architectural Impact Report",
		"<details open><summary>Architectural Diff Diagram</summary>",
		"```mermaid",
		"| Service | Owner / Team | Hops | Impact Path |",
		"`@commerce`",
		"`@finance`",
		"Affected resources (tables / topics / caches):",
		"`orders_tbl`",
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

func TestPRReportRemovedServiceAndTwoHopBlastRadius(t *testing.T) {
	base := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:legacy", Name: "legacy", Owner: "@platform", Domain: "core"},
			{ID: "svc:gateway", Name: "gateway", Owner: "@edge", Domain: "edge"},
			{ID: "svc:analytics", Name: "analytics", Owner: "@data", Domain: "data"},
		},
		Containers: []Container{
			{
				ID: "container:kafka", Name: "Kafka", Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:events", ContainerID: "container:kafka", Name: "events", Kind: ResourceTopic},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:legacy", To: "res:kafka:events", Kind: EdgeQueue, Direction: DirectionOut},
			{ID: "e2", From: "svc:gateway", To: "svc:legacy", Kind: EdgeHTTP, Direction: DirectionOut},
			{ID: "e3", From: "svc:analytics", To: "res:kafka:events", Kind: EdgeQueue, Direction: DirectionIn},
		},
	}

	// PR removes svc:legacy and its edges; gateway and analytics remain.
	target := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:gateway", Name: "gateway", Owner: "@edge", Domain: "edge"},
			{ID: "svc:analytics", Name: "analytics", Owner: "@data", Domain: "data"},
		},
		Containers: base.Containers,
		Edges: []Edge{
			{ID: "e3", From: "svc:analytics", To: "res:kafka:events", Kind: EdgeQueue, Direction: DirectionIn},
		},
	}

	report := BuildPRReport(PRReportOptions{Base: base, Target: target})
	if !report.HasChanges {
		t.Fatalf("expected HasChanges=true")
	}

	byID := make(map[string]PRBlastRadiusEntry, len(report.BlastRadiusDetails))
	for _, entry := range report.BlastRadiusDetails {
		byID[entry.ServiceID] = entry
	}
	legacy, ok := byID["svc:legacy"]
	if !ok {
		t.Fatalf("expected removed svc:legacy in BlastRadiusDetails: %+v", report.BlastRadiusDetails)
	}
	if legacy.Hops != 0 || legacy.Owner != "@platform" || legacy.Domain != "core" {
		t.Fatalf("removed service should retain hop=0, owner, domain; got %+v", legacy)
	}
	analytics, ok := byID["svc:analytics"]
	if !ok || analytics.Hops != 1 {
		t.Fatalf("expected analytics at hop 1 via events, got %+v", analytics)
	}
	if len(report.AffectedTeams) != 3 {
		t.Fatalf("expected 3 affected teams (@data, @edge, @platform), got %+v", report.AffectedTeams)
	}
	if !strings.Contains(report.MermaidDiff, ":::removed") || !strings.Contains(report.MermaidDiff, "-. \"- http\" .->") {
		t.Fatalf("expected removed node class and dashed removed edge in Mermaid diff, got:\n%s", report.MermaidDiff)
	}
}

func TestPRReportMermaidSanitizationAndDisableFlag(t *testing.T) {
	evilName := "svc\"];\nclick n0 \"javascript:alert(1)\"\n%%{init:{'theme':'dark'}}%%\n<script>x</script>|a-->b-.c`d#e"
	base := Topology{SchemaVersion: SchemaVersion}
	target := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:evil", Name: evilName, Owner: "@sec<!--bot-->\nteam|one`x`"},
			{ID: "svc:peer", Name: "peer"},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:evil", To: "svc:peer", Kind: EdgeKind("http\"|-->-.\nclick")},
		},
	}

	report := BuildPRReport(PRReportOptions{Base: base, Target: target, AtlasURL: "javascript:alert(1)"})
	if report.AtlasDiffLink != "" {
		t.Fatalf("expected javascript: AtlasDiffLink to be rejected, got %q", report.AtlasDiffLink)
	}
	m := report.MermaidDiff
	for _, forbidden := range []string{"%%{", "}%%", "<script>", "-->\"", "\nclick ", "`"} {
		if strings.Contains(m, forbidden) {
			t.Fatalf("Mermaid diff contains unsanitized token %q:\n%s", forbidden, m)
		}
	}
	// Verify every node line uses deterministic n0/n1 IDs and single-line quoted labels.
	for _, line := range strings.Split(m, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "click ") {
			t.Fatalf("Mermaid diff must never emit click directive: %q", trimmed)
		}
	}

	md := RenderPRMarkdown(report)
	if strings.Contains(md, "javascript:alert(1)") {
		// Inside mermaid label the sanitized words may exist, check there is no markdown link.
		if strings.Contains(md, "](javascript:") {
			t.Fatalf("Markdown must never emit javascript: link:\n%s", md)
		}
	}
	if strings.Contains(md, "<!--bot-->") {
		t.Fatalf("Markdown must strip injected HTML comment markers:\n%s", md)
	}

	disabled := BuildPRReport(PRReportOptions{Base: base, Target: target, DisableMermaid: true})
	if disabled.MermaidDiff != "" {
		t.Fatalf("expected empty MermaidDiff when DisableMermaid=true, got %q", disabled.MermaidDiff)
	}
}

func TestPRReportMermaidTruncation(t *testing.T) {
	base := Topology{SchemaVersion: SchemaVersion}
	target := Topology{SchemaVersion: SchemaVersion}
	for i := 0; i < 45; i++ {
		target.Services = append(target.Services, Service{
			ID:   fmt.Sprintf("svc:s%02d", i),
			Name: fmt.Sprintf("svc-%02d", i),
		})
	}
	for i := 0; i < 70; i++ {
		from := fmt.Sprintf("svc:s%02d", i%36)
		to := fmt.Sprintf("svc:s%02d", (i+1+(i/36))%36)
		if from == to {
			continue
		}
		target.Edges = append(target.Edges, Edge{
			ID:        fmt.Sprintf("e%02d", i),
			From:      from,
			To:        to,
			Kind:      EdgeHTTP,
			Direction: DirectionOut,
		})
	}

	report := BuildPRReport(PRReportOptions{Base: base, Target: target})
	if !strings.Contains(report.MermaidDiff, "%% truncated: showing 36 of 45 nodes") {
		t.Fatalf("expected truncation comment in Mermaid diff, got:\n%s", report.MermaidDiff)
	}
	md := RenderPRMarkdown(report)
	if !strings.Contains(md, "Diagram truncated") {
		t.Fatalf("expected truncation note in Markdown")
	}
}

func TestPRReportNoChangesAndContainerOnlyChange(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services:      []Service{{ID: "svc:api", Name: "api"}},
	}
	empty := BuildPRReport(PRReportOptions{
		BaseLabel: "main",
		Base:      topo,
		Target:    topo,
		AtlasURL:  "https://aine.example.com",
	})
	if empty.HasChanges {
		t.Fatalf("expected HasChanges=false")
	}
	if empty.MermaidDiff != "" {
		t.Fatalf("expected empty MermaidDiff when no changes")
	}
	md := RenderPRMarkdown(empty)
	if !strings.Contains(md, "No topology changes detected") {
		t.Fatalf("expected no-changes message, got:\n%s", md)
	}

	// Container-only change must still set HasChanges=true.
	withContainer := Topology{
		SchemaVersion: SchemaVersion,
		Services:      topo.Services,
		Containers:    []Container{{ID: "container:redis", Name: "Redis", Kind: ContainerRedis}},
	}
	contReport := BuildPRReport(PRReportOptions{Base: topo, Target: withContainer})
	if !contReport.HasChanges {
		t.Fatalf("expected HasChanges=true for container-only change")
	}
	if !strings.Contains(contReport.MermaidDiff, "Redis") {
		t.Fatalf("expected Redis container node in MermaidDiff, got:\n%s", contReport.MermaidDiff)
	}
}

func TestRenderPRMarkdownByteCapTruncation(t *testing.T) {
	base := Topology{SchemaVersion: SchemaVersion}
	target := Topology{SchemaVersion: SchemaVersion}
	for i := 0; i < 400; i++ {
		target.Services = append(target.Services, Service{
			ID:     fmt.Sprintf("svc:service-%03d", i),
			Name:   fmt.Sprintf("service-%03d-with-long-name-αβγδ", i),
			Owner:  "@team-platform",
			Domain: "core-infrastructure",
		})
	}
	report := BuildPRReport(PRReportOptions{Base: base, Target: target})
	md := RenderPRMarkdown(report)
	if len(md) > maxPRMarkdownBytes {
		t.Fatalf("expected Markdown <= %d bytes, got %d", maxPRMarkdownBytes, len(md))
	}
	if !utf8.ValidString(md) {
		t.Fatalf("truncated Markdown is not valid UTF-8")
	}
	if !strings.Contains(md, "Report truncated to fit GitHub comment size limits") {
		t.Fatalf("expected truncation footer notice")
	}
}

func TestPRReportEscapingAndJSONDefaults(t *testing.T) {
	if got := escapeMDText(`<script>alert(1)</script> [click](https://evil) ` + "`x`"); strings.Contains(got, "<script>") || strings.Contains(got, "[click]") || strings.Contains(got, "`") {
		t.Fatalf("escapeMDText failed to neutralize HTML/link/backtick: %q", got)
	}
	if got := escapeMDCell(`foo\|bar`); got != `foo\\\|bar` {
		t.Fatalf("escapeMDCell should escape backslash before pipe, got %q", got)
	}
	if got := escapeMDCode(`team<alpha>`); got != `team<alpha>` {
		t.Fatalf("escapeMDCode should keep inline code clean, got %q", got)
	}

	topo := Topology{SchemaVersion: SchemaVersion}
	report := BuildPRReport(PRReportOptions{
		Base:     topo,
		Target:   topo,
		AtlasURL: "https://user:secret@aine.example.com/app/?token=abc#frag",
	})
	if report.AtlasDiffLink != "https://aine.example.com/app/?view=map" {
		t.Fatalf("expected userinfo/query/fragment stripped from AtlasDiffLink, got %q", report.AtlasDiffLink)
	}
	if report.NewFindings == nil {
		t.Fatalf("expected non-nil empty NewFindings slice")
	}
	rawJSON, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("json.Marshal failed: %v", err)
	}
	if !strings.Contains(string(rawJSON), `"newFindings":[]`) {
		t.Fatalf("expected empty newFindings to marshal as [], got %s", string(rawJSON))
	}
}
