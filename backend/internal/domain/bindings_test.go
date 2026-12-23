package domain

import "testing"

func TestExtractResourceBindings_ExplicitAndInferred(t *testing.T) {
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
					{ID: "res:kafka:order1", ContainerID: "container:kafka", Name: "Order 1", Kind: ResourceTopic},
				},
			},
			{
				ID:   "container:pg",
				Name: "PostgreSQL",
				Kind: ContainerPostgres,
				Resources: []Resource{
					{ID: "res:pg:outbox", ContainerID: "container:pg", Name: "Transaction Outbox", Kind: ResourceTable},
				},
			},
		},
		Edges: []Edge{
			{ID: "e1", From: "svc:a", To: "res:kafka:order1", Kind: EdgeQueue, Direction: DirectionOut, Source: SourceOTLP},
			{ID: "e2", From: "svc:a", To: "res:pg:outbox", Kind: EdgeDB, Direction: DirectionBoth, Source: SourceOTLP},
		},
	}

	snapshots := []ServiceSnapshot{
		{
			ServiceID: "svc:a",
			Version:   "1.0.0",
			Language:  "go",
			FactsJSON: []byte(`{
				"modules": [
					{"id": "infra/messaging", "layer": "Infrastructure"},
					{"id": "infra/outbox", "layer": "Infrastructure"}
				],
				"types": [
					{"id": "OutboxRepo", "name": "OutboxRepo", "moduleId": "infra/outbox", "filePath": "internal/infra/outbox/repo.go"}
				],
				"resourceBindings": [
					{
						"resource": "Order 1",
						"moduleId": "infra/messaging",
						"filePath": "internal/infra/messaging/order_producer.go",
						"symbol": "OrderProducer",
						"operation": "produce"
					}
				]
			}`),
		},
	}

	bindings := ExtractResourceBindings(topo, snapshots)
	if len(bindings) != 2 {
		t.Fatalf("expected 2 bindings (1 explicit + 1 inferred), got %d: %+v", len(bindings), bindings)
	}

	var explicitFound, inferredFound bool
	for _, b := range bindings {
		if b.ResourceID == "res:kafka:order1" && b.Source == "explicit" && b.FilePath == "internal/infra/messaging/order_producer.go" {
			explicitFound = true
		}
		if b.ResourceID == "res:pg:outbox" && b.Source == "inferred" && b.ModuleID == "infra/outbox" {
			inferredFound = true
		}
	}
	if !explicitFound || !inferredFound {
		t.Fatalf("unexpected bindings: %+v", bindings)
	}
}
