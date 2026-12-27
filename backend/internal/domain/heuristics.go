package domain

import (
	"fmt"
	"sort"
	"strings"
)

// HeuristicKind identifies a neutral structural observation over the system topology.
type HeuristicKind string

const (
	HeuristicSharedDBTable    HeuristicKind = "shared_db_table"
	HeuristicOrphanResource   HeuristicKind = "orphan_resource"
	HeuristicDistributedCycle HeuristicKind = "distributed_cycle"
	HeuristicHighBlastRadius  HeuristicKind = "high_blast_radius"
	HeuristicUnownedService   HeuristicKind = "unowned_service"
)

// ConfidenceLevel is a human-readable bucket for Confidence (0..1).
type ConfidenceLevel string

const (
	ConfidenceHigh   ConfidenceLevel = "high"
	ConfidenceMedium ConfidenceLevel = "medium"
	ConfidenceLow    ConfidenceLevel = "low"
)

// HeuristicFinding represents an explainable factual observation with confidence and evidence.
// Following Iris philosophy, findings state architectural facts without value judgments or scores.
type HeuristicFinding struct {
	ID              string          `json:"id"`
	Kind            HeuristicKind   `json:"kind"`
	Title           string          `json:"title"`
	Fact            string          `json:"fact"`
	Confidence      float64         `json:"confidence"`
	ConfidenceLevel ConfidenceLevel `json:"confidenceLevel"`
	Evidence        []string        `json:"evidence"`
	NodeIDs         []string        `json:"nodeIds"`
	EdgeIDs         []string        `json:"edgeIds"`
}

func confidenceBucket(c float64) ConfidenceLevel {
	if c >= 0.8 {
		return ConfidenceHigh
	}
	if c >= 0.55 {
		return ConfidenceMedium
	}
	return ConfidenceLow
}

// AnalyzeHeuristics computes deterministic cross-service architectural findings from a Topology.
func AnalyzeHeuristics(topo Topology) []HeuristicFinding {
	serviceMap := make(map[string]Service, len(topo.Services))
	for _, s := range topo.Services {
		serviceMap[s.ID] = s
	}

	containerMap := make(map[string]Container, len(topo.Containers))
	resourceMap := make(map[string]Resource)
	containerByResource := make(map[string]Container)
	for _, c := range topo.Containers {
		containerMap[c.ID] = c
		for _, r := range c.Resources {
			resourceMap[r.ID] = r
			containerByResource[r.ID] = c
		}
	}

	var findings []HeuristicFinding
	findings = append(findings, detectSharedDBTables(topo, serviceMap, resourceMap, containerByResource)...)
	findings = append(findings, detectOrphanResources(topo, serviceMap, resourceMap, containerByResource)...)
	findings = append(findings, detectDistributedCycles(topo, serviceMap, resourceMap)...)
	findings = append(findings, detectCrossServiceBlastRadius(topo, serviceMap, resourceMap, containerMap, containerByResource)...)
	findings = append(findings, detectUnownedServices(topo)...)

	sort.Slice(findings, func(i, j int) bool {
		if findings[i].Kind != findings[j].Kind {
			return findings[i].Kind < findings[j].Kind
		}
		if findings[i].Confidence != findings[j].Confidence {
			return findings[i].Confidence > findings[j].Confidence
		}
		return findings[i].ID < findings[j].ID
	})
	return findings
}

