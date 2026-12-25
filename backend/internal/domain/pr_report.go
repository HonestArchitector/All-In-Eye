package domain

import (
	"fmt"
	"net/url"
	"sort"
	"strings"
	"unicode/utf8"
)

// PRBotMarker is an HTML comment embedded in PR comments so CI bots can update in-place without spamming.
const PRBotMarker = "<!-- aine-pr-bot -->"

const (
	maxMermaidNodes       = 36
	maxMermaidEdges       = 60
	maxMermaidLabelRunes  = 48
	maxMermaidEdgeRunes   = 24
	maxPRMarkdownBytes    = 60000
	mermaidTruncatePrefix = "%% truncated: "
)

// PRReportOptions configures BuildPRReport.
type PRReportOptions struct {
	BaseLabel      string
	TargetLabel    string
	Base           Topology
	Target         Topology
	Snapshots      []ServiceSnapshot // optional Iris facts.json snapshots for code-level bindings
	AtlasURL       string            // optional base URL of Atlas UI for visual deep-links
	WorkspaceID    string
	DisableMermaid bool
}

// PRBlastRadiusEntry describes a service impacted by the PR diff within 2 hops.
type PRBlastRadiusEntry struct {
	ServiceID   string   `json:"serviceId"`
	ServiceName string   `json:"serviceName"`
	Owner       string   `json:"owner,omitempty"`
	Domain      string   `json:"domain,omitempty"`
	Hops        int      `json:"hops"`
	Via         []string `json:"via,omitempty"`
}

// PRResourceImpact describes a data resource added, removed, or touched by the PR diff.
type PRResourceImpact struct {
	ResourceID    string       `json:"resourceId"`
	ResourceName  string       `json:"resourceName"`
	ContainerName string       `json:"containerName,omitempty"`
	Kind          ResourceKind `json:"kind"`
	Change        string       `json:"change"` // "added", "removed", or "touched"
	Services      []string     `json:"services,omitempty"`
}

// PRReport holds the objective architectural diff, newly introduced findings, blast radius, and code bindings.
type PRReport struct {
	HasChanges         bool                 `json:"hasChanges"`
	Diff               TopologyDiff         `json:"diff"`
	NewFindings        []HeuristicFinding   `json:"newFindings"`
	BlastRadius        []string             `json:"blastRadius"`
	BlastRadiusDetails []PRBlastRadiusEntry `json:"blastRadiusDetails,omitempty"`
	AffectedTeams      []string             `json:"affectedTeams,omitempty"`
	AffectedResources  []PRResourceImpact   `json:"affectedResources,omitempty"`
	CodeBindings       []ResourceBinding    `json:"codeBindings,omitempty"`
	MermaidDiff        string               `json:"mermaidDiff,omitempty"`
	AtlasDiffLink      string               `json:"atlasDiffLink,omitempty"`
}

type topoIndex struct {
	services   map[string]Service
	containers map[string]Container
	resources  map[string]Resource
	resCont    map[string]Container
}

func buildTopoIndex(base, target Topology) topoIndex {
	idx := topoIndex{
		services:   make(map[string]Service),
		containers: make(map[string]Container),
		resources:  make(map[string]Resource),
		resCont:    make(map[string]Container),
	}
	// Populate base first so target metadata wins when both exist.
	for _, t := range []Topology{base, target} {
		for _, s := range t.Services {
			idx.services[s.ID] = s
		}
		for _, c := range t.Containers {
			idx.containers[c.ID] = c
			for _, r := range c.Resources {
				idx.resources[r.ID] = r
				idx.resCont[r.ID] = c
			}
		}
	}
	return idx
}

func (idx topoIndex) displayName(id string) string {
	if s, ok := idx.services[id]; ok && s.Name != "" {
		return s.Name
	}
	if r, ok := idx.resources[id]; ok && r.Name != "" {
		return r.Name
	}
	if c, ok := idx.containers[id]; ok && c.Name != "" {
		return c.Name
	}
	return id
}

