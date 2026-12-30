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

  it("omits retry_storm_risk, timeout_cascade, and dual_write_hazard when board is omitted", () => {
    const now = "2026-01-01T00:00:00Z";
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "A", source: "manual", hasSnapshot: false, lastSeen: now },
        { id: "svc:b", name: "B", source: "manual", hasSnapshot: false, lastSeen: now },
        { id: "svc:c", name: "C", source: "manual", hasSnapshot: false, lastSeen: now },
        { id: "svc:d", name: "D", source: "manual", hasSnapshot: false, lastSeen: now },
      ],
      containers: [
        {
          id: "c:pg",
          name: "PG",
          kind: "postgres",
          resources: [{ id: "r:orders", containerId: "c:pg", name: "orders", kind: "table" }],
        },
        {
          id: "c:kafka",
          name: "Kafka",
          kind: "kafka",
          resources: [{ id: "r:events", containerId: "c:kafka", name: "events", kind: "topic" }],
        },
      ],
      edges: [
        { id: "e1", from: "svc:a", to: "svc:b", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:b", to: "svc:c", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e3", from: "svc:c", to: "svc:d", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e4", from: "svc:a", to: "r:orders", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "manual" },
        { id: "e5", from: "svc:a", to: "r:events", kind: "queue", direction: "out", operations: ["publish"], count: 1, source: "manual" },
      ],
    };
    const findings = analyzeClientHeuristics(topo);
    assert.equal(findings.filter((f) => f.kind === "retry_storm_risk").length, 0);
    assert.equal(findings.filter((f) => f.kind === "timeout_cascade").length, 0);
    assert.equal(findings.filter((f) => f.kind === "dual_write_hazard").length, 0);
  });

  describe("retry_storm_risk", () => {
    it("flags single-edge unbounded retries and respects CB, budget, maxAttempts, and async exemptions", () => {
      const board = makeBoard({
        addedNodes: [
          { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
          { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
          { id: "s:d", name: "D", kind: "service", x: 600, y: 0 },
          { id: "s:e", name: "E", kind: "service", x: 800, y: 0 },
          { id: "s:f", name: "F", kind: "service", x: 1000, y: 0 },
          { id: "s:g", name: "G", kind: "service", x: 1200, y: 0 },
          { id: "s:h", name: "H", kind: "service", x: 1400, y: 0 },
          { id: "s:i", name: "I", kind: "service", x: 1600, y: 0 },
          { id: "s:j", name: "J", kind: "service", x: 1800, y: 0 },
          { id: "s:k", name: "K", kind: "service", x: 2000, y: 0 },
        ],
        addedEdges: [
          // Flagged: maxAttempts 2, no budget -> confidence 0.8
          { id: "e:r2", from: "s:a", to: "s:b", kind: "http", sync: true, resilience: { retry: { maxAttempts: 2 } } },
          // Flagged: maxAttempts 3, budget 0.5 (> 0.3) -> confidence 0.9
          { id: "e:r3", from: "s:c", to: "s:d", kind: "http", sync: true, resilience: { retry: { maxAttempts: 3, budgetFraction: 0.5 } } },
          // Safe: circuit breaker enabled
          {
            id: "e:cb",
            from: "s:e",
            to: "s:f",
            kind: "http",
            sync: true,
            resilience: { retry: { maxAttempts: 3 }, circuitBreaker: { enabled: true } },
          },
          // Safe: budget <= 0.3
          { id: "e:budget", from: "s:g", to: "s:h", kind: "http", sync: true, resilience: { retry: { maxAttempts: 3, budgetFraction: 0.3 } } },
          // Safe: maxAttempts 0
          { id: "e:r0", from: "s:h", to: "s:i", kind: "http", sync: true, resilience: { retry: { maxAttempts: 0 } } },
          // Safe: maxAttempts 1 single-hop (disconnected from other retrying edges)
          { id: "e:r1", from: "s:j", to: "s:k", kind: "http", sync: true, resilience: { retry: { maxAttempts: 1 } } },
          // Safe: async edge
          { id: "e:async", from: "s:f", to: "s:g", kind: "queue", sync: false, resilience: { retry: { maxAttempts: 4 } } },
        ],
      });

      const findings = analyzeClientHeuristics(boardToTopology(board), board).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      assert.equal(findings.length, 2);

      const f3 = findings.find((f) => f.id === "finding:retry_storm_risk:edge:e:r3");
      assert.ok(f3);
      assert.equal(f3.confidence, 0.9);
      assert.equal(f3.confidenceLevel, "high");

      const f2 = findings.find((f) => f.id === "finding:retry_storm_risk:edge:e:r2");
      assert.ok(f2);
      assert.equal(f2.confidence, 0.8);
      assert.ok(f2.fact.includes("3x"));
    });

    it("detects nested 2-hop retry chains (4x and 9x), deduplicates into 1 chain finding, and lets CB break chains", () => {
      // 1x -> 1x => 2 * 2 = 4x (confidence 0.85)
      const chain4x = makeBoard({
        addedNodes: [
          { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
          { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
        ],
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, resilience: { retry: { maxAttempts: 1 } } },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true, resilience: { retry: { maxAttempts: 1 } } },
        ],
      });
      const f4 = analyzeClientHeuristics(boardToTopology(chain4x), chain4x).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      assert.equal(f4.length, 1);
      assert.equal(f4[0].id, "finding:retry_storm_risk:chain:e1|e2");
      assert.equal(f4[0].confidence, 0.85);
      assert.ok(f4[0].fact.includes("~4x"));

      // 2x -> 2x => 3 * 3 = 9x (confidence 0.94, single deduplicated chain finding, not 2 single-edge findings)
      const chain9x = makeBoard({
        addedNodes: [
          { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
          { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
        ],
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, resilience: { retry: { maxAttempts: 2 } } },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true, resilience: { retry: { maxAttempts: 2 } } },
        ],
      });
      const f9 = analyzeClientHeuristics(boardToTopology(chain9x), chain9x).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      assert.equal(f9.length, 1);
      assert.equal(f9[0].confidence, 0.94);
      assert.ok(f9[0].fact.includes("~9x"));

      // CB on middle/first hop breaks the chain -> 0 findings when hops have maxAttempts: 1
      const broken = makeBoard({
        ...chain4x,
        addedEdges: [
          {
            id: "e1",
            from: "s:a",
            to: "s:b",
            kind: "http",
            sync: true,
            resilience: { retry: { maxAttempts: 1 }, circuitBreaker: { enabled: true } },
          },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true, resilience: { retry: { maxAttempts: 1 } } },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(broken), broken).filter(
          (f) => f.kind === "retry_storm_risk"
        ).length,
        0
      );
    });

    it("terminates deterministically on cyclic retry graphs", () => {
      const cycle = makeBoard({
        addedNodes: [
          { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
        ],
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, resilience: { retry: { maxAttempts: 2 } } },
          { id: "e2", from: "s:b", to: "s:a", kind: "http", sync: true, resilience: { retry: { maxAttempts: 2 } } },
        ],
      });
      const r1 = analyzeClientHeuristics(boardToTopology(cycle), cycle).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      const r2 = analyzeClientHeuristics(boardToTopology(cycle), cycle).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      assert.equal(r1.length, 1);
      assert.equal(r1[0].id, "finding:retry_storm_risk:chain:e1|e2");
      assert.deepEqual(r1, r2);
    });

    it("detects non-start cycle in lollipop retry graph without dropping back-edge as single-edge finding", () => {
      const edges = [
        { id: "e1", from: "s:a", to: "s:b", kind: "http" as const, sync: true, resilience: { retry: { maxAttempts: 1 } } },
        { id: "e2", from: "s:b", to: "s:c", kind: "http" as const, sync: true, resilience: { retry: { maxAttempts: 1 } } },
        { id: "e3", from: "s:c", to: "s:d", kind: "http" as const, sync: true, resilience: { retry: { maxAttempts: 2 } } },
        { id: "e4", from: "s:d", to: "s:e", kind: "http" as const, sync: true, resilience: { retry: { maxAttempts: 2 } } },
        { id: "e5", from: "s:e", to: "s:c", kind: "http" as const, sync: true, resilience: { retry: { maxAttempts: 2 } } },
      ];
      const nodes = [
        { id: "s:a", name: "A", kind: "service" as const, x: 0, y: 0 },
        { id: "s:b", name: "B", kind: "service" as const, x: 200, y: 0 },
        { id: "s:c", name: "C", kind: "service" as const, x: 400, y: 0 },
        { id: "s:d", name: "D", kind: "service" as const, x: 600, y: 0 },
        { id: "s:e", name: "E", kind: "service" as const, x: 800, y: 0 },
      ];
      const fwd = makeBoard({ addedNodes: nodes, addedEdges: edges });
      const rev = makeBoard({ addedNodes: nodes, addedEdges: [...edges].reverse() });

      const rFwd = analyzeClientHeuristics(boardToTopology(fwd), fwd).filter(
        (f) => f.kind === "retry_storm_risk"
      );
      const rRev = analyzeClientHeuristics(boardToTopology(rev), rev).filter(
        (f) => f.kind === "retry_storm_risk"
      );

      assert.deepEqual(rFwd, rRev);
      const cycleFinding = rFwd.find((f) => f.id === "finding:retry_storm_risk:chain:e3|e4|e5");
      assert.ok(cycleFinding, `expected cycle finding in ${JSON.stringify(rFwd.map((f) => f.id))}`);
      assert.deepEqual(cycleFinding.edgeIds, ["e3", "e4", "e5"]);
      assert.ok(cycleFinding.fact.includes("C → D → E → C"));
      assert.ok(cycleFinding.fact.includes("~27x"));
      assert.ok(
        !rFwd.some((f) => f.id === "finding:retry_storm_risk:edge:e5"),
        "e5 must be covered by the cycle finding, not emitted as a standalone single-edge finding"
      );
    });
  });

  describe("timeout_cascade", () => {
    it("flags inverted, equal, and retry-inflated timeout hierarchies and accepts valid hierarchy", () => {
      const mkChain = (t1: number, t2: number, retries = 0) =>
        makeBoard({
          addedNodes: [
            { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
            { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
            { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
          ],
          addedEdges: [
            { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, timeoutMs: t1 },
            {
              id: "e2",
              from: "s:b",
              to: "s:c",
              kind: "http",
              sync: true,
              timeoutMs: t2,
              ...(retries > 0 ? { resilience: { retry: { maxAttempts: retries } } } : {}),
            },
          ],
        });

      const inverted = analyzeClientHeuristics(boardToTopology(mkChain(200, 500)), mkChain(200, 500)).filter(
        (f) => f.kind === "timeout_cascade"
      );
      assert.equal(inverted.length, 1);
      assert.equal(inverted[0].id, "finding:timeout_cascade:budget:e1:e2");
      assert.equal(inverted[0].confidence, 0.92);

      const equal = analyzeClientHeuristics(boardToTopology(mkChain(300, 300)), mkChain(300, 300)).filter(
        (f) => f.kind === "timeout_cascade"
      );
      assert.equal(equal.length, 1);
      assert.equal(equal[0].confidence, 0.88);

      const retryInflated = analyzeClientHeuristics(
        boardToTopology(mkChain(500, 200, 2)),
        mkChain(500, 200, 2)
      ).filter((f) => f.kind === "timeout_cascade");
      assert.equal(retryInflated.length, 1);
      assert.ok(retryInflated[0].fact.includes("600ms"));

      const valid = analyzeClientHeuristics(
        boardToTopology(mkChain(800, 200, 1)),
        mkChain(800, 200, 1)
      ).filter((f) => f.kind === "timeout_cascade");
      assert.equal(valid.length, 0);
    });

    it("pluralizes retry count correctly in inverted timeout budget findings", () => {
      const mkChain = (t1: number, t2: number, retries: number) =>
        makeBoard({
          addedNodes: [
            { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
            { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
            { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
          ],
          addedEdges: [
            { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, timeoutMs: t1 },
            {
              id: "e2",
              from: "s:b",
              to: "s:c",
              kind: "http",
              sync: true,
              timeoutMs: t2,
              resilience: { retry: { maxAttempts: retries } },
            },
          ],
        });

      const oneRetry = analyzeClientHeuristics(
        boardToTopology(mkChain(10000, 8500, 1)),
        mkChain(10000, 8500, 1)
      ).filter((f) => f.kind === "timeout_cascade");
      assert.equal(oneRetry.length, 1);
      assert.ok(oneRetry[0].fact.includes("1 retry"), `unexpected fact: ${oneRetry[0].fact}`);
      assert.ok(!oneRetry[0].fact.includes("1 retries"), `unexpected fact: ${oneRetry[0].fact}`);

      const twoRetries = analyzeClientHeuristics(
        boardToTopology(mkChain(10000, 8500, 2)),
        mkChain(10000, 8500, 2)
      ).filter((f) => f.kind === "timeout_cascade");
      assert.equal(twoRetries.length, 1);
      assert.ok(twoRetries[0].fact.includes("2 retries"), `unexpected fact: ${twoRetries[0].fact}`);
    });

    it("detects non-start cycle in unprotected sync chain (A → B → C → B) deterministically", () => {
      const nodes = [
        { id: "s:a", name: "A", kind: "service" as const, x: 0, y: 0 },
        { id: "s:b", name: "B", kind: "service" as const, x: 200, y: 0 },
        { id: "s:c", name: "C", kind: "service" as const, x: 400, y: 0 },
      ];
      const edges = [
        { id: "e1", from: "s:a", to: "s:b", kind: "http" as const, sync: true },
        { id: "e2", from: "s:b", to: "s:c", kind: "http" as const, sync: true },
        { id: "e3", from: "s:c", to: "s:b", kind: "http" as const, sync: true },
      ];
      const fwd = makeBoard({ addedNodes: nodes, addedEdges: edges });
      const rev = makeBoard({ addedNodes: nodes, addedEdges: [...edges].reverse() });

      const rFwd = analyzeClientHeuristics(boardToTopology(fwd), fwd).filter(
        (f) => f.kind === "timeout_cascade"
      );
      const rRev = analyzeClientHeuristics(boardToTopology(rev), rev).filter(
        (f) => f.kind === "timeout_cascade"
      );

      assert.deepEqual(rFwd, rRev);
      assert.equal(rFwd.length, 1);
      assert.equal(rFwd[0].id, "finding:timeout_cascade:chain:e1|e2|e3");
      assert.deepEqual(rFwd[0].edgeIds, ["e1", "e2", "e3"]);
      assert.ok(rFwd[0].fact.includes("A → B → C → B"));
    });

    it("flags unprotected deep sync chains (>= 3 hops), breaks on timeout/CB, and excludes entry/edge_cache", () => {
      const deep = makeBoard({
        addedNodes: [
          { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
          { id: "s:c", name: "C", kind: "service", x: 400, y: 0 },
          { id: "s:d", name: "D", kind: "service", x: 600, y: 0 },
        ],
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true },
          { id: "e3", from: "s:c", to: "s:d", kind: "http", sync: true },
        ],
      });
      const deepFindings = analyzeClientHeuristics(boardToTopology(deep), deep).filter(
        (f) => f.kind === "timeout_cascade"
      );
      assert.equal(deepFindings.length, 1);
      assert.equal(deepFindings[0].id, "finding:timeout_cascade:chain:e1|e2|e3");
      assert.equal(deepFindings[0].confidence, 0.82);

      // Broken by timeout
      const withTimeout = makeBoard({
        ...deep,
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true, timeoutMs: 500 },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true },
          { id: "e3", from: "s:c", to: "s:d", kind: "http", sync: true },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(withTimeout), withTimeout).filter(
          (f) => f.kind === "timeout_cascade"
        ).length,
        0
      );

      // Broken by CB
      const withCb = makeBoard({
        ...deep,
        addedEdges: [
          { id: "e1", from: "s:a", to: "s:b", kind: "http", sync: true },
          { id: "e2", from: "s:b", to: "s:c", kind: "http", sync: true, resilience: { circuitBreaker: { enabled: true } } },
          { id: "e3", from: "s:c", to: "s:d", kind: "http", sync: true },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(withCb), withCb).filter(
          (f) => f.kind === "timeout_cascade"
        ).length,
        0
      );

      // Excluded when starting from entry or ending in edge_cache
      const withEntryAndCache = makeBoard({
        addedNodes: [
          { id: "s:client", name: "Client", kind: "service", presetId: "client", x: 0, y: 0 },
          { id: "s:a", name: "A", kind: "service", x: 200, y: 0 },
          { id: "s:b", name: "B", kind: "service", x: 400, y: 0 },
          { id: "s:redis", name: "Redis", kind: "cache", x: 600, y: 0 },
        ],
        addedEdges: [
          { id: "e1", from: "s:client", to: "s:a", kind: "http", sync: true },
          { id: "e2", from: "s:a", to: "s:b", kind: "http", sync: true },
          { id: "e3", from: "s:b", to: "s:redis", kind: "cache", sync: true },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(withEntryAndCache), withEntryAndCache).filter(
          (f) => f.kind === "timeout_cascade"
        ).length,
        0
      );
    });

    it("flags unprotected external-api calls and clears when timeoutMs or CB is configured", () => {
      const unprotected = makeBoard({
        addedNodes: [
          { id: "s:pay", name: "Pay", kind: "service", x: 0, y: 0 },
          { id: "s:ext", name: "Stripe", kind: "endpoint", presetId: "external-api", x: 200, y: 0 },
        ],
        addedEdges: [{ id: "e1", from: "s:pay", to: "s:ext", kind: "http", sync: true }],
      });
      const f = analyzeClientHeuristics(boardToTopology(unprotected), unprotected).filter(
        (x) => x.kind === "timeout_cascade"
      );
      assert.equal(f.length, 1);
      assert.equal(f[0].id, "finding:timeout_cascade:external:e1");
      assert.equal(f[0].confidence, 0.86);

      const withTimeout = makeBoard({
        ...unprotected,
        addedEdges: [{ id: "e1", from: "s:pay", to: "s:ext", kind: "http", sync: true, timeoutMs: 250 }],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(withTimeout), withTimeout).filter(
          (x) => x.kind === "timeout_cascade"
        ).length,
        0
      );

      const withCb = makeBoard({
        ...unprotected,
        addedEdges: [
          {
            id: "e1",
            from: "s:pay",
            to: "s:ext",
            kind: "http",
            sync: true,
            resilience: { circuitBreaker: { enabled: true } },
          },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(withCb), withCb).filter(
          (x) => x.kind === "timeout_cascade"
        ).length,
        0
      );
    });
  });

  describe("dual_write_hazard", () => {
    it("flags PG + Kafka dual-write and exempts same-PG tables, Redis, DLQ, replica, and read-only search", () => {
      const dual = makeBoard({
        addedContainers: [
          { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
          { id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 160, w: 220, h: 120 },
        ],
        addedNodes: [
          { id: "s:ord", name: "Orders", kind: "service", x: 0, y: 0 },
          { id: "t:ord", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
          { id: "q:ev", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 340, y: 200 },
        ],
        addedEdges: [
          { id: "e1", from: "s:ord", to: "t:ord", kind: "db", label: "INSERT", direction: "out" },
          { id: "e2", from: "s:ord", to: "q:ev", kind: "queue", label: "publish", direction: "out" },
        ],
      });
      const df = analyzeClientHeuristics(boardToTopology(dual), dual).filter(
        (f) => f.kind === "dual_write_hazard"
      );
      assert.equal(df.length, 1);
      assert.equal(df[0].id, "finding:dual_write_hazard:s:ord");
      assert.equal(df[0].confidence, 0.9);

      // Safe: same PG container + Redis + DLQ + replica + read-only search
      const safe = makeBoard({
        addedContainers: [
          { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 160 },
          { id: "c:redis", name: "Redis", kind: "redis", x: 300, y: 200, w: 220, h: 120 },
        ],
        addedNodes: [
          { id: "s:ord", name: "Orders", kind: "service", x: 0, y: 0 },
          { id: "t:ord", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
          { id: "t:outbox", name: "outbox", kind: "table", containerId: "c:pg", x: 340, y: 100 },
          { id: "t:rep", name: "orders_rep", kind: "table", x: 600, y: 40, simProfile: { role: "replica" } },
          { id: "q:dlq", name: "orders.dlq", kind: "queue", presetId: "dlq", x: 600, y: 120 },
          { id: "d:search", name: "Search", kind: "database", presetId: "search-index", x: 600, y: 200 },
        ],
        addedEdges: [
          { id: "e1", from: "s:ord", to: "t:ord", kind: "db", label: "INSERT", direction: "out" },
          { id: "e2", from: "s:ord", to: "t:outbox", kind: "db", label: "INSERT", direction: "out" },
          { id: "e3", from: "s:ord", to: "c:redis", kind: "cache", label: "SET", direction: "out" },
          { id: "e4", from: "s:ord", to: "q:dlq", kind: "queue", label: "publish", direction: "out" },
          { id: "e5", from: "s:ord", to: "t:rep", kind: "db", label: "INSERT", direction: "out" },
          { id: "e6", from: "s:ord", to: "d:search", kind: "db", label: "query", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(safe), safe).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        0
      );
    });

    it("flags PG + Search INDEX write, loose Search + OLAP, and Kafka + RabbitMQ; ignores same Kafka and routers", () => {
      const searchWrite = makeBoard({
        addedContainers: [{ id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 }],
        addedNodes: [
          { id: "s:cat", name: "Catalog", kind: "service", x: 0, y: 0 },
          { id: "t:items", name: "items", kind: "table", containerId: "c:pg", x: 340, y: 40 },
          { id: "d:search", name: "Search", kind: "database", presetId: "search-index", x: 340, y: 160 },
        ],
        addedEdges: [
          { id: "e1", from: "s:cat", to: "t:items", kind: "db", label: "INSERT", direction: "out" },
          { id: "e2", from: "s:cat", to: "d:search", kind: "db", label: "INDEX", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(searchWrite), searchWrite).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        1
      );

      // Loose Search + loose OLAP (both placed inside draft:auto-container:postgres)
      const looseStores = makeBoard({
        addedNodes: [
          { id: "s:ing", name: "Ingest", kind: "service", x: 0, y: 0 },
          { id: "d:search", name: "Search", kind: "database", presetId: "search-index", x: 300, y: 0 },
          { id: "d:olap", name: "OLAP", kind: "database", presetId: "olap-store", x: 300, y: 120 },
        ],
        addedEdges: [
          { id: "e1", from: "s:ing", to: "d:search", kind: "db", label: "INDEX", direction: "out" },
          { id: "e2", from: "s:ing", to: "d:olap", kind: "db", label: "INSERT", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(looseStores), looseStores).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        1
      );

      // Same Kafka container (2 topics) -> safe
      const sameKafka = makeBoard({
        addedContainers: [{ id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 0, w: 220, h: 160 }],
        addedNodes: [
          { id: "s:pub", name: "Publisher", kind: "service", x: 0, y: 0 },
          { id: "q:t1", name: "t1", kind: "topic", containerId: "c:kafka", x: 340, y: 40 },
          { id: "q:t2", name: "t2", kind: "topic", containerId: "c:kafka", x: 340, y: 100 },
        ],
        addedEdges: [
          { id: "e1", from: "s:pub", to: "q:t1", kind: "queue", label: "publish", direction: "out" },
          { id: "e2", from: "s:pub", to: "q:t2", kind: "queue", label: "publish", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(sameKafka), sameKafka).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        0
      );

      // Kafka + RabbitMQ -> flagged
      const twoBrokers = makeBoard({
        addedContainers: [
          { id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 0, w: 220, h: 120 },
          { id: "c:rmq", name: "RabbitMQ", kind: "rabbitmq", x: 300, y: 160, w: 220, h: 120 },
        ],
        addedNodes: [
          { id: "s:pub", name: "Publisher", kind: "service", x: 0, y: 0 },
          { id: "q:k", name: "orders.topic", kind: "topic", containerId: "c:kafka", x: 340, y: 40 },
          { id: "q:r", name: "orders.queue", kind: "queue", containerId: "c:rmq", x: 340, y: 200 },
        ],
        addedEdges: [
          { id: "e1", from: "s:pub", to: "q:k", kind: "queue", label: "publish", direction: "out" },
          { id: "e2", from: "s:pub", to: "q:r", kind: "queue", label: "publish", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(twoBrokers), twoBrokers).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        1
      );

      // Router node ignored
      const routerCaller = makeBoard({
        addedContainers: [
          { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
          { id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 160, w: 220, h: 120 },
        ],
        addedNodes: [
          { id: "s:gw", name: "Gateway", kind: "service", presetId: "api-gateway", x: 0, y: 0 },
          { id: "t:ord", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
          { id: "q:ev", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 340, y: 200 },
        ],
        addedEdges: [
          { id: "e1", from: "s:gw", to: "t:ord", kind: "db", label: "INSERT", direction: "out" },
          { id: "e2", from: "s:gw", to: "q:ev", kind: "queue", label: "publish", direction: "out" },
        ],
      });
      assert.equal(
        analyzeClientHeuristics(boardToTopology(routerCaller), routerCaller).filter(
          (f) => f.kind === "dual_write_hazard"
        ).length,
        0
      );
    });
  });
});