func detectUnownedServices(topo Topology) []HeuristicFinding {
	total := 0
	var unowned []Service
	for _, s := range topo.Services {
		if strings.HasPrefix(s.ID, "svc:ingress-") {
			continue
		}
		total++
		if strings.TrimSpace(s.Owner) == "" {
			unowned = append(unowned, s)
		}
	}
	if len(unowned) == 0 {
		return nil
	}
	sort.Slice(unowned, func(i, j int) bool {
		if unowned[i].Name != unowned[j].Name {
			return unowned[i].Name < unowned[j].Name
		}
		return unowned[i].ID < unowned[j].ID
	})

	nodeIDs := make([]string, len(unowned))
	for i, s := range unowned {
		nodeIDs[i] = s.ID
	}

	previewLimit := min(len(unowned), 5)
	previewNames := make([]string, previewLimit)
	for i := 0; i < previewLimit; i++ {
		previewNames[i] = unowned[i].Name
	}
	summaryNames := strings.Join(previewNames, ", ")
	if len(unowned) > previewLimit {
		summaryNames = fmt.Sprintf("%s +%d more", summaryNames, len(unowned)-previewLimit)
	}

	const maxEvidenceLines = 12
	evidenceLimit := min(len(unowned), maxEvidenceLines)
	evidence := make([]string, 0, evidenceLimit+1)
	for i := 0; i < evidenceLimit; i++ {
		s := unowned[i]
		evidence = append(evidence, fmt.Sprintf("%s (source: %s) has no assigned owner", s.Name, s.Source))
	}
	if len(unowned) > maxEvidenceLines {
		evidence = append(evidence, fmt.Sprintf("...and %d more unowned services", len(unowned)-maxEvidenceLines))
	}

	return []HeuristicFinding{{
		ID:              "finding:unowned_service:summary",
		Kind:            HeuristicUnownedService,
		Title:           fmt.Sprintf("Unowned Services (%d of %d)", len(unowned), total),
		Fact:            fmt.Sprintf("%d services lack an assigned owner (%s). Assign owners via CODEOWNERS, Backstage catalog-info.yaml, or the Inspector Owner field.", len(unowned), summaryNames),
		Confidence:      0.75,
		ConfidenceLevel: ConfidenceMedium,
		Evidence:        evidence,
		NodeIDs:         nodeIDs,
	}}
}

func detectSharedDBTables(
	topo Topology,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
	containerByResource map[string]Container,
) []HeuristicFinding {
	type writerInfo struct {
		serviceID string
		edgeID    string
		explicit  bool
		ops       []string
	}
	writersByRes := make(map[string][]writerInfo)

	for _, e := range topo.Edges {
		resID, svcID, isWrite, explicit := classifyDBWrite(e, serviceMap, resourceMap, containerByResource)
		if !isWrite {
			continue
		}
		writersByRes[resID] = append(writersByRes[resID], writerInfo{
			serviceID: svcID,
			edgeID:    e.ID,
			explicit:  explicit,
			ops:       e.Operations,
		})
	}

	var out []HeuristicFinding
	for resID, writers := range writersByRes {
		uniqueServices := make(map[string]writerInfo)
		for _, w := range writers {
			prev, ok := uniqueServices[w.serviceID]
			if !ok || (w.explicit && !prev.explicit) {
				uniqueServices[w.serviceID] = w
			}
		}
		if len(uniqueServices) < 2 {
			continue
		}

		res := resourceMap[resID]
		cont := containerByResource[resID]

		svcIDs := make([]string, 0, len(uniqueServices))
		for id := range uniqueServices {
			svcIDs = append(svcIDs, id)
		}
		sort.Strings(svcIDs)

		svcNames := make([]string, 0, len(svcIDs))
		nodeIDs := []string{resID}
		edgeIDs := make([]string, 0, len(svcIDs))
		evidence := make([]string, 0, len(svcIDs))
		allExplicit := true

		for _, id := range svcIDs {
			w := uniqueServices[id]
			name := serviceMap[id].Name
			svcNames = append(svcNames, name)
			nodeIDs = append(nodeIDs, id)
			edgeIDs = append(edgeIDs, w.edgeID)
			if !w.explicit {
				allExplicit = false
			}
			opDesc := "write direction"
			if len(w.ops) > 0 {
				opDesc = strings.Join(w.ops, ", ")
			}
			evidence = append(evidence, fmt.Sprintf("%s writes to %s (%s)", name, res.Name, opDesc))
		}

		conf := 0.72
		if allExplicit {
			conf = 0.92
		}

		out = append(out, HeuristicFinding{
			ID:              "finding:shared_db_table:" + resID,
			Kind:            HeuristicSharedDBTable,
			Title:           fmt.Sprintf("Shared Database Table: %s", res.Name),
			Fact:            fmt.Sprintf("%d services (%s) write to table %q in %s.", len(svcNames), strings.Join(svcNames, ", "), res.Name, cont.Name),
			Confidence:      conf,
			ConfidenceLevel: confidenceBucket(conf),
			Evidence:        evidence,
			NodeIDs:         nodeIDs,
			EdgeIDs:         edgeIDs,
		})
	}
	return out
}

