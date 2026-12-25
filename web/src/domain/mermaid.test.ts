import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { exportToMermaid } from "./mermaid.ts";
import type { DraftOverlay, Topology } from "./types.ts";

describe("exportToMermaid", () => {
  it("exports containers as subgraphs and includes draft annotations", () => {
    const topo: Topology = {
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
          resources: [{ id: "res:order-1", containerId: "container:kafka", name: "Order 1", kind: "topic" }],
        },
      ],
      edges: [
        {
          id: "e1",
          from: "svc:a",
          to: "res:order-1",
          kind: "queue",
          direction: "out",
          operations: ["publish"],
          count: 10,
          source: "otlp",
        },
      ],
    };

    const draft: DraftOverlay = {
      id: "d1",
      name: "Plan",
      removedEdges: ["e1"],
      addedNodes: [{ id: "draft:c", name: "Service C", kind: "service", x: 0, y: 0 }],
      addedEdges: [{ id: "de1", from: "svc:a", to: "draft:c", label: "gRPC" }],
      notes: [],
    };

    const out = exportToMermaid(topo, draft);
    assert.match(out, /flowchart LR/);
    assert.match(out, /subgraph container_kafka\["Kafka"\]/);
    assert.match(out, /svc_a -.->\|REMOVE, publish\| res_order_1/);
    assert.match(out, /svc_a ==>\|NEW: gRPC\| draft_c/);
  });

  it("neutralizes Mermaid click/newline and init directive injection", () => {
    const malicious: Topology = {
      schemaVersion: "1.0.0",
      services: [
        {
          id: "svc:evil",
          name: 'svc"]\nclick svc_evil "javascript:alert(1)"',
          source: "compose",
          hasSnapshot: false,
          lastSeen: "",
        },
        {
          id: "svc:init",
          name: '%%{init:{"theme":"dark"}}%%',
          source: "compose",
          hasSnapshot: false,
          lastSeen: "",
        },
      ],
      containers: [],
      edges: [
        {
          id: "e1",
          from: "svc:evil",
          to: "svc:init",
          kind: "http",
          direction: "out",
          operations: ["a|b\n%%{init:1}%%"],
          count: 1,
          source: "compose",
        },
      ],
    };

    const out = exportToMermaid(malicious, null);
    assert.equal(out.includes("\nclick "), false);
    assert.equal(out.includes("%%{"), false);
    assert.equal(out.includes("a|b"), false);
    assert.equal(out.includes("&quot&#59;"), false);
    assert.equal(out.includes("&quot;"), true);
    assert.equal(out.includes("&#124;"), true);
  });
});
