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
  });
});