func classifyDBWrite(
	e Edge,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
	containerByResource map[string]Container,
) (resID, svcID string, isWrite, explicit bool) {
	var okSvc, okRes bool
	if _, okSvc = serviceMap[e.From]; okSvc {
		if _, okRes = resourceMap[e.To]; okRes {
			svcID, resID = e.From, e.To
		}
	}
	if resID == "" {
		if _, okSvc = serviceMap[e.To]; okSvc {
			if _, okRes = resourceMap[e.From]; okRes {
				svcID, resID = e.To, e.From
			}
		}
	}
	if resID == "" {
		return "", "", false, false
	}

	res := resourceMap[resID]
	cont := containerByResource[resID]
	if res.Kind == ResourceDatabase {
		return "", "", false, false
	}
	if res.Kind != ResourceTable && cont.Kind != ContainerPostgres && cont.Kind != ContainerMySQL && cont.Kind != ContainerMongoDB {
		return "", "", false, false
	}

	for _, op := range e.Operations {
		u := strings.ToUpper(op)
		if strings.Contains(u, "INSERT") || strings.Contains(u, "UPDATE") ||
			strings.Contains(u, "DELETE") || strings.Contains(u, "WRITE") ||
			strings.Contains(u, "UPSERT") || strings.Contains(u, "SAVE") {
			return resID, svcID, true, true
		}
	}

	// If no explicit operations were recorded, check direction from service to table.
	if len(e.Operations) == 0 {
		if e.From == svcID && (e.Direction == DirectionOut || e.Direction == DirectionBoth) {
			return resID, svcID, true, false
		}
		if e.To == svcID && (e.Direction == DirectionIn || e.Direction == DirectionBoth) {
			return resID, svcID, true, false
		}
	}
	return "", "", false, false
}

