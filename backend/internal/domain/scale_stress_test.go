package domain

import (
	"fmt"
	"sort"
	"testing"
	"time"
)

func buildMessyScaleTopology() (Topology, string, string) {
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	domains := []string{"payments", "orders", "identity", "logistics", "analytics", "notifications"}
	owners := []string{"team-payments", "team-orders", "team-identity", "team-logistics", "team-data", "team-notify"}

	const (
		numServices   = 85
		numPG         = 8
		tablesPerPG   = 25
		numTopics     = 100
		numRedisPrefs = 40
	)

	services := make([]Service, 0, numServices)
	for i := 0; i < numServices; i++ {
		dIdx := i % len(domains)
		owner := owners[dIdx]
		if i%6 == 0 {
			owner = "" // ~15 unowned services
		}
		services = append(services, Service{
			ID:       fmt.Sprintf("svc:service-%02d", i),
			Name:     fmt.Sprintf("service-%02d", i),
			Domain:   domains[dIdx],
			Owner:    owner,
			Health:   "Healthy",
			Source:   SourceOTLP,
			LastSeen: now,
		})
	}

	containers := make([]Container, 0, numPG+2)
	for db := 0; db < numPG; db++ {
		cid := fmt.Sprintf("container:postgres:db-%d:app", db)
		resources := make([]Resource, 0, tablesPerPG)
		for t := 0; t < tablesPerPG; t++ {
			name := fmt.Sprintf("tbl_%02d", t)
			if t == 0 {
				name = "users" // repeated across distinct DB instances -> must NOT trigger shared_db_table
			} else if t == 1 {
				name = "orders"
			}
			resources = append(resources, Resource{
				ID:          fmt.Sprintf("res:%s:%s", cid, name),
				ContainerID: cid,
				Name:        name,
				Kind:        ResourceTable,
			})
		}
		containers = append(containers, Container{
			ID:        cid,
			Name:      fmt.Sprintf("PostgreSQL (db-%d/app)", db),
			Kind:      ContainerPostgres,
			Resources: resources,
		})
	}

	kafkaID := "container:kafka"
	kafkaRes := make([]Resource, 0, numTopics)
	for i := 0; i < numTopics; i++ {
		name := fmt.Sprintf("events.topic.%03d", i)
		kafkaRes = append(kafkaRes, Resource{
			ID:          fmt.Sprintf("res:%s:%s", kafkaID, name),
			ContainerID: kafkaID,
			Name:        name,
			Kind:        ResourceTopic,
		})
	}
	containers = append(containers, Container{
		ID:        kafkaID,
		Name:      "Kafka",
		Kind:      ContainerKafka,
		Resources: kafkaRes,
	})

	redisID := "container:redis"
	redisRes := make([]Resource, 0, numRedisPrefs)
	for i := 0; i < numRedisPrefs; i++ {
		name := fmt.Sprintf("cache-p%02d:*", i)
		redisRes = append(redisRes, Resource{
			ID:          fmt.Sprintf("res:%s:%s", redisID, name),
			ContainerID: redisID,
			Name:        name,
			Kind:        ResourceCache,
		})
	}
	containers = append(containers, Container{
		ID:        redisID,
		Name:      "Redis",
		Kind:      ContainerRedis,
		Resources: redisRes,
	})

	var edges []Edge
	addEdge := func(from, to string, kind EdgeKind, dir EdgeDirection, ops []string) {
		edges = append(edges, Edge{
			ID:         fmt.Sprintf("edge:%s:%s", from, to),
			From:       from,
			To:         to,
			Kind:       kind,
			Direction:  dir,
			Operations: ops,
			Count:      10,
			Source:     SourceOTLP,
		})
	}

	// Each service writes ONLY to its own DB's "users" and "orders" tables -> 0 false shared_db_table across DBs.
	for i := 0; i < numServices; i++ {
		svcID := services[i].ID
		dbIdx := i % numPG
		pgRes := containers[dbIdx].Resources
		tIdx := 2 + (i % (tablesPerPG - 2))
		addEdge(svcID, pgRes[tIdx].ID, EdgeDB, DirectionOut, []string{"INSERT"})
		if i < numPG {
			addEdge(svcID, pgRes[0].ID, EdgeDB, DirectionOut, []string{"UPDATE"}) // unique owner writes db-i/users
			addEdge(svcID, pgRes[1].ID, EdgeDB, DirectionOut, []string{"UPDATE"}) // unique owner writes db-i/orders
		} else {
			addEdge(svcID, pgRes[tIdx].ID, EdgeDB, DirectionIn, []string{"SELECT"})
		}
	}

	// 2 INTENTIONALLY shared tables inside the same DB (db-0: tbl_05 and db-1: tbl_06).
	sharedTableA := containers[0].Resources[5].ID
	sharedTableB := containers[1].Resources[6].ID
	addEdge(services[1].ID, sharedTableA, EdgeDB, DirectionOut, []string{"UPDATE"})
	addEdge(services[2].ID, sharedTableA, EdgeDB, DirectionOut, []string{"INSERT"})
	addEdge(services[3].ID, sharedTableB, EdgeDB, DirectionOut, []string{"UPDATE"})
	addEdge(services[4].ID, sharedTableB, EdgeDB, DirectionOut, []string{"DELETE"})

	// Kafka: first 80 topics have producer + consumer, last 20 are orphans (producer-only).
	for i := 0; i < numTopics; i++ {
		prod := services[i%numServices].ID
		topicID := kafkaRes[i].ID
		addEdge(prod, topicID, EdgeQueue, DirectionOut, []string{"publish"})
		if i < 80 {
			cons := services[(i+17)%numServices].ID
			addEdge(topicID, cons, EdgeQueue, DirectionOut, []string{"consume"})
		}
	}

	// Redis cache edges
	for i := 0; i < numRedisPrefs; i++ {
		addEdge(services[i].ID, redisRes[i].ID, EdgeCache, DirectionBoth, []string{"GET"})
		addEdge(services[i+40].ID, redisRes[i].ID, EdgeCache, DirectionBoth, []string{"GET"})
	}

	// HTTP service-to-service edges + 1 intentional small cycle (service-10 -> service-11 -> service-12 -> service-10).
	for i := 0; i < 60; i++ {
		addEdge(services[i].ID, services[(i+1)%numServices].ID, EdgeHTTP, DirectionOut, []string{"GET /v1/items"})
	}
	addEdge(services[12].ID, services[10].ID, EdgeHTTP, DirectionOut, []string{"POST /callback"})

	// Deduplicate edges by ID for realism
	uniq := make(map[string]Edge, len(edges))
	for _, e := range edges {
		if prev, ok := uniq[e.ID]; ok {
			if prev.Direction != e.Direction {
				prev.Direction = DirectionBoth
			}
			prev.Operations = append(prev.Operations, e.Operations...)
			uniq[e.ID] = prev
			continue
		}
		uniq[e.ID] = e
	}
	finalEdges := make([]Edge, 0, len(uniq))
	for _, e := range uniq {
		finalEdges = append(finalEdges, e)
	}
	sort.Slice(finalEdges, func(i, j int) bool { return finalEdges[i].ID < finalEdges[j].ID })

	return Topology{
		SchemaVersion: SchemaVersion,
		Services:      services,
		Containers:    containers,
		Edges:         finalEdges,
	}, sharedTableA, sharedTableB
}