func diffHasChanges(sum TopologyDiffSummary) bool {
	return sum.AddedServices+
		sum.RemovedServices+
		sum.AddedContainers+
		sum.RemovedContainers+
		sum.AddedResources+
		sum.RemovedResources+
		sum.AddedEdges+
		sum.RemovedEdges > 0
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

	hasChanges := diffHasChanges(diff.Summary)
	idx := buildTopoIndex(opts.Base, opts.Target)

	// Identify findings newly introduced in the target topology.
	baseFindings := AnalyzeHeuristics(opts.Base)
	baseFindingIDs := make(map[string]bool, len(baseFindings))
	for _, f := range baseFindings {
		baseFindingIDs[f.ID] = true
	}
	targetFindings := AnalyzeHeuristics(opts.Target)
	newFindings := make([]HeuristicFinding, 0)
	for _, f := range targetFindings {
		if !baseFindingIDs[f.ID] {
			newFindings = append(newFindings, f)
		}
	}

	// Collect changed node seeds across all added/removed services, resources, and edges.
	seeds := make(map[string]bool)
	for _, s := range diff.AddedServices {
		seeds[s.ID] = true
	}
	for _, s := range diff.RemovedServices {
		seeds[s.ID] = true
	}
	for _, r := range diff.AddedResources {
		seeds[r.ID] = true
	}
	for _, r := range diff.RemovedResources {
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

	blastDetails := computeBlastRadiusDetails(opts.Base, opts.Target, diff, seeds, idx)
	blastRadius := make([]string, 0, len(blastDetails))
	for _, entry := range blastDetails {
		blastRadius = append(blastRadius, entry.ServiceName)
	}
	sort.Strings(blastRadius)
	if len(blastRadius) == 0 {
		blastRadius = nil
	}

	affectedTeams := collectAffectedTeams(blastDetails, diff)
	affectedResources := computeAffectedResources(opts.Base, opts.Target, diff, idx)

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

	var mermaid string
	if hasChanges && !opts.DisableMermaid {
		mermaid = buildPRMermaidDiff(opts.Base, opts.Target, diff, blastDetails, idx)
	}

	var link string
	if baseURL := sanitizeDiffLink(opts.AtlasURL); baseURL != "" {
		link = baseURL + "/?view=map"
		if opts.WorkspaceID != "" && opts.WorkspaceID != DefaultWorkspaceID {
			link += "&workspace=" + url.QueryEscape(opts.WorkspaceID)
		}
	}

	return PRReport{
		HasChanges:         hasChanges,
		Diff:               diff,
		NewFindings:        newFindings,
		BlastRadius:        blastRadius,
		BlastRadiusDetails: blastDetails,
		AffectedTeams:      affectedTeams,
		AffectedResources:  affectedResources,
		CodeBindings:       bindings,
		MermaidDiff:        mermaid,
		AtlasDiffLink:      link,
	}
}

type adjEdge struct {
	peer string
	edge Edge
}

func buildUnionAdjacency(base, target Topology) map[string][]adjEdge {
	adj := make(map[string][]adjEdge)
	seen := make(map[string]bool)
	addEdge := func(e Edge) {
		k := edgeDiffKey(e)
		if seen[k] {
			return
		}
		seen[k] = true
		adj[e.From] = append(adj[e.From], adjEdge{peer: e.To, edge: e})
		adj[e.To] = append(adj[e.To], adjEdge{peer: e.From, edge: e})
	}
	for _, e := range target.Edges {
		addEdge(e)
	}
	for _, e := range base.Edges {
		addEdge(e)
	}
	// Deterministic neighbor ordering.
	for id := range adj {
		sort.Slice(adj[id], func(i, j int) bool {
			if adj[id][i].peer != adj[id][j].peer {
				return adj[id][i].peer < adj[id][j].peer
			}
			return edgeDiffKey(adj[id][i].edge) < edgeDiffKey(adj[id][j].edge)
		})
	}
	return adj
}

func computeBlastRadiusDetails(base, target Topology, diff TopologyDiff, seeds map[string]bool, idx topoIndex) []PRBlastRadiusEntry {
	if len(seeds) == 0 {
		return nil
	}

	adj := buildUnionAdjacency(base, target)

	// Record direct change reasons for hop-0 services.
	directVia := make(map[string]map[string]bool)
	addVia := func(id, reason string) {
		if reason == "" {
			return
		}
		if directVia[id] == nil {
			directVia[id] = make(map[string]bool)
		}
		directVia[id][reason] = true
	}

	for _, s := range diff.AddedServices {
		addVia(s.ID, "service added")
	}
	for _, s := range diff.RemovedServices {
		addVia(s.ID, "service removed")
	}
	recordEdgeVia := func(e Edge) {
		if r, ok := idx.resources[e.To]; ok && r.Name != "" {
			addVia(e.From, r.Name)
		} else if e.Kind != "" {
			addVia(e.From, string(e.Kind))
		}
		if r, ok := idx.resources[e.From]; ok && r.Name != "" {
			addVia(e.To, r.Name)
		} else if e.Kind != "" {
			addVia(e.To, string(e.Kind))
		}
	}
	for _, e := range diff.AddedEdges {
		recordEdgeVia(e)
	}
	for _, e := range diff.RemovedEdges {
		recordEdgeVia(e)
	}

	// Deterministic BFS over union topology (max distance 2).
	seedIDs := make([]string, 0, len(seeds))
	for id := range seeds {
		seedIDs = append(seedIDs, id)
	}
	sort.Strings(seedIDs)

	visited := make(map[string]int, len(seedIDs))
	viaMap := make(map[string]map[string]bool)
	queue := make([]string, 0, len(seedIDs))
	for _, id := range seedIDs {
		visited[id] = 0
		queue = append(queue, id)
		if reasons, ok := directVia[id]; ok {
			viaMap[id] = make(map[string]bool, len(reasons))
			for r := range reasons {
				viaMap[id][r] = true
			}
		}
	}

	addPathVia := func(nodeID, reason string) {
		if reason == "" {
			return
		}
		if viaMap[nodeID] == nil {
			viaMap[nodeID] = make(map[string]bool)
		}
		viaMap[nodeID][reason] = true
	}

	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		dist := visited[cur]
		if dist >= 2 {
			continue
		}
		for _, ae := range adj[cur] {
			nextDist := dist + 1
			reason := ""
			if r, ok := idx.resources[cur]; ok && r.Name != "" {
				reason = r.Name
			} else if r, ok := idx.resources[ae.peer]; ok && r.Name != "" {
				reason = r.Name
			} else if s, ok := idx.services[cur]; ok && s.Name != "" {
				if ae.edge.Kind != "" {
					reason = fmt.Sprintf("%s (%s)", s.Name, ae.edge.Kind)
				} else {
					reason = s.Name
				}
			} else if ae.edge.Kind != "" {
				reason = string(ae.edge.Kind)
			}

			if prevDist, seen := visited[ae.peer]; !seen {
				visited[ae.peer] = nextDist
				addPathVia(ae.peer, reason)
				queue = append(queue, ae.peer)
			} else if prevDist == nextDist {
				addPathVia(ae.peer, reason)
			}
		}
	}

	var entries []PRBlastRadiusEntry
	for id, hops := range visited {
		svc, ok := idx.services[id]
		if !ok {
			continue
		}
		var via []string
		if reasons := viaMap[id]; len(reasons) > 0 {
			via = make([]string, 0, len(reasons))
			for r := range reasons {
				via = append(via, r)
			}
			sort.Strings(via)
		}
		entries = append(entries, PRBlastRadiusEntry{
			ServiceID:   svc.ID,
			ServiceName: svc.Name,
			Owner:       strings.TrimSpace(svc.Owner),
			Domain:      strings.TrimSpace(svc.Domain),
			Hops:        hops,
			Via:         via,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Hops != entries[j].Hops {
			return entries[i].Hops < entries[j].Hops
		}
		if entries[i].ServiceName != entries[j].ServiceName {
			return entries[i].ServiceName < entries[j].ServiceName
		}
		return entries[i].ServiceID < entries[j].ServiceID
	})
	return entries
}

func collectAffectedTeams(details []PRBlastRadiusEntry, diff TopologyDiff) []string {
	seen := make(map[string]bool)
	add := func(owner string) {
		o := strings.TrimSpace(owner)
		if o != "" {
			seen[o] = true
		}
	}
	for _, d := range details {
		add(d.Owner)
	}
	for _, s := range diff.AddedServices {
		add(s.Owner)
	}
	for _, s := range diff.RemovedServices {
		add(s.Owner)
	}
	if len(seen) == 0 {
		return nil
	}
	teams := make([]string, 0, len(seen))
	for t := range seen {
		teams = append(teams, t)
	}
	sort.Strings(teams)
	return teams
}

func computeAffectedResources(base, target Topology, diff TopologyDiff, idx topoIndex) []PRResourceImpact {
	changeByID := make(map[string]string)
	for _, r := range diff.AddedResources {
		changeByID[r.ID] = "added"
	}
	for _, r := range diff.RemovedResources {
		changeByID[r.ID] = "removed"
	}
	touch := func(id string) {
		if _, isRes := idx.resources[id]; !isRes {
			return
		}
		if _, exists := changeByID[id]; !exists {
			changeByID[id] = "touched"
		}
	}
	for _, e := range diff.AddedEdges {
		touch(e.From)
		touch(e.To)
	}
	for _, e := range diff.RemovedEdges {
		touch(e.From)
		touch(e.To)
	}
	if len(changeByID) == 0 {
		return nil
	}

	svcsTarget := make(map[string]map[string]bool)
	svcsBase := make(map[string]map[string]bool)
	collectSvc := func(edges []Edge, dst map[string]map[string]bool) {
		for _, e := range edges {
			if _, isRes := idx.resources[e.To]; isRes {
				if svc, isSvc := idx.services[e.From]; isSvc {
					if dst[e.To] == nil {
						dst[e.To] = make(map[string]bool)
					}
					dst[e.To][svc.Name] = true
				}
			}
			if _, isRes := idx.resources[e.From]; isRes {
				if svc, isSvc := idx.services[e.To]; isSvc {
					if dst[e.From] == nil {
						dst[e.From] = make(map[string]bool)
					}
					dst[e.From][svc.Name] = true
				}
			}
		}
	}
	collectSvc(target.Edges, svcsTarget)
	collectSvc(base.Edges, svcsBase)

	out := make([]PRResourceImpact, 0, len(changeByID))
	for resID, change := range changeByID {
		res := idx.resources[resID]
		cont := idx.resCont[resID]
		svcSet := svcsTarget[resID]
		if len(svcSet) == 0 || change == "removed" {
			// Fall back to base services for removed resources (or union if empty in target).
			svcSet = svcsBase[resID]
		}
		var svcs []string
		if len(svcSet) > 0 {
			svcs = make([]string, 0, len(svcSet))
			for name := range svcSet {
				svcs = append(svcs, name)
			}
			sort.Strings(svcs)
		}
		out = append(out, PRResourceImpact{
			ResourceID:    res.ID,
			ResourceName:  res.Name,
			ContainerName: cont.Name,
			Kind:          res.Kind,
			Change:        change,
			Services:      svcs,
		})
	}

	changeOrder := map[string]int{"added": 0, "removed": 1, "touched": 2}
	sort.Slice(out, func(i, j int) bool {
		if changeOrder[out[i].Change] != changeOrder[out[j].Change] {
			return changeOrder[out[i].Change] < changeOrder[out[j].Change]
		}
		if out[i].ResourceName != out[j].ResourceName {
			return out[i].ResourceName < out[j].ResourceName
		}
		return out[i].ResourceID < out[j].ResourceID
	})
	return out
}

type mermaidNodeCandidate struct {
	id       string
	label    string
	shape    string // "service", "resource", "container"
	class    string // "added", "removed", "impacted", "context"
	priority int
}

type mermaidEdgeCandidate struct {
	from   string
	to     string
	label  string
	change string // "added", "removed", "context"
}

func buildPRMermaidDiff(base, target Topology, diff TopologyDiff, blastDetails []PRBlastRadiusEntry, idx topoIndex) string {
	candidates := make(map[string]mermaidNodeCandidate)
	setNode := func(id, label, shape, class string, priority int) {
		if id == "" {
			return
		}
		if prev, exists := candidates[id]; exists && prev.priority <= priority {
			return
		}
		candidates[id] = mermaidNodeCandidate{
			id:       id,
			label:    sanitizeMermaidLabel(label, maxMermaidLabelRunes),
			shape:    shape,
			class:    class,
			priority: priority,
		}
	}

	classifyShape := func(id string) string {
		if _, ok := idx.resources[id]; ok {
			return "resource"
		}
		if _, ok := idx.containers[id]; ok {
			return "container"
		}
		return "service"
	}

	// Priority 0: added/removed services and resources.
	for _, s := range diff.AddedServices {
		setNode(s.ID, s.Name, "service", "added", 0)
	}
	for _, s := range diff.RemovedServices {
		setNode(s.ID, s.Name, "service", "removed", 0)
	}
	for _, r := range diff.AddedResources {
		setNode(r.ID, r.Name, "resource", "added", 0)
	}
	for _, r := range diff.RemovedResources {
		setNode(r.ID, r.Name, "resource", "removed", 0)
	}

	// Priority 1: direct endpoints of added/removed edges.
	for _, e := range diff.AddedEdges {
		setNode(e.From, idx.displayName(e.From), classifyShape(e.From), "impacted", 1)
		setNode(e.To, idx.displayName(e.To), classifyShape(e.To), "impacted", 1)
	}
	for _, e := range diff.RemovedEdges {
		setNode(e.From, idx.displayName(e.From), classifyShape(e.From), "impacted", 1)
		setNode(e.To, idx.displayName(e.To), classifyShape(e.To), "impacted", 1)
	}

	// Priority 2: directly impacted 1-hop peer services.
	for _, br := range blastDetails {
		if br.Hops == 1 {
			setNode(br.ServiceID, br.ServiceName, "service", "impacted", 2)
		}
	}

	// Fallback if only containers changed.
	if len(candidates) == 0 {
		for _, c := range diff.AddedContainers {
			setNode(c.ID, c.Name, "container", "added", 0)
		}
		for _, c := range diff.RemovedContainers {
			setNode(c.ID, c.Name, "container", "removed", 0)
		}
	}

	if len(candidates) == 0 {
		return ""
	}

	// Add 1-hop context resources/services from existing edges touching changed/added/removed nodes.
	addedKeys := make(map[string]bool, len(diff.AddedEdges))
	for _, e := range diff.AddedEdges {
		addedKeys[edgeDiffKey(e)] = true
	}
	removedKeys := make(map[string]bool, len(diff.RemovedEdges))
	for _, e := range diff.RemovedEdges {
		removedKeys[edgeDiffKey(e)] = true
	}

	allNodeIDs := make([]mermaidNodeCandidate, 0, len(candidates))
	for _, n := range candidates {
		allNodeIDs = append(allNodeIDs, n)
	}
	sort.Slice(allNodeIDs, func(i, j int) bool {
		if allNodeIDs[i].priority != allNodeIDs[j].priority {
			return allNodeIDs[i].priority < allNodeIDs[j].priority
		}
		if allNodeIDs[i].class != allNodeIDs[j].class {
			return allNodeIDs[i].class < allNodeIDs[j].class
		}
		return allNodeIDs[i].id < allNodeIDs[j].id
	})

	totalNodes := len(allNodeIDs)
	shownNodes := allNodeIDs
	if len(shownNodes) > maxMermaidNodes {
		shownNodes = shownNodes[:maxMermaidNodes]
	}

	nodeKey := make(map[string]string, len(shownNodes))
	for i, n := range shownNodes {
		nodeKey[n.id] = fmt.Sprintf("n%d", i)
	}

	// Gather edges: added, removed, then context edges between included nodes.
	var edgeCandidates []mermaidEdgeCandidate
	seenEdge := make(map[string]bool)
	addCandidateEdge := func(e Edge, change string) {
		k := edgeDiffKey(e)
		if seenEdge[k] {
			return
		}
		if _, okFrom := nodeKey[e.From]; !okFrom {
			return
		}
		if _, okTo := nodeKey[e.To]; !okTo {
			return
		}
		seenEdge[k] = true
		label := ""
		if change == "added" || change == "removed" {
			label = sanitizeMermaidEdgeLabel(string(e.Kind))
		}
		edgeCandidates = append(edgeCandidates, mermaidEdgeCandidate{
			from:   e.From,
			to:     e.To,
			label:  label,
			change: change,
		})
	}

	for _, e := range diff.AddedEdges {
		addCandidateEdge(e, "added")
	}
	for _, e := range diff.RemovedEdges {
		addCandidateEdge(e, "removed")
	}
	for _, e := range target.Edges {
		k := edgeDiffKey(e)
		if addedKeys[k] || removedKeys[k] {
			continue
		}
		addCandidateEdge(e, "context")
	}
	for _, e := range base.Edges {
		k := edgeDiffKey(e)
		if addedKeys[k] || removedKeys[k] {
			continue
		}
		addCandidateEdge(e, "context")
	}

	totalEdges := len(edgeCandidates)
	shownEdges := edgeCandidates
	if len(shownEdges) > maxMermaidEdges {
		shownEdges = shownEdges[:maxMermaidEdges]
	}

	var b strings.Builder
	b.WriteString("flowchart LR\n")
	b.WriteString("  classDef added fill:#dcfce7,stroke:#16a34a,color:#14532d,stroke-width:2px\n")
	b.WriteString("  classDef removed fill:#fee2e2,stroke:#dc2626,color:#7f1d1d,stroke-dasharray: 5 3\n")
	b.WriteString("  classDef impacted fill:#fef3c7,stroke:#d97706,color:#78350f,stroke-width:1.5px\n")
	b.WriteString("  classDef context fill:#f1f5f9,stroke:#64748b,color:#0f172a\n")

	for _, n := range shownNodes {
		id := nodeKey[n.id]
		label := n.label
		if label == "" {
			label = id
		}
		switch n.shape {
		case "resource":
			b.WriteString(fmt.Sprintf("  %s[(\"%s\")]:::%s\n", id, label, n.class))
		case "container":
			b.WriteString(fmt.Sprintf("  %s[[\"%s\"]]:::%s\n", id, label, n.class))
		default:
			b.WriteString(fmt.Sprintf("  %s[\"%s\"]:::%s\n", id, label, n.class))
		}
	}

	for _, e := range shownEdges {
		fromID := nodeKey[e.from]
		toID := nodeKey[e.to]
		switch e.change {
		case "added":
			lbl := e.label
			if lbl == "" {
				lbl = "edge"
			}
			b.WriteString(fmt.Sprintf("  %s -->|\"+ %s\"| %s\n", fromID, lbl, toID))
		case "removed":
			lbl := e.label
			if lbl == "" {
				lbl = "edge"
			}
			b.WriteString(fmt.Sprintf("  %s -. \"- %s\" .-> %s\n", fromID, lbl, toID))
		default:
			b.WriteString(fmt.Sprintf("  %s --> %s\n", fromID, toID))
		}
	}

	if len(shownNodes) < totalNodes || len(shownEdges) < totalEdges {
		b.WriteString(fmt.Sprintf("  %sshowing %d of %d nodes, %d of %d edges\n",
			mermaidTruncatePrefix, len(shownNodes), totalNodes, len(shownEdges), totalEdges))
	}

	return strings.TrimRight(b.String(), "\n")
}

func sanitizeMermaidLabel(raw string, maxRunes int) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch {
		case r == '\r' || r == '\n' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			continue
		case r == '"' || r == '<' || r == '>' || r == '{' || r == '}' ||
			r == '[' || r == ']' || r == '(' || r == ')' || r == '`' ||
			r == ';' || r == '|' || r == '#':
			b.WriteByte(' ')
		default:
			b.WriteRune(r)
		}
	}
	s := b.String()
	// Repeatedly strip sequence tokens that could affect Mermaid parser state or directives.
	for _, tok := range []string{"%%", "-->", "-.", ":::"} {
		for strings.Contains(s, tok) {
			s = strings.ReplaceAll(s, tok, " ")
		}
	}
	s = strings.Join(strings.Fields(s), " ")
	if maxRunes > 0 && utf8.RuneCountInString(s) > maxRunes {
		runes := []rune(s)
		s = strings.TrimSpace(string(runes[:maxRunes-1])) + "…"
	}
	return s
}