func detectOrphanResources(
	topo Topology,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
	containerByResource map[string]Container,
) []HeuristicFinding {
	type flow struct {
		producers map[string]bool
		consumers map[string]bool
		edgeIDs   []string
	}
	flows := make(map[string]*flow)
	for id, r := range resourceMap {
		if r.Kind == ResourceTopic || r.Kind == ResourceQueue {
			flows[id] = &flow{
				producers: make(map[string]bool),
				consumers: make(map[string]bool),
			}
		}
	}

	for _, e := range topo.Edges {
		if f, ok := flows[e.To]; ok {
			if _, isSvc := serviceMap[e.From]; isSvc {
				f.edgeIDs = append(f.edgeIDs, e.ID)
				if e.Direction == DirectionOut || e.Direction == DirectionBoth {
					f.producers[e.From] = true
				}
				if e.Direction == DirectionIn || e.Direction == DirectionBoth {
					f.consumers[e.From] = true
				}
			}
		}
		if f, ok := flows[e.From]; ok {
			if _, isSvc := serviceMap[e.To]; isSvc {
				f.edgeIDs = append(f.edgeIDs, e.ID)
				if e.Direction == DirectionOut || e.Direction == DirectionBoth {
					f.consumers[e.To] = true
				}
				if e.Direction == DirectionIn || e.Direction == DirectionBoth {
					f.producers[e.To] = true
				}
			}
		}
	}

	var out []HeuristicFinding
	for resID, f := range flows {
		pCount := len(f.producers)
		cCount := len(f.consumers)
		if pCount > 0 && cCount > 0 {
			continue
		}

		res := resourceMap[resID]
		cont := containerByResource[resID]
		kindLabel := "topic"
		if res.Kind == ResourceQueue {
			kindLabel = "queue"
		}

		var fact string
		var evidence []string
		var conf float64
		nodeIDs := []string{resID}

		switch {
		case pCount == 0 && cCount == 0:
			fact = fmt.Sprintf("No producers or consumers observed for %s %q in %s.", kindLabel, res.Name, cont.Name)
			evidence = []string{
				fmt.Sprintf("Resource %q exists in %s with 0 incoming and 0 outgoing service edges.", res.Name, cont.Name),
			}
			conf = 0.68
		case pCount > 0 && cCount == 0:
			names := sortedServiceNames(f.producers, serviceMap)
			for id := range f.producers {
				nodeIDs = append(nodeIDs, id)
			}
			fact = fmt.Sprintf("%s %q in %s has %d producer(s) (%s) and 0 observed consumers.", capitalize(kindLabel), res.Name, cont.Name, pCount, strings.Join(names, ", "))
			evidence = []string{
				fmt.Sprintf("Producers: %s", strings.Join(names, ", ")),
				"Observed consumers: none",
			}
			conf = 0.86
		default:
			names := sortedServiceNames(f.consumers, serviceMap)
			for id := range f.consumers {
				nodeIDs = append(nodeIDs, id)
			}
			fact = fmt.Sprintf("%s %q in %s has %d consumer(s) (%s) and 0 observed producers.", capitalize(kindLabel), res.Name, cont.Name, cCount, strings.Join(names, ", "))
			evidence = []string{
				"Observed producers: none",
				fmt.Sprintf("Consumers: %s", strings.Join(names, ", ")),
			}
			conf = 0.84
		}

		sort.Strings(nodeIDs)
		out = append(out, HeuristicFinding{
			ID:              "finding:orphan_resource:" + resID,
			Kind:            HeuristicOrphanResource,
			Title:           fmt.Sprintf("Orphan %s: %s", capitalize(kindLabel), res.Name),
			Fact:            fact,
			Confidence:      conf,
			ConfidenceLevel: confidenceBucket(conf),
			Evidence:        evidence,
			NodeIDs:         nodeIDs,
			EdgeIDs:         f.edgeIDs,
		})
	}
	return out
}

const (
	maxCycleDFSVisits = 50_000
	maxCycleFindings  = 200
)

type cycleHop struct {
	to       string
	viaResID string
	edgeIDs  []string
	sources  []Source
}

