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

test("sizes empty containers compactly (240x52) and widens resource tiles for long names", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:a", name: "payment-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:b", name: "order-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    ],
    containers: [
      { id: "container:redis", name: "Redis", kind: "redis", resources: [] },
      {
        id: "container:pg",
        name: "PostgreSQL",
        kind: "postgres",
        resources: [
          {
            id: "res:pg:outbox",
            containerId: "container:pg",
            name: "payment_settlement_outbox",
            kind: "table",
          },
        ],
      },
    ],
    edges: [],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const redis = layout.nodeRects.get("container:redis")!;
  const outbox = layout.nodeRects.get("res:pg:outbox")!;
  const svcA = layout.nodeRects.get("svc:a")!;

  assert.equal(redis.w, 240);
  assert.equal(redis.h, 52);
  assert.equal(svcA.w, 240);
  assert.ok(outbox.w > 184 && outbox.w <= 256, `expected widened resource tile in (184..256], got ${outbox.w}`);
});

test("vertically centers unpinned containers relative to multi-row service columns", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: Array.from({ length: 8 }, (_, i) => ({
      id: `svc:${i}`,
      name: `service-${i}`,
      source: "k8s" as const,
      hasSnapshot: false,
      lastSeen: "2026-01-01T00:00:00Z",
    })),
    containers: [{ id: "container:redis", name: "Redis", kind: "redis", resources: [] }],
    edges: [],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const redis = layout.nodeRects.get("container:redis")!;
  const leftMinY = Math.min(...layout.services.map((s) => s.rect.y));
  const leftMaxY = Math.max(...layout.services.map((s) => s.rect.y + s.rect.h));
  const servicesMidY = (leftMinY + leftMaxY) / 2;
  const redisMidY = redis.y + redis.h / 2;

  assert.ok(Math.abs(redisMidY - servicesMidY) <= 2, `expected redis midY (${redisMidY}) ~= services midY (${servicesMidY})`);
  assert.equal(leftMinY, 72);
  assert.equal(layout.canvasHeight - leftMaxY, 72);
});

test("snaps empty unpinned container onto connected service row centerline while preserving neighbor clearance", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:card-processor", name: "card-processor", domain: "payments", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:compliance-aml", name: "compliance-aml", domain: "risk-fraud", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:fraud-engine", name: "fraud-engine", domain: "risk-fraud", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:ingress-fintech-edge", name: "Ingress: fintech-edge", domain: "payments", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:ledger-core", name: "ledger-core", domain: "core-banking", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:regulatory-reporting", name: "regulatory-reporting", domain: "analytics", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:settlement-worker", name: "settlement-worker", domain: "core-banking", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:transfer-gateway", name: "transfer-gateway", domain: "payments", source: "k8s", hasSnapshot: false, lastSeen: "2026-01-01T00:00:00Z" },
    ],
    containers: [
      { id: "container:redis", name: "Redis", kind: "redis", resources: [] },
      {
        id: "container:pg",
        name: "PostgreSQL",
        kind: "postgres",
        resources: [
          { id: "res:pg:ledger_entries", containerId: "container:pg", name: "ledger_entries", kind: "table" },
        ],
      },
    ],
    edges: [
      { id: "e:fraud->redis", from: "svc:fraud-engine", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->redis", from: "svc:transfer-gateway", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
      { id: "e:ledger->entry", from: "svc:ledger-core", to: "res:pg:ledger_entries", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "otlp" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const redisRect = layout.nodeRects.get("container:redis")!;
  const pgRect = layout.nodeRects.get("container:pg")!;
  const fraudRect = layout.nodeRects.get("svc:fraud-engine")!;

  const redisMidY = redisRect.y + redisRect.h / 2;
  const fraudMidY = fraudRect.y + fraudRect.h / 2;
  assert.ok(
    Math.abs(redisMidY - fraudMidY) <= 1,
    `expected Redis midY (${redisMidY}) to align with fraud-engine midY (${fraudMidY})`
  );
  assert.ok(
    pgRect.y - (redisRect.y + redisRect.h) >= 48,
    `expected vertical gap >= 48 between Redis bottom (${redisRect.y + redisRect.h}) and PostgreSQL top (${pgRect.y})`
  );
});
