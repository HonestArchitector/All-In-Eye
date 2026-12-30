import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { boardToTopology } from "./boardTopology.ts";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import type { DraftOverlay, Topology } from "./types.ts";

function makeBoard(overrides: Partial<DraftOverlay>): DraftOverlay {
  return {
    id: "b-heur",
    name: "Heuristics Board",
    mode: "standalone",
    removedEdges: [],
    addedContainers: [],
    addedNodes: [],
    addedEdges: [],
    notes: [],
    ...overrides,
  };
}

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

  it("does not run board-only resilience detectors when board is omitted", () => {
    const now = "2026-01-01T00:00:00Z";
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:client", name: "client", source: "manual", hasSnapshot: false, lastSeen: now },
        { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: now },
      ],
      containers: [
        {
          id: "c:pg",
          name: "PG",
          kind: "postgres",
          resources: [{ id: "r:tbl", containerId: "c:pg", name: "orders", kind: "table" }],
        },
      ],
      edges: [
        { id: "e1", from: "svc:client", to: "svc:api", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:api", to: "r:tbl", kind: "db", direction: "out", count: 1, source: "manual" },
      ],
    };
    const findings = analyzeClientHeuristics(topo);
    assert.equal(findings.filter((f) => f.kind === "single_point_of_failure").length, 0);
    assert.equal(findings.filter((f) => f.kind === "hot_shard_risk").length, 0);
    assert.equal(findings.filter((f) => f.kind === "single_az_exposure").length, 0);
  });

  it("detects single_point_of_failure with exemptions for replicas, entry, dlq, replica role, and redundant router targets", () => {
    const board = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PostgreSQL", kind: "postgres", x: 600, y: 0, w: 220, h: 160 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 600, y: 200, w: 220, h: 120 },
      ],
      addedNodes: [
        {
          id: "n:client",
          name: "Client",
          kind: "service",
          presetId: "client",
          x: 0,
          y: 0,
          simProfile: { replicas: 1 },
        },
        {
          id: "n:api",
          name: "Orders API",
          kind: "service",
          x: 200,
          y: 0,
          simProfile: { replicas: 1 },
        },
        {
          id: "n:db",
          name: "orders_tbl",
          kind: "table",
          containerId: "c:pg",
          x: 620,
          y: 40,
          simProfile: { replicas: 1, role: "primary" },
        },
        {
          id: "n:db-rep",
          name: "orders_replica",
          kind: "table",
          containerId: "c:pg",
          x: 620,
          y: 100,
          simProfile: { replicas: 1, role: "replica" },
        },
        {
          id: "n:db-ha",
          name: "payments_tbl",
          kind: "table",
          containerId: "c:pg",
          x: 620,
          y: 140,
          simProfile: { replicas: 2, role: "primary" },
        },
        {
          id: "n:dlq",
          name: "orders.dlq",
          kind: "queue",
          containerId: "c:kafka",
          presetId: "dlq",
          x: 620,
          y: 240,
          simProfile: { replicas: 1 },
        },
        {
          id: "n:lb",
          name: "LB",
          kind: "service",
          presetId: "load-balancer",
          x: 0,
          y: 300,
          simProfile: { replicas: 2 },
        },
        {
          id: "n:az1-api",
          name: "API AZ-1",
          kind: "service",
          x: 250,
          y: 260,
          simProfile: { replicas: 1 },
        },
        {
          id: "n:az2-api",
          name: "API AZ-2",
          kind: "service",
          x: 250,
          y: 340,
          simProfile: { replicas: 1 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:client", to: "n:api", kind: "http", direction: "out" },
        { id: "e2", from: "n:api", to: "n:db", kind: "db", direction: "out" },
        { id: "e3", from: "n:api", to: "n:db-ha", kind: "db", direction: "out" },
        { id: "e4", from: "n:db", to: "n:db-rep", kind: "replication", direction: "out" },
        { id: "e5", from: "n:api", to: "n:dlq", kind: "queue", direction: "out" },
        { id: "e6", from: "n:lb", to: "n:az1-api", kind: "http", direction: "out" },
        { id: "e7", from: "n:lb", to: "n:az2-api", kind: "http", direction: "out" },
      ],
    });

    const topo = boardToTopology(board);
    const spofs = analyzeClientHeuristics(topo, board).filter(
      (f) => f.kind === "single_point_of_failure"
    );
    const spofNodeIds = new Set(spofs.flatMap((f) => f.nodeIds));

    assert.ok(spofNodeIds.has("n:api"), "single-replica API in chain should be SPOF");
    assert.ok(spofNodeIds.has("n:db"), "single-replica primary DB should be SPOF");
    assert.ok(!spofNodeIds.has("n:client"), "entry client must not be SPOF");
    assert.ok(!spofNodeIds.has("n:db-rep"), "replica role node must not be SPOF");
    assert.ok(!spofNodeIds.has("n:db-ha"), "multi-replica DB must not be SPOF");
    assert.ok(!spofNodeIds.has("n:dlq"), "DLQ preset must not be SPOF");
    assert.ok(!spofNodeIds.has("n:az1-api"), "node behind multi-target router must not be SPOF");
    assert.ok(!spofNodeIds.has("n:az2-api"), "node behind multi-target router must not be SPOF");

    const dbSpof = spofs.find((f) => f.nodeIds.includes("n:db"));
    assert.equal(dbSpof?.confidence, 0.88);
    assert.deepEqual(dbSpof?.edgeIds, ["e2"]);
  });

  it("detects hot_shard_risk when shards > 1 and hotShardSkew >= 0.5", () => {
    const skewedBoard = makeBoard({
      addedNodes: [
        {
          id: "n:hot-db",
          name: "Orders Sharded",
          kind: "database",
          x: 0,
          y: 0,
          simProfile: { shards: 4, hotShardSkew: 0.75 },
        },
        {
          id: "n:mid-db",
          name: "Events Sharded",
          kind: "database",
          x: 200,
          y: 0,
          simProfile: { shards: 2, hotShardSkew: 0.5 },
        },
        {
          id: "n:even-db",
          name: "Users Sharded",
          kind: "database",
          x: 400,
          y: 0,
          simProfile: { shards: 4, hotShardSkew: 0.49 },
        },
        {
          id: "n:single-db",
          name: "Unsharded DB",
          kind: "database",
          x: 600,
          y: 0,
          simProfile: { shards: 1, hotShardSkew: 0.9 },
        },
      ],
    });

    const findings = analyzeClientHeuristics(boardToTopology(skewedBoard), skewedBoard).filter(
      (f) => f.kind === "hot_shard_risk"
    );
    assert.equal(findings.length, 2);

    const hot = findings.find((f) => f.nodeIds.includes("n:hot-db"));
    assert.equal(hot?.confidence, 0.92);
    assert.ok(hot?.fact.includes("75%"));
    assert.ok(hot?.fact.includes("25%"));

    const mid = findings.find((f) => f.nodeIds.includes("n:mid-db"));
    assert.equal(mid?.confidence, 0.8);
    assert.ok(mid?.fact.includes("50%"));
  });

  it("detects single_az_exposure case-insensitively and ignores entry nodes or < 2 zoned nodes", () => {
    const singleAz = makeBoard({
      addedNodes: [
        { id: "n:client", name: "Client", kind: "service", presetId: "client", zone: "AZ-2", x: 0, y: 0 },
        { id: "n:api", name: "API", kind: "service", zone: "az-1", x: 200, y: 0 },
        { id: "n:worker", name: "Worker", kind: "service", zone: "AZ-1", x: 200, y: 120 },
      ],
    });
    const f1 = analyzeClientHeuristics(boardToTopology(singleAz), singleAz).filter(
      (f) => f.kind === "single_az_exposure"
    );
    assert.equal(f1.length, 1);
    assert.equal(f1[0].id, "finding:single_az_exposure:summary");
    assert.equal(f1[0].confidence, 0.78);
    assert.deepEqual(f1[0].nodeIds, ["n:api", "n:worker"]);

    const multiAz = makeBoard({
      addedNodes: [
        { id: "n:api1", name: "API-1", kind: "service", zone: "AZ-1", x: 0, y: 0 },
        { id: "n:api2", name: "API-2", kind: "service", zone: "AZ-2", x: 200, y: 0 },
      ],
    });
    assert.equal(
      analyzeClientHeuristics(boardToTopology(multiAz), multiAz).filter(
        (f) => f.kind === "single_az_exposure"
      ).length,
      0
    );

    const oneZoned = makeBoard({
      addedNodes: [
        { id: "n:client", name: "Client", kind: "service", presetId: "client", zone: "AZ-1", x: 0, y: 0 },
        { id: "n:api", name: "API", kind: "service", zone: "AZ-1", x: 200, y: 0 },
      ],
    });
    assert.equal(
      analyzeClientHeuristics(boardToTopology(oneZoned), oneZoned).filter(
        (f) => f.kind === "single_az_exposure"
      ).length,
      0
    );
  });

  it("QA-3: exempts a container whose resources are all replicas from SPOF", () => {
    const board = makeBoard({
      addedContainers: [
        { id: "c:pg-rep", name: "PG Replica", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "n:api", name: "API", kind: "service", x: 0, y: 0, simProfile: { replicas: 2 } },
        {
          id: "n:rep-tbl",
          name: "orders_rep",
          kind: "table",
          containerId: "c:pg-rep",
          x: 320,
          y: 40,
          simProfile: { replicas: 1, role: "replica" },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:api", to: "c:pg-rep", kind: "db", direction: "out" },
      ],
    });
    const spofs = analyzeClientHeuristics(boardToTopology(board), board).filter(
      (f) => f.kind === "single_point_of_failure"
    );
    assert.ok(!spofs.some((f) => f.nodeIds.includes("c:pg-rep")));
  });

  it("QA-4: single bidirectional edge between two leaf services does not flag either as SPOF", () => {
    const board = makeBoard({
      addedNodes: [
        { id: "n:a", name: "Service A", kind: "service", x: 0, y: 0, simProfile: { replicas: 1 } },
        { id: "n:b", name: "Service B", kind: "service", x: 240, y: 0, simProfile: { replicas: 1 } },
      ],
      addedEdges: [
        { id: "e:ab", from: "n:a", to: "n:b", kind: "http", direction: "both" },
      ],
    });
    const spofs = analyzeClientHeuristics(boardToTopology(board), board).filter(
      (f) => f.kind === "single_point_of_failure"
    );
    assert.equal(spofs.length, 0);
  });

  it("QA-5: single container and child resource inheriting same zone are not double-counted for single_az_exposure", () => {
    const board = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", zone: "AZ-1", x: 200, y: 0, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "n:tbl", name: "orders", kind: "table", containerId: "c:pg", x: 220, y: 40 },
      ],
    });
    const singleAz = analyzeClientHeuristics(boardToTopology(board), board).filter(
      (f) => f.kind === "single_az_exposure"
    );
    assert.equal(singleAz.length, 0);
  });
});
