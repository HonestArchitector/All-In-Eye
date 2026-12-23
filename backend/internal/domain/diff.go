package domain

import (
	"sort"
	"strings"
	"time"
)

// TopologySnapshotMeta holds lightweight metadata for a saved release topology snapshot.
type TopologySnapshotMeta struct {
	ID              string    `json:"id"`
	Label           string    `json:"label"`
	CreatedAt       time.Time `json:"createdAt"`
	ServicesCount   int       `json:"servicesCount"`
	ContainersCount int       `json:"containersCount"`
	ResourcesCount  int       `json:"resourcesCount"`
	EdgesCount      int       `json:"edgesCount"`
}

// TopologySnapshot persists a full Topology at a point in time (e.g. a release tag).
type TopologySnapshot struct {
	TopologySnapshotMeta
	Topology Topology `json:"topology"`
}

// TopologyDiffRef identifies one side of a topology comparison.
type TopologyDiffRef struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// TopologyDiffSummary summarizes counts of structural additions and removals.
type TopologyDiffSummary struct {
	AddedServices     int `json:"addedServices"`
	RemovedServices   int `json:"removedServices"`
	AddedContainers   int `json:"addedContainers"`
	RemovedContainers int `json:"removedContainers"`
	AddedResources    int `json:"addedResources"`
	RemovedResources  int `json:"removedResources"`
	AddedEdges        int `json:"addedEdges"`
	RemovedEdges      int `json:"removedEdges"`
}

// TopologyDiff describes factual structural differences between two Topology snapshots.
type TopologyDiff struct {
	From              TopologyDiffRef     `json:"from"`
	To                TopologyDiffRef     `json:"to"`
	Summary           TopologyDiffSummary `json:"summary"`
	AddedServices     []Service           `json:"addedServices"`
	RemovedServices   []Service           `json:"removedServices"`
	AddedContainers   []Container         `json:"addedContainers"`
	RemovedContainers []Container         `json:"removedContainers"`
	AddedResources    []Resource          `json:"addedResources"`
	RemovedResources  []Resource          `json:"removedResources"`
	AddedEdges        []Edge              `json:"addedEdges"`
	RemovedEdges      []Edge              `json:"removedEdges"`
	Base              Topology            `json:"base"`
	Target            Topology            `json:"target"`
}

// BuildSnapshotMeta computes summary counters for a TopologySnapshot.
func BuildSnapshotMeta(id, label string, createdAt time.Time, topo Topology) TopologySnapshotMeta {
	resCount := 0
	for _, c := range topo.Containers {
		resCount += len(c.Resources)
	}
	return TopologySnapshotMeta{
		ID:              id,
		Label:           label,
		CreatedAt:       createdAt,
		ServicesCount:   len(topo.Services),
		ContainersCount: len(topo.Containers),
		ResourcesCount:  resCount,
		EdgesCount:      len(topo.Edges),
	}
}

