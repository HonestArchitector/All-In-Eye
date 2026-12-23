import assert from "node:assert/strict";
import test from "node:test";
import type { Topology } from "../domain/types.ts";
import { computeStyle2Layout } from "./style2Layout.ts";

test("orders resources inside a container to match the side of their connected services", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    ],
    containers: [
      {
        id: "container:pg",
        name: "PostgreSQL",
        kind: "postgres",
        // Intentionally alphabetized with Inbox first (belongs to right-side Service B)
        resources: [
          { id: "res:pg:inbox", containerId: "container:pg", name: "Transaction Inbox", kind: "table" },
          { id: "res:pg:outbox", containerId: "container:pg", name: "Transaction Outbox", kind: "table" },
        ],
      },
    ],
    edges: [
      { id: "e1", from: "svc:a", to: "res:pg:outbox", kind: "db", direction: "both", count: 10, source: "otlp" },
      { id: "e2", from: "svc:b", to: "res:pg:inbox", kind: "db", direction: "out", count: 5, source: "otlp" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const outboxRect = layout.nodeRects.get("res:pg:outbox");
  const inboxRect = layout.nodeRects.get("res:pg:inbox");

  assert.ok(outboxRect && inboxRect);
  // Service A is on the left, Service B is on the right -> Outbox MUST be left of Inbox!
  assert.ok(outboxRect.x < inboxRect.x, `expected Outbox (${outboxRect.x}) to be left of Inbox (${inboxRect.x})`);
});

test("aligns Service A and Service B horizontally with shared Kafka topic", () => {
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
        resources: [
          { id: "res:pg:inbox", containerId: "container:pg", name: "Transaction Inbox", kind: "table" },
          { id: "res:pg:outbox", containerId: "container:pg", name: "Transaction Outbox", kind: "table" },
        ],
      },
    ],
    edges: [
      { id: "e1", from: "svc:a", to: "res:kafka:order", kind: "queue", direction: "out", count: 5, source: "otlp" },
      { id: "e2", from: "res:kafka:order", to: "svc:b", kind: "queue", direction: "out", count: 5, source: "otlp" },
      { id: "e3", from: "svc:a", to: "res:pg:outbox", kind: "db", direction: "both", count: 8, source: "otlp" },
      { id: "e4", from: "svc:b", to: "res:pg:inbox", kind: "db", direction: "out", count: 4, source: "otlp" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const svcA = layout.nodeRects.get("svc:a")!;
  const svcB = layout.nodeRects.get("svc:b")!;
  const order = layout.nodeRects.get("res:kafka:order")!;

  const aCy = svcA.y + svcA.h / 2;
  const bCy = svcB.y + svcB.h / 2;
  const orderCy = order.y + order.h / 2;

  assert.ok(Math.abs(aCy - orderCy) <= 2, `Service A center (${aCy}) should align with Order 1 (${orderCy})`);
  assert.ok(Math.abs(bCy - orderCy) <= 2, `Service B center (${bCy}) should align with Order 1 (${orderCy})`);
});
