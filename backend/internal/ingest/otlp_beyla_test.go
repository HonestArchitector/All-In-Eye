package ingest

import (
	"testing"

	"github.com/HonestArchitector/All-In-Eye/backend/internal/domain"
)

func TestParseOTLPBeylaAndGRPC(t *testing.T) {
	payload := `{
		"resourceSpans": [
			{
				"resource": {
					"attributes": [
						{"key": "service.name", "value": {"stringValue": "unknown_service:checkout"}},
						{"key": "k8s.deployment.name", "value": {"stringValue": "checkout-svc"}},
						{"key": "k8s.namespace.name", "value": {"stringValue": "payments"}},
						{"key": "telemetry.sdk.name", "value": {"stringValue": "beyla"}}
					]
				},
				"scopeSpans": [
					{
						"spans": [
							{
								"name": "payments.Ledger/Charge",
								"kind": 3,
								"startTimeUnixNano": "1700000000000000000",
								"endTimeUnixNano": "1700000000018500000",
								"attributes": [
									{"key": "rpc.system", "value": {"stringValue": "grpc"}},
									{"key": "rpc.service", "value": {"stringValue": "payments.Ledger"}},
									{"key": "rpc.method", "value": {"stringValue": "Charge"}},
									{"key": "server.address", "value": {"stringValue": "ledger-svc.payments.svc.cluster.local"}}
								]
							}
						]
					}
				]
			}
		]
	}`

	batch, err := ParseOTLPTraces([]byte(payload))
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}
	if len(batch.Services) != 2 {
		t.Fatalf("expected 2 services (checkout-svc and ledger-svc), got %+v", batch.Services)
	}
	var foundCheckout, foundLedger bool
	for _, s := range batch.Services {
		if s.Name == "checkout-svc" && s.Source == domain.SourceBeyla && s.Owner == "payments" {
			foundCheckout = true
		}
		if s.Name == "ledger-svc" && s.Source == domain.SourceBeyla {
			foundLedger = true
		}
	}
	if !foundCheckout || !foundLedger {
		t.Fatalf("expected checkout-svc and normalized ledger-svc with SourceBeyla, got %+v", batch.Services)
	}
	if len(batch.Edges) != 1 {
		t.Fatalf("expected 1 gRPC edge, got %+v", batch.Edges)
	}
	edge := batch.Edges[0]
	if edge.Protocol != "gRPC" || edge.Source != domain.SourceBeyla || edge.AvgLatencyMs != 18.5 {
		t.Fatalf("unexpected gRPC/Beyla edge: %+v", edge)
	}
}