// DiffTopologies computes deterministic structural additions and removals from base to target.
func DiffTopologies(fromRef, toRef TopologyDiffRef, base, target Topology) TopologyDiff {
	diff := TopologyDiff{
		From:              fromRef,
		To:                toRef,
		AddedServices:     []Service{},
		RemovedServices:   []Service{},
		AddedContainers:   []Container{},
		RemovedContainers: []Container{},
		AddedResources:    []Resource{},
		RemovedResources:  []Resource{},
		AddedEdges:        []Edge{},
		RemovedEdges:      []Edge{},
		Base:              base,
		Target:            target,
	}

	baseSvc := make(map[string]Service, len(base.Services))
	for _, s := range base.Services {
		baseSvc[s.ID] = s
	}
	targetSvc := make(map[string]Service, len(target.Services))
	for _, s := range target.Services {
		targetSvc[s.ID] = s
		if _, ok := baseSvc[s.ID]; !ok {
			diff.AddedServices = append(diff.AddedServices, s)
		}
	}
	for _, s := range base.Services {
		if _, ok := targetSvc[s.ID]; !ok {
			diff.RemovedServices = append(diff.RemovedServices, s)
		}
	}

	baseCont := make(map[string]Container, len(base.Containers))
	baseRes := make(map[string]Resource)
	for _, c := range base.Containers {
		baseCont[c.ID] = c
		for _, r := range c.Resources {
			baseRes[r.ID] = r
		}
	}
	targetCont := make(map[string]Container, len(target.Containers))
	targetRes := make(map[string]Resource)
	for _, c := range target.Containers {
		targetCont[c.ID] = c
		if _, ok := baseCont[c.ID]; !ok {
			diff.AddedContainers = append(diff.AddedContainers, c)
		}
		for _, r := range c.Resources {
			targetRes[r.ID] = r
			if _, ok := baseRes[r.ID]; !ok {
				diff.AddedResources = append(diff.AddedResources, r)
			}
		}
	}
	for _, c := range base.Containers {
		if _, ok := targetCont[c.ID]; !ok {
			diff.RemovedContainers = append(diff.RemovedContainers, c)
		}
		for _, r := range c.Resources {
			if _, ok := targetRes[r.ID]; !ok {
				diff.RemovedResources = append(diff.RemovedResources, r)
			}
		}
	}

	baseEdges := make(map[string]Edge, len(base.Edges))
	for _, e := range base.Edges {
		baseEdges[edgeDiffKey(e)] = e
	}
	targetEdges := make(map[string]Edge, len(target.Edges))
	for _, e := range target.Edges {
		k := edgeDiffKey(e)
		targetEdges[k] = e
		if _, ok := baseEdges[k]; !ok {
			diff.AddedEdges = append(diff.AddedEdges, e)
		}
	}
	for _, e := range base.Edges {
		if _, ok := targetEdges[edgeDiffKey(e)]; !ok {
			diff.RemovedEdges = append(diff.RemovedEdges, e)
		}
	}

	sort.Slice(diff.AddedServices, func(i, j int) bool { return diff.AddedServices[i].ID < diff.AddedServices[j].ID })
	sort.Slice(diff.RemovedServices, func(i, j int) bool { return diff.RemovedServices[i].ID < diff.RemovedServices[j].ID })
	sort.Slice(diff.AddedContainers, func(i, j int) bool { return diff.AddedContainers[i].ID < diff.AddedContainers[j].ID })
	sort.Slice(diff.RemovedContainers, func(i, j int) bool { return diff.RemovedContainers[i].ID < diff.RemovedContainers[j].ID })
	sort.Slice(diff.AddedResources, func(i, j int) bool { return diff.AddedResources[i].ID < diff.AddedResources[j].ID })
	sort.Slice(diff.RemovedResources, func(i, j int) bool { return diff.RemovedResources[i].ID < diff.RemovedResources[j].ID })
	sort.Slice(diff.AddedEdges, func(i, j int) bool { return edgeDiffKey(diff.AddedEdges[i]) < edgeDiffKey(diff.AddedEdges[j]) })
	sort.Slice(diff.RemovedEdges, func(i, j int) bool { return edgeDiffKey(diff.RemovedEdges[i]) < edgeDiffKey(diff.RemovedEdges[j]) })

	diff.Summary = TopologyDiffSummary{
		AddedServices:     len(diff.AddedServices),
		RemovedServices:   len(diff.RemovedServices),
		AddedContainers:   len(diff.AddedContainers),
		RemovedContainers: len(diff.RemovedContainers),
		AddedResources:    len(diff.AddedResources),
		RemovedResources:  len(diff.RemovedResources),
		AddedEdges:        len(diff.AddedEdges),
		RemovedEdges:      len(diff.RemovedEdges),
	}
	return diff
}

func edgeDiffKey(e Edge) string {
	return strings.Join([]string{e.From, e.To, string(e.Kind), string(e.Direction)}, "|")
}