func detectDistributedCycles(
	topo Topology,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
) []HeuristicFinding {
	// Build directed service-to-service adjacency list: direct edges + 2-hop resource bridges.
	adj := make(map[string][]cycleHop)

	// Direct service -> service edges.
	for _, e := range topo.Edges {
		_, fromSvc := serviceMap[e.From]
		_, toSvc := serviceMap[e.To]
		if !fromSvc || !toSvc || e.From == e.To {
			continue
		}
		if e.Direction == DirectionOut || e.Direction == DirectionBoth {
			adj[e.From] = append(adj[e.From], cycleHop{to: e.To, edgeIDs: []string{e.ID}, sources: []Source{e.Source}})
		}
		if e.Direction == DirectionIn || e.Direction == DirectionBoth {
			adj[e.To] = append(adj[e.To], cycleHop{to: e.From, edgeIDs: []string{e.ID}, sources: []Source{e.Source}})
		}
	}

	// Resource bridges: svcA writes/produces -> resource -> svcB reads/consumes.
	type resParticipant struct {
		svcID  string
		edgeID string
		source Source
	}
	writers := make(map[string][]resParticipant)
	readers := make(map[string][]resParticipant)

	for _, e := range topo.Edges {
		if _, isRes := resourceMap[e.To]; isRes {
			if _, isSvc := serviceMap[e.From]; isSvc {
				if e.Direction == DirectionOut || e.Direction == DirectionBoth {
					writers[e.To] = append(writers[e.To], resParticipant{e.From, e.ID, e.Source})
				}
				if e.Direction == DirectionIn || e.Direction == DirectionBoth {
					readers[e.To] = append(readers[e.To], resParticipant{e.From, e.ID, e.Source})
				}
			}
		}
		if _, isRes := resourceMap[e.From]; isRes {
			if _, isSvc := serviceMap[e.To]; isSvc {
				if e.Direction == DirectionOut || e.Direction == DirectionBoth {
					readers[e.From] = append(readers[e.From], resParticipant{e.To, e.ID, e.Source})
				}
				if e.Direction == DirectionIn || e.Direction == DirectionBoth {
					writers[e.From] = append(writers[e.From], resParticipant{e.To, e.ID, e.Source})
				}
			}
		}
	}

	for resID, wList := range writers {
		rList := readers[resID]
		for _, w := range wList {
			for _, r := range rList {
				if w.svcID == r.svcID {
					continue
				}
				adj[w.svcID] = append(adj[w.svcID], cycleHop{
					to:       r.svcID,
					viaResID: resID,
					edgeIDs:  []string{w.edgeID, r.edgeID},
					sources:  []Source{w.source, r.source},
				})
			}
		}
	}

	// Deterministic DFS for elementary cycles (capped at length 6, maxCycleDFSVisits, and maxCycleFindings).
	svcIDs := make([]string, 0, len(serviceMap))
	for id := range serviceMap {
		svcIDs = append(svcIDs, id)
	}
	sort.Strings(svcIDs)

	seenCycleKeys := make(map[string]bool)
	var out []HeuristicFinding
	visits := 0

	for _, start := range svcIDs {
		if visits >= maxCycleDFSVisits || len(out) >= maxCycleFindings {
			break
		}
		visited := map[string]bool{start: true}
		usedEdges := make(map[string]bool)
		var dfs func(curr string, path []string, hops []cycleHop)
		dfs = func(curr string, path []string, hops []cycleHop) {
			if len(path) > 6 || visits >= maxCycleDFSVisits || len(out) >= maxCycleFindings {
				return
			}
			for _, h := range adj[curr] {
				if visits >= maxCycleDFSVisits || len(out) >= maxCycleFindings {
					return
				}
				visits++
				// Prevent traversing the same underlying edge twice (e.g., bidirectional edge e1 -> e1).
				reusedEdge := false
				for _, eid := range h.edgeIDs {
					if usedEdges[eid] {
						reusedEdge = true
						break
					}
				}
				if reusedEdge {
					continue
				}
				if h.to == start && len(path) >= 2 {
					cycleNodes := append([]string{}, path...)
					cycleHops := append([]cycleHop{}, hops...)
					cycleHops = append(cycleHops, h)

					key := canonicalCycleKey(cycleNodes)
					if seenCycleKeys[key] {
						continue
					}
					seenCycleKeys[key] = true

					out = append(out, buildCycleFinding(key, cycleNodes, cycleHops, serviceMap, resourceMap))
					continue
				}
				if h.to < start || visited[h.to] {
					continue
				}
				visited[h.to] = true
				for _, eid := range h.edgeIDs {
					usedEdges[eid] = true
				}
				dfs(h.to, append(path, h.to), append(hops, h))
				for _, eid := range h.edgeIDs {
					delete(usedEdges, eid)
				}
				delete(visited, h.to)
			}
		}
		dfs(start, []string{start}, nil)
	}
	return out
}

