package domain

import (
	"testing"
	"time"
)

func TestDiffTopologies(t *testing.T) {
	base := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A"},
			{ID: "svc:legacy", Name: "Legacy Worker"},
		},
		Containers: []Container{
			{
				ID:   "cnt:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:orders", ContainerID: "cnt:kafka", Name: "orders", Kind: ResourceTopic},
					{ID: "res:kafka:legacy", ContainerID: "cnt:kafka", Name: "legacy-events", Kind: ResourceTopic},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:orders", Kind: EdgeQueue, Direction: DirectionOut},
			{ID: "e2", From: "res:kafka:legacy", To: "svc:legacy", Kind: EdgeQueue, Direction: DirectionIn},
		},
	}

	target := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A"},
			{ID: "svc:b", Name: "Service B"},
		},
		Containers: []Container{
			{
				ID:   "cnt:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:orders", ContainerID: "cnt:kafka", Name: "orders", Kind: ResourceTopic},
					{ID: "res:kafka:payments", ContainerID: "cnt:kafka", Name: "payments", Kind: ResourceTopic},
				},
			},
			{
				ID:   "cnt:redis",
				Name: "Redis",
				Kind: ContainerRedis,
				Resources: []Resource{
					{ID: "res:redis:sessions", ContainerID: "cnt:redis", Name: "sessions:*", Kind: ResourceCache},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:orders", Kind: EdgeQueue, Direction: DirectionOut},
			{ID: "e3", From: "res:kafka:orders", To: "svc:b", Kind: EdgeQueue, Direction: DirectionIn},
			{ID: "e4", From: "svc:b", To: "res:redis:sessions", Kind: EdgeCache, Direction: DirectionBoth},
		},
	}

	diff := DiffTopologies(
		TopologyDiffRef{ID: "snap-1", Label: "v1.0.0"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		base,
		target,
	)

	if diff.Summary.AddedServices != 1 || diff.AddedServices[0].ID != "svc:b" {
		t.Fatalf("expected 1 added service svc:b, got %+v", diff.AddedServices)
	}
	if diff.Summary.RemovedServices != 1 || diff.RemovedServices[0].ID != "svc:legacy" {
		t.Fatalf("expected 1 removed service svc:legacy, got %+v", diff.RemovedServices)
	}
	if diff.Summary.AddedContainers != 1 || diff.AddedContainers[0].ID != "cnt:redis" {
		t.Fatalf("expected 1 added container cnt:redis, got %+v", diff.AddedContainers)
	}
	if diff.Summary.RemovedContainers != 0 {
		t.Fatalf("expected 0 removed containers, got %d", diff.Summary.RemovedContainers)
	}
	if diff.Summary.AddedResources != 2 {
		t.Fatalf("expected 2 added resources, got %+v", diff.AddedResources)
	}
	if diff.Summary.RemovedResources != 1 || diff.RemovedResources[0].ID != "res:kafka:legacy" {
		t.Fatalf("expected 1 removed resource res:kafka:legacy, got %+v", diff.RemovedResources)
	}
	if diff.Summary.AddedEdges != 2 {
		t.Fatalf("expected 2 added edges, got %+v", diff.AddedEdges)
	}
	if diff.Summary.RemovedEdges != 1 || diff.RemovedEdges[0].ID != "e2" {
		t.Fatalf("expected 1 removed edge e2, got %+v", diff.RemovedEdges)
	}

	meta := BuildSnapshotMeta("snap-1", "v1.0.0", time.Now(), target)
	if meta.ServicesCount != 2 || meta.ContainersCount != 2 || meta.ResourcesCount != 3 || meta.EdgesCount != 3 {
		t.Fatalf("unexpected snapshot meta: %+v", meta)
	}
}