func sanitizeMermaidEdgeLabel(raw string) string {
	s := sanitizeMermaidLabel(raw, maxMermaidEdgeRunes)
	s = strings.ReplaceAll(s, "->", " ")
	s = strings.Join(strings.Fields(s), " ")
	return s
}

func sanitizeDiffLink(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	if u.Hostname() == "" {
		return ""
	}
	u.User = nil
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = strings.TrimRight(u.RawPath, "/")
	return sanitizeHTTPURL(u.String())
}

func sanitizeHTTPURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	if u.Hostname() == "" {
		return ""
	}
	u.User = nil
	s := u.String()
	s = strings.ReplaceAll(s, "(", "%28")
	s = strings.ReplaceAll(s, ")", "%29")
	s = strings.ReplaceAll(s, "<", "%3C")
	s = strings.ReplaceAll(s, ">", "%3E")
	s = strings.ReplaceAll(s, `"`, "%22")
	s = strings.ReplaceAll(s, "`", "%60")
	return s
}

func stripControlsAndComments(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch {
		case r == '\r' || r == '\n' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
		}
	}
	s := b.String()
	for strings.Contains(s, "<!--") {
		s = strings.ReplaceAll(s, "<!--", "")
	}
	for strings.Contains(s, "-->") {
		s = strings.ReplaceAll(s, "-->", "")
	}
	return strings.TrimSpace(s)
}

