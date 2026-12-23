import assert from "node:assert/strict";
import test from "node:test";
import { computeBlastRadius } from "./blastRadius.ts";
import type { Topology } from "./types.ts";

const topo: Topology = {
  schemaVersion: "1.0.0",
  services: [
    { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
  ],
  containers: [
    {
      id: "container:kafka",
      name: "Kafka",
      kind: "kafka",
      resources: [{ id: "res:kafka:order", containerId: "container:kafka", name: "Order 1", kind: "topic" }],
    },
    {
      id: "container:pg",
      name: "PostgreSQL",
      kind: "postgres",
      resources: [{ id: "res:pg:outbox", containerId: "container:pg", name: "Outbox", kind: "table" }],
    },
  ],
  edges: [
    { id: "e1", from: "svc:a", to: "res:kafka:order", kind: "queue", protocol: "Kafka", direction: "out", count: 5, source: "otlp" },
    { id: "e2", from: "res:kafka:order", to: "svc:b", kind: "queue", protocol: "Kafka", direction: "out", count: 5, source: "otlp" },
    { id: "e3", from: "svc:a", to: "res:pg:outbox", kind: "db", protocol: "PostgreSQL", direction: "both", count: 8, source: "otlp" },
  ],
};

test("computes cross-service blast radius via shared Kafka topic", () => {
  const br = computeBlastRadius(topo, "svc:a");
  assert.equal(br.directResourceIds.length, 2);
  assert.equal(br.affectedServices.length, 1);
  assert.equal(br.affectedServices[0].service.id, "svc:b");
  assert.equal(br.affectedServices[0].via, "Kafka / Order 1");
  assert.deepEqual(br.protocols, ["Kafka", "PostgreSQL"]);
  assert.equal(br.totalImpactedCount, 3);
});

test("computes blast radius for a shared infrastructure resource", () => {
  const br = computeBlastRadius(topo, "res:kafka:order");
  assert.deepEqual(
    br.affectedServices.map((x) => x.service.id),
    ["svc:a", "svc:b"]
  );
  assert.deepEqual(br.protocols, ["Kafka"]);
});
