import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildMergedDiffView } from "./diff.ts";
import type { Topology, TopologyDiff } from "./types.ts";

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
