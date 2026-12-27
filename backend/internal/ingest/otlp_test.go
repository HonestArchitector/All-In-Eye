package ingest

import (
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseOTLPTraces(t *testing.T) {
	payload := []byte(`{
  "resourceSpans": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "Service A"}},
          {"key": "telemetry.sdk.language", "value": {"stringValue": "go"}}
        ]
      },
      "scopeSpans": [
        {
          "spans": [
            {
              "name": "publish order",
              "kind": 4,
              "attributes": [
                {"key": "messaging.system", "value": {"stringValue": "kafka"}},
                {"key": "messaging.destination.name", "value": {"stringValue": "Order 1"}},
                {"key": "messaging.operation", "value": {"stringValue": "publish"}}
              ]
            },
            {
              "name": "redis get",
              "kind": 3,
              "attributes": [
                {"key": "db.system", "value": {"stringValue": "redis"}},
                {"key": "db.statement", "value": {"stringValue": "GET a-service-cache:42"}}
              ]
            },
            {
              "name": "insert outbox",
              "kind": 3,
              "attributes": [
                {"key": "db.system", "value": {"stringValue": "postgresql"}},
                {"key": "db.statement", "value": {"stringValue": "INSERT INTO transaction_outbox (id) VALUES ($1)"}}
              ]
            }
          ]
        }
      ]
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "Service B"}}
        ]
      },
      "scopeSpans": [
        {
          "spans": [
            {
              "name": "consume order",
              "kind": 5,
              "attributes": [
                {"key": "messaging.system", "value": {"stringValue": "kafka"}},
                {"key": "messaging.destination.name", "value": {"stringValue": "Order 1"}},
                {"key": "messaging.operation", "value": {"stringValue": "process"}}
              ]
            }
          ]
        }
      ]
    }
  ]
}`)

	batch, err := ParseOTLPTraces(payload)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}
	if len(batch.Services) != 2 {
		t.Fatalf("expected 2 services, got %d", len(batch.Services))
	}
	if len(batch.Containers) != 3 {
		t.Fatalf("expected 3 containers (kafka, redis, postgres), got %d", len(batch.Containers))
	}
	if len(batch.Resources) != 3 {
		t.Fatalf("expected 3 resources, got %d", len(batch.Resources))
	}

	// Verify directed data flow: Service A -> Order 1 -> Service B
	var prodEdge, consEdge bool
	for _, e := range batch.Edges {
		if e.From == "svc:service-a" && e.To == "res:container:kafka:order-1" && e.Kind == domain.EdgeQueue {
			prodEdge = true
		}
		if e.From == "res:container:kafka:order-1" && e.To == "svc:service-b" && e.Kind == domain.EdgeQueue {
			consEdge = true
		}
	}
	if !prodEdge || !consEdge {
		t.Fatalf("expected directed Kafka flow A -> Order 1 -> B; prod=%v cons=%v", prodEdge, consEdge)
	}
}

func TestParseOTLPOwnerPriority(t *testing.T) {
	payload := []byte(`{
  "resourceSpans": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-1"}},
          {"key": "service.owner", "value": {"stringValue": "owner-service-owner"}},
          {"key": "aine.dev/owner", "value": {"stringValue": "owner-aine"}}
        ]
      },
      "scopeSpans": []
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-2"}},
          {"key": "aine.dev/owner", "value": {"stringValue": "owner-aine"}},
          {"key": "owner", "value": {"stringValue": "owner-plain"}}
        ]
      },
      "scopeSpans": []
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-3"}},
          {"key": "owner", "value": {"stringValue": "owner-plain"}},
          {"key": "team", "value": {"stringValue": "owner-team"}}
        ]
      },
      "scopeSpans": []
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-4"}},
          {"key": "team", "value": {"stringValue": "owner-team"}},
          {"key": "service.team", "value": {"stringValue": "owner-service-team"}}
        ]
      },
      "scopeSpans": []
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-5"}},
          {"key": "service.team", "value": {"stringValue": "owner-service-team"}},
          {"key": "k8s.namespace.name", "value": {"stringValue": "ns-fallback"}}
        ]
      },
      "scopeSpans": []
    },
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "svc-6"}},
          {"key": "k8s.namespace.name", "value": {"stringValue": "ns-fallback"}}
        ]
      },
      "scopeSpans": []
    }
  ]
}`)

	batch, err := ParseOTLPTraces(payload)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}
	got := make(map[string]string, len(batch.Services))
	for _, s := range batch.Services {
		got[s.Name] = s.Owner
	}
	want := map[string]string{
		"svc-1": "owner-service-owner",
		"svc-2": "owner-aine",
		"svc-3": "owner-plain",
		"svc-4": "owner-team",
		"svc-5": "owner-service-team",
		"svc-6": "ns-fallback",
	}
	for name, wantOwner := range want {
		if got[name] != wantOwner {
			t.Errorf("%s owner = %q, want %q", name, got[name], wantOwner)
		}
	}
}

