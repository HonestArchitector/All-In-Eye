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

func TestAnalyzeHeuristics_BidirectionalEdgeNotCycle(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
			{ID: "svc:b", Name: "Service B", Source: SourceOTLP},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "svc:b", Kind: EdgeHTTP, Direction: DirectionBoth, Source: SourceOTLP},
		},
	}

	findings := AnalyzeHeuristics(topo)
	for _, f := range findings {
		if f.Kind == HeuristicDistributedCycle {
			t.Fatalf("single bidirectional edge must not trigger distributed_cycle, got %+v", f)
		}
	}
}

func TestAnalyzeHeuristics_DenseGraphCycleCaps(t *testing.T) {
	const n = 12
	svcs := make([]Service, n)
	for i := 0; i < n; i++ {
		id := "svc:s-" + string(rune('a'+i))
		svcs[i] = Service{ID: id, Name: id, Source: SourceOTLP}
	}
	var edges []Edge
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			edges = append(edges, Edge{
				ID:        "e:" + svcs[i].ID + ":" + svcs[j].ID,
				From:      svcs[i].ID,
				To:        svcs[j].ID,
				Kind:      EdgeHTTP,
				Direction: DirectionBoth,
				Source:    SourceOTLP,
			})
		}
	}

	findings := AnalyzeHeuristics(Topology{
		SchemaVersion: SchemaVersion,
		Services:      svcs,
		Edges:         edges,
	})
	cycleCount := 0
	for _, f := range findings {
		if f.Kind == HeuristicDistributedCycle {
			cycleCount++
		}
	}
	if cycleCount == 0 {
		t.Fatalf("expected dense graph to report cycles up to cap")
	}
	if cycleCount > maxCycleFindings {
		t.Fatalf("expected cycles capped at %d, got %d", maxCycleFindings, cycleCount)
	}
}

func TestAnalyzeHeuristics_SkipsOpaqueDatabaseResource(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
			{ID: "svc:b", Name: "Service B", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID:   "container:postgres:db:app",
				Name: "PostgreSQL (db/app)",
				Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:container:postgres:db:app:app", ContainerID: "container:postgres:db:app", Name: "app", Kind: ResourceDatabase},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:container:postgres:db:app:app", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"INSERT"}, Count: 10, Source: SourceOTLP},
			{ID: "e2", From: "svc:b", To: "res:container:postgres:db:app:app", Kind: EdgeDB, Direction: DirectionOut, Operations: []string{"UPDATE"}, Count: 5, Source: SourceOTLP},
		},
	}

	for _, f := range AnalyzeHeuristics(topo) {
		if f.Kind == HeuristicSharedDBTable {
			t.Fatalf("expected opaque ResourceDatabase to be excluded from shared_db_table, got %+v", f)
		}
	}
}

func TestAnalyzeHeuristics_UnownedServices(t *testing.T) {
	topo := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:owned", Name: "owned-api", Owner: "platform", Source: SourceOTLP},
			{ID: "svc:unowned-a", Name: "alpha", Source: SourceOTLP},
			{ID: "svc:unowned-b", Name: "beta", Owner: "   ", Source: SourceK8s},
			{ID: "svc:ingress-gw", Name: "Ingress: gw", Source: SourceK8s},
		},
	}

	var unowned *HeuristicFinding
	findings := AnalyzeHeuristics(topo)
	for i := range findings {
		if findings[i].Kind == HeuristicUnownedService {
			unowned = &findings[i]
			break
		}
	}
	if unowned == nil {
		t.Fatalf("expected unowned_service summary finding, got %+v", findings)
	}
	if unowned.Title != "Unowned Services (2 of 3)" {
		t.Fatalf("unexpected title: %q", unowned.Title)
	}
	if unowned.ConfidenceLevel != ConfidenceMedium {
		t.Fatalf("expected medium confidence, got %s", unowned.ConfidenceLevel)
	}
	if len(unowned.NodeIDs) != 2 || unowned.NodeIDs[0] != "svc:unowned-a" || unowned.NodeIDs[1] != "svc:unowned-b" {
		t.Fatalf("unexpected nodeIDs: %+v", unowned.NodeIDs)
	}

	// When every non-ingress service has an owner, no unowned_service finding is emitted.
	allOwned := Topology{
		SchemaVersion: SchemaVersion,
		Services: []Service{
			{ID: "svc:owned", Name: "owned-api", Owner: "platform", Source: SourceOTLP},
			{ID: "svc:ingress-gw", Name: "Ingress: gw", Source: SourceK8s},
		},
	}
	for _, f := range AnalyzeHeuristics(allOwned) {
		if f.Kind == HeuristicUnownedService {
			t.Fatalf("unexpected unowned_service finding when all services are owned: %+v", f)
		}
	}
}
