import assert from "node:assert/strict";
import test from "node:test";
import {
  computeConnectorGeometry,
  formatEdgeBadge,
  formatRawEdgeBadge,
  resolveEdgeLabelPositions,
  routeAllConnectors,
  segmentHitsRect,
  shouldShowEdgeBadge,
} from "./connectors.ts";
import { computeStyle2Layout, type Rect } from "./style2Layout.ts";
import type { Topology } from "../domain/types.ts";

test("builds strictly straight horizontal path when aligned vertically and clear", () => {
  const from = { x: 64, y: 200, w: 176, h: 74 };
  const to = { x: 400, y: 214, w: 178, h: 46 };
  const geom = computeConnectorGeometry(from, to, false);

  assert.equal(geom.d, "M 240 237 L 400 237");
  assert.equal(geom.labelX, 320);
  assert.equal(geom.labelY, 237);
});

test("routes Resource -> Service horizontally out of container side first", () => {
  const resource = { x: 400, y: 200, w: 178, h: 46 };
  const serviceBelowRight = { x: 760, y: 360, w: 176, h: 74 };
  const geom = computeConnectorGeometry(resource, serviceBelowRight, true);

  // Must start from right edge of resource (400 + 178 = 578), NOT bottom edge
  assert.ok(geom.d.startsWith("M 578 223 L "), `unexpected path: ${geom.d}`);
});

test("detours around sibling tile instead of cutting through it horizontally", () => {
  const serviceLeft: Rect = { x: 64, y: 380, w: 176, h: 86 };
  const siblingOutbox: Rect = { x: 360, y: 400, w: 178, h: 46 };
  const targetInbox: Rect = { x: 562, y: 400, w: 178, h: 46 };

  const geom = computeConnectorGeometry(serviceLeft, targetInbox, false, [siblingOutbox]);

  // Must NOT be a straight horizontal line at y=423 passing through siblingOutbox (y=400..446)
  assert.notEqual(geom.d, "M 240 423 L 562 423");
  // Label on the long horizontal detour corridor must be outside siblingOutbox vertical span
  assert.ok(
    geom.labelY < siblingOutbox.y || geom.labelY > siblingOutbox.y + siblingOutbox.h,
    `expected detour corridor outside sibling tile y=[${siblingOutbox.y}..${siblingOutbox.y + siblingOutbox.h}], got labelY=${geom.labelY} (${geom.d})`
  );
});

test("detours around intervening container when Resource -> Service is vertically obstructed", () => {
  const kafkaTopic: Rect = { x: 440, y: 120, w: 178, h: 46 };
  const pgContainer: Rect = { x: 340, y: 240, w: 430, h: 120 };
  const serviceBelow: Rect = { x: 440, y: 420, w: 176, h: 86 };

  const geom = computeConnectorGeometry(kafkaTopic, serviceBelow, true, [pgContainer]);

  // Must NOT cut vertically straight through pgContainer at x=529
  assert.notEqual(geom.d, "M 529 166 L 529 420");
  assert.ok(
    geom.labelX < pgContainer.x || geom.labelX > pgContainer.x + pgContainer.w,
    `expected side corridor outside pgContainer x=[${pgContainer.x}..${pgContainer.x + pgContainer.w}], got labelX=${geom.labelX} (${geom.d})`
  );
});

test("detours completely around multi-tile container when Service A connects horizontally to Service B across it", () => {
  const serviceA = { x: 40, y: 260, w: 180, h: 72 };
  const serviceB = { x: 860, y: 260, w: 180, h: 72 };
  const pgContainer = { x: 300, y: 210, w: 460, h: 140 };
  const inbox = { x: 324, y: 264, w: 190, h: 56 };
  const outbox = { x: 540, y: 264, w: 190, h: 56 };

  const geom = computeConnectorGeometry(serviceA, serviceB, false, [pgContainer, inbox, outbox]);
  assert.ok(
    geom.labelY < pgContainer.y || geom.labelY > pgContainer.y + pgContainer.h,
    `expected connector to detour outside container y=[${pgContainer.y}..${pgContainer.y + pgContainer.h}], got labelY=${geom.labelY} (${geom.d})`
  );
});

test("formats compact operation badges without clutter", () => {
  assert.equal(formatEdgeBadge({ kind: "queue", operations: ["publish"] }), "publish");
  assert.equal(formatEdgeBadge({ kind: "db", operations: ["INSERT", "SELECT", "UPDATE"] }), "SQL");
  assert.equal(formatEdgeBadge({ kind: "cache", operations: ["GET", "SETEX"] }), "GET/SETEX");
  assert.equal(formatEdgeBadge({ kind: "http", operations: [] }), null);
});

