package domain

import (
	"encoding/json"
	"sort"
	"strings"
)

// ResourceBinding links an infrastructure resource (topic, queue, table, cache prefix)
// to a specific module/file/symbol inside a service's Iris facts.json snapshot.
type ResourceBinding struct {
	ResourceID   string  `json:"resourceId"`
	ResourceName string  `json:"resourceName"`
	ServiceID    string  `json:"serviceId"`
	ServiceName  string  `json:"serviceName"`
	ModuleID     string  `json:"moduleId"`
	FilePath     string  `json:"filePath,omitempty"`
	Symbol       string  `json:"symbol,omitempty"`
	Operation    string  `json:"operation,omitempty"` // produce | consume | read | write
	Source       string  `json:"source"`              // explicit | inferred
	Confidence   float64 `json:"confidence"`
}

type factsPayload struct {
	Modules          []factsModule          `json:"modules"`
	Types            []factsType            `json:"types"`
	ResourceBindings []factsResourceBinding `json:"resourceBindings"`
}

type factsModule struct {
	ID    string `json:"id"`
	Layer string `json:"layer"`
}

type factsType struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ModuleID string `json:"moduleId"`
	FilePath string `json:"filePath,omitempty"`
}

type factsResourceBinding struct {
	ResourceName string `json:"resourceName,omitempty"`
	Resource     string `json:"resource,omitempty"`
	ResourceID   string `json:"resourceId,omitempty"`
	ResourceKind string `json:"resourceKind,omitempty"`
	ModuleID     string `json:"moduleId"`
	FilePath     string `json:"filePath,omitempty"`
	Symbol       string `json:"symbol,omitempty"`
	Operation    string `json:"operation,omitempty"`
}

