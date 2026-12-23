import assert from "node:assert/strict";
import test from "node:test";
import { autoLayoutDraftOverlay, BOARD_TEMPLATES, snapToGrid } from "./boardTemplates.ts";
import type { DraftOverlay } from "./types.ts";

test("all 4 board templates produce valid connected nodes and edges", () => {
  assert.equal(BOARD_TEMPLATES.length, 4);
  for (const tpl of BOARD_TEMPLATES) {
    const built = tpl.build(80, 120, "t1");
    assert.ok(built.nodes.length >= 3, `${tpl.id} should have >=3 nodes`);
    assert.ok(built.edges.length >= 2, `${tpl.id} should have >=2 edges`);
    const nodeIds = new Set(built.nodes.map((n) => n.id));
    for (const e of built.edges) {
      assert.ok(nodeIds.has(e.from), `${tpl.id} edge.from exists`);
      assert.ok(nodeIds.has(e.to), `${tpl.id} edge.to exists`);
    }
  }
});

test("snapToGrid rounds to nearest grid increment", () => {
  assert.equal(snapToGrid(23, 16), 16);
  assert.equal(snapToGrid(25, 16), 32);
  assert.equal(snapToGrid(0, 16), 0);
});

test("autoLayoutDraftOverlay aligns services, containers, and child resources without overlap", () => {
  const tpl = BOARD_TEMPLATES[1].build(0, 0, "x");
  const draft: DraftOverlay = {
    id: "b1",
    name: "Blank",
    mode: "blank",
    removedEdges: [],
    addedContainers: tpl.containers,
    addedNodes: tpl.nodes,
    addedEdges: tpl.edges,
    notes: [{ id: "n1", text: "ADR note", x: 10, y: 10 }],
  };
  const laid = autoLayoutDraftOverlay(draft);
  assert.equal(laid.addedContainers?.length, 2);
  const [c1, c2] = laid.addedContainers!;
  assert.ok(c2.y >= c1.y + c1.h, "containers should not overlap vertically");
});
