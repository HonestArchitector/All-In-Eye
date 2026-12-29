import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeTeamTopologies,
  deriveTeamsFromServiceOwners,
  formatTeamTopologiesBriefForAI,
} from "./teamTopologies.ts";
import type { DraftOverlay, Team, TeamInteraction, Topology } from "./types.ts";

function makeBaseTopology(): Topology {
  return {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:orders", name: "Orders", owner: "Checkout", source: "manual", hasSnapshot: false, lastSeen: "" },
      { id: "svc:cart", name: "Cart", owner: "Checkout", source: "manual", hasSnapshot: false, lastSeen: "" },
      { id: "svc:billing", name: "Billing", owner: "Payments", source: "manual", hasSnapshot: false, lastSeen: "" },
      { id: "svc:notify", name: "Notify", owner: "Comms", source: "manual", hasSnapshot: false, lastSeen: "" },
    ],
    containers: [
      {
        id: "cont:pg",
        name: "Postgres",
        kind: "postgres",
        resources: [
          { id: "res:shared_tbl", containerId: "cont:pg", name: "orders_tbl", kind: "table" },
          { id: "res:cart_tbl", containerId: "cont:pg", name: "cart_tbl", kind: "table" },
        ],
      },
      {
        id: "cont:kafka",
        name: "Kafka",
        kind: "kafka",
        resources: [
          { id: "res:order_events", containerId: "cont:kafka", name: "order.events", kind: "topic" },
        ],
      },
    ],
    edges: [],
  };
}