test("adaptively hides edge badges on dense graphs (> 16 edges) unless highlighted", () => {
  assert.equal(shouldShowEdgeBadge(6, false, false), true);
  assert.equal(shouldShowEdgeBadge(16, false, false), true);
  assert.equal(shouldShowEdgeBadge(17, false, false), false);
  assert.equal(shouldShowEdgeBadge(24, true, false), true);
  assert.equal(shouldShowEdgeBadge(6, false, true), false);
});

test("compacts verbose URL and env-var edge labels while preserving raw label", () => {
  assert.equal(
    formatRawEdgeBadge({ kind: "http", operations: ["api.fintech.example/v1/transfers"] }),
    "api.fintech.example/v1/transfers"
  );
  assert.equal(
    formatEdgeBadge({ kind: "http", operations: ["api.fintech.example/v1/transfers"] }),
    "/v1/transfers"
  );
  assert.equal(
    formatEdgeBadge({ kind: "http", operations: ["https://api.fintech.example/v1/cards"] }),
    "/v1/cards"
  );
  assert.equal(
    formatEdgeBadge({ kind: "http", operations: ["FRAUD_ENGINE_URL"] }),
    "FRAUD_ENGINE"
  );
  assert.equal(
    formatEdgeBadge({ kind: "http", operations: ["COMPLIANCE_SERVICE_URL"] }),
    "COMPLIANCE"
  );
  assert.equal(
    formatEdgeBadge({ kind: "http", operations: ["SETTLEMENT_URL"] }),
    "SETTLEMENT"
  );
  assert.equal(
    formatEdgeBadge({ kind: "cache", operations: ["REDIS_URL"] }),
    "REDIS"
  );
  assert.equal(
    formatEdgeBadge({ kind: "cache", operations: ["REDIS GET session:abc123"] }),
    "REDIS GET sessi…"
  );
});

test("routeAllConnectors routes blocked same-column edges into outer return lanes and staggers parallel trunks", () => {
  const left0: Rect = { x: 156, y: 72, w: 240, h: 86 };
  const left1: Rect = { x: 156, y: 234, w: 240, h: 86 };
  const left2: Rect = { x: 156, y: 396, w: 240, h: 86 };
  const left3: Rect = { x: 156, y: 558, w: 240, h: 86 };

  const right0: Rect = { x: 1084, y: 72, w: 240, h: 86 };
  const right1: Rect = { x: 1084, y: 234, w: 240, h: 86 };
  const right2: Rect = { x: 1084, y: 396, w: 240, h: 86 };
  const right3: Rect = { x: 1084, y: 558, w: 240, h: 86 };

  const routed = routeAllConnectors(
    [
      {
        id: "left-arc-1",
        fromId: "l0",
        toId: "l2",
        fromRect: left0,
        toRect: left2,
        fromIsResource: false,
        obstacles: [left1, left3, right0, right1, right2, right3],
      },
      {
        id: "left-arc-2",
        fromId: "l1",
        toId: "l3",
        fromRect: left1,
        toRect: left3,
        fromIsResource: false,
        obstacles: [left0, left2, right0, right1, right2, right3],
      },
      {
        id: "right-arc",
        fromId: "r1",
        toId: "r3",
        fromRect: right1,
        toRect: right3,
        fromIsResource: false,
        obstacles: [left0, left1, left2, left3, right0, right2],
      },
    ],
    { leftColMaxX: 396, rightColMinX: 1084 }
  );

  const l1 = routed.get("left-arc-1")!;
  const l2 = routed.get("left-arc-2")!;
  const r1 = routed.get("right-arc")!;

  assert.ok(l1.bounds.minX < left0.x - 40, `expected left outer arc lane < ${left0.x - 40}, got ${l1.bounds.minX}`);
  assert.ok(l2.bounds.minX < left1.x - 40, `expected second left outer arc lane < ${left1.x - 40}, got ${l2.bounds.minX}`);
  assert.ok(
    Math.abs(l1.points[1].x - l2.points[1].x) >= 24,
    `expected parallel outer left lanes staggered >= 24px, got ${l1.points[1].x} and ${l2.points[1].x}`
  );
  assert.ok(r1.bounds.maxX > right1.x + right1.w + 40, `expected right outer arc lane > ${right1.x + right1.w + 40}, got ${r1.bounds.maxX}`);
});