// ExtractResourceBindings resolves explicit iris-ci resourceBindings from snapshots
// and falls back to token-based module/type inference for connected resources.
func ExtractResourceBindings(topo Topology, snapshots []ServiceSnapshot) []ResourceBinding {
	serviceByID := make(map[string]Service, len(topo.Services))
	for _, s := range topo.Services {
		serviceByID[s.ID] = s
	}

	resourceByID := make(map[string]Resource)
	resourceByNormName := make(map[string]Resource)
	for _, c := range topo.Containers {
		for _, r := range c.Resources {
			resourceByID[r.ID] = r
			resourceByNormName[normalizeMatchKey(r.Name)] = r
		}
	}

	// Build service -> connected resources map from topology edges.
	svcResources := make(map[string]map[string]bool)
	for _, e := range topo.Edges {
		if _, isSvc := serviceByID[e.From]; isSvc {
			if _, isRes := resourceByID[e.To]; isRes {
				if svcResources[e.From] == nil {
					svcResources[e.From] = make(map[string]bool)
				}
				svcResources[e.From][e.To] = true
			}
		}
		if _, isSvc := serviceByID[e.To]; isSvc {
			if _, isRes := resourceByID[e.From]; isRes {
				if svcResources[e.To] == nil {
					svcResources[e.To] = make(map[string]bool)
				}
				svcResources[e.To][e.From] = true
			}
		}
	}

	var out []ResourceBinding
	seenKey := make(map[string]bool)

	for _, snap := range snapshots {
		svc, ok := serviceByID[snap.ServiceID]
		if !ok {
			svc = Service{ID: snap.ServiceID, Name: snap.ServiceID}
		}

		var payload factsPayload
		if err := json.Unmarshal(snap.FactsJSON, &payload); err != nil {
			continue
		}

		explicitResForSvc := make(map[string]bool)

		// 1. Explicit bindings produced by iris-ci.
		for _, rb := range payload.ResourceBindings {
			var res Resource
			var matched bool
			if rb.ResourceID != "" {
				res, matched = resourceByID[rb.ResourceID]
			}
			resName := rb.ResourceName
			if resName == "" {
				resName = rb.Resource
			}
			if !matched && resName != "" {
				res, matched = resourceByNormName[normalizeMatchKey(resName)]
			}
			if !matched {
				continue
			}

			dedup := res.ID + "|" + svc.ID + "|" + rb.ModuleID + "|" + rb.FilePath + "|" + rb.Symbol
			if seenKey[dedup] {
				continue
			}
			seenKey[dedup] = true
			explicitResForSvc[res.ID] = true

			out = append(out, ResourceBinding{
				ResourceID:   res.ID,
				ResourceName: res.Name,
				ServiceID:    svc.ID,
				ServiceName:  svc.Name,
				ModuleID:     rb.ModuleID,
				FilePath:     rb.FilePath,
				Symbol:       rb.Symbol,
				Operation:    rb.Operation,
				Source:       "explicit",
				Confidence:   1.0,
			})
		}

		// 2. Fallback heuristic inference for connected resources without explicit bindings.
		for resID := range svcResources[svc.ID] {
			if explicitResForSvc[resID] {
				continue
			}
			res := resourceByID[resID]
			tokens := extractSignificantTokens(res.Name, string(res.Kind))
			if len(tokens) == 0 {
				continue
			}

			// Prefer matching a concrete type first, then a module.
			matchedType := false
			for _, t := range payload.Types {
				haystack := strings.ToLower(t.Name + " " + t.ModuleID + " " + t.FilePath)
				if matchesAnyToken(haystack, tokens) {
					dedup := res.ID + "|" + svc.ID + "|" + t.ModuleID + "|" + t.FilePath + "|" + t.Name
					if seenKey[dedup] {
						continue
					}
					seenKey[dedup] = true
					matchedType = true
					out = append(out, ResourceBinding{
						ResourceID:   res.ID,
						ResourceName: res.Name,
						ServiceID:    svc.ID,
						ServiceName:  svc.Name,
						ModuleID:     t.ModuleID,
						FilePath:     t.FilePath,
						Symbol:       t.Name,
						Source:       "inferred",
						Confidence:   0.72,
					})
				}
			}

			if matchedType {
				continue
			}

			for _, m := range payload.Modules {
				haystack := strings.ToLower(m.ID)
				if matchesAnyToken(haystack, tokens) {
					dedup := res.ID + "|" + svc.ID + "|" + m.ID + "||"
					if seenKey[dedup] {
						continue
					}
					seenKey[dedup] = true
					out = append(out, ResourceBinding{
						ResourceID:   res.ID,
						ResourceName: res.Name,
						ServiceID:    svc.ID,
						ServiceName:  svc.Name,
						ModuleID:     m.ID,
						Source:       "inferred",
						Confidence:   0.64,
					})
				}
			}
		}
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].ResourceID != out[j].ResourceID {
			return out[i].ResourceID < out[j].ResourceID
		}
		if out[i].ServiceID != out[j].ServiceID {
			return out[i].ServiceID < out[j].ServiceID
		}
		if out[i].Confidence != out[j].Confidence {
			return out[i].Confidence > out[j].Confidence
		}
		return out[i].ModuleID < out[j].ModuleID
	})
	return out
}

func normalizeMatchKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	replacer := strings.NewReplacer("-", "", "_", "", " ", "", ":", "", "*", "")
	return replacer.Replace(s)
}

func extractSignificantTokens(name, kind string) []string {
	stop := map[string]bool{
		"service": true, "svc": true, "a": true, "b": true, "1": true, "2": true,
		"the": true, "and": true, "for": true, "with": true, "transaction": true,
	}
	raw := strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9')
	})
	var tokens []string
	seen := make(map[string]bool)
	for _, tok := range raw {
		if len(tok) < 3 || stop[tok] || seen[tok] {
			continue
		}
		seen[tok] = true
		tokens = append(tokens, tok)
	}
	if len(tokens) == 0 && kind != "" {
		tokens = append(tokens, strings.ToLower(kind))
	}
	return tokens
}

func matchesAnyToken(haystack string, tokens []string) bool {
	for _, tok := range tokens {
		if strings.Contains(haystack, tok) {
			return true
		}
	}
	return false
}