func TestParseOTLP_DatabasePerServiceAndSchemas(t *testing.T) {
	// 1. Two services writing to "users" in SEPARATE database instances -> 0 shared_db_table findings.
	payloadSeparateDB := []byte(`{
  "resourceSpans": [
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "auth-svc"}}]},
      "scopeSpans": [{"spans": [{"name": "update user", "kind": 3, "attributes": [
        {"key": "db.system", "value": {"stringValue": "postgresql"}},
        {"key": "server.address", "value": {"stringValue": "auth-db"}},
        {"key": "db.name", "value": {"stringValue": "auth"}},
        {"key": "db.statement", "value": {"stringValue": "UPDATE users SET active = true WHERE id = 1"}}
      ]}]}]
    },
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "billing-svc"}}]},
      "scopeSpans": [{"spans": [{"name": "update user", "kind": 3, "attributes": [
        {"key": "db.system", "value": {"stringValue": "postgresql"}},
        {"key": "server.address", "value": {"stringValue": "billing-db"}},
        {"key": "db.name", "value": {"stringValue": "billing"}},
        {"key": "db.statement", "value": {"stringValue": "UPDATE users SET plan = 'pro' WHERE id = 1"}}
      ]}]}]
    }
  ]
}`)
	batch, err := ParseOTLPTraces(payloadSeparateDB)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}
	if len(batch.Containers) != 2 {
		t.Fatalf("expected 2 separate postgres containers, got %+v", batch.Containers)
	}
	if len(batch.Resources) != 2 {
		t.Fatalf("expected 2 separate users resources, got %+v", batch.Resources)
	}
	topo := batchToTopologyForTest(batch)
	for _, f := range domain.AnalyzeHeuristics(topo) {
		if f.Kind == domain.HeuristicSharedDBTable {
			t.Fatalf("unexpected shared_db_table finding across distinct DB instances: %+v", f)
		}
	}

	// 2. Two services writing to different schemas in the SAME database -> 0 shared_db_table findings.
	payloadSchemas := []byte(`{
  "resourceSpans": [
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "auth-svc"}}]},
      "scopeSpans": [{"spans": [{"name": "insert auth user", "kind": 3, "attributes": [
        {"key": "db.system", "value": {"stringValue": "postgresql"}},
        {"key": "server.address", "value": {"stringValue": "main-db"}},
        {"key": "db.name", "value": {"stringValue": "app"}},
        {"key": "db.statement", "value": {"stringValue": "INSERT INTO auth.users (id) VALUES ($1)"}}
      ]}]}]
    },
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "billing-svc"}}]},
      "scopeSpans": [{"spans": [{"name": "insert billing user", "kind": 3, "attributes": [
        {"key": "db.system", "value": {"stringValue": "postgresql"}},
        {"key": "server.address", "value": {"stringValue": "main-db"}},
        {"key": "db.name", "value": {"stringValue": "app"}},
        {"key": "db.statement", "value": {"stringValue": "INSERT INTO billing.users (id) VALUES ($1)"}}
      ]}]}]
    }
  ]
}`)
	batch2, err := ParseOTLPTraces(payloadSchemas)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}
	if len(batch2.Containers) != 1 {
		t.Fatalf("expected 1 shared postgres container, got %+v", batch2.Containers)
	}
	if len(batch2.Resources) != 2 {
		t.Fatalf("expected 2 schema-qualified resources (auth.users, billing.users), got %+v", batch2.Resources)
	}
	topo2 := batchToTopologyForTest(batch2)
	for _, f := range domain.AnalyzeHeuristics(topo2) {
		if f.Kind == domain.HeuristicSharedDBTable {
			t.Fatalf("unexpected shared_db_table finding across distinct schemas: %+v", f)
		}
	}
}

