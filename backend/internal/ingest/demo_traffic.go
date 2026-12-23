package ingest

import (
	"encoding/json"
	"fmt"
)

// BuildDemoOTLPPayload produces a realistic OTLP/HTTP JSON trace export payload
// matching the canonical Service A / Service B / Redis / Kafka / PostgreSQL demo topology.
// Varying tick rotates high-cardinality keys (e.g. a-service-cache:1042) so normalization
// and live span counters can be observed in real time.
func BuildDemoOTLPPayload(tick int) []byte {
	op := "GET"
	if tick%2 == 1 {
		op = "SETEX"
	}

	req := otlpExportRequest{
		ResourceSpans: []otlpResourceSpan{
			{
				Resource: otlpResource{
					Attributes: []otlpKeyValue{
						strAttr("service.name", "Service A"),
						strAttr("telemetry.sdk.language", "go"),
					},
				},
				ScopeSpans: []otlpScopeSpan{
					{
						Spans: []otlpSpan{
							{
								Name: "redis." + op,
								Kind: 3,
								Attributes: []otlpKeyValue{
									strAttr("db.system", "redis"),
									strAttr("db.operation.name", op),
									strAttr("db.statement", fmt.Sprintf("%s a-service-cache", op)),
								},
							},
							{
								Name: "postgres.insert",
								Kind: 3,
								Attributes: []otlpKeyValue{
									strAttr("db.system", "postgresql"),
									strAttr("db.operation.name", "INSERT"),
									strAttr("db.sql.table", "Transaction Outbox"),
								},
							},
							{
								Name: "kafka.publish",
								Kind: 4,
								Attributes: []otlpKeyValue{
									strAttr("messaging.system", "kafka"),
									strAttr("messaging.operation.name", "publish"),
									strAttr("messaging.destination.name", "Order 1"),
								},
							},
						},
					},
				},
			},
			{
				Resource: otlpResource{
					Attributes: []otlpKeyValue{
						strAttr("service.name", "Service B"),
						strAttr("telemetry.sdk.language", "csharp"),
					},
				},
				ScopeSpans: []otlpScopeSpan{
					{
						Spans: []otlpSpan{
							{
								Name: "kafka.consume",
								Kind: 5,
								Attributes: []otlpKeyValue{
									strAttr("messaging.system", "kafka"),
									strAttr("messaging.operation.name", "process"),
									strAttr("messaging.destination.name", "Order 1"),
								},
							},
							{
								Name: "postgres.insert",
								Kind: 3,
								Attributes: []otlpKeyValue{
									strAttr("db.system", "postgresql"),
									strAttr("db.operation.name", "INSERT"),
									strAttr("db.sql.table", "Transaction Inbox"),
								},
							},
						},
					},
				},
			},
		},
	}

	raw, _ := json.Marshal(req)
	return raw
}

func strAttr(k, v string) otlpKeyValue {
	return otlpKeyValue{
		Key:   k,
		Value: otlpAnyValue{StringValue: v},
	}
}
