package domain

import "testing"

func TestAnalyzeHeuristics_SharedDBTable(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
			{ID: "svc:b", Name: "Service B", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID:   "container:pg",
				Name: "PostgreSQL",
				Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:pg:orders", ContainerID: "container:pg", Name: "orders", Kind: ResourceTable},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:pg:orders", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"INSERT"}, Count: 10, Source: SourceOTLP},
			{ID: "e2", From: "svc:b", To: "res:pg:orders", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"UPDATE"}, Count: 5, Source: SourceOTLP},
		},
	}

	findings := AnalyzeHeuristics(topo)
	var shared *HeuristicFinding
	for i := range findings {
		if findings[i].Kind == HeuristicSharedDBTable {
			shared = &findings[i]
			break
		}
	}
	if shared == nil {
		t.Fatalf("expected shared_db_table finding, got %+v", findings)
	}
	if shared.ConfidenceLevel != ConfidenceHigh {
		t.Fatalf("expected high confidence for explicit write ops, got %s (%.2f)", shared.ConfidenceLevel, shared.Confidence)
	}
	if len(shared.NodeIDs) != 3 {
		t.Fatalf("expected 3 nodes (table + 2 services), got %v", shared.NodeIDs)
	}
}

func TestAnalyzeHeuristics_OrphanTopic(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID:   "container:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:dead", ContainerID: "container:kafka", Name: "dead-events", Kind: ResourceTopic},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:dead", Kind: EdgeQueue, Direction: DirectionOut, Operations: []string{"PRODUCE"}, Count: 3, Source: SourceOTLP},
		},
	}

	findings := AnalyzeHeuristics(topo)
	found := false
	for _, f := range findings {
		if f.Kind == HeuristicOrphanResource {
			found = true
			if f.Confidence < 0.8 {
				t.Fatalf("expected confidence >= 0.8 for producer-only topic, got %.2f", f.Confidence)
			}
		}
	}
	if !found {
		t.Fatalf("expected orphan_resource finding, got %+v", findings)
	}
}

func TestAnalyzeHeuristics_DistributedCycle(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
			{ID: "svc:b", Name: "Service B", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID:   "container:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:t1", ContainerID: "container:kafka", Name: "topic-1", Kind: ResourceTopic},
					{ID: "res:kafka:t2", ContainerID: "container:kafka", Name: "topic-2", Kind: ResourceTopic},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:t1", Kind: EdgeQueue, Direction: DirectionOut, Source: SourceOTLP},
			{ID: "e2", From: "res:kafka:t1", To: "svc:b", Kind: EdgeQueue, Direction: DirectionOut, Source: SourceOTLP},
			{ID: "e3", From: "svc:b", To: "res:kafka:t2", Kind: EdgeQueue, Direction: DirectionOut, Source: SourceOTLP},
			{ID: "e4", From: "res:kafka:t2", To: "svc:a", Kind: EdgeQueue, Direction: DirectionOut, Source: SourceOTLP},
		},
	}

	findings := AnalyzeHeuristics(topo)
	cycleCount := 0
	for _, f := range findings {
		if f.Kind == HeuristicDistributedCycle {
			cycleCount++
		}
	}
	if cycleCount != 1 {
		t.Fatalf("expected exactly 1 canonical distributed_cycle finding, got %d (%+v)", cycleCount, findings)
	}
}

func TestAnalyzeHeuristics_StaticSharedInfrastructure(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceCompose},
			{ID: "svc:b", Name: "Service B", Source: SourceCompose},
		},
		Containers: []Container{
			{
				ID:   "container:postgres",
				Name: "PostgreSQL",
				Kind: ContainerPostgres,
			},
		},
		Edges: []Edge{
			{ID: "edge:a:pg", From: "svc:a", To: "container:postgres", Kind: EdgeDB, Direction: DirectionOut, Source: SourceCompose},
			{ID: "edge:b:pg", From: "svc:b", To: "container:postgres", Kind: EdgeDB, Direction: DirectionOut, Source: SourceCompose},
		},
	}

	findings := AnalyzeHeuristics(topo)
	var shared *HeuristicFinding
	for i := range findings {
		if findings[i].ID == "finding:high_blast_radius:container:postgres" {
			shared = &findings[i]
			break
		}
	}
	if shared == nil {
		t.Fatalf("expected high_blast_radius finding for container:postgres, got %+v", findings)
	}
	if shared.Kind != HeuristicHighBlastRadius {
		t.Fatalf("unexpected kind: %s", shared.Kind)
	}
	if shared.Title != "Shared Infrastructure: PostgreSQL" {
		t.Fatalf("unexpected title: %q", shared.Title)
	}
	if shared.Confidence != 0.78 || shared.ConfidenceLevel != ConfidenceMedium {
		t.Fatalf("expected confidence 0.78 (medium), got %.2f (%s)", shared.Confidence, shared.ConfidenceLevel)
	}
	if len(shared.NodeIDs) != 3 || len(shared.EdgeIDs) != 2 {
		t.Fatalf("unexpected nodes/edges: nodes=%v edges=%v", shared.NodeIDs, shared.EdgeIDs)
	}
}
