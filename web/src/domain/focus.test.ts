import assert from "node:assert/strict";
import test from "node:test";
import { filterTopologyByFocus } from "./focus.ts";
import type { Topology } from "./types.ts";

const sampleTopology: Topology = {
  schemaVersion: "1.0.0",
  services: [
    { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    { id: "svc:c", name: "Service C", source: "otlp", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
  ],
  containers: [
    {
      id: "container:redis",
      name: "Redis",
      kind: "redis",
      resources: [{ id: "res:redis:a", containerId: "container:redis", name: "a-cache", kind: "cache" }],
    },
    {
      id: "container:kafka",
      name: "Kafka",
      kind: "kafka",
      resources: [
        { id: "res:kafka:order", containerId: "container:kafka", name: "Order 1", kind: "topic" },
        { id: "res:kafka:audit", containerId: "container:kafka", name: "Audit", kind: "topic" },
      ],
    },
    {
      id: "container:pg",
      name: "PostgreSQL",
      kind: "postgres",
      resources: [
        { id: "res:pg:outbox", containerId: "container:pg", name: "Outbox", kind: "table" },
        { id: "res:pg:inbox", containerId: "container:pg", name: "Inbox", kind: "table" },
      ],
    },
  ],
  edges: [
    { id: "e1", from: "svc:a", to: "res:redis:a", kind: "cache", direction: "both", count: 10, source: "otlp" },
    { id: "e2", from: "svc:a", to: "res:kafka:order", kind: "queue", direction: "out", count: 5, source: "otlp" },
    { id: "e3", from: "res:kafka:order", to: "svc:b", kind: "queue", direction: "out", count: 5, source: "otlp" },
    { id: "e4", from: "svc:a", to: "res:pg:outbox", kind: "db", direction: "both", count: 8, source: "otlp" },
    { id: "e5", from: "svc:b", to: "res:pg:inbox", kind: "db", direction: "out", count: 4, source: "otlp" },
    { id: "e6", from: "svc:c", to: "res:kafka:audit", kind: "queue", direction: "out", count: 2, source: "otlp" },
  ],
};

test("returns full topology when focus target is null", () => {
  const result = filterTopologyByFocus(sampleTopology, null);
  assert.equal(result.services.length, 3);
  assert.equal(result.containers.length, 3);
  assert.equal(result.edges.length, 6);
});

test("focuses on a service and keeps only its direct resources and edges", () => {
  const result = filterTopologyByFocus(sampleTopology, {
    type: "service",
    id: "svc:a",
    label: "Service A",
  });

  assert.deepEqual(
    result.services.map((s) => s.id),
    ["svc:a"]
  );
  assert.deepEqual(
    result.containers.map((c) => c.id),
    ["container:redis", "container:kafka", "container:pg"]
  );
  assert.deepEqual(
    result.containers.flatMap((c) => c.resources.map((r) => r.id)),
    ["res:redis:a", "res:kafka:order", "res:pg:outbox"]
  );
  assert.deepEqual(
    result.edges.map((e) => e.id),
    ["e1", "e2", "e4"]
  );
});

test("focuses on a shared resource and keeps all connected services", () => {
  const result = filterTopologyByFocus(sampleTopology, {
    type: "resource",
    id: "res:kafka:order",
    label: "Kafka / Order 1",
  });

  assert.deepEqual(
    result.services.map((s) => s.id),
    ["svc:a", "svc:b"]
  );
  assert.deepEqual(
    result.containers.map((c) => c.id),
    ["container:kafka"]
  );
  assert.deepEqual(
    result.containers[0].resources.map((r) => r.id),
    ["res:kafka:order"]
  );
  assert.deepEqual(
    result.edges.map((e) => e.id),
    ["e2", "e3"]
  );
});

test("falls back to full topology when focused id does not exist", () => {
  const result = filterTopologyByFocus(sampleTopology, {
    type: "service",
    id: "svc:missing",
    label: "Missing",
  });
  assert.equal(result.services.length, 3);
});
