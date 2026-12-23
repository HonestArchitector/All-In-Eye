import assert from "node:assert/strict";
import test from "node:test";
import type { FactEdge, FactModule, FactType } from "../domain/types.ts";
import { computeDrilldownLayout } from "./drilldownLayout.ts";

const modules: FactModule[] = [
  { id: "api/http", layer: "Presentation", files: 6, loc: 480 },
  { id: "app/orders", layer: "Application", files: 8, loc: 810 },
  { id: "domain/order", layer: "Domain", files: 5, loc: 540 },
  { id: "infra/postgres", layer: "Infrastructure", files: 4, loc: 390 },
  { id: "infra/kafka", layer: "Infrastructure", files: 3, loc: 260 },
];

const edges: FactEdge[] = [
  { from: "api/http", to: "app/orders" },
  { from: "app/orders", to: "domain/order" },
  { from: "infra/postgres", to: "domain/order" },
  { from: "infra/kafka", to: "domain/order" },
];

const types: FactType[] = [
  { id: "api/http.OrderHandler", name: "OrderHandler", kind: "struct", moduleId: "api/http" },
  { id: "app/orders.CreateOrder", name: "CreateOrder", kind: "struct", moduleId: "app/orders" },
  { id: "domain/order.Order", name: "Order", kind: "struct", moduleId: "domain/order" },
];

const typeEdges: FactEdge[] = [
  { from: "api/http.OrderHandler", to: "app/orders.CreateOrder" },
  { from: "app/orders.CreateOrder", to: "domain/order.Order" },
];

test("places layers in canonical Clean Architecture order with module edges", () => {
  const layout = computeDrilldownLayout(modules, edges, types, typeEdges, false);

  assert.deepEqual(
    layout.layers.map((l) => l.layer),
    ["Presentation", "Application", "Domain", "Infrastructure"]
  );
  assert.equal(layout.modules.length, 5);
  assert.equal(layout.edges.length, 4);
  assert.equal(layout.edges[0].kind, "module");

  // Presentation must be positioned above Application, which is above Domain
  const presY = layout.layers[0].rect.y;
  const appY = layout.layers[1].rect.y;
  const domY = layout.layers[2].rect.y;
  const infraY = layout.layers[3].rect.y;
  assert.ok(presY < appY && appY < domY && domY < infraY);
});

test("expands modules with types and renders type-level edges when showTypes is true", () => {
  const layout = computeDrilldownLayout(modules, edges, types, typeEdges, true);

  assert.equal(layout.edges.length, 2);
  assert.equal(layout.edges[0].kind, "type");

  const apiMod = layout.modules.find((m) => m.module.id === "api/http");
  assert.ok(apiMod);
  assert.equal(apiMod.types.length, 1);
  assert.ok(apiMod.rect.h > 64);
});
