package domain

import (
	"fmt"
	"sort"
	"strings"
)

// PRBotMarker is an HTML comment embedded in PR comments so CI bots can update in-place without spamming.
const PRBotMarker = "<!-- aine-pr-bot -->"

// PRReportOptions configures BuildPRReport.
type PRReportOptions struct {
	BaseLabel   string
	TargetLabel string
	Base        Topology
	Target      Topology
	Snapshots   []ServiceSnapshot // optional Iris facts.json snapshots for code-level bindings
	AtlasURL    string            // optional base URL of Atlas UI for visual deep-links
	WorkspaceID string
}

// PRReport holds the objective architectural diff, newly introduced findings, blast radius, and code bindings.
type PRReport struct {
	Diff          TopologyDiff       `json:"diff"`
	NewFindings   []HeuristicFinding `json:"newFindings"`
	BlastRadius   []string           `json:"blastRadius"`
	CodeBindings  []ResourceBinding  `json:"codeBindings,omitempty"`
	AtlasDiffLink string             `json:"atlasDiffLink,omitempty"`
}

// BuildPRReport computes an objective, fact-based PR architectural impact report.
// Works standalone on docker-compose / K8s / OTLP topologies, and enriches with module/file bindings
// when Iris facts.json snapshots are supplied.
func BuildPRReport(opts PRReportOptions) PRReport {
	baseLabel := opts.BaseLabel
	if baseLabel == "" {
		baseLabel = "Baseline (Live)"
	}
	targetLabel := opts.TargetLabel
	if targetLabel == "" {
		targetLabel = "PR Branch"
	}

	diff := DiffTopologies(
		TopologyDiffRef{ID: "base", Label: baseLabel},
		TopologyDiffRef{ID: "pr", Label: targetLabel},
		opts.Base,
		opts.Target,
	)

	// Identify findings newly introduced in the target topology.
	baseFindings := AnalyzeHeuristics(opts.Base)
	baseFindingIDs := make(map[string]bool, len(baseFindings))
	for _, f := range baseFindings {
		baseFindingIDs[f.ID] = true
	}
	targetFindings := AnalyzeHeuristics(opts.Target)
	var newFindings []HeuristicFinding
	for _, f := range targetFindings {
		if !baseFindingIDs[f.ID] {
			newFindings = append(newFindings, f)
		}
	}

	// Compute 2-hop blast radius across services connected to any added/removed edge or resource.
	seeds := make(map[string]bool)
	for _, s := range diff.AddedServices {
		seeds[s.ID] = true
	}
	for _, r := range diff.AddedResources {
		seeds[r.ID] = true
	}
	for _, e := range diff.AddedEdges {
		seeds[e.From] = true
		seeds[e.To] = true
	}
	for _, e := range diff.RemovedEdges {
		seeds[e.From] = true
		seeds[e.To] = true
	}
	blastRadius := computeServiceBlastRadius(opts.Target, seeds)

	// Optional code-level bindings from Iris facts.json.
	var bindings []ResourceBinding
	if len(opts.Snapshots) > 0 {
		allBindings := ExtractResourceBindings(opts.Target, opts.Snapshots)
		for _, b := range allBindings {
			if seeds[b.ResourceID] || seeds[b.ServiceID] {
				bindings = append(bindings, b)
			}
		}
	}

	var link string
	if baseURL := strings.TrimRight(strings.TrimSpace(opts.AtlasURL), "/"); baseURL != "" {
		link = baseURL + "/?view=map"
		if opts.WorkspaceID != "" && opts.WorkspaceID != DefaultWorkspaceID {
			link += "&workspace=" + opts.WorkspaceID
		}
	}

	return PRReport{
		Diff:          diff,
		NewFindings:   newFindings,
		BlastRadius:   blastRadius,
		CodeBindings:  bindings,
		AtlasDiffLink: link,
	}
}

func computeServiceBlastRadius(topo Topology, seeds map[string]bool) []string {
	if len(seeds) == 0 {
		return nil
	}
	adj := make(map[string][]string)
	for _, e := range topo.Edges {
		adj[e.From] = append(adj[e.From], e.To)
		adj[e.To] = append(adj[e.To], e.From)
	}
	svcNames := make(map[string]string, len(topo.Services))
	for _, s := range topo.Services {
		svcNames[s.ID] = s.Name
	}

	visited := make(map[string]int)
	var queue []string
	for id := range seeds {
		visited[id] = 0
		queue = append(queue, id)
	}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		dist := visited[cur]
		if dist >= 2 {
			continue
		}
		for _, nxt := range adj[cur] {
			if _, seen := visited[nxt]; !seen {
				visited[nxt] = dist + 1
				queue = append(queue, nxt)
			}
		}
	}

	var affected []string
	for id := range visited {
		if name, ok := svcNames[id]; ok {
			affected = append(affected, name)
		}
	}
	sort.Strings(affected)
	return affected
}