func escapeMDText(raw string) string {
	s := stripControlsAndComments(raw)
	s = strings.ReplaceAll(s, "<", "&lt;")
	s = strings.ReplaceAll(s, ">", "&gt;")
	s = strings.ReplaceAll(s, "`", "'")
	s = strings.ReplaceAll(s, "[", `\[`)
	s = strings.ReplaceAll(s, "]", `\]`)
	return s
}

func escapeMDCell(raw string) string {
	s := escapeMDText(raw)
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, "|", `\|`)
	return s
}

func escapeMDCode(raw string) string {
	s := stripControlsAndComments(raw)
	s = strings.ReplaceAll(s, "`", "'")
	return s
}

// RenderPRMarkdown formats PRReport into a clean, factual Markdown comment for GitHub PRs and GitLab MRs.
func RenderPRMarkdown(r PRReport) string {
	var b strings.Builder
	b.WriteString(PRBotMarker + "\n")
	b.WriteString("## All In Eye — Architectural Impact Report\n\n")

	safeLink := sanitizeHTTPURL(r.AtlasDiffLink)
	sum := r.Diff.Summary
	hasChanges := r.HasChanges || diffHasChanges(sum)

	if !hasChanges {
		b.WriteString("No topology changes detected relative to `" + escapeMDCode(r.Diff.From.Label) + "`.\n")
		if safeLink != "" {
			b.WriteString("\n[Open Topology Map in All In Eye](" + safeLink + ")\n")
		}
		return truncatePRMarkdown(b.String())
	}

	idx := buildTopoIndex(r.Diff.Base, r.Diff.Target)

	// Summary table
	b.WriteString("| Category | Added | Removed |\n")
	b.WriteString("| :--- | :---: | :---: |\n")
	b.WriteString(fmt.Sprintf("| Services | +%d | -%d |\n", sum.AddedServices, sum.RemovedServices))
	if sum.AddedContainers+sum.RemovedContainers > 0 {
		b.WriteString(fmt.Sprintf("| Containers | +%d | -%d |\n", sum.AddedContainers, sum.RemovedContainers))
	}
	b.WriteString(fmt.Sprintf("| Resources (Tables / Topics / Caches) | +%d | -%d |\n", sum.AddedResources, sum.RemovedResources))
	b.WriteString(fmt.Sprintf("| Dependencies (Edges) | +%d | -%d |\n", sum.AddedEdges, sum.RemovedEdges))
	b.WriteString("\n")

	if len(r.BlastRadiusDetails) > 0 || len(r.BlastRadius) > 0 || len(r.AffectedTeams) > 0 {
		brCount := len(r.BlastRadiusDetails)
		if brCount == 0 {
			brCount = len(r.BlastRadius)
		}
		var meta []string
		if brCount > 0 {
			meta = append(meta, fmt.Sprintf("**Blast Radius (2-hop):** %d service(s)", brCount))
		}
		if len(r.AffectedTeams) > 0 {
			quoted := make([]string, 0, len(r.AffectedTeams))
			for _, t := range r.AffectedTeams {
				quoted = append(quoted, "`"+escapeMDCode(t)+"`")
			}
			meta = append(meta, "**Affected Teams:** "+strings.Join(quoted, ", "))
		}
		b.WriteString(strings.Join(meta, " · ") + "\n\n")
	}

	// Visual Mermaid Diff
	if strings.TrimSpace(r.MermaidDiff) != "" {
		b.WriteString("<details open><summary>Architectural Diff Diagram</summary>\n\n")
		b.WriteString("```mermaid\n")
		b.WriteString(r.MermaidDiff)
		b.WriteString("\n```\n\n")
		if strings.Contains(r.MermaidDiff, mermaidTruncatePrefix) {
			b.WriteString("_Diagram truncated to keep the PR comment readable._\n\n")
		}
		b.WriteString("</details>\n\n")
	}

	// Services
	if len(r.Diff.AddedServices) > 0 || len(r.Diff.RemovedServices) > 0 {
		b.WriteString("### Services\n")
		for _, s := range r.Diff.AddedServices {
			b.WriteString(fmt.Sprintf("- **Added:** `%s`", escapeMDCode(s.Name)))
			b.WriteString(formatServiceMeta(s.Owner, s.Domain))
			b.WriteString("\n")
		}
		for _, s := range r.Diff.RemovedServices {
			b.WriteString(fmt.Sprintf("- **Removed:** `%s`", escapeMDCode(s.Name)))
			b.WriteString(formatServiceMeta(s.Owner, s.Domain))
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}

	// Dependencies
	if len(r.Diff.AddedEdges) > 0 || len(r.Diff.RemovedEdges) > 0 {
		b.WriteString("### Dependencies\n")
		for _, e := range r.Diff.AddedEdges {
			b.WriteString(fmt.Sprintf("- **Added:** `%s` → `%s` (%s)\n",
				escapeMDCode(idx.displayName(e.From)),
				escapeMDCode(idx.displayName(e.To)),
				escapeMDCode(string(e.Kind))))
		}
		for _, e := range r.Diff.RemovedEdges {
			b.WriteString(fmt.Sprintf("- **Removed:** `%s` → `%s` (%s)\n",
				escapeMDCode(idx.displayName(e.From)),
				escapeMDCode(idx.displayName(e.To)),
				escapeMDCode(string(e.Kind))))
		}
		b.WriteString("\n")
	}

	// Blast Radius (up to 2 hops)
	if len(r.BlastRadiusDetails) > 0 || len(r.BlastRadius) > 0 || len(r.AffectedResources) > 0 {
		b.WriteString("### Blast Radius (up to 2 hops)\n")
		if len(r.BlastRadiusDetails) > 0 {
			b.WriteString("| Service | Owner / Team | Hops | Impact Path |\n")
			b.WriteString("| :--- | :--- | :---: | :--- |\n")
			for _, entry := range r.BlastRadiusDetails {
				owner := "—"
				if entry.Owner != "" {
					owner = "`" + escapeMDCell(entry.Owner) + "`"
				}
				via := "—"
				if len(entry.Via) > 0 {
					escaped := make([]string, 0, len(entry.Via))
					for _, v := range entry.Via {
						escaped = append(escaped, escapeMDCell(v))
					}
					via = strings.Join(escaped, ", ")
				}
				b.WriteString(fmt.Sprintf("| `%s` | %s | %d | %s |\n",
					escapeMDCell(entry.ServiceName), owner, entry.Hops, via))
			}
			b.WriteString("\n")
		} else if len(r.BlastRadius) > 0 {
			quoted := make([]string, 0, len(r.BlastRadius))
			for _, s := range r.BlastRadius {
				quoted = append(quoted, "`"+escapeMDCode(s)+"`")
			}
			b.WriteString("Affected services: " + strings.Join(quoted, ", ") + "\n\n")
		}

		if len(r.AffectedResources) > 0 {
			b.WriteString("Affected resources (tables / topics / caches):\n")
			for _, res := range r.AffectedResources {
				cont := ""
				if res.ContainerName != "" {
					cont = " in " + escapeMDText(res.ContainerName)
				}
				svcs := ""
				if len(res.Services) > 0 {
					escaped := make([]string, 0, len(res.Services))
					for _, s := range res.Services {
						escaped = append(escaped, "`"+escapeMDCode(s)+"`")
					}
					svcs = " — " + strings.Join(escaped, ", ")
				}
				b.WriteString(fmt.Sprintf("- **%s** `%s` (%s%s)%s\n",
					escapeMDText(res.Change),
					escapeMDCode(res.ResourceName),
					escapeMDCode(string(res.Kind)),
					cont,
					svcs))
			}
			b.WriteString("\n")
		}
	}

	// New Architectural Facts (Findings)
	if len(r.NewFindings) > 0 {
		b.WriteString("### New Architectural Facts (Findings)\n")
		for _, f := range r.NewFindings {
			level := string(f.ConfidenceLevel)
			if level == "" {
				level = string(confidenceBucket(f.Confidence))
			}
			b.WriteString(fmt.Sprintf("- **%s** (`%s`, %.0f%% %s): %s\n",
				escapeMDText(f.Title),
				escapeMDCode(string(f.Kind)),
				f.Confidence*100,
				escapeMDCode(level),
				escapeMDText(f.Fact)))
		}
		b.WriteString("\n")
	}

	// Code-Level Resource Bindings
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
			b.WriteString(fmt.Sprintf("| `%s` | `%s` | `%s` | `%s` | %s |\n",
				escapeMDCell(cb.ServiceName),
				escapeMDCell(cb.ResourceName),
				escapeMDCell(cb.ModuleId()),
				escapeMDCell(file),
				escapeMDCell(op)))
		}
		b.WriteString("\n")
	}

	if safeLink != "" {
		b.WriteString("[Open Interactive Map in All In Eye](" + safeLink + ")\n")
	}
	return truncatePRMarkdown(b.String())
}