test("fintech-k8s topology routes cleanly with zero badge, card, or non-self critical edge collisions", () => {
  // Mirrors examples/02-fintech-k8s-cloud/k8s-manifests.yaml in SQLite ORDER BY id ASC order.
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
    ],
    edges: [
      { id: "e:card->fraud", from: "svc:card-processor", to: "svc:fraud-engine", kind: "http", direction: "out", operations: ["FRAUD_ENGINE_URL"], count: 1, source: "k8s" },
      { id: "e:card->ledger", from: "svc:card-processor", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:compliance->ledger", from: "svc:compliance-aml", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:fraud->compliance", from: "svc:fraud-engine", to: "svc:compliance-aml", kind: "http", direction: "out", operations: ["COMPLIANCE_SERVICE_URL"], count: 1, source: "k8s" },
      { id: "e:fraud->redis", from: "svc:fraud-engine", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
      { id: "e:ing->card", from: "svc:ingress-fintech-edge", to: "svc:card-processor", kind: "http", direction: "out", operations: ["api.fintech.example/v1/cards"], count: 1, source: "k8s" },
      { id: "e:ing->transfer", from: "svc:ingress-fintech-edge", to: "svc:transfer-gateway", kind: "http", direction: "out", operations: ["api.fintech.example/v1/transfers"], count: 1, source: "k8s" },
      { id: "e:ledger->settlement", from: "svc:ledger-core", to: "svc:settlement-worker", kind: "http", direction: "out", operations: ["SETTLEMENT_URL"], count: 1, source: "k8s" },
      { id: "e:settlement->reporting", from: "svc:settlement-worker", to: "svc:regulatory-reporting", kind: "http", direction: "out", operations: ["REPORTING_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->fraud", from: "svc:transfer-gateway", to: "svc:fraud-engine", kind: "http", direction: "out", operations: ["FRAUD_ENGINE_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->ledger", from: "svc:transfer-gateway", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->redis", from: "svc:transfer-gateway", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  const minX = Math.min(...layout.services.map((s) => s.rect.x));
  const maxX = Math.max(...layout.services.map((s) => s.rect.x));
  const colBounds = {
    leftColMaxX: Math.max(...layout.services.filter((s) => s.rect.x <= minX + 24).map((s) => s.rect.x + s.rect.w)),
    rightColMinX: Math.min(...layout.services.filter((s) => s.rect.x >= maxX - 24).map((s) => s.rect.x)),
  };

  const routed = routeAllConnectors(
    layout.edges.map((pe) => ({
      id: pe.edge.id,
      fromId: pe.fromId,
      toId: pe.toId,
      fromRect: pe.fromRect,
      toRect: pe.toRect,
      fromIsResource: false,
      obstacles: [
        ...layout.services.filter((s) => s.service.id !== pe.fromId && s.service.id !== pe.toId).map((s) => s.rect),
        ...layout.containers.filter((c) => c.container.id !== pe.fromId && c.container.id !== pe.toId).map((c) => c.rect),
      ],
    })),
    colBounds
  );

  // Mark one cross-column edge as critical to verify critical-edge pill avoidance too.
  const criticalEdgeId = "e:transfer->ledger";
  const cardObstacles = [
    ...layout.services.map((s) => s.rect),
    ...layout.containers.map((c) => c.rect),
  ];
  const allSegs = layout.edges.map((pe) => ({
    id: pe.edge.id,
    points: routed.get(pe.edge.id)!.points,
    isCritical: pe.edge.id === criticalEdgeId,
  }));
  const badgeInputs = layout.edges.map((pe) => {
    const geom = routed.get(pe.edge.id)!;
    const badge = formatEdgeBadge(pe.edge)!;
    return {
      id: pe.edge.id,
      points: geom.points,
      x: geom.labelX,
      y: geom.labelY,
      w: Math.max(40, Math.round(badge.length * 6.5 + 14)),
      h: 19,
      isCritical: pe.edge.id === criticalEdgeId,
      priority: pe.edge.id === criticalEdgeId ? 10 : 0,
    };
  });

  const resolved = resolveEdgeLabelPositions(badgeInputs, cardObstacles, allSegs);
  const pillRects = badgeInputs.map((b) => {
    const pos = resolved.get(b.id)!;
    return { id: b.id, x: pos.x - b.w / 2, y: pos.y - b.h / 2, w: b.w, h: b.h };
  });

  // 0 badge-to-badge overlaps
  for (let i = 0; i < pillRects.length; i++) {
    for (let j = i + 1; j < pillRects.length; j++) {
      const a = pillRects[i];
      const b = pillRects[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `badge overlap between ${a.id} ${JSON.stringify(a)} and ${b.id} ${JSON.stringify(b)}`);
    }
  }

  // 0 badge-to-card overlaps
  for (const pill of pillRects) {
    for (const card of cardObstacles) {
      const overlap =
        pill.x < card.x + card.w && pill.x + pill.w > card.x && pill.y < card.y + card.h && pill.y + pill.h > card.y;
      assert.equal(overlap, false, `badge ${pill.id} overlaps card ${JSON.stringify(card)} (pill=${JSON.stringify(pill)})`);
    }
  }

  // 0 non-self critical edge crossings through any badge
  const critSeg = allSegs.find((s) => s.id === criticalEdgeId)!;
  for (const pill of pillRects) {
    if (pill.id === criticalEdgeId) continue;
    for (let i = 0; i < critSeg.points.length - 1; i++) {
      assert.equal(
        segmentHitsRect(critSeg.points[i], critSeg.points[i + 1], pill, 0),
        false,
        `critical edge ${criticalEdgeId} crosses badge ${pill.id} (${JSON.stringify(pill)})`
      );
    }
  }

  // Outer left return arc stays visible inside canvas x >= 0
  const leftArc = routed.get("e:card->ledger")!;
  assert.ok(leftArc.bounds.minX > 0, `expected left arc minX > 0, got ${leftArc.bounds.minX}`);
  const leftArcPill = pillRects.find((p) => p.id === "e:card->ledger")!;
  assert.ok(leftArcPill.x > 0, `expected left arc pill x > 0, got ${leftArcPill.x}`);
  const redisRect = layout.nodeRects.get("container:redis")!;
  assert.equal(redisRect.w, 240);
  assert.equal(redisRect.h, 52);
});

test("live 13-edge fintech-k8s topology eliminates obstacle hits, collinear overlaps, and pill crossings", () => {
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
      { id: "e:card->fraud", from: "svc:card-processor", to: "svc:fraud-engine", kind: "http", direction: "out", operations: ["FRAUD_ENGINE_URL"], count: 1, source: "k8s" },
      { id: "e:card->ledger", from: "svc:card-processor", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:compliance->ledger", from: "svc:compliance-aml", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:fraud->compliance", from: "svc:fraud-engine", to: "svc:compliance-aml", kind: "http", direction: "out", operations: ["COMPLIANCE_SERVICE_URL"], count: 1, source: "k8s" },
      { id: "e:fraud->redis", from: "svc:fraud-engine", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
      { id: "e:ing->card", from: "svc:ingress-fintech-edge", to: "svc:card-processor", kind: "http", direction: "out", operations: ["api.fintech.example/v1/cards"], count: 1, source: "k8s" },
      { id: "e:ing->transfer", from: "svc:ingress-fintech-edge", to: "svc:transfer-gateway", kind: "http", direction: "out", operations: ["api.fintech.example/v1/transfers"], count: 1, source: "k8s" },
      { id: "e:ledger->entry", from: "svc:ledger-core", to: "res:pg:ledger_entries", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "otlp" },
      { id: "e:ledger->settlement", from: "svc:ledger-core", to: "svc:settlement-worker", kind: "http", direction: "out", operations: ["SETTLEMENT_URL"], count: 1, source: "k8s" },
      { id: "e:settlement->reporting", from: "svc:settlement-worker", to: "svc:regulatory-reporting", kind: "http", direction: "out", operations: ["REPORTING_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->fraud", from: "svc:transfer-gateway", to: "svc:fraud-engine", kind: "http", direction: "out", operations: ["FRAUD_ENGINE_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->ledger", from: "svc:transfer-gateway", to: "svc:ledger-core", kind: "http", direction: "out", operations: ["LEDGER_CORE_URL"], count: 1, source: "k8s" },
      { id: "e:transfer->redis", from: "svc:transfer-gateway", to: "container:redis", kind: "cache", direction: "out", operations: ["REDIS_URL"], count: 1, source: "k8s" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  assert.equal(layout.edges.length, 13);

  const redisRect = layout.nodeRects.get("container:redis")!;
  const fraudRect = layout.nodeRects.get("svc:fraud-engine")!;
  assert.ok(
    Math.abs(redisRect.y + redisRect.h / 2 - (fraudRect.y + fraudRect.h / 2)) <= 1,
    `expected Redis midY (${redisRect.y + redisRect.h / 2}) ~= fraud-engine midY (${fraudRect.y + fraudRect.h / 2})`
  );

  const resourceIds = new Set<string>();
  const parentContainerByItem = new Map<string, string>();
  for (const c of layout.containers) {
    for (const item of c.items) {
      resourceIds.add(item.id);
      parentContainerByItem.set(item.id, c.container.id);
    }
  }

  const getObstacles = (fromId: string, toId: string): Rect[] => {
    const fromParent = parentContainerByItem.get(fromId);
    const toParent = parentContainerByItem.get(toId);
    const obs: Rect[] = [];
    for (const s of layout.services) {
      if (s.service.id !== fromId && s.service.id !== toId) obs.push(s.rect);
    }
    for (const c of layout.containers) {
      const cid = c.container.id;
      if (cid !== fromId && cid !== toId && cid !== fromParent && cid !== toParent) obs.push(c.rect);
      for (const item of c.items) {
        if (item.id !== fromId && item.id !== toId) obs.push(item.rect);
      }
    }
    return obs;
  };

  const minX = Math.min(...layout.services.map((s) => s.rect.x));
  const maxX = Math.max(...layout.services.map((s) => s.rect.x));
  const colBounds = {
    leftColMaxX: Math.max(...layout.services.filter((s) => s.rect.x <= minX + 24).map((s) => s.rect.x + s.rect.w)),
    rightColMinX: Math.min(...layout.services.filter((s) => s.rect.x >= maxX - 24).map((s) => s.rect.x)),
  };

  const criticalEdgeId = "e:transfer->fraud";
  const inputs = layout.edges.map((pe) => ({
    id: pe.edge.id,
    fromId: pe.fromId,
    toId: pe.toId,
    fromRect: pe.fromRect,
    toRect: pe.toRect,
    fromIsResource: resourceIds.has(pe.fromId),
    obstacles: getObstacles(pe.fromId, pe.toId),
    isCritical: pe.edge.id === criticalEdgeId,
  }));
  const routed = routeAllConnectors(inputs, colBounds);

  // 0 obstacle hits across all 13 edges
  for (const inp of inputs) {
    const geom = routed.get(inp.id)!;
    for (const r of inp.obstacles) {
      for (let i = 0; i < geom.points.length - 1; i++) {
        assert.equal(
          segmentHitsRect(geom.points[i], geom.points[i + 1], r, 4),
          false,
          `edge ${inp.id} seg ${i} hits obstacle ${JSON.stringify(r)} (pts=${JSON.stringify(geom.points)})`
        );
      }
    }
  }

  // 0 collinear overlapping segments (gap < 8px with overlap > 2px) between distinct edges
  interface Seg { edgeId: string; axis: "h" | "v"; coord: number; min: number; max: number }
  const allPolySegs: Seg[] = [];
  for (const [edgeId, geom] of routed.entries()) {
    for (let i = 0; i < geom.points.length - 1; i++) {
      const a = geom.points[i];
      const b = geom.points[i + 1];
      if (Math.abs(a.y - b.y) < 0.5) {
        allPolySegs.push({ edgeId, axis: "h", coord: a.y, min: Math.min(a.x, b.x), max: Math.max(a.x, b.x) });
      } else if (Math.abs(a.x - b.x) < 0.5) {
        allPolySegs.push({ edgeId, axis: "v", coord: a.x, min: Math.min(a.y, b.y), max: Math.max(a.y, b.y) });
      } else {
        assert.fail(`non-orthogonal segment in ${edgeId}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      }
    }
  }
  for (let i = 0; i < allPolySegs.length; i++) {
    for (let j = i + 1; j < allPolySegs.length; j++) {
      const s1 = allPolySegs[i];
      const s2 = allPolySegs[j];
      if (s1.edgeId === s2.edgeId || s1.axis !== s2.axis) continue;
      const overlap = Math.min(s1.max, s2.max) - Math.max(s1.min, s2.min);
      if (overlap > 2 && Math.abs(s1.coord - s2.coord) < 8) {
        assert.fail(`collinear overlap (${s1.axis}) between ${s1.edgeId} (${JSON.stringify(s1)}) and ${s2.edgeId} (${JSON.stringify(s2)})`);
      }
    }
  }

  // Badge placement checks
  const cardObstacles = [
    ...layout.services.map((s) => s.rect),
    ...layout.containers.map((c) => c.rect),
  ];
  const allSegs = layout.edges.map((pe) => ({
    id: pe.edge.id,
    points: routed.get(pe.edge.id)!.points,
    isCritical: pe.edge.id === criticalEdgeId,
  }));
  const badgeInputs = layout.edges.map((pe) => {
    const geom = routed.get(pe.edge.id)!;
    const badge = formatEdgeBadge(pe.edge)!;
    return {
      id: pe.edge.id,
      points: geom.points,
      x: geom.labelX,
      y: geom.labelY,
      w: Math.max(40, Math.round(badge.length * 6.5 + 14)),
      h: 19,
      isCritical: pe.edge.id === criticalEdgeId,
      priority: pe.edge.id === criticalEdgeId ? 10 : 0,
    };
  });
  const resolved = resolveEdgeLabelPositions(badgeInputs, cardObstacles, allSegs);
  const pillRects = badgeInputs.map((b) => {
    const pos = resolved.get(b.id)!;
    return { id: b.id, x: pos.x - b.w / 2, y: pos.y - b.h / 2, w: b.w, h: b.h };
  });

  // 0 badge-to-badge overlaps
  for (let i = 0; i < pillRects.length; i++) {
    for (let j = i + 1; j < pillRects.length; j++) {
      const a = pillRects[i];
      const b = pillRects[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `badge overlap between ${a.id} ${JSON.stringify(a)} and ${b.id} ${JSON.stringify(b)}`);
    }
  }

  // 0 badge-to-card overlaps
  for (const pill of pillRects) {
    for (const card of cardObstacles) {
      const overlap =
        pill.x < card.x + card.w && pill.x + pill.w > card.x && pill.y < card.y + card.h && pill.y + pill.h > card.y;
      assert.equal(overlap, false, `badge ${pill.id} overlaps card ${JSON.stringify(card)} (pill=${JSON.stringify(pill)})`);
    }
  }

  // >= 8px clearance between left REDIS pill (e:fraud->redis) and critical e:transfer->fraud
  const leftRedisPill = pillRects.find((p) => p.id === "e:fraud->redis")!;
  const critSeg = allSegs.find((s) => s.id === criticalEdgeId)!;
  for (let i = 0; i < critSeg.points.length - 1; i++) {
    assert.equal(
      segmentHitsRect(critSeg.points[i], critSeg.points[i + 1], leftRedisPill, 8),
      false,
      `expected >= 8px clearance between left REDIS pill ${JSON.stringify(leftRedisPill)} and e:transfer->fraud seg ${i}`
    );
  }

  // 0 non-self edge crossings through LEDGER_CORE, INSERT, or REDIS pills
  const protectedPillIds = new Set([
    "e:card->ledger",
    "e:compliance->ledger",
    "e:transfer->ledger",
    "e:ledger->entry",
    "e:fraud->redis",
    "e:transfer->redis",
  ]);
  for (const pill of pillRects) {
    if (!protectedPillIds.has(pill.id)) continue;
    for (const segRef of allSegs) {
      if (segRef.id === pill.id) continue;
      for (let i = 0; i < segRef.points.length - 1; i++) {
        assert.equal(
          segmentHitsRect(segRef.points[i], segRef.points[i + 1], pill, 0),
          false,
          `non-self edge ${segRef.id} crosses pill ${pill.id} (${JSON.stringify(pill)})`
        );
      }
    }
  }
});

test("dense multi-container ecommerce-outbox-like graph routes with 0 obstacle hits and strictly orthogonal paths", () => {
  const topo: Topology = {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:api-gateway", name: "api-gateway", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:order-service", name: "order-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:payment-service", name: "payment-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:inventory-service", name: "inventory-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:notification-service", name: "notification-service", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
      { id: "svc:analytics-worker", name: "analytics-worker", source: "otlp", hasSnapshot: true, lastSeen: "2026-01-01T00:00:00Z" },
    ],
    containers: [
      {
        id: "container:redis",
        name: "Redis",
        kind: "redis",
        resources: [
          { id: "res:redis:sessions", containerId: "container:redis", name: "sessions", kind: "cache" },
        ],
      },
      {
        id: "container:kafka",
        name: "Kafka",
        kind: "kafka",
        resources: [
          { id: "res:kafka:orders", containerId: "container:kafka", name: "orders.created", kind: "topic" },
          { id: "res:kafka:payments", containerId: "container:kafka", name: "payments.settled", kind: "topic" },
        ],
      },
      {
        id: "container:pg",
        name: "PostgreSQL",
        kind: "postgres",
        resources: [
          { id: "res:pg:outbox", containerId: "container:pg", name: "order_outbox", kind: "table" },
          { id: "res:pg:inbox", containerId: "container:pg", name: "payment_inbox", kind: "table" },
        ],
      },
    ],
    edges: [
      { id: "e1", from: "svc:api-gateway", to: "res:redis:sessions", kind: "cache", direction: "both", operations: ["GET"], count: 50, source: "otlp" },
      { id: "e2", from: "svc:api-gateway", to: "svc:order-service", kind: "http", direction: "out", operations: ["POST /orders"], count: 40, source: "otlp" },
      { id: "e3", from: "svc:api-gateway", to: "svc:payment-service", kind: "http", direction: "out", operations: ["GET /payments"], count: 20, source: "otlp" },
      { id: "e4", from: "svc:order-service", to: "res:pg:outbox", kind: "db", direction: "both", operations: ["INSERT"], count: 40, source: "otlp" },
      { id: "e5", from: "svc:order-service", to: "res:kafka:orders", kind: "queue", direction: "out", operations: ["publish"], count: 40, source: "otlp" },
      { id: "e6", from: "res:kafka:orders", to: "svc:payment-service", kind: "queue", direction: "out", operations: ["consume"], count: 40, source: "otlp" },
      { id: "e7", from: "res:kafka:orders", to: "svc:inventory-service", kind: "queue", direction: "out", operations: ["consume"], count: 40, source: "otlp" },
      { id: "e8", from: "res:kafka:orders", to: "svc:notification-service", kind: "queue", direction: "out", operations: ["consume"], count: 40, source: "otlp" },
      { id: "e9", from: "svc:payment-service", to: "res:pg:inbox", kind: "db", direction: "both", operations: ["INSERT"], count: 35, source: "otlp" },
      { id: "e10", from: "svc:payment-service", to: "res:kafka:payments", kind: "queue", direction: "out", operations: ["publish"], count: 35, source: "otlp" },
      { id: "e11", from: "res:kafka:payments", to: "svc:order-service", kind: "queue", direction: "out", operations: ["consume"], count: 35, source: "otlp" },
      { id: "e12", from: "res:kafka:payments", to: "svc:analytics-worker", kind: "queue", direction: "out", operations: ["consume"], count: 35, source: "otlp" },
      { id: "e13", from: "svc:inventory-service", to: "res:pg:outbox", kind: "db", direction: "out", operations: ["SELECT"], count: 30, source: "otlp" },
      { id: "e14", from: "svc:notification-service", to: "res:redis:sessions", kind: "cache", direction: "out", operations: ["GET"], count: 25, source: "otlp" },
      { id: "e15", from: "svc:analytics-worker", to: "res:pg:inbox", kind: "db", direction: "out", operations: ["SELECT"], count: 15, source: "otlp" },
      { id: "e16", from: "svc:order-service", to: "svc:inventory-service", kind: "http", direction: "out", operations: ["POST /reserve"], count: 12, source: "otlp" },
      { id: "e17", from: "svc:payment-service", to: "svc:notification-service", kind: "http", direction: "out", operations: ["POST /notify"], count: 12, source: "otlp" },
      { id: "e18", from: "svc:order-service", to: "svc:notification-service", kind: "http", direction: "out", operations: ["POST /email"], count: 8, source: "otlp" },
      { id: "e19", from: "svc:inventory-service", to: "svc:analytics-worker", kind: "http", direction: "out", operations: ["POST /metric"], count: 8, source: "otlp" },
      { id: "e20", from: "svc:api-gateway", to: "svc:inventory-service", kind: "http", direction: "out", operations: ["GET /stock"], count: 18, source: "otlp" },
      { id: "e21", from: "svc:payment-service", to: "res:redis:sessions", kind: "cache", direction: "out", operations: ["GET"], count: 10, source: "otlp" },
    ],
  };

  const layout = computeStyle2Layout(topo, {}, new Set());
  assert.ok(layout.edges.length >= 20, `expected >= 20 edges, got ${layout.edges.length}`);

  const resourceIds = new Set<string>();
  const parentContainerByItem = new Map<string, string>();
  for (const c of layout.containers) {
    for (const item of c.items) {
      resourceIds.add(item.id);
      parentContainerByItem.set(item.id, c.container.id);
    }
  }

  const getObstacles = (fromId: string, toId: string): Rect[] => {
    const fromParent = parentContainerByItem.get(fromId);
    const toParent = parentContainerByItem.get(toId);
    const obs: Rect[] = [];
    for (const s of layout.services) {
      if (s.service.id !== fromId && s.service.id !== toId) obs.push(s.rect);
    }
    for (const c of layout.containers) {
      const cid = c.container.id;
      if (cid !== fromId && cid !== toId && cid !== fromParent && cid !== toParent) obs.push(c.rect);
      for (const item of c.items) {
        if (item.id !== fromId && item.id !== toId) obs.push(item.rect);
      }
    }
    return obs;
  };

  const minX = Math.min(...layout.services.map((s) => s.rect.x));
  const maxX = Math.max(...layout.services.map((s) => s.rect.x));
  const colBounds = {
    leftColMaxX: Math.max(...layout.services.filter((s) => s.rect.x <= minX + 24).map((s) => s.rect.x + s.rect.w)),
    rightColMinX: Math.min(...layout.services.filter((s) => s.rect.x >= maxX - 24).map((s) => s.rect.x)),
  };

  const inputs = layout.edges.map((pe) => ({
    id: pe.edge.id,
    fromId: pe.fromId,
    toId: pe.toId,
    fromRect: pe.fromRect,
    toRect: pe.toRect,
    fromIsResource: resourceIds.has(pe.fromId),
    obstacles: getObstacles(pe.fromId, pe.toId),
  }));
  const routed = routeAllConnectors(inputs, colBounds);

  for (const inp of inputs) {
    const geom = routed.get(inp.id)!;
    assert.ok(geom.points.length >= 2, `edge ${inp.id} should have >= 2 points`);
    for (let i = 0; i < geom.points.length - 1; i++) {
      const a = geom.points[i];
      const b = geom.points[i + 1];
      const isOrth = Math.abs(a.y - b.y) < 0.5 || Math.abs(a.x - b.x) < 0.5;
      assert.equal(isOrth, true, `non-orthogonal segment in ${inp.id}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      for (const r of inp.obstacles) {
        assert.equal(
          segmentHitsRect(a, b, r, 4),
          false,
          `edge ${inp.id} seg ${i} hits obstacle ${JSON.stringify(r)} (pts=${JSON.stringify(geom.points)})`
        );
      }
    }
  }
});

test("keeps >= 18px arrowhead clearance stubs on shop-monolith detour connectors", () => {
  const adminPortal: Rect = { x: 40, y: 120, w: 200, h: 90 };
  const webStorefront: Rect = { x: 40, y: 290, w: 200, h: 90 };
  const redis: Rect = { x: 430, y: 150, w: 210, h: 56 };
  const postgres: Rect = { x: 430, y: 310, w: 210, h: 56 };
  const shopMonolith: Rect = { x: 830, y: 132, w: 210, h: 92 };

  const edges = [
    {
      id: "admin-to-shop",
      fromId: "svc:admin-portal",
      toId: "svc:shop-monolith",
      fromRect: adminPortal,
      toRect: shopMonolith,
      fromIsResource: false,
      obstacles: [webStorefront, redis, postgres],
    },
    {
      id: "web-to-shop",
      fromId: "svc:web-storefront",
      toId: "svc:shop-monolith",
      fromRect: webStorefront,
      toRect: shopMonolith,
      fromIsResource: false,
      obstacles: [adminPortal, redis, postgres],
    },
  ];

  const routed = routeAllConnectors(edges);
  for (const edge of edges) {
    const geom = routed.get(edge.id)!;
    const pts = geom.points;
    assert.ok(pts.length >= 2, `${edge.id} must have >= 2 points`);
    for (let i = 0; i < pts.length - 1; i++) {
      for (const obs of edge.obstacles) {
        assert.equal(
          segmentHitsRect(pts[i], pts[i + 1], obs, 4),
          false,
          `${edge.id} segment ${i} intersects obstacle ${JSON.stringify(obs)} (pts=${JSON.stringify(pts)})`
        );
      }
      if (i >= 1) {
        assert.equal(
          segmentHitsRect(pts[i], pts[i + 1], edge.fromRect, 2),
          false,
          `${edge.id} segment ${i} hits own fromRect (pts=${JSON.stringify(pts)})`
        );
      }
      if (i <= pts.length - 3) {
        assert.equal(
          segmentHitsRect(pts[i], pts[i + 1], edge.toRect, 2),
          false,
          `${edge.id} segment ${i} hits own toRect (pts=${JSON.stringify(pts)})`
        );
      }
    }
    if (pts.length >= 3) {
      const firstLen = Math.abs(pts[1].x - pts[0].x) + Math.abs(pts[1].y - pts[0].y);
      const lastLen =
        Math.abs(pts[pts.length - 1].x - pts[pts.length - 2].x) +
        Math.abs(pts[pts.length - 1].y - pts[pts.length - 2].y);
      assert.ok(firstLen >= 18, `${edge.id} first stub too short (${firstLen}px): ${JSON.stringify(pts)}`);
      assert.ok(lastLen >= 18, `${edge.id} last stub too short (${lastLen}px): ${JSON.stringify(pts)}`);
    }
  }
});
