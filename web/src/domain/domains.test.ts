import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDomainView,
  extractDomains,
  getStaleServiceIds,
  isCollapsedDomainNodeId,
} from "./domains.ts";
import type { Topology } from "./types.ts";

const sampleTopology: Topology = {
  schemaVersion: "1.0.0",
  services: [
    { id: "svc:orders", name: "Orders", domain: "commerce", source: "otlp", hasSnapshot: false, lastSeen: "2026-12-16T20:00:00Z" },
    { id: "svc:cart", name: "Cart", domain: "commerce", source: "otlp", hasSnapshot: false, lastSeen: "2026-12-16T20:05:00Z" },
    { id: "svc:billing", name: "Billing", domain: "finance", source: "otlp", hasSnapshot: false, lastSeen: "2026-12-14T10:00:00Z" },
  ],
  containers: [
    {
      id: "container:kafka",
      name: "Kafka",
      kind: "kafka",
      resources: [
        { id: "res:container:kafka:orders", containerId: "container:kafka", name: "orders", kind: "topic" },
      ],
    },
  ],
  edges: [
    { id: "e1", from: "svc:cart", to: "svc:orders", kind: "http", direction: "out", count: 10, source: "otlp" },
    { id: "e2", from: "svc:orders", to: "res:container:kafka:orders", kind: "queue", direction: "out", count: 5, source: "otlp" },
    { id: "e3", from: "res:container:kafka:orders", to: "svc:billing", kind: "queue", direction: "out", count: 5, source: "otlp" },
  ],
};

test("extractDomains groups services by domain sorted by size", () => {
  const domains = extractDomains(sampleTopology.services);
  assert.deepEqual(domains, [
    { name: "commerce", serviceCount: 2 },
    { name: "finance", serviceCount: 1 },
  ]);
});

test("getStaleServiceIds detects ghost services outside selected time window", () => {
  const now = Date.parse("2026-12-16T20:10:00Z");
  const stale15m = getStaleServiceIds(sampleTopology.services, "15m", now);
  assert.equal(stale15m.has("svc:billing"), true);
  assert.equal(stale15m.has("svc:orders"), false);

  const staleAll = getStaleServiceIds(sampleTopology.services, "all", now);
  assert.equal(staleAll.size, 0);
});

test("applyDomainView collapses a domain into an aggregate block and hides internal edges", () => {
  const collapsed = applyDomainView(sampleTopology, {
    activeDomain: null,
    collapsedDomains: new Set(["commerce"]),
  });

  assert.equal(collapsed.services.length, 2);
  const groupNode = collapsed.services.find((s) => isCollapsedDomainNodeId(s.id));
  assert.ok(groupNode);
  assert.equal(groupNode?.id, "domain:commerce");
  assert.match(groupNode?.name ?? "", /2 services/);

  // Internal edge svc:cart -> svc:orders is hidden; external edge to Kafka is remapped to domain:commerce
  assert.equal(collapsed.edges.length, 2);
  assert.ok(collapsed.edges.some((e) => e.from === "domain:commerce" && e.to === "res:container:kafka:orders"));
});

test("applyDomainView drills into activeDomain and prunes unrelated services", () => {
  const drilled = applyDomainView(sampleTopology, {
    activeDomain: "finance",
    collapsedDomains: new Set(),
  });
  assert.deepEqual(
    drilled.services.map((s) => s.id),
    ["svc:billing"],
  );
  assert.equal(drilled.edges.length, 1);
  assert.equal(drilled.containers.length, 1);
});

test("applyDomainView retains directly-referenced containers with empty resources while pruning unrelated containers", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:ledger", name: "Ledger", domain: "core-ledger", source: "k8s", hasSnapshot: false, lastSeen: "2026-12-16T20:00:00Z" },
      { id: "svc:notify", name: "Notify", domain: "notifications", source: "k8s", hasSnapshot: false, lastSeen: "2026-12-16T20:00:00Z" },
    ],
    containers: [
      { id: "container:postgres", name: "PostgreSQL", kind: "postgres", resources: [] },
      { id: "container:redis", name: "Redis", kind: "redis", resources: [] },
      {
        id: "container:kafka",
        name: "Kafka",
        kind: "kafka",
        resources: [
          { id: "res:container:kafka:alerts", containerId: "container:kafka", name: "alerts", kind: "topic" },
        ],
      },
    ],
    edges: [
      { id: "e1", from: "svc:ledger", to: "container:postgres", kind: "db", direction: "out", count: 4, source: "k8s" },
      { id: "e2", from: "svc:notify", to: "container:redis", kind: "cache", direction: "out", count: 2, source: "k8s" },
      { id: "e3", from: "svc:notify", to: "res:container:kafka:alerts", kind: "queue", direction: "out", count: 1, source: "k8s" },
    ],
  };

  const drilled = applyDomainView(topo, {
    activeDomain: "core-ledger",
    collapsedDomains: new Set(),
  });

  assert.deepEqual(drilled.services.map((s) => s.id), ["svc:ledger"]);
  assert.deepEqual(drilled.containers.map((c) => c.id), ["container:postgres"]);
  assert.deepEqual(drilled.containers[0].resources, []);
  assert.deepEqual(drilled.edges.map((e) => e.id), ["e1"]);
});
