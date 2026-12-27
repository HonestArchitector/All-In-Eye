import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import type { Topology } from "./types.ts";

describe("analyzeClientHeuristics", () => {
  it("detects shared_db_table, orphan_resource, distributed_cycle, and high_blast_radius", () => {
    const now = "2026-01-01T00:00:00Z";
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:orders", name: "orders", source: "compose", hasSnapshot: false, lastSeen: now },
        { id: "svc:billing", name: "billing", source: "compose", hasSnapshot: false, lastSeen: now },
        { id: "svc:notify", name: "notify", source: "compose", hasSnapshot: false, lastSeen: now },
      ],
      containers: [
        {
          id: "container:postgres",
          name: "PostgreSQL",
          kind: "postgres",
          resources: [
            { id: "res:pg:orders", containerId: "container:postgres", name: "orders_tbl", kind: "table" },
          ],
        },
        {
          id: "container:kafka",
          name: "Kafka",
          kind: "kafka",
          resources: [
            { id: "res:kafka:audit", containerId: "container:kafka", name: "audit-events", kind: "topic" },
          ],
        },
        {
          id: "container:redis",
          name: "Redis",
          kind: "redis",
          resources: [],
        },
      ],
      edges: [
        // Two explicit writers to shared table -> shared_db_table + resource high_blast_radius
        {
          id: "e:orders-tbl",
          from: "svc:orders",
          to: "res:pg:orders",
          kind: "db",
          direction: "out",
          operations: ["INSERT orders_tbl"],
          count: 1,
          source: "compose",
        },
        {
          id: "e:billing-tbl",
          from: "svc:billing",
          to: "res:pg:orders",
          kind: "db",
          direction: "out",
          operations: ["UPDATE orders_tbl"],
          count: 1,
          source: "compose",
        },
        // Topic with producer only -> orphan_resource
        {
          id: "e:orders-audit",
          from: "svc:orders",
          to: "res:kafka:audit",
          kind: "queue",
          direction: "out",
          count: 1,
          source: "compose",
        },
        // Direct cycle between orders <-> billing -> distributed_cycle
        {
          id: "e:orders-billing",
          from: "svc:orders",
          to: "svc:billing",
          kind: "http",
          direction: "out",
          count: 1,
          source: "compose",
        },
        {
          id: "e:billing-orders",
          from: "svc:billing",
          to: "svc:orders",
          kind: "http",
          direction: "out",
          count: 1,
          source: "compose",
        },
        // Two services connected directly to Redis container -> container-level high_blast_radius
        {
          id: "e:orders-redis",
          from: "svc:orders",
          to: "container:redis",
          kind: "cache",
          direction: "out",
          count: 1,
          source: "compose",
        },
        {
          id: "e:notify-redis",
          from: "svc:notify",
          to: "container:redis",
          kind: "cache",
          direction: "out",
          count: 1,
          source: "compose",
        },
      ],
    };

    const findings = analyzeClientHeuristics(topo);
    const kinds = new Set(findings.map((f) => f.kind));

    assert.ok(kinds.has("shared_db_table"));
    assert.ok(kinds.has("orphan_resource"));
    assert.ok(kinds.has("distributed_cycle"));
    assert.ok(kinds.has("high_blast_radius"));

    const sharedTable = findings.find((f) => f.id === "finding:shared_db_table:res:pg:orders");
    assert.equal(sharedTable?.confidence, 0.92);
    assert.equal(sharedTable?.confidenceLevel, "high");

    const orphanTopic = findings.find((f) => f.id === "finding:orphan_resource:res:kafka:audit");
    assert.ok(orphanTopic?.fact.includes("0 observed consumers"));

    const containerBlast = findings.find((f) => f.id === "finding:high_blast_radius:container:redis");
    assert.ok(containerBlast);
    assert.ok(containerBlast.fact.includes("notify"));
    assert.ok(containerBlast.fact.includes("orders"));

    // Verify deterministic sorting by kind, then descending confidence, then id
    for (let i = 1; i < findings.length; i += 1) {
      const prev = findings[i - 1];
      const curr = findings[i];
      if (prev.kind === curr.kind) {
        assert.ok(prev.confidence >= curr.confidence);
      } else {
        assert.ok(prev.kind.localeCompare(curr.kind) < 0);
      }
    }
  });

  it("caps DFS work and findings on a dense 14-node clique (completes in < 500 ms)", () => {
    const now = "2026-01-01T00:00:00Z";
    const services = Array.from({ length: 14 }, (_, i) => ({
      id: `svc:n${String(i).padStart(2, "0")}`,
      name: `n${i}`,
      source: "compose" as const,
      hasSnapshot: false,
      lastSeen: now,
    }));
    const edges = [];
    for (let i = 0; i < services.length; i += 1) {
      for (let j = 0; j < services.length; j += 1) {
        if (i === j) continue;
        edges.push({
          id: `e:${i}:${j}`,
          from: services[i].id,
          to: services[j].id,
          kind: "http" as const,
          direction: "out" as const,
          count: 1,
          source: "compose" as const,
        });
      }
    }

    const startedAt = performance.now();
    const findings = analyzeClientHeuristics({
      schemaVersion: "1.0.0",
      services,
      containers: [],
      edges,
    });
    const elapsedMs = performance.now() - startedAt;

    assert.ok(elapsedMs < 500, `Expected < 500 ms, took ${elapsedMs.toFixed(1)} ms`);
    assert.ok(
      findings.filter((f) => f.kind === "distributed_cycle").length <= 200,
      `Expected <= 200 cycle findings, got ${findings.filter((f) => f.kind === "distributed_cycle").length}`
    );
  });

  it("does not emit a fake cycle from a single bidirectional edge", () => {
    const now = "2026-01-01T00:00:00Z";
    const findings = analyzeClientHeuristics({
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "a", source: "compose", hasSnapshot: false, lastSeen: now },
        { id: "svc:b", name: "b", source: "compose", hasSnapshot: false, lastSeen: now },
      ],
      containers: [],
      edges: [
        {
          id: "e:ab",
          from: "svc:a",
          to: "svc:b",
          kind: "http",
          direction: "both",
          count: 1,
          source: "compose",
        },
      ],
    });
    assert.equal(findings.filter((f) => f.kind === "distributed_cycle").length, 0);
  });

  it("excludes opaque database resources from shared_db_table", () => {
    const now = "2026-01-01T00:00:00Z";
    const findings = analyzeClientHeuristics({
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "a", source: "otlp", hasSnapshot: false, lastSeen: now },
        { id: "svc:b", name: "b", source: "otlp", hasSnapshot: false, lastSeen: now },
      ],
      containers: [
        {
          id: "container:postgres:db:app",
          name: "PostgreSQL (db/app)",
          kind: "postgres",
          resources: [
            { id: "res:container:postgres:db:app:app", containerId: "container:postgres:db:app", name: "app", kind: "database" },
          ],
        },
      ],
      edges: [
        {
          id: "e1",
          from: "svc:a",
          to: "res:container:postgres:db:app:app",
          kind: "db",
          direction: "out",
          operations: ["INSERT"],
          count: 1,
          source: "otlp",
        },
        {
          id: "e2",
          from: "svc:b",
          to: "res:container:postgres:db:app:app",
          kind: "db",
          direction: "out",
          operations: ["UPDATE"],
          count: 1,
          source: "otlp",
        },
      ],
    });
    assert.equal(findings.filter((f) => f.kind === "shared_db_table").length, 0);
  });

  it("emits a grouped unowned_service finding excluding synthetic ingress nodes", () => {
    const now = "2026-01-01T00:00:00Z";
    const findings = analyzeClientHeuristics({
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:owned", name: "owned-api", owner: "platform", source: "otlp", hasSnapshot: false, lastSeen: now },
        { id: "svc:a", name: "alpha", source: "otlp", hasSnapshot: false, lastSeen: now },
        { id: "svc:b", name: "beta", owner: "  ", source: "k8s", hasSnapshot: false, lastSeen: now },
        { id: "svc:ingress-gw", name: "Ingress: gw", source: "k8s", hasSnapshot: false, lastSeen: now },
      ],
      containers: [],
      edges: [],
    });
    const unowned = findings.filter((f) => f.kind === "unowned_service");
    assert.equal(unowned.length, 1);
    assert.equal(unowned[0].title, "Unowned Services (2 of 3)");
    assert.equal(unowned[0].confidenceLevel, "medium");
    assert.deepEqual(unowned[0].nodeIds, ["svc:a", "svc:b"]);

    const ownedOnly = analyzeClientHeuristics({
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:owned", name: "owned-api", owner: "platform", source: "otlp", hasSnapshot: false, lastSeen: now },
        { id: "svc:ingress-gw", name: "Ingress: gw", source: "k8s", hasSnapshot: false, lastSeen: now },
      ],
      containers: [],
      edges: [],
    });
    assert.equal(ownedOnly.filter((f) => f.kind === "unowned_service").length, 0);
  });
});