func buildCycleFinding(
	key string,
	cycleNodes []string,
	hops []cycleHop,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
) HeuristicFinding {
	nodeSet := make(map[string]bool)
	edgeSet := make(map[string]bool)
	evidence := make([]string, 0, len(hops))
	chainParts := make([]string, 0, len(cycleNodes)+1)
	hasRuntime := false

	for i, svcID := range cycleNodes {
		nodeSet[svcID] = true
		h := hops[i]
		fromName := serviceMap[svcID].Name
		toName := serviceMap[h.to].Name
		chainParts = append(chainParts, fromName)

		if h.viaResID != "" {
			nodeSet[h.viaResID] = true
			resName := resourceMap[h.viaResID].Name
			evidence = append(evidence, fmt.Sprintf("%s -> %s -> %s", fromName, resName, toName))
		} else {
			evidence = append(evidence, fmt.Sprintf("%s -> %s (direct)", fromName, toName))
		}
		for _, eid := range h.edgeIDs {
			edgeSet[eid] = true
		}
		for _, src := range h.sources {
			if src == SourceOTLP || src == SourceScrape {
				hasRuntime = true
			}
		}
	}
	chainParts = append(chainParts, serviceMap[cycleNodes[0]].Name)

	nodeIDs := mapKeysSorted(nodeSet)
	edgeIDs := mapKeysSorted(edgeSet)

	conf := 0.75
	if hasRuntime {
		conf = 0.90
	}

	return HeuristicFinding{
		ID:              "finding:distributed_cycle:" + key,
		Kind:            HeuristicDistributedCycle,
		Title:           fmt.Sprintf("Distributed Cycle (%d services)", len(cycleNodes)),
		Fact:            fmt.Sprintf("Directed dependency cycle observed: %s.", strings.Join(chainParts, " → ")),
		Confidence:      conf,
		ConfidenceLevel: confidenceBucket(conf),
		Evidence:        evidence,
		NodeIDs:         nodeIDs,
		EdgeIDs:         edgeIDs,
	}
}

func isInfraContainerKind(kind ContainerKind) bool {
	switch kind {
	case ContainerPostgres, ContainerMySQL, ContainerMongoDB, ContainerRedis, ContainerKafka, ContainerRabbitMQ:
		return true
	default:
		return false
	}
}

