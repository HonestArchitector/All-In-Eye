import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildMergedDiffView, computeHeuristicsDelta, computeTopologyDiff } from "./diff.ts";
import { boardToTopology } from "./boardTopology.ts";
import type { DraftOverlay, Topology, TopologyDiff } from "./types.ts";

describe("buildMergedDiffView", () => {
  it("merges added, removed, and unchanged entities with accurate diff statuses", () => {
    const base: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: false },
        { id: "svc:old", name: "Old Worker", source: "otlp", hasSnapshot: false },
      ],
      containers: [
        {
          id: "cnt:kafka",
          name: "Kafka",
          kind: "kafka",
          resources: [
            { id: "res:orders", containerId: "cnt:kafka", name: "orders", kind: "topic" },
            { id: "res:legacy", containerId: "cnt:kafka", name: "legacy", kind: "topic" },
          ],
        },
      ],
      edges: [
        { id: "e1", from: "svc:a", to: "res:orders", kind: "queue", direction: "out", count: 1, source: "otlp" },
        { id: "e2", from: "res:legacy", to: "svc:old", kind: "queue", direction: "in", count: 1, source: "otlp" },
      ],
    };

    const target: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: false },
        { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: false },
      ],
      containers: [
        {
          id: "cnt:kafka",
          name: "Kafka",
          kind: "kafka",
          resources: [
            { id: "res:orders", containerId: "cnt:kafka", name: "orders", kind: "topic" },
          ],
        },
      ],
      edges: [
        { id: "e1", from: "svc:a", to: "res:orders", kind: "queue", direction: "out", count: 1, source: "otlp" },
        { id: "e3", from: "res:orders", to: "svc:b", kind: "queue", direction: "in", count: 1, source: "otlp" },
      ],
    };

    const diff: TopologyDiff = {
      from: { id: "snap-1", label: "v1.0.0" },
      to: { id: "live", label: "Live" },
      summary: {
        addedServices: 1,
        removedServices: 1,
        addedContainers: 0,
        removedContainers: 0,
        addedResources: 0,
        removedResources: 1,
        addedEdges: 1,
        removedEdges: 1,
      },
      addedServices: [target.services[1]],
      removedServices: [base.services[1]],
      addedContainers: [],
      removedContainers: [],
      addedResources: [],
      removedResources: [base.containers[0].resources[1]],
      addedEdges: [target.edges[1]],
      removedEdges: [base.edges[1]],
      base,
      target,
    };

    const merged = buildMergedDiffView(diff);
    assert.equal(merged.topology.services.length, 3);
    assert.equal(merged.topology.containers[0].resources.length, 2);
    assert.equal(merged.topology.edges.length, 3);

    assert.equal(merged.nodeStatus["svc:a"], "unchanged");
    assert.equal(merged.nodeStatus["svc:b"], "added");
    assert.equal(merged.nodeStatus["svc:old"], "removed");
    assert.equal(merged.nodeStatus["res:orders"], "unchanged");
    assert.equal(merged.nodeStatus["res:legacy"], "removed");
    assert.equal(merged.edgeStatus["e1"], "unchanged");
    assert.equal(merged.edgeStatus["e3"], "added");
    assert.equal(merged.edgeStatus["removed:e2"], "removed");
  });
});

