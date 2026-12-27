package domain

import (
	"math"
	"sort"
	"strings"
)

func stripSvcPrefix(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimPrefix(s, "svc:")
	return strings.TrimSpace(s)
}

func slugifyAlias(name string) string {
	s := strings.ToLower(strings.TrimSpace(name))
	return strings.ReplaceAll(s, " ", "-")
}

// ApplyServiceAliases collapses duplicate service identities (e.g. OTel service.name vs K8s Deployment
// vs CODEOWNERS/Backstage name) inside an IngestBatch according to configured alias mappings.
// Keys and values may optionally include the "svc:" prefix.
func ApplyServiceAliases(batch IngestBatch, aliases map[string]string) IngestBatch {
	if len(aliases) == 0 {
		return batch
	}
	normAliases := make(map[string]string, len(aliases))
	for k, v := range aliases {
		key := slugifyAlias(stripSvcPrefix(k))
		val := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(v), "svc:"))
		if key == "" || val == "" {
			continue
		}
		if key == slugifyAlias(val) {
			continue
		}
		normAliases[key] = val
	}
	if len(normAliases) == 0 {
		return batch
	}

	resolveService := func(id, name string) (newID, newName string, changed bool) {
		slug := slugifyAlias(stripSvcPrefix(id))
		canonical, ok := normAliases[slug]
		if !ok && name != "" {
			canonical, ok = normAliases[slugifyAlias(strings.TrimSpace(name))]
		}
		if !ok {
			return id, name, false
		}
		return "svc:" + slugifyAlias(canonical), canonical, true
	}

	// Track ID remapping for edges and resource ownerServices.
	idRemap := make(map[string]string)

	// 1. Rewrite & merge Services.
	mergedServices := make(map[string]Service, len(batch.Services))
	serviceOrder := make([]string, 0, len(batch.Services))
	for _, svc := range batch.Services {
		newID, newName, changed := resolveService(svc.ID, svc.Name)
		if changed {
			idRemap[svc.ID] = newID
			svc.ID = newID
			svc.Name = newName
		}
		if existing, exists := mergedServices[svc.ID]; exists {
			mergedServices[svc.ID] = mergeAliasedService(existing, svc)
			continue
		}
		mergedServices[svc.ID] = svc
		serviceOrder = append(serviceOrder, svc.ID)
	}
	outServices := make([]Service, 0, len(serviceOrder))
	for _, id := range serviceOrder {
		outServices = append(outServices, mergedServices[id])
	}

	resolveEdgeEndpoint := func(ep string) string {
		if !strings.HasPrefix(ep, "svc:") {
			return ep
		}
		if mapped, ok := idRemap[ep]; ok {
			return mapped
		}
		newID, _, _ := resolveService(ep, "")
		return newID
	}

	// 2. Rewrite & deduplicate Edges.
	mergedEdges := make(map[string]Edge, len(batch.Edges))
	edgeOrder := make([]string, 0, len(batch.Edges))
	for _, e := range batch.Edges {
		origSelf := e.From == e.To
		from := resolveEdgeEndpoint(e.From)
		to := resolveEdgeEndpoint(e.To)
		if from == to && !origSelf {
			continue
		}
		e.From = from
		e.To = to
		e.ID = "edge:" + from + ":" + to
		if existing, exists := mergedEdges[e.ID]; exists {
			mergedEdges[e.ID] = mergeAliasedEdge(existing, e)
			continue
		}
		mergedEdges[e.ID] = e
		edgeOrder = append(edgeOrder, e.ID)
	}
	outEdges := make([]Edge, 0, len(edgeOrder))
	for _, id := range edgeOrder {
		outEdges = append(outEdges, mergedEdges[id])
	}

	// 3. Rewrite Resources[].OwnerServices.
	outResources := make([]Resource, len(batch.Resources))
	for i, r := range batch.Resources {
		if len(r.OwnerServices) > 0 {
			seen := make(map[string]bool, len(r.OwnerServices))
			owners := make([]string, 0, len(r.OwnerServices))
			for _, o := range r.OwnerServices {
				mapped := resolveEdgeEndpoint(o)
				if mapped == "" || seen[mapped] {
					continue
				}
				seen[mapped] = true
				owners = append(owners, mapped)
			}
			sort.Strings(owners)
			r.OwnerServices = owners
		}
		outResources[i] = r
	}

	batch.Services = outServices
	batch.Edges = outEdges
	batch.Resources = outResources
	return batch
}

func mergeAliasedService(dst, src Service) Service {
	if dst.Language == "" && src.Language != "" {
		dst.Language = src.Language
	}
	if src.OwnerLocked && !dst.OwnerLocked {
		dst.Owner = src.Owner
		dst.OwnerLocked = true
	} else if !dst.OwnerLocked && dst.Owner == "" && src.Owner != "" {
		dst.Owner = src.Owner
	}
	if dst.Domain == "" && src.Domain != "" {
		dst.Domain = src.Domain
	}
	if dst.Health == "" && src.Health != "" {
		dst.Health = src.Health
	}
	if src.HasSnapshot && !dst.HasSnapshot {
		dst.HasSnapshot = true
		dst.SnapshotVersion = src.SnapshotVersion
	}
	if src.Catalog != nil {
		if dst.Catalog == nil {
			cat := *src.Catalog
			dst.Catalog = &cat
		} else {
			cat := *dst.Catalog
			if cat.Description == "" {
				cat.Description = src.Catalog.Description
			}
			if cat.Tier == "" {
				cat.Tier = src.Catalog.Tier
			}
			if cat.RepoURL == "" {
				cat.RepoURL = src.Catalog.RepoURL
			}
			if cat.RunbookURL == "" {
				cat.RunbookURL = src.Catalog.RunbookURL
			}
			if cat.DashboardURL == "" {
				cat.DashboardURL = src.Catalog.DashboardURL
			}
			if cat.OnCall == "" {
				cat.OnCall = src.Catalog.OnCall
			}
			dst.Catalog = &cat
		}
	}
	if src.Source == SourceOTLP || src.Source == SourceBeyla {
		dst.Source = src.Source
	}
	if src.LastSeen.After(dst.LastSeen) {
		dst.LastSeen = src.LastSeen
	}
	return dst
}

func mergeAliasedEdge(dst, src Edge) Edge {
	totalCount := dst.Count + src.Count
	if totalCount > 0 {
		dst.AvgLatencyMs = math.Round(((dst.AvgLatencyMs*float64(dst.Count)+src.AvgLatencyMs*float64(src.Count))/float64(totalCount))*100) / 100
	}
	if src.P95LatencyMs > dst.P95LatencyMs {
		dst.P95LatencyMs = src.P95LatencyMs
	}
	dst.Count = totalCount
	dst.ErrorCount += src.ErrorCount
	if dst.Count > 0 && dst.ErrorCount > 0 {
		dst.ErrorRate = math.Round((float64(dst.ErrorCount)/float64(dst.Count))*10000) / 100
	}
	if dst.Direction != src.Direction {
		dst.Direction = DirectionBoth
	}
	if dst.Protocol == "" && src.Protocol != "" {
		dst.Protocol = src.Protocol
	}
	for _, op := range src.Operations {
		if op == "" {
			continue
		}
		dup := false
		for _, cur := range dst.Operations {
			if cur == op {
				dup = true
				break
			}
		}
		if !dup {
			dst.Operations = append(dst.Operations, op)
		}
	}
	if src.Source == SourceOTLP || src.Source == SourceBeyla {
		dst.Source = src.Source
	}
	return dst
}
