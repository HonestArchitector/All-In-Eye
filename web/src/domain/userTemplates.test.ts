import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyTeamTemplateToBoard,
  captureObjectTemplateFromBoard,
  captureObjectTemplateFromSelection,
  captureTeamTemplateFromBoard,
  instantiateObjectTemplate,
} from "./userTemplates.ts";
import type { DraftOverlay, Team, TeamInteraction, Topology } from "./types.ts";

describe("userTemplates", () => {
  it("captures and normalizes object template coordinates to (0, 0)", () => {
    const board: DraftOverlay = {
      positions: {},
      addedContainers: [
        { id: "c1", name: "PostgreSQL", kind: "postgres", x: 300, y: 120, w: 220, h: 112 },
      ],
      addedNodes: [
        { id: "n1", name: "Order Service", kind: "service", x: 100, y: 200 },
        { id: "n2", name: "orders", kind: "table", containerId: "c1", x: 320, y: 160 },
      ],
      addedEdges: [
        { id: "e1", from: "n1", to: "n2", label: "SQL", protocol: "PostgreSQL" },
        { id: "e-ext", from: "n1", to: "live:svc", label: "HTTP" },
      ],
      removedEdges: [],
      notes: [],
    };

    const tpl = captureObjectTemplateFromBoard(board, "  Order Stack  ");
    assert.ok(tpl);
    assert.equal(tpl.name, "Order Stack");
    assert.equal(tpl.containers[0].x, 200);
    assert.equal(tpl.containers[0].y, 0);
    assert.equal(tpl.nodes[0].x, 0);
    assert.equal(tpl.nodes[0].y, 80);
    // External edge pointing outside the captured draft objects is excluded
    assert.equal(tpl.edges.length, 1);
    assert.equal(tpl.edges[0].from, "n1");

    const built = instantiateObjectTemplate(tpl, 500, 400, "abc");
    assert.equal(built.containers.length, 1);
    assert.equal(built.nodes.length, 2);
    assert.equal(built.edges.length, 1);
    assert.notEqual(built.containers[0].id, "c1");
    assert.notEqual(built.nodes[0].id, "n1");
    assert.equal(built.nodes[1].containerId, built.containers[0].id);
    assert.equal(built.edges[0].from, built.nodes[0].id);
    assert.equal(built.edges[0].to, built.nodes[1].id);
    assert.equal(built.nodes[0].x, 500);
    assert.equal(built.nodes[0].y, 480);
  });

  it("returns null when capturing an empty board or blank name", () => {
    const empty: DraftOverlay = {
      positions: {},
      addedNodes: [],
      addedEdges: [],
      removedEdges: [],
      notes: [],
    };
    assert.equal(captureObjectTemplateFromBoard(empty, "Test"), null);
    assert.equal(captureObjectTemplateFromBoard(empty, "   "), null);
  });

  it("captures and applies Team Topologies presets by case-insensitive name matching", () => {
    const sourceTopo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "src:order", name: "Order Service", kind: "service" },
        { id: "src:gw", name: "API Gateway", kind: "service" },
      ],
      containers: [
        {
          id: "src:pg",
          name: "Orders DB",
          kind: "postgres",
          resources: [{ id: "src:tbl", name: "orders_table", kind: "table" }],
        },
      ],
      edges: [],
    };
    const teams: Team[] = [
      {
        id: "t1",
        name: "Orders Core",
        kind: "stream-aligned",
        serviceIds: ["src:order"],
        resourceIds: ["src:tbl"],
      },
      {
        id: "t2",
        name: "Platform Edge",
        kind: "platform",
        serviceIds: ["src:gw"],
      },
    ];
    const interactions: TeamInteraction[] = [
      { id: "i1", fromTeamId: "t1", toTeamId: "t2", kind: "x-as-a-service", notes: "Ingress" },
    ];

    const tpl = captureTeamTemplateFromBoard(teams, interactions, sourceTopo, "Default Org");
    assert.ok(tpl);
    assert.equal(tpl.teams.length, 2);
    assert.deepEqual(tpl.teams[0].serviceNames, ["Order Service"]);
    assert.deepEqual(tpl.teams[0].resourceNames, ["orders_table"]);
    assert.equal(tpl.interactions.length, 1);

    const targetTopo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "dst:order", name: "order service", kind: "service" },
        { id: "dst:gw", name: "API Gateway", kind: "service" },
      ],
      containers: [
        {
          id: "dst:pg",
          name: "Orders DB",
          kind: "postgres",
          resources: [{ id: "dst:tbl", name: "ORDERS_TABLE", kind: "table" }],
        },
      ],
      edges: [],
    };

    const applied = applyTeamTemplateToBoard(tpl, [], [], targetTopo);
    assert.equal(applied.addedTeams, 2);
    assert.equal(applied.matchedMembers, 3);
    assert.deepEqual(applied.teams[0].serviceIds, ["dst:order"]);
    assert.deepEqual(applied.teams[0].resourceIds, ["dst:tbl"]);
    assert.equal(applied.interactions.length, 1);
    assert.equal(applied.interactions[0].fromTeamId, applied.teams[0].id);
    assert.equal(applied.interactions[0].toTeamId, applied.teams[1].id);

    // Applying again is idempotent (no duplicate teams or interactions)
    const reapplied = applyTeamTemplateToBoard(tpl, applied.teams, applied.interactions, targetTopo);
    assert.equal(reapplied.addedTeams, 0);
    assert.equal(reapplied.teams.length, 2);
    assert.equal(reapplied.interactions.length, 1);
  });

  it("captures only selected nodes, containers, their children, and internal edges", () => {
    const board: DraftOverlay = {
      positions: {},
      addedContainers: [
        { id: "c1", name: "PG", kind: "postgres", x: 300, y: 120, w: 220, h: 112 },
        { id: "c2", name: "Other", kind: "redis", x: 900, y: 120, w: 220, h: 112 },
      ],
      addedNodes: [
        { id: "n1", name: "Order Service", kind: "service", x: 100, y: 200 },
        { id: "n2", name: "orders", kind: "table", containerId: "c1", x: 320, y: 160 },
        { id: "n3", name: "unrelated", kind: "service", x: 700, y: 500 },
      ],
      addedEdges: [
        { id: "e1", from: "n1", to: "n2", label: "SQL" },
        { id: "e2", from: "n1", to: "n3", label: "HTTP" },
      ],
      removedEdges: [],
      notes: [],
    };

    const tpl = captureObjectTemplateFromSelection(
      board,
      new Set(["n1"]),
      new Set(["c1"]),
      "Selected Subgraph"
    );
    assert.ok(tpl);
    assert.equal(tpl.name, "Selected Subgraph");
    assert.deepEqual(tpl.containers.map((c) => c.id), ["c1"]);
    // Includes n1 (directly selected) and n2 (child of selected c1), excludes n3
    assert.deepEqual(tpl.nodes.map((n) => n.id), ["n1", "n2"]);
    assert.deepEqual(tpl.edges.map((e) => e.id), ["e1"]);
    assert.equal(tpl.nodes[0].x, 0);
    assert.equal(tpl.containers[0].y, 0);

    assert.equal(captureObjectTemplateFromSelection(board, new Set(), new Set(), "Empty"), null);
    assert.equal(captureObjectTemplateFromSelection(board, new Set(["n1"]), new Set(), "   "), null);
  });
});