func TestParseOTLP_MultiTableWriteAndOpaqueDB(t *testing.T) {
	payload := []byte(`{
  "resourceSpans": [
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "orders-svc"}}]},
      "scopeSpans": [{"spans": [
        {"name": "archive orders", "kind": 3, "attributes": [
          {"key": "db.system", "value": {"stringValue": "postgresql"}},
          {"key": "server.address", "value": {"stringValue": "pg-main"}},
          {"key": "db.name", "value": {"stringValue": "shop"}},
          {"key": "db.statement", "value": {"stringValue": "INSERT INTO audit_log SELECT * FROM orders"}}
        ]},
        {"name": "opaque query", "kind": 3, "attributes": [
          {"key": "db.system", "value": {"stringValue": "postgresql"}},
          {"key": "server.address", "value": {"stringValue": "pg-opaque"}},
          {"key": "db.name", "value": {"stringValue": "secretdb"}},
          {"key": "db.operation", "value": {"stringValue": "UPDATE"}}
        ]}
      ]}]
    },
    {
      "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "worker-svc"}}]},
      "scopeSpans": [{"spans": [
        {"name": "opaque query 2", "kind": 3, "attributes": [
          {"key": "db.system", "value": {"stringValue": "postgresql"}},
          {"key": "server.address", "value": {"stringValue": "pg-opaque"}},
          {"key": "db.name", "value": {"stringValue": "secretdb"}},
          {"key": "db.operation", "value": {"stringValue": "INSERT"}}
        ]}
      ]}]
    }
  ]
}`)
	batch, err := ParseOTLPTraces(payload)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}

	var auditEdge, ordersEdge *domain.Edge
	for i := range batch.Edges {
		e := &batch.Edges[i]
		if e.To == "res:container:postgres:pg-main:shop:audit_log" {
			auditEdge = e
		}
		if e.To == "res:container:postgres:pg-main:shop:orders" {
			ordersEdge = e
		}
	}
	if auditEdge == nil || auditEdge.Direction != domain.DirectionOut {
		t.Fatalf("expected audit_log to be write (DirectionOut), got %+v (edges=%+v)", auditEdge, batch.Edges)
	}
	if ordersEdge == nil || ordersEdge.Direction != domain.DirectionIn {
		t.Fatalf("expected orders to be read (DirectionIn), got %+v (edges=%+v)", ordersEdge, batch.Edges)
	}

	var opaqueRes *domain.Resource
	for i := range batch.Resources {
		if batch.Resources[i].ContainerID == "container:postgres:pg-opaque:secretdb" {
			opaqueRes = &batch.Resources[i]
			break
		}
	}
	if opaqueRes == nil || opaqueRes.Kind != domain.ResourceDatabase {
		t.Fatalf("expected opaque DB resource with kind=database, got %+v", opaqueRes)
	}

	topo := batchToTopologyForTest(batch)
	for _, f := range domain.AnalyzeHeuristics(topo) {
		if f.Kind == domain.HeuristicSharedDBTable {
			t.Fatalf("opaque ResourceDatabase must not trigger shared_db_table: %+v", f)
		}
	}
}

func batchToTopologyForTest(batch domain.IngestBatch) domain.Topology {
	cMap := make(map[string]domain.Container, len(batch.Containers))
	for _, c := range batch.Containers {
		cMap[c.ID] = c
	}
	for _, r := range batch.Resources {
		c := cMap[r.ContainerID]
		c.Resources = append(c.Resources, r)
		cMap[r.ContainerID] = c
	}
	containers := make([]domain.Container, 0, len(cMap))
	for _, c := range cMap {
		containers = append(containers, c)
	}
	return domain.Topology{
		SchemaVersion: domain.SchemaVersion,
		Services:      batch.Services,
		Containers:    containers,
		Edges:         batch.Edges,
	}
}

func TestNormalizeK8sPodNameAndPeerServiceDNS(t *testing.T) {
	podCases := []struct {
		in   string
		want string
	}{
		{"payments-api-7f8b9c4d5-x2k9p", "payments-api"},
		{"orders-worker-0", "orders-worker"},
		{"api-v2", "api-v2"},
		{"", ""},
	}
	for _, tc := range podCases {
		if got := NormalizeK8sPodName(tc.in); got != tc.want {
			t.Errorf("NormalizeK8sPodName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	peerCases := []struct {
		in   string
		want string
	}{
		{"billing.payments.svc.cluster.local", "billing"},
		{"billing.payments.svc.cluster.local:8080", "billing"},
		{"billing.payments.svc:8080", "billing"},
		{"billing.svc", "billing"},
		{"payments-api", "payments-api"},
	}
	for _, tc := range peerCases {
		if got := normalizePeerServiceName(tc.in); got != tc.want {
			t.Errorf("normalizePeerServiceName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