func TestMessyScale_HeuristicsBlastRadiusAndReleaseDiff(t *testing.T) {
	topo, sharedA, sharedB := buildMessyScaleTopology()
	if len(topo.Services) != 85 {
		t.Fatalf("expected 85 services, got %d", len(topo.Services))
	}
	totalRes := 0
	for _, c := range topo.Containers {
		totalRes += len(c.Resources)
	}
	if totalRes != 340 {
		t.Fatalf("expected 340 resources (200 tables + 100 topics + 40 caches), got %d", totalRes)
	}
	if len(topo.Edges) < 400 {
		t.Fatalf("expected >= 400 edges, got %d", len(topo.Edges))
	}

	// 1. AnalyzeHeuristics performance & accuracy
	start := time.Now()
	findings := AnalyzeHeuristics(topo)
	heurDur := time.Since(start)
	if heurDur > 500*time.Millisecond {
		t.Fatalf("AnalyzeHeuristics took %v (> 500ms) on messy scale topology", heurDur)
	}

	var sharedIDs []string
	orphanCount := 0
	unownedCount := 0
	for _, f := range findings {
		switch f.Kind {
		case HeuristicSharedDBTable:
			sharedIDs = append(sharedIDs, f.ID)
		case HeuristicOrphanResource:
			orphanCount++
		case HeuristicUnownedService:
			unownedCount++
		}
	}
	// Verify only our 2 intentionally shared tables (plus any same-DB collisions from modulo assignment) —
	// crucially, NO repeated "users" or "orders" tables across distinct DB instances.
	hasSharedA, hasSharedB := false, false
	for _, fid := range sharedIDs {
		if fid == "finding:shared_db_table:"+sharedA {
			hasSharedA = true
		}
		if fid == "finding:shared_db_table:"+sharedB {
			hasSharedB = true
		}
		if len(fid) >= 6 && (fid[len(fid)-6:] == ":users" || fid[len(fid)-7:] == ":orders") {
			t.Fatalf("false positive shared_db_table across separate DB instances: %s", fid)
		}
	}
	if !hasSharedA || !hasSharedB {
		t.Fatalf("expected both intentionally shared tables in findings, got %v", sharedIDs)
	}
	if orphanCount != 20 {
		t.Fatalf("expected 20 orphan Kafka topics, got %d", orphanCount)
	}
	if unownedCount != 1 {
		t.Fatalf("expected 1 grouped unowned_service finding, got %d", unownedCount)
	}

	// 2. Blast radius performance & owner enrichment
	start = time.Now()
	br, ok := ComputeServiceBlastRadius(topo, "svc:service-01")
	brDur := time.Since(start)
	if !ok {
		t.Fatal("expected svc:service-01 blast radius to succeed")
	}
	if brDur > 50*time.Millisecond {
		t.Fatalf("ComputeServiceBlastRadius took %v (> 50ms)", brDur)
	}
	if len(br.AffectedPeers) == 0 || len(br.AffectedOwners) == 0 {
		t.Fatalf("expected non-empty affected peers & owners, got %+v", br)
	}
	for i := 1; i < len(br.AffectedOwners); i++ {
		if br.AffectedOwners[i] <= br.AffectedOwners[i-1] {
			t.Fatalf("expected AffectedOwners sorted & unique, got %v", br.AffectedOwners)
		}
	}

	// 3. Release Diff performance & accuracy
	mutated := topo
	mutated.Services = append(append([]Service{}, topo.Services...), Service{
		ID:     "svc:new-billing",
		Name:   "new-billing",
		Owner:  "team-payments",
		Source: SourceOTLP,
	})
	mutated.Edges = append(append([]Edge{}, topo.Edges...), Edge{
		ID:        "edge:svc:new-billing:" + sharedA,
		From:      "svc:new-billing",
		To:        sharedA,
		Kind:      EdgeDB,
		Direction: DirectionOut,
		Source:    SourceOTLP,
	})

	start = time.Now()
	diff := DiffTopologies(
		TopologyDiffRef{ID: "v1.0", Label: "v1.0"},
		TopologyDiffRef{ID: "live", Label: "Live"},
		topo,
		mutated,
	)
	diffDur := time.Since(start)
	if diffDur > 50*time.Millisecond {
		t.Fatalf("DiffTopologies took %v (> 50ms)", diffDur)
	}
	if diff.Summary.AddedServices != 1 || diff.Summary.AddedEdges != 1 {
		t.Fatalf("unexpected diff summary: %+v", diff.Summary)
	}
}
