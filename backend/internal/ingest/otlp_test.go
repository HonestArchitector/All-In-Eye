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
