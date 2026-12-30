import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyBulkDeleteToBoard,
  applyBulkMoveToBoard,
  computeMinContainerSize,
  findContainingDraftContainer,
  findItemsInMarquee,
  resolveReparentOnDrop,
  resolveTeamMembersInRect,
} from "./boardInteractions.ts";
import type { DraftContainer, DraftNode, DraftOverlay } from "./types.ts";

describe("boardInteractions", () => {
  it("findContainingDraftContainer picks smallest enclosing container", () => {
    const outer: DraftContainer = { id: "outer", name: "Outer", kind: "domain", x: 0, y: 0, w: 600, h: 400 };
    const inner: DraftContainer = { id: "inner", name: "PG", kind: "postgres", x: 100, y: 80, w: 240, h: 140 };

    assert.equal(findContainingDraftContainer(150, 120, [outer, inner])?.id, "inner");
    assert.equal(findContainingDraftContainer(50, 50, [outer, inner])?.id, "outer");
    assert.equal(findContainingDraftContainer(900, 900, [outer, inner]), undefined);
  });

  it("resolveReparentOnDrop reparents non-services, expands if clipped, detaches outside, and ignores services", () => {
    const pg: DraftContainer = { id: "pg", name: "Postgres", kind: "postgres", x: 100, y: 100, w: 220, h: 120 };

    const insideNode: DraftNode = { id: "t1", name: "orders", kind: "table", x: 120, y: 140 };
    const resIn = resolveReparentOnDrop(insideNode, [pg]);
    assert.equal(resIn.containerId, "pg");
    assert.equal(resIn.expandedContainer, undefined);

    const edgeNode: DraftNode = { id: "t2", name: "items", kind: "table", x: 200, y: 160 };
    const resExpand = resolveReparentOnDrop(edgeNode, [pg]);
    assert.equal(resExpand.containerId, "pg");
    assert.ok(resExpand.expandedContainer);
    assert.ok(resExpand.expandedContainer!.w >= 200 + 164 + 12 - 100);
    assert.ok(resExpand.expandedContainer!.h >= 160 + 56 + 12 - 100);

    const outNode: DraftNode = { id: "t3", name: "orphan", kind: "table", containerId: "pg", x: 500, y: 500 };
    const resOut = resolveReparentOnDrop(outNode, [pg]);
    assert.equal(resOut.containerId, undefined);

    const svcNode: DraftNode = { id: "s1", name: "API", kind: "service", containerId: "pg", x: 500, y: 500 };
    const resSvc = resolveReparentOnDrop(svcNode, [pg]);
    assert.equal(resSvc.containerId, "pg");
  });

  it("computeMinContainerSize prevents clipping child nodes", () => {
    const pg: DraftContainer = { id: "pg", name: "Postgres", kind: "postgres", x: 100, y: 100, w: 400, h: 300 };
    const minEmpty = computeMinContainerSize(pg, []);
    assert.deepEqual(minEmpty, { minW: 180, minH: 96 });

    const child: DraftNode = { id: "t1", name: "orders", kind: "table", containerId: "pg", x: 180, y: 200 };
    const other: DraftNode = { id: "t2", name: "other", kind: "table", x: 900, y: 900 };
    const minWithChild = computeMinContainerSize(pg, [child, other]);
    assert.equal(minWithChild.minW, 180 + 164 + 12 - 100);
    assert.equal(minWithChild.minH, 200 + 56 + 12 - 100);
  });

  it("findItemsInMarquee handles inverted drags and intersections", () => {
    const items = [
      { id: "a", rect: { x: 10, y: 10, w: 50, h: 50 } },
      { id: "b", rect: { x: 100, y: 100, w: 50, h: 50 } },
      { id: "c", rect: { x: 400, y: 400, w: 50, h: 50 } },
    ];
    assert.deepEqual(findItemsInMarquee({ x: 120, y: 120, w: -80, h: -80 }, items), ["a", "b"]);
  });

  it("resolveTeamMembersInRect selects services and resources by center point", () => {
    const services = new Map([
      ["s1", { x: 0, y: 0, w: 100, h: 60 }], // center 50, 30
      ["s2", { x: 300, y: 300, w: 100, h: 60 }], // center 350, 330
    ]);
    const resources = new Map([
      ["r1", { x: 20, y: 80, w: 100, h: 40 }], // center 70, 100
    ]);
    const res = resolveTeamMembersInRect({ x: 0, y: 0, w: 200, h: 150 }, services, resources);
    assert.deepEqual(res.serviceIds, ["s1"]);
    assert.deepEqual(res.resourceIds, ["r1"]);
  });

  it("applyBulkMoveToBoard avoids double-moving children of selected containers", () => {
    const board: DraftOverlay = {
      positions: {},
      removedEdges: [],
      addedContainers: [{ id: "c1", name: "PG", kind: "postgres", x: 100, y: 100, w: 240, h: 140 }],
      addedNodes: [
        { id: "n1", name: "orders", kind: "table", containerId: "c1", x: 120, y: 150 },
        { id: "n2", name: "api", kind: "service", x: 400, y: 100 },
        { id: "n3", name: "worker", kind: "service", x: 700, y: 100 },
      ],
      addedEdges: [],
      notes: [{ id: "note1", text: "hi", x: 50, y: 50 }],
    };

    // Select both container c1 and its child n1, plus n2 and note1
    const moved = applyBulkMoveToBoard(board, new Set(["c1", "n1", "n2", "note1"]), 32, -16);
    assert.equal(moved.addedContainers![0].x, 132);
    assert.equal(moved.addedContainers![0].y, 84);
    assert.equal(moved.addedNodes[0].x, 152); // moved ONCE, not 184
    assert.equal(moved.addedNodes[0].y, 134);
    assert.equal(moved.addedNodes[1].x, 432);
    assert.equal(moved.addedNodes[2].x, 700); // untouched
    assert.equal(moved.notes[0].x, 82);
    assert.equal(moved.notes[0].y, 34);

    // Selecting only container c1 also moves its child n1 once
    const movedContOnly = applyBulkMoveToBoard(board, new Set(["c1"]), 16, 16);
    assert.equal(movedContOnly.addedNodes[0].x, 136);
    assert.equal(movedContOnly.addedNodes[0].y, 166);
  });

  it("applyBulkDeleteToBoard removes items, connected edges, and detaches orphans", () => {
    const board: DraftOverlay = {
      positions: {},
      removedEdges: [],
      addedContainers: [{ id: "c1", name: "PG", kind: "postgres", x: 100, y: 100, w: 240, h: 140 }],
      addedNodes: [
        { id: "n1", name: "orders", kind: "table", containerId: "c1", x: 120, y: 150 },
        { id: "n2", name: "api", kind: "service", x: 400, y: 100 },
        { id: "n3", name: "worker", kind: "service", x: 700, y: 100 },
      ],
      addedEdges: [
        { id: "e1", from: "n2", to: "n1", label: "SQL" },
        { id: "e2", from: "n1", to: "n3", label: "sync" },
        { id: "e3", from: "n2", to: "n3", label: "http" },
      ],
      notes: [{ id: "note1", text: "hi", x: 50, y: 50 }],
    };

    const deleted = applyBulkDeleteToBoard(board, new Set(["c1", "n2", "note1"]));
    assert.equal(deleted.addedContainers!.length, 0);
    assert.equal(deleted.notes.length, 0);
    assert.deepEqual(
      deleted.addedNodes.map((n) => ({ id: n.id, containerId: n.containerId })),
      [
        { id: "n1", containerId: undefined },
        { id: "n3", containerId: undefined },
      ]
    );
    assert.deepEqual(deleted.addedEdges.map((e) => e.id), ["e2"]);
  });
});
