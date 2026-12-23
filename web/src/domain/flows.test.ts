import test from "node:test";
import assert from "node:assert/strict";
import { exportFlowToMarkdown, getFlowHighlightSets } from "./flows.ts";
import type { Topology, UserFlow } from "./types.ts";

const sampleFlow: UserFlow = {
  id: "flow-1",
  name: "Checkout Flow",
  description: "End-to-end order creation.",
  steps: [
    { order: 1, nodeId: "svc:a", edgeId: "e1", title: "Create Order" },
    { order: 2, nodeId: "res:kafka:orders", edgeId: "e2", title: "Publish Event" },
    { order: 3, nodeId: "svc:b", title: "Fulfill Order" },
  ],
};

const sampleTopo: Topology = {
  schemaVersion: "1.0.0",
  services: [
    { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: false, lastSeen: "" },
    { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: false, lastSeen: "" },
  ],
  containers: [
    {
      id: "container:kafka",
      name: "Kafka",
      kind: "kafka",
      resources: [{ id: "res:kafka:orders", containerId: "container:kafka", name: "orders", kind: "topic" }],
    },
  ],
  edges: [],
};

test("getFlowHighlightSets accumulates highlighted nodes and edges up to active step", () => {
  const step0 = getFlowHighlightSets(sampleFlow, 0);
  assert.deepEqual([...step0.nodeIds], ["svc:a"]);
  assert.deepEqual([...step0.edgeIds], ["e1"]);

  const step2 = getFlowHighlightSets(sampleFlow, 2);
  assert.equal(step2.nodeIds.size, 3);
  assert.equal(step2.edgeIds.size, 2);
});

test("exportFlowToMarkdown renders steps and mermaid flowchart", () => {
  const md = exportFlowToMarkdown(sampleFlow, sampleTopo);
  assert.match(md, /# Checkout Flow/);
  assert.match(md, /1\. \*\*Create Order\*\* \(`Service A`\)/);
  assert.match(md, /```mermaid/);
  assert.match(md, /S1 -->\|"Create Order"\| S2/);
});