describe("teamTopologies", () => {
  it("derives teams from Service.owner without duplicating existing teams", () => {
    const topo = makeBaseTopology();
    const existing: Team[] = [
      { id: "team:checkout", name: "checkout", kind: "stream-aligned", serviceIds: ["svc:orders"] },
    ];
    const result = deriveTeamsFromServiceOwners(topo, existing);
    assert.equal(result.length, 3);
    assert.equal(result[0].id, "team:checkout");
    const payments = result.find((t) => t.name === "Payments");
    assert.ok(payments);
    assert.equal(payments.kind, "stream-aligned");
    assert.deepEqual(payments.serviceIds, ["svc:billing"]);
  });

  it("flags cross-team shared DB only when distinct teams share a table", () => {
    const topo = makeBaseTopology();
    topo.edges = [
      { id: "e1", from: "svc:orders", to: "res:shared_tbl", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "manual" },
      { id: "e2", from: "svc:billing", to: "res:shared_tbl", kind: "db", direction: "out", operations: ["UPDATE"], count: 1, source: "manual" },
      // Same team sharing cart_tbl must NOT trigger cross-team shared DB
      { id: "e3", from: "svc:orders", to: "res:cart_tbl", kind: "db", direction: "out", operations: ["UPDATE"], count: 1, source: "manual" },
      { id: "e4", from: "svc:cart", to: "res:cart_tbl", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "manual" },
    ];
    const teams: Team[] = [
      { id: "t:checkout", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:orders", "svc:cart"] },
      { id: "t:payments", name: "Payments", kind: "complicated-subsystem", serviceIds: ["svc:billing"] },
    ];

    const findings = analyzeTeamTopologies(topo, teams);
    assert.equal(findings.crossTeamSharedDbs.length, 1);
    assert.equal(findings.crossTeamSharedDbs[0].resourceId, "res:shared_tbl");
    assert.deepEqual(findings.crossTeamSharedDbs[0].teamNames, ["Checkout", "Payments"]);
    assert.equal(
      findings.heuristicFindings.filter((f) => f.kind === "cross_team_shared_db").length,
      1
    );
  });

  it("does not flag read-only cross-team SELECT consumer as shared DB writer", () => {
    const topo = makeBaseTopology();
    topo.edges = [
      { id: "e1", from: "svc:orders", to: "res:shared_tbl", kind: "db", direction: "out", operations: ["INSERT"], count: 1, source: "manual" },
      // Team B only reads (SELECT) — must NOT trigger cross_team_shared_db
      { id: "e2", from: "svc:billing", to: "res:shared_tbl", kind: "db", direction: "out", operations: ["SELECT"], count: 1, source: "manual" },
    ];
    const teams: Team[] = [
      { id: "t:checkout", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:orders"] },
      { id: "t:payments", name: "Payments", kind: "platform", serviceIds: ["svc:billing"] },
    ];

    const findings = analyzeTeamTopologies(topo, teams);
    assert.equal(findings.crossTeamSharedDbs.length, 0);
  });

  it("flags dual-owned DB resourceIds even when there are zero edges", () => {
    const topo = makeBaseTopology();
    const teams: Team[] = [
      { id: "t:checkout", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:orders"], resourceIds: ["res:shared_tbl"] },
      { id: "t:payments", name: "Payments", kind: "platform", serviceIds: ["svc:billing"], resourceIds: ["res:shared_tbl"] },
    ];
    const findings = analyzeTeamTopologies(topo, teams);
    assert.equal(findings.crossTeamSharedDbs.length, 1);
    assert.equal(findings.crossTeamSharedDbs[0].resourceId, "res:shared_tbl");
  });

  it("detects high sync coupling, facilitating mismatch, and undeclared sync deps while ignoring async queues", () => {
    const topo = makeBaseTopology();
    topo.edges = [
      // Checkout -> Payments: 2 undeclared sync edges
      { id: "e1", from: "svc:orders", to: "svc:billing", kind: "http", direction: "out", count: 1, source: "manual" },
      { id: "e2", from: "svc:cart", to: "svc:billing", kind: "http", direction: "out", count: 1, source: "manual" },
      // Checkout -> Comms: 1 sync edge over facilitating interaction
      { id: "e3", from: "svc:orders", to: "svc:notify", kind: "http", direction: "out", count: 1, source: "manual" },
      // Async queue edge should NOT count as sync coupling
      { id: "e4", from: "svc:orders", to: "svc:notify", kind: "queue", direction: "out", count: 1, source: "manual" },
    ];
    const teams: Team[] = [
      { id: "t:checkout", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:orders", "svc:cart"] },
      { id: "t:payments", name: "Payments", kind: "platform", serviceIds: ["svc:billing"] },
      { id: "t:comms", name: "Comms", kind: "enabling", serviceIds: ["svc:notify"] },
    ];
    const interactions: TeamInteraction[] = [
      { id: "i1", fromTeamId: "t:checkout", toTeamId: "t:comms", kind: "facilitating" },
    ];

    const findings = analyzeTeamTopologies(topo, teams, interactions);
    assert.equal(findings.highCrossTeamCoupling.length, 2);

    const facilitating = findings.highCrossTeamCoupling.find((c) => c.toTeamId === "t:comms");
    assert.ok(facilitating);
    assert.equal(facilitating.syncEdgeCount, 1);
    assert.equal(facilitating.totalEdgeCount, 2);
    assert.match(facilitating.mismatchReason ?? "", /Facilitating/);

    const undeclared = findings.highCrossTeamCoupling.find((c) => c.toTeamId === "t:payments");
    assert.ok(undeclared);
    assert.equal(undeclared.syncEdgeCount, 2);
    assert.match(undeclared.mismatchReason ?? "", /Undeclared/);

    // Explicit >=3 sync edges with x-as-a-service should also flag
    const board: DraftOverlay = {
      id: "b1",
      name: "B",
      removedEdges: [],
      addedNodes: [],
      addedEdges: [{ id: "e4", from: "svc:orders", to: "svc:notify", kind: "queue", sync: true }],
      notes: [],
    };
    topo.edges.push({ id: "e5", from: "svc:orders", to: "svc:billing", kind: "http", direction: "out", count: 1, source: "manual" });
    const withXaaS = analyzeTeamTopologies(
      topo,
      teams,
      [{ id: "i2", fromTeamId: "t:checkout", toTeamId: "t:payments", kind: "x-as-a-service" }],
      board
    );
    const highSync = withXaaS.highCrossTeamCoupling.find((c) => c.toTeamId === "t:payments");
    assert.ok(highSync);
    assert.equal(highSync.syncEdgeCount, 3);
    assert.match(highSync.mismatchReason ?? "", /High synchronous coupling/);
  });

  it("computes objective cognitive load counts and formats compact AI brief", () => {
    const topo = makeBaseTopology();
    topo.edges = [
      { id: "e1", from: "svc:orders", to: "res:cart_tbl", kind: "db", direction: "out", count: 1, source: "manual" },
      { id: "e2", from: "svc:orders", to: "svc:billing", kind: "http", direction: "out", count: 1, source: "manual" },
      { id: "e3", from: "svc:orders", to: "res:shared_tbl", kind: "db", direction: "out", count: 1, source: "manual" },
      { id: "e4", from: "svc:billing", to: "res:shared_tbl", kind: "db", direction: "out", count: 1, source: "manual" },
    ];
    const teams: Team[] = [
      { id: "t:checkout", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:orders", "svc:cart"] },
      { id: "t:payments", name: "Payments", kind: "platform", serviceIds: ["svc:billing"], resourceIds: ["res:order_events"] },
    ];

    const findings = analyzeTeamTopologies(topo, teams);
    const checkout = findings.cognitiveLoad.find((c) => c.teamId === "t:checkout");
    assert.ok(checkout);
    assert.equal(checkout.serviceCount, 2);
    assert.equal(checkout.resourceCount, 1); // cart_tbl solely owned by Checkout
    assert.equal(checkout.outgoingCrossTeamDeps, 1);
    assert.equal(checkout.incomingCrossTeamDeps, 0);
    assert.equal(checkout.activeCrossTeamDeps, 1);

    const payments = findings.cognitiveLoad.find((c) => c.teamId === "t:payments");
    assert.ok(payments);
    assert.equal(payments.serviceCount, 1);
    assert.equal(payments.resourceCount, 1); // explicit resourceIds
    assert.equal(payments.incomingCrossTeamDeps, 1);

    const brief = formatTeamTopologiesBriefForAI(findings);
    assert.match(brief, /Team Topologies & Conway's Law Brief/);
    assert.match(brief, /orders_tbl/);
    assert.match(brief, /Checkout \(stream-aligned\): 2 svcs, 1 res, 1 x-team deps/);
  });
});