func formatServiceMeta(owner, domainName string) string {
	var parts []string
	if strings.TrimSpace(owner) != "" {
		parts = append(parts, "owner: `"+escapeMDCode(owner)+"`")
	}
	if strings.TrimSpace(domainName) != "" {
		parts = append(parts, "domain: `"+escapeMDCode(domainName)+"`")
	}
	if len(parts) == 0 {
		return ""
	}
	return " (" + strings.Join(parts, ", ") + ")"
}

func truncatePRMarkdown(s string) string {
	if len(s) <= maxPRMarkdownBytes {
		return s
	}
	const notice = "\n\n---\n_Report truncated to fit GitHub comment size limits (60,000 bytes). Run `aine-pr -json` locally for full details._\n"
	const closeFence = "\n```\n\n</details>"

	budget := maxPRMarkdownBytes - len(notice) - len(closeFence)
	if budget < 0 {
		budget = 0
	}

	cut := budget
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	// Prefer cutting at a newline if it doesn't discard too much content.
	if nl := strings.LastIndexByte(s[:cut], '\n'); nl > cut/2 {
		cut = nl
	}
	prefix := s[:cut]
	// Close any unclosed mermaid fence / details block.
	if strings.Count(prefix, "```")%2 == 1 {
		prefix += "\n```"
	}
	if strings.Count(prefix, "<details") > strings.Count(prefix, "</details>") {
		prefix += "\n\n</details>"
	}
	return prefix + notice
}

// ModuleId returns the module identifier for display in Markdown tables.
func (b ResourceBinding) ModuleId() string {
	return b.ModuleID
}