// RenderPRMarkdown formats PRReport into a clean, factual Markdown comment for GitHub PRs and GitLab MRs.
func RenderPRMarkdown(r PRReport) string {
	var b strings.Builder
	b.WriteString(PRBotMarker + "\n")
	b.WriteString("## All In Eye — Architectural Impact Report\n\n")

	sum := r.Diff.Summary
	hasChanges := sum.AddedServices+sum.RemovedServices+sum.AddedResources+sum.RemovedResources+sum.AddedEdges+sum.RemovedEdges > 0
	if !hasChanges {
		b.WriteString("No topology changes detected relative to `" + r.Diff.From.Label + "`.\n")
		if r.AtlasDiffLink != "" {
			b.WriteString("\n[Open Topology Map in All In Eye](" + r.AtlasDiffLink + ")\n")
		}
		return b.String()
	}

	b.WriteString("| Category | Added | Removed |\n")
	b.WriteString("| :--- | :---: | :---: |\n")
	b.WriteString(fmt.Sprintf("| Services | +%d | -%d |\n", sum.AddedServices, sum.RemovedServices))
	b.WriteString(fmt.Sprintf("| Resources (Tables / Topics / Caches) | +%d | -%d |\n", sum.AddedResources, sum.RemovedResources))
	b.WriteString(fmt.Sprintf("| Dependencies (Edges) | +%d | -%d |\n\n", sum.AddedEdges, sum.RemovedEdges))

	if len(r.Diff.AddedServices) > 0 || len(r.Diff.RemovedServices) > 0 {
		b.WriteString("### Services\n")
		for _, s := range r.Diff.AddedServices {
			b.WriteString(fmt.Sprintf("- **Added:** `%s`", s.Name))
			if s.Domain != "" {
				b.WriteString(fmt.Sprintf(" (domain: `%s`)", s.Domain))
			}
			b.WriteString("\n")
		}
		for _, s := range r.Diff.RemovedServices {
			b.WriteString(fmt.Sprintf("- **Removed:** `%s`\n", s.Name))
		}
		b.WriteString("\n")
	}

	if len(r.Diff.AddedEdges) > 0 || len(r.Diff.RemovedEdges) > 0 {
		b.WriteString("### Dependencies\n")
		for _, e := range r.Diff.AddedEdges {
			b.WriteString(fmt.Sprintf("- **Added:** `%s` → `%s` (%s)\n", e.From, e.To, e.Kind))
		}
		for _, e := range r.Diff.RemovedEdges {
			b.WriteString(fmt.Sprintf("- **Removed:** `%s` → `%s` (%s)\n", e.From, e.To, e.Kind))
		}
		b.WriteString("\n")
	}

	if len(r.BlastRadius) > 0 {
		b.WriteString("### Blast Radius (up to 2 hops)\n")
		b.WriteString("Affected services: `" + strings.Join(r.BlastRadius, "`, `") + "`\n\n")
	}

	if len(r.NewFindings) > 0 {
		b.WriteString("### New Architectural Facts (Findings)\n")
		for _, f := range r.NewFindings {
			b.WriteString(fmt.Sprintf("- **%s** (`%s`, confidence %.0f%%): %s\n", f.Title, f.Kind, f.Confidence*100, f.Fact))
		}
		b.WriteString("\n")
	}

	if len(r.CodeBindings) > 0 {
		b.WriteString("### Code-Level Resource Bindings (Iris SDK)\n")
		b.WriteString("| Service | Resource | Module | File | Operation |\n")
		b.WriteString("| :--- | :--- | :--- | :--- | :--- |\n")
		for _, cb := range r.CodeBindings {
			file := cb.FilePath
			if file == "" {
				file = "—"
			}
			op := cb.Operation
			if op == "" {
				op = "—"
			}
			b.WriteString(fmt.Sprintf("| `%s` | `%s` | `%s` | `%s` | %s |\n", cb.ServiceName, cb.ResourceName, cb.ModuleId(), file, op))
		}
		b.WriteString("\n")
	}

	if r.AtlasDiffLink != "" {
		b.WriteString("[Open Interactive Map in All In Eye](" + r.AtlasDiffLink + ")\n")
	}
	return b.String()
}

// ModuleId returns the module identifier for display in Markdown tables.
func (b ResourceBinding) ModuleId() string {
	return b.ModuleID
}
