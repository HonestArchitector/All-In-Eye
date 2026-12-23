package ingest

import (
	"time"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

// DemoSeed returns a realistic, self-contained container-grouped topology matching the canonical
// Transactional Outbox / Inbox microservice example (Service A, Service B, Redis, Kafka, PostgreSQL)
// along with sample Iris facts.json snapshots so drill-down works immediately.
func DemoSeed() (domain.IngestBatch, []domain.ServiceSnapshot) {
	now := time.Now().UTC()

	batch := domain.IngestBatch{
		Services: []domain.Service{
			{
				ID:              "svc:service-a",
				Name:            "Service A",
				Language:        "go",
				Owner:           "Orders Team",
				Domain:          "orders",
				Health:          "Healthy · 99.98%",
				AvgLatencyMs:    14.2,
				Throughput:      "420 req/s",
				Catalog: &domain.ServiceCatalog{
					Description:  "Accepts customer orders, writes to PostgreSQL Outbox, caches lookups in Redis, and publishes Kafka events.",
					Tier:         "Tier-1",
					RepoURL:      "https://github.com/example-org/service-a",
					RunbookURL:   "https://runbooks.internal/orders/service-a",
					DashboardURL: "https://grafana.internal/d/orders-service-a",
					OnCall:       "#oncall-orders",
				},
				Source:          domain.SourceOTLP,
				HasSnapshot:     true,
				SnapshotVersion: "v1.4.0",
				LastSeen:        now,
			},
			{
				ID:              "svc:service-b",
				Name:            "Service B",
				Language:        "csharp",
				Owner:           "Fulfillment Team",
				Domain:          "fulfillment",
				Health:          "Healthy · 99.95%",
				AvgLatencyMs:    18.6,
				Throughput:      "185 msg/s",
				Catalog: &domain.ServiceCatalog{
					Description:  "Consumes Order 1 Kafka topic with idempotent PostgreSQL Inbox processing for warehouse fulfillment.",
					Tier:         "Tier-1",
					RepoURL:      "https://github.com/example-org/service-b",
					RunbookURL:   "https://runbooks.internal/fulfillment/service-b",
					DashboardURL: "https://grafana.internal/d/fulfillment-service-b",
					OnCall:       "#oncall-fulfillment",
				},
				Source:          domain.SourceOTLP,
				HasSnapshot:     true,
				SnapshotVersion: "v2.1.0",
				LastSeen:        now,
			},
		},
		Containers: []domain.Container{
			{ID: "container:redis", Name: "Redis", Kind: domain.ContainerRedis},
			{ID: "container:kafka", Name: "Kafka", Kind: domain.ContainerKafka},
			{ID: "container:postgres", Name: "PostgreSQL", Kind: domain.ContainerPostgres},
		},
		Resources: []domain.Resource{
			{
				ID:            "res:container:redis:a-service-cache",
				ContainerID:   "container:redis",
				Name:          "a-service-cache",
				Kind:          domain.ResourceCache,
				OwnerServices: []string{"svc:service-a"},
			},
			{
				ID:            "res:container:kafka:order-1",
				ContainerID:   "container:kafka",
				Name:          "Order 1",
				Kind:          domain.ResourceTopic,
				OwnerServices: []string{"svc:service-a", "svc:service-b"},
			},
			{
				ID:            "res:container:postgres:transaction-outbox",
				ContainerID:   "container:postgres",
				Name:          "Transaction Outbox",
				Kind:          domain.ResourceTable,
				OwnerServices: []string{"svc:service-a"},
			},
			{
				ID:            "res:container:postgres:transaction-inbox",
				ContainerID:   "container:postgres",
				Name:          "Transaction Inbox",
				Kind:          domain.ResourceTable,
				OwnerServices: []string{"svc:service-b"},
			},
		},
		Edges: []domain.Edge{
			{
				ID:           "edge:svc:service-a:res:container:redis:a-service-cache",
				From:         "svc:service-a",
				To:           "res:container:redis:a-service-cache",
				Kind:         domain.EdgeCache,
				Protocol:     "RESP / Redis",
				Direction:    domain.DirectionBoth,
				Operations:   []string{"GET", "SETEX"},
				AvgLatencyMs: 1.4,
				P95LatencyMs: 3.1,
				RPS:          680,
				Throughput:   "680 ops/s",
				Count:        1420,
				Source:       domain.SourceOTLP,
			},
			{
				ID:           "edge:svc:service-a:res:container:kafka:order-1",
				From:         "svc:service-a",
				To:           "res:container:kafka:order-1",
				Kind:         domain.EdgeQueue,
				Protocol:     "Kafka",
				Direction:    domain.DirectionOut,
				Operations:   []string{"publish"},
				AvgLatencyMs: 4.8,
				P95LatencyMs: 11.4,
				RPS:          185,
				Throughput:   "185 msg/s",
				Count:        385,
				Source:       domain.SourceOTLP,
			},
			{
				ID:           "edge:res:container:kafka:order-1:svc:service-b",
				From:         "res:container:kafka:order-1",
				To:           "svc:service-b",
				Kind:         domain.EdgeQueue,
				Protocol:     "Kafka",
				Direction:    domain.DirectionOut,
				Operations:   []string{"consume"},
				AvgLatencyMs: 6.2,
				P95LatencyMs: 16.5,
				ErrorCount:   2,
				ErrorRate:    0.52,
				RPS:          185,
				Throughput:   "185 msg/s",
				Count:        385,
				Source:       domain.SourceOTLP,
			},
			{
				ID:           "edge:svc:service-a:res:container:postgres:transaction-outbox",
				From:         "svc:service-a",
				To:           "res:container:postgres:transaction-outbox",
				Kind:         domain.EdgeDB,
				Protocol:     "PostgreSQL",
				Direction:    domain.DirectionBoth,
				Operations:   []string{"INSERT", "SELECT", "UPDATE"},
				AvgLatencyMs: 8.5,
				P95LatencyMs: 22.0,
				RPS:          370,
				Throughput:   "370 qps",
				Count:        770,
				Source:       domain.SourceOTLP,
			},
			{
				ID:           "edge:svc:service-b:res:container:postgres:transaction-inbox",
				From:         "svc:service-b",
				To:           "res:container:postgres:transaction-inbox",
				Kind:         domain.EdgeDB,
				Protocol:     "PostgreSQL",
				Direction:    domain.DirectionOut,
				Operations:   []string{"INSERT", "SELECT"},
				AvgLatencyMs: 7.1,
				P95LatencyMs: 19.4,
				RPS:          185,
				Throughput:   "185 qps",
				Count:        385,
				Source:       domain.SourceOTLP,
			},
		},
	}

	snapshots := []domain.ServiceSnapshot{
		{
			ServiceID: "svc:service-a",
			Version:   "v1.4.0",
			Language:  "go",
			UpdatedAt: now,
			FactsJSON: []byte(`{
  "schemaVersion": "1.2.0",
  "language": "go",
  "modules": [
    {"id": "api/http", "layer": "Presentation", "files": 6, "loc": 480},
    {"id": "app/orders", "layer": "Application", "files": 8, "loc": 810},
    {"id": "domain/order", "layer": "Domain", "files": 5, "loc": 540},
    {"id": "infra/postgres", "layer": "Infrastructure", "files": 4, "loc": 390},
    {"id": "infra/kafka", "layer": "Infrastructure", "files": 3, "loc": 260},
    {"id": "infra/redis", "layer": "Infrastructure", "files": 2, "loc": 170}
  ],
  "edges": [
    {"from": "api/http", "to": "app/orders"},
    {"from": "app/orders", "to": "domain/order"},
    {"from": "infra/postgres", "to": "domain/order"},
    {"from": "infra/kafka", "to": "domain/order"},
    {"from": "infra/redis", "to": "domain/order"}
  ],
  "types": [
    {"id": "api/http.OrderHandler", "name": "OrderHandler", "kind": "struct", "moduleId": "api/http"},
    {"id": "api/http.Router", "name": "Router", "kind": "func", "moduleId": "api/http"},
    {"id": "app/orders.CreateOrderUseCase", "name": "CreateOrderUseCase", "kind": "struct", "moduleId": "app/orders"},
    {"id": "app/orders.OutboxRelay", "name": "OutboxRelay", "kind": "struct", "moduleId": "app/orders"},
    {"id": "domain/order.Order", "name": "Order", "kind": "struct", "moduleId": "domain/order"},
    {"id": "domain/order.OrderRepository", "name": "OrderRepository", "kind": "interface", "moduleId": "domain/order"},
    {"id": "domain/order.EventPublisher", "name": "EventPublisher", "kind": "interface", "moduleId": "domain/order"},
    {"id": "infra/postgres.OutboxRepo", "name": "OutboxRepo", "kind": "struct", "moduleId": "infra/postgres"},
    {"id": "infra/kafka.OrderProducer", "name": "OrderProducer", "kind": "struct", "moduleId": "infra/kafka"},
    {"id": "infra/redis.OrderCache", "name": "OrderCache", "kind": "struct", "moduleId": "infra/redis"}
  ],
  "typeEdges": [
    {"from": "api/http.OrderHandler", "to": "app/orders.CreateOrderUseCase"},
    {"from": "app/orders.CreateOrderUseCase", "to": "domain/order.Order"},
    {"from": "app/orders.CreateOrderUseCase", "to": "domain/order.OrderRepository"},
    {"from": "app/orders.OutboxRelay", "to": "domain/order.EventPublisher"},
    {"from": "infra/postgres.OutboxRepo", "to": "domain/order.OrderRepository"},
    {"from": "infra/kafka.OrderProducer", "to": "domain/order.EventPublisher"},
    {"from": "infra/redis.OrderCache", "to": "domain/order.Order"}
  ],
  "resourceBindings": [
    {
      "resource": "Order 1",
      "resourceKind": "topic",
      "moduleId": "infra/kafka",
      "filePath": "internal/infra/kafka/order_producer.go",
      "symbol": "OrderProducer",
      "operation": "produce"
    },
    {
      "resource": "Transaction Outbox",
      "resourceKind": "table",
      "moduleId": "infra/postgres",
      "filePath": "internal/infra/postgres/outbox_repo.go",
      "symbol": "OutboxRepo",
      "operation": "write"
    },
    {
      "resource": "a-service-cache",
      "resourceKind": "cache",
      "moduleId": "infra/redis",
      "filePath": "internal/infra/redis/order_cache.go",
      "symbol": "OrderCache",
      "operation": "read/write"
    }
  ]
}`),
		},
		{
			ServiceID: "svc:service-b",
			Version:   "v2.1.0",
			Language:  "csharp",
			UpdatedAt: now,
			FactsJSON: []byte(`{
  "schemaVersion": "1.2.0",
  "language": "csharp",
  "modules": [
    {"id": "Workers.Kafka", "layer": "Presentation", "files": 4, "loc": 320},
    {"id": "Application.Fulfillment", "layer": "Application", "files": 7, "loc": 690},
    {"id": "Domain.Shipment", "layer": "Domain", "files": 5, "loc": 470},
    {"id": "Infrastructure.Inbox", "layer": "Infrastructure", "files": 3, "loc": 280}
  ],
  "edges": [
    {"from": "Workers.Kafka", "to": "Application.Fulfillment"},
    {"from": "Application.Fulfillment", "to": "Domain.Shipment"},
    {"from": "Infrastructure.Inbox", "to": "Domain.Shipment"}
  ],
  "types": [
    {"id": "Workers.Kafka.OrderConsumer", "name": "OrderConsumer", "kind": "class", "moduleId": "Workers.Kafka"},
    {"id": "Application.Fulfillment.FulfillOrderHandler", "name": "FulfillOrderHandler", "kind": "class", "moduleId": "Application.Fulfillment"},
    {"id": "Domain.Shipment.Shipment", "name": "Shipment", "kind": "class", "moduleId": "Domain.Shipment"},
    {"id": "Domain.Shipment.IInboxStore", "name": "IInboxStore", "kind": "interface", "moduleId": "Domain.Shipment"},
    {"id": "Infrastructure.Inbox.PostgresInboxStore", "name": "PostgresInboxStore", "kind": "class", "moduleId": "Infrastructure.Inbox"}
  ],
  "typeEdges": [
    {"from": "Workers.Kafka.OrderConsumer", "to": "Application.Fulfillment.FulfillOrderHandler"},
    {"from": "Application.Fulfillment.FulfillOrderHandler", "to": "Domain.Shipment.Shipment"},
    {"from": "Application.Fulfillment.FulfillOrderHandler", "to": "Domain.Shipment.IInboxStore"},
    {"from": "Infrastructure.Inbox.PostgresInboxStore", "to": "Domain.Shipment.IInboxStore"}
  ],
  "resourceBindings": [
    {
      "resource": "Order 1",
      "resourceKind": "topic",
      "moduleId": "Workers.Kafka",
      "filePath": "src/Workers.Kafka/OrderConsumer.cs",
      "symbol": "OrderConsumer",
      "operation": "consume"
    },
    {
      "resource": "Transaction Inbox",
      "resourceKind": "table",
      "moduleId": "Infrastructure.Inbox",
      "filePath": "src/Infrastructure.Inbox/PostgresInboxStore.cs",
      "symbol": "PostgresInboxStore",
      "operation": "write"
    }
  ]
}`),
		},
	}

	return batch, snapshots
}
