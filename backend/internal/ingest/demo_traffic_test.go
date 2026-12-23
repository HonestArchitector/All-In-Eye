package ingest

import "testing"

func TestBuildDemoOTLPPayloadRoundTrip(t *testing.T) {
	payload := BuildDemoOTLPPayload(42)
	batch, err := ParseOTLPTraces(payload)
	if err != nil {
		t.Fatalf("ParseOTLPTraces failed: %v", err)
	}

	if len(batch.Services) != 2 {
		t.Fatalf("expected 2 services, got %d", len(batch.Services))
	}
	if len(batch.Containers) != 3 {
		t.Fatalf("expected 3 containers (redis, kafka, postgres), got %d", len(batch.Containers))
	}
	if len(batch.Edges) != 5 {
		t.Fatalf("expected 5 edges, got %d", len(batch.Edges))
	}
}
