package domain

import (
	"reflect"
	"testing"
)

func testBlastRadiusTopology() Topology {
	return Topology{
		Services: []Service{
			{ID: "svc:a", Name: "Service A", Source: SourceOTLP},
			{ID: "svc:b", Name: "Service B", Source: SourceOTLP},
			{ID: "svc:c", Name: "Service C", Source: SourceOTLP},
			{ID: "svc:isolated", Name: "Isolated", Source: SourceOTLP},
		},
		Containers: []Container{
			{
				ID:   "container:kafka",
				Name: "Kafka",
				Kind: ContainerKafka,
				Resources: []Resource{
					{ID: "res:kafka:order", ContainerID: "container:kafka", Name: "Order 1", Kind: ResourceTopic},
				},
			},
			{
				ID:   "container:pg",
				Name: "PostgreSQL",
				Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:pg:outbox", ContainerID: "container:pg", Name: "Outbox", Kind: ResourceTable},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:order", Kind: EdgeQueue, Direction: DirectionOut, Count: 5, Source: SourceOTLP},
			{ID: "e2", From: "res:kafka:order", To: "svc:b", Kind: EdgeQueue, Direction: DirectionOut, Count: 5, Source: SourceOTLP},
			{ID: "e3", From: "svc:a", To: "res:pg:outbox", Kind: EdgeDB, Direction: DirectionBoth, Count: 8, Source: SourceOTLP},
			// Direct service-to-service edge AND shared Kafka resource for svc:a <-> svc:b.
			{ID: "e4", From: "svc:a", To: "svc:b", Kind: EdgeHTTP, Direction: DirectionOut, Count: 2, Source: SourceOTLP},
			// Inbound direct edge from svc:c -> svc:a.
			{ID: "e5", From: "svc:c", To: "svc:a", Kind: EdgeHTTP, Direction: DirectionOut, Count: 1, Source: SourceOTLP},
			// Unknown peer ID and self-loop should be ignored.
			{ID: "e6", From: "svc:a", To: "svc:a", Kind: EdgeHTTP, Direction: DirectionOut, Count: 1, Source: SourceOTLP},
			{ID: "e7", From: "svc:a", To: "svc:missing", Kind: EdgeHTTP, Direction: DirectionOut, Count: 1, Source: SourceOTLP},
		},
	}
}

func TestComputeServiceBlastRadius_SharedAndDirectPeers(t *testing.T) {
	// Mirrors web/src/domain/blastRadius.test.ts ("computes cross-service blast radius via shared Kafka topic").
	// Intentional backend/client differences preserved for contract stability:
	//   - Backend `Via` uses raw resource name ("Order 1") and edge kind ("http") rather than
	//     client display labels ("Kafka / Order 1", "HTTP/REST").
	//   - Backend retains all coupling paths in sorted `Via []string` for a peer instead of
	//     overwriting/collapsing to the first direct protocol.
	topo := testBlastRadiusTopology()

	br, ok := ComputeServiceBlastRadius(topo, "svc:a")
	if !ok {
		t.Fatal("expected service svc:a to be found")
	}
	if br.ServiceID != "svc:a" || br.ServiceName != "Service A" {
		t.Fatalf("unexpected target identity: %+v", br)
	}
	if len(br.ConnectedResources) != 2 || br.ConnectedResources[0].ID != "res:kafka:order" || br.ConnectedResources[1].ID != "res:pg:outbox" {
		t.Fatalf("unexpected ConnectedResources: %+v", br.ConnectedResources)
	}
	wantPeers := []BlastRadiusPeer{
		{ServiceID: "svc:b", ServiceName: "Service B", Via: []string{"Order 1", "http"}},
		{ServiceID: "svc:c", ServiceName: "Service C", Via: []string{"http"}},
	}
	if !reflect.DeepEqual(br.AffectedPeers, wantPeers) {
		t.Fatalf("AffectedPeers = %+v, want %+v", br.AffectedPeers, wantPeers)
	}
	if br.TotalAffectedNodes != 4 {
		t.Fatalf("TotalAffectedNodes = %d, want 4", br.TotalAffectedNodes)
	}
}

func TestComputeServiceBlastRadius_LookupAndContractBoundaries(t *testing.T) {
	topo := testBlastRadiusTopology()

	// Case-insensitive Service.Name lookup with surrounding whitespace.
	byName, ok := ComputeServiceBlastRadius(topo, "  service a  ")
	if !ok {
		t.Fatal("expected case-insensitive Service.Name lookup to succeed")
	}
	if byName.ServiceID != "svc:a" {
		t.Fatalf("got ServiceID=%q, want svc:a", byName.ServiceID)
	}

	// Isolated service reports zero impact.
	iso, ok := ComputeServiceBlastRadius(topo, "svc:isolated")
	if !ok {
		t.Fatal("expected isolated service to be found")
	}
	if len(iso.ConnectedResources) != 0 || len(iso.AffectedPeers) != 0 || iso.TotalAffectedNodes != 0 {
		t.Fatalf("expected empty blast radius for isolated service, got %+v", iso)
	}

	// Resource IDs are intentionally NOT accepted by ComputeServiceBlastRadius:
	// the existing JSON/MCP contract (get_blast_radius) requires a service ID or name
	// and populates serviceId/serviceName in ServiceBlastRadius (unlike web/src/domain/blastRadius.ts,
	// which accepts arbitrary graph node IDs including resources).
	if _, ok := ComputeServiceBlastRadius(topo, "res:kafka:order"); ok {
		t.Fatal("expected resource ID lookup to return found=false under service-only contract")
	}

	if _, ok := ComputeServiceBlastRadius(topo, "svc:nonexistent"); ok {
		t.Fatal("expected unknown ID to return found=false")
	}
}
