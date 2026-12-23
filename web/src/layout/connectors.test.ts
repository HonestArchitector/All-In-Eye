import assert from "node:assert/strict";
import test from "node:test";
import { computeConnectorGeometry, formatEdgeBadge, shouldShowEdgeBadge } from "./connectors.ts";
import type { Rect } from "./style2Layout.ts";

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