func detectCrossServiceBlastRadius(
	topo Topology,
	serviceMap map[string]Service,
	resourceMap map[string]Resource,
	containerMap map[string]Container,
	containerByResource map[string]Container,
) []HeuristicFinding {
	// Map each resource and infra container -> connected services & edges.
	resServices := make(map[string]map[string]bool)
	resEdges := make(map[string][]string)
	contServices := make(map[string]map[string]bool)
	contEdges := make(map[string]map[string]bool)
	for _, e := range topo.Edges {
		if _, isRes := resourceMap[e.To]; isRes {
			if _, isSvc := serviceMap[e.From]; isSvc {
				if resServices[e.To] == nil {
					resServices[e.To] = make(map[string]bool)
				}
				resServices[e.To][e.From] = true
				resEdges[e.To] = append(resEdges[e.To], e.ID)
			}
		}
		if _, isRes := resourceMap[e.From]; isRes {
			if _, isSvc := serviceMap[e.To]; isSvc {
				if resServices[e.From] == nil {
					resServices[e.From] = make(map[string]bool)
				}
				resServices[e.From][e.To] = true
				resEdges[e.From] = append(resEdges[e.From], e.ID)
			}
		}

		if cont, isCont := containerMap[e.To]; isCont && isInfraContainerKind(cont.Kind) {
			if _, isSvc := serviceMap[e.From]; isSvc {
				if contServices[e.To] == nil {
					contServices[e.To] = make(map[string]bool)
					contEdges[e.To] = make(map[string]bool)
				}
				contServices[e.To][e.From] = true
				contEdges[e.To][e.ID] = true
			}
		} else if cont, isCont := containerMap[e.From]; isCont && isInfraContainerKind(cont.Kind) {
			if _, isSvc := serviceMap[e.To]; isSvc {
				if contServices[e.From] == nil {
					contServices[e.From] = make(map[string]bool)
					contEdges[e.From] = make(map[string]bool)
				}
				contServices[e.From][e.To] = true
				contEdges[e.From][e.ID] = true
			}
		}
	}

	var out []HeuristicFinding

	// Report resources shared across 3+ services as high cross-service blast radius,
	// or 2+ services when total services >= 2 and resource is a broker/cache/table.
	for resID, svcs := range resServices {
		if len(svcs) < 2 {
			continue
		}
		res := resourceMap[resID]
		cont := containerByResource[resID]
		names := sortedServiceNames(svcs, serviceMap)
		nodeIDs := []string{resID}
		for id := range svcs {
			nodeIDs = append(nodeIDs, id)
		}
		sort.Strings(nodeIDs)

		conf := 0.85
		if len(svcs) >= 3 {
			conf = 0.94
		}

		out = append(out, HeuristicFinding{
			ID:              "finding:high_blast_radius:" + resID,
			Kind:            HeuristicHighBlastRadius,
			Title:           fmt.Sprintf("Cross-Service Blast Radius: %s", res.Name),
			Fact:            fmt.Sprintf("Changes to %s %q (%s) directly affect %d services: %s.", res.Kind, res.Name, cont.Name, len(names), strings.Join(names, ", ")),
			Confidence:      conf,
			ConfidenceLevel: confidenceBucket(conf),
			Evidence: []string{
				fmt.Sprintf("Affected services (%d): %s", len(names), strings.Join(names, ", ")),
				fmt.Sprintf("Container: %s (%s)", cont.Name, cont.Kind),
			},
			NodeIDs: nodeIDs,
			EdgeIDs: resEdges[resID],
		})
	}

	contIDs := make([]string, 0, len(contServices))
	for contID := range contServices {
		contIDs = append(contIDs, contID)
	}
	sort.Strings(contIDs)

	for _, contID := range contIDs {
		svcs := contServices[contID]
		if len(svcs) < 2 {
			continue
		}
		cont := containerMap[contID]
		names := sortedServiceNames(svcs, serviceMap)
		nodeIDs := []string{contID}
		for id := range svcs {
			nodeIDs = append(nodeIDs, id)
		}
		sort.Strings(nodeIDs)

		conf := 0.78
		if len(svcs) >= 3 {
			conf = 0.90
		}

		out = append(out, HeuristicFinding{
			ID:              "finding:high_blast_radius:" + contID,
			Kind:            HeuristicHighBlastRadius,
			Title:           fmt.Sprintf("Shared Infrastructure: %s", cont.Name),
			Fact:            fmt.Sprintf("%d services (%s) connect directly to shared %s container %q.", len(names), strings.Join(names, ", "), cont.Kind, cont.Name),
			Confidence:      conf,
			ConfidenceLevel: confidenceBucket(conf),
			Evidence: []string{
				fmt.Sprintf("Connected services (%d): %s", len(names), strings.Join(names, ", ")),
				fmt.Sprintf("Container: %s (%s)", cont.Name, cont.Kind),
			},
			NodeIDs: nodeIDs,
			EdgeIDs: mapKeysSorted(contEdges[contID]),
		})
	}
	return out
}

func canonicalCycleKey(nodes []string) string {
	if len(nodes) == 0 {
		return ""
	}
	minIdx := 0
	for i := 1; i < len(nodes); i++ {
		if nodes[i] < nodes[minIdx] {
			minIdx = i
		}
	}
	rotated := make([]string, 0, len(nodes))
	rotated = append(rotated, nodes[minIdx:]...)
	rotated = append(rotated, nodes[:minIdx]...)
	return strings.Join(rotated, "|")
}

func sortedServiceNames(ids map[string]bool, serviceMap map[string]Service) []string {
	names := make([]string, 0, len(ids))
	for id := range ids {
		if s, ok := serviceMap[id]; ok {
			names = append(names, s.Name)
		} else {
			names = append(names, id)
		}
	}
	sort.Strings(names)
	return names
}

func mapKeysSorted(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