describe("computeTopologyDiff and computeHeuristicsDelta", () => {
  it("computes structural diff between Board A and Board B and feeds buildMergedDiffView", () => {
    const boardA: DraftOverlay = {
      id: "a",
      name: "As-Is",
      mode: "blank",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 0, y: 0, w: 200, h: 100 },
      ],
      addedNodes: [
        { id: "s:orders", name: "Orders", kind: "service", x: 0, y: 0 },
        { id: "s:billing", name: "Billing", kind: "service", x: 0, y: 0 },
        { id: "t:orders", name: "orders", kind: "table", containerId: "c:pg", x: 0, y: 0 },
      ],
      addedEdges: [
        { id: "e1", from: "s:orders", to: "t:orders", label: "INSERT", direction: "out" },
        { id: "e2", from: "s:billing", to: "t:orders", label: "UPDATE", direction: "out" },
        { id: "e3", from: "s:orders", to: "s:billing", label: "POST", direction: "out" },
        { id: "e4", from: "s:billing", to: "s:orders", label: "GET", direction: "out" },
      ],
      notes: [],
    };

    const boardB: DraftOverlay = {
      id: "b",
      name: "To-Be",
      mode: "blank",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 0, y: 0, w: 200, h: 100 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 0, y: 0, w: 200, h: 100 },
      ],
      addedNodes: [
        { id: "s:orders", name: "Orders", kind: "service", x: 0, y: 0 },
        { id: "s:billing", name: "Billing", kind: "service", x: 0, y: 0 },
        { id: "t:orders", name: "orders", kind: "table", containerId: "c:pg", x: 0, y: 0 },
        { id: "q:events", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 0, y: 0 },
      ],
      addedEdges: [
        { id: "e1", from: "s:orders", to: "t:orders", label: "INSERT", direction: "out" },
        { id: "e5", from: "s:orders", to: "q:events", label: "publish", direction: "out" },
        { id: "e6", from: "q:events", to: "s:billing", label: "consume", direction: "out" },
      ],
      notes: [],
    };

    const baseTopo = boardToTopology(boardA);
    const targetTopo = boardToTopology(boardB);

    const diff = computeTopologyDiff(
      { id: "board:a", label: "As-Is" },
      { id: "board:b", label: "To-Be" },
      baseTopo,
      targetTopo
    );

    assert.equal(diff.summary.addedServices, 0);
    assert.equal(diff.summary.removedServices, 0);
    assert.equal(diff.summary.addedContainers, 1);
    assert.equal(diff.summary.addedResources, 1);
    assert.equal(diff.summary.addedEdges, 2);
    assert.equal(diff.summary.removedEdges, 3);

    const merged = buildMergedDiffView(diff);
    assert.equal(merged.nodeStatus["c:kafka"], "added");
    assert.equal(merged.nodeStatus["q:events"], "added");
    assert.equal(merged.edgeStatus["e5"], "added");
    assert.equal(merged.edgeStatus["removed:e2"], "removed");

    const delta = computeHeuristicsDelta(baseTopo, targetTopo);
    assert.equal(delta.sharedDbTables.before, 1);
    assert.equal(delta.sharedDbTables.after, 0);
    assert.equal(delta.sharedDbTables.delta, -1);
    assert.equal(delta.distributedCycles.before, 1);
    assert.equal(delta.distributedCycles.after, 0);
    assert.equal(delta.distributedCycles.delta, -1);
    assert.equal(delta.orphanResources.after, 0);
    // Backward compatibility when boards are omitted: resilience metrics default to 0
    assert.deepEqual(delta.singlePointsOfFailure, { before: 0, after: 0, delta: 0 });
    assert.deepEqual(delta.hotShardRisks, { before: 0, after: 0, delta: 0 });
    assert.deepEqual(delta.singleAzExposure, { before: 0, after: 0, delta: 0 });
    assert.deepEqual(delta.retryStormRisks, { before: 0, after: 0, delta: 0 });
    assert.deepEqual(delta.timeoutCascades, { before: 0, after: 0, delta: 0 });
    assert.deepEqual(delta.dualWriteHazards, { before: 0, after: 0, delta: 0 });
  });

  it("QA-6: computes singlePointsOfFailure, hotShardRisks, and singleAzExposure when boards are passed", () => {
    const riskyBoard: DraftOverlay = {
      id: "risky",
      name: "Risky",
      mode: "standalone",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", zone: "AZ-1", x: 300, y: 0, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "n:client", name: "Client", kind: "service", presetId: "client", x: 0, y: 0 },
        { id: "n:api", name: "API", kind: "service", zone: "AZ-1", x: 160, y: 0, simProfile: { replicas: 1 } },
        {
          id: "n:tbl",
          name: "orders",
          kind: "table",
          containerId: "c:pg",
          x: 320,
          y: 40,
          simProfile: { replicas: 1, shards: 4, hotShardSkew: 0.8 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:client", to: "n:api", kind: "http", direction: "out" },
        { id: "e2", from: "n:api", to: "n:tbl", kind: "db", direction: "out" },
      ],
      notes: [],
    };

    const hardenedBoard: DraftOverlay = {
      id: "hardened",
      name: "Hardened",
      mode: "standalone",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg1", name: "PG AZ-1", kind: "postgres", zone: "AZ-1", x: 300, y: 0, w: 220, h: 120 },
        { id: "c:pg2", name: "PG AZ-2", kind: "postgres", zone: "AZ-2", x: 300, y: 160, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "n:client", name: "Client", kind: "service", presetId: "client", x: 0, y: 0 },
        { id: "n:api", name: "API", kind: "service", zone: "AZ-1", x: 160, y: 0, simProfile: { replicas: 2 } },
        {
          id: "n:tbl",
          name: "orders",
          kind: "table",
          containerId: "c:pg1",
          x: 320,
          y: 40,
          simProfile: { replicas: 2, shards: 4, hotShardSkew: 0.3 },
        },
        {
          id: "n:tbl-rep",
          name: "orders_rep",
          kind: "table",
          containerId: "c:pg2",
          x: 320,
          y: 200,
          simProfile: { replicas: 2, role: "replica" },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:client", to: "n:api", kind: "http", direction: "out" },
        { id: "e2", from: "n:api", to: "n:tbl", kind: "db", direction: "out" },
        { id: "e3", from: "n:tbl", to: "n:tbl-rep", kind: "replication", direction: "out" },
      ],
      notes: [],
    };

    const delta = computeHeuristicsDelta(
      boardToTopology(riskyBoard),
      boardToTopology(hardenedBoard),
      riskyBoard,
      hardenedBoard
    );

    assert.equal(delta.singlePointsOfFailure?.before, 2);
    assert.equal(delta.singlePointsOfFailure?.after, 0);
    assert.equal(delta.singlePointsOfFailure?.delta, -2);
    assert.deepEqual(delta.hotShardRisks, { before: 1, after: 0, delta: -1 });
    assert.deepEqual(delta.singleAzExposure, { before: 1, after: 0, delta: -1 });
  });

  it("computes retryStormRisks, timeoutCascades, and dualWriteHazards deltas when boards are refactored", () => {
    const riskyBoard: DraftOverlay = {
      id: "w2-risky",
      name: "Wave 2 Risky",
      mode: "standalone",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 160, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "s:gw", name: "Gateway", kind: "service", presetId: "api-gateway", x: 0, y: 0 },
        { id: "s:orders", name: "Orders", kind: "service", x: 200, y: 0 },
        { id: "t:orders", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
        { id: "q:events", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 340, y: 200 },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:orders",
          kind: "http",
          direction: "out",
          sync: true,
          timeoutMs: 200,
          resilience: { retry: { maxAttempts: 2 } },
        },
        {
          id: "e2",
          from: "s:orders",
          to: "t:orders",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 500,
        },
        {
          id: "e3",
          from: "s:orders",
          to: "q:events",
          kind: "queue",
          label: "publish",
          direction: "out",
          sync: false,
        },
      ],
      notes: [],
    };

    const resilientBoard: DraftOverlay = {
      id: "w2-resilient",
      name: "Wave 2 Resilient",
      mode: "standalone",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 640, y: 120, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "s:gw", name: "Gateway", kind: "service", presetId: "api-gateway", x: 0, y: 0 },
        { id: "s:orders", name: "Orders", kind: "service", x: 200, y: 0 },
        { id: "t:orders", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
        { id: "t:outbox", name: "outbox", kind: "table", containerId: "c:pg", x: 340, y: 90 },
        { id: "s:relay", name: "Relay", kind: "service", presetId: "worker", x: 500, y: 90 },
        { id: "q:events", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 680, y: 160 },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:orders",
          kind: "http",
          direction: "out",
          sync: true,
          timeoutMs: 1200,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            retry: { maxAttempts: 1, budgetFraction: 0.2 },
          },
        },
        {
          id: "e2",
          from: "s:orders",
          to: "t:orders",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 400,
        },
        {
          id: "e3",
          from: "s:orders",
          to: "t:outbox",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 400,
        },
        {
          id: "e4",
          from: "t:outbox",
          to: "s:relay",
          kind: "db",
          label: "SELECT",
          direction: "out",
          sync: false,
        },
        {
          id: "e5",
          from: "s:relay",
          to: "q:events",
          kind: "queue",
          label: "publish",
          direction: "out",
          sync: false,
        },
      ],
      notes: [],
    };

    const delta = computeHeuristicsDelta(
      boardToTopology(riskyBoard),
      boardToTopology(resilientBoard),
      riskyBoard,
      resilientBoard
    );

    assert.deepEqual(delta.retryStormRisks, { before: 1, after: 0, delta: -1 });
    assert.deepEqual(delta.timeoutCascades, { before: 1, after: 0, delta: -1 });
    assert.deepEqual(delta.dualWriteHazards, { before: 1, after: 0, delta: -1 });
  });
});
