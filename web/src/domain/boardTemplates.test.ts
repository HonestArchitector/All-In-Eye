import assert from "node:assert/strict";
import test from "node:test";
import {
  autoLayoutDraftOverlay,
  BOARD_TEMPLATES,
  buildBoardFromTemplate,
  FEATURED_STARTER_TEMPLATE_IDS,
  findTemplateInsertOrigin,
  getFeaturedStarterTemplates,
  inferDraftEdgeMeta,
  snapToGrid,
} from "./boardTemplates.ts";
import { boardToTopology } from "./boardTopology.ts";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import { sanitizeEdgeResiliencePolicy } from "./edgeResilience.ts";
import type { DraftOverlay } from "./types.ts";

test("all 9 board templates produce valid connected nodes and edges", () => {
  assert.equal(BOARD_TEMPLATES.length, 9);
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

test("autoLayoutDraftOverlay spreads services into layered columns capped at 4 per column", () => {
  const draft: DraftOverlay = {
    id: "b2",
    name: "Layered",
    mode: "blank",
    removedEdges: [],
    addedContainers: [{ id: "c1", name: "PG", kind: "postgres", x: 0, y: 0, w: 220, h: 120 }],
    addedNodes: [
      { id: "s1", name: "Gateway", kind: "service", x: 0, y: 0 },
      { id: "s2", name: "Orders", kind: "service", x: 0, y: 0 },
      { id: "s3", name: "Billing", kind: "service", x: 0, y: 0 },
      { id: "s4", name: "Catalog", kind: "service", x: 0, y: 0 },
      { id: "s5", name: "Auth", kind: "service", x: 0, y: 0 },
      { id: "s6", name: "Notify", kind: "service", x: 0, y: 0 },
    ],
    addedEdges: [
      { id: "e1", from: "s1", to: "s2" },
      { id: "e2", from: "s2", to: "s3" },
    ],
    notes: [],
  };
  const laid = autoLayoutDraftOverlay(draft);
  const byId = new Map(laid.addedNodes.map((n) => [n.id, n]));
  assert.ok(byId.get("s2")!.x > byId.get("s1")!.x, "s2 should be right of s1");
  assert.ok(byId.get("s3")!.x > byId.get("s2")!.x, "s3 should be right of s2");
  const distinctCols = new Set(laid.addedNodes.map((n) => n.x));
  assert.ok(distinctCols.size >= 3, "services should occupy multiple columns");
  const maxNodeRight = Math.max(...laid.addedNodes.map((n) => n.x + 190));
  assert.ok(laid.addedContainers![0].x >= maxNodeRight, "container should sit to the right of services");
});

test("findTemplateInsertOrigin places new templates to the right of existing content", () => {
  const empty: DraftOverlay = {
    id: "e",
    name: "Empty",
    mode: "blank",
    removedEdges: [],
    addedNodes: [],
    addedEdges: [],
    notes: [],
  };
  assert.deepEqual(findTemplateInsertOrigin(empty), { x: 80, y: 80 });

  const populated: DraftOverlay = {
    id: "p",
    name: "Populated",
    mode: "blank",
    removedEdges: [],
    addedContainers: [{ id: "c1", name: "DB", kind: "postgres", x: 300, y: 120, w: 240, h: 120 }],
    addedNodes: [{ id: "s1", name: "API", kind: "service", x: 80, y: 90 }],
    addedEdges: [],
    notes: [],
  };
  assert.deepEqual(findTemplateInsertOrigin(populated), { x: 620, y: 90 });
});

test("inferDraftEdgeMeta derives protocol and sync/async from endpoint kinds", () => {
  const draft: DraftOverlay = {
    id: "m1",
    name: "Meta",
    mode: "blank",
    removedEdges: [],
    addedContainers: [
      { id: "c:pg", name: "PG", kind: "postgres", x: 0, y: 0, w: 200, h: 100 },
      { id: "c:kafka", name: "Kafka", kind: "kafka", x: 0, y: 0, w: 200, h: 100 },
      { id: "c:rabbit", name: "Rabbit", kind: "rabbitmq", x: 0, y: 0, w: 200, h: 100 },
      { id: "c:redis", name: "Redis", kind: "redis", x: 0, y: 0, w: 200, h: 100 },
    ],
    addedNodes: [
      { id: "s1", name: "Orders", kind: "service", x: 0, y: 0 },
      { id: "s2", name: "Billing", kind: "service", x: 0, y: 0 },
      { id: "t1", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 0, y: 0 },
    ],
    addedEdges: [],
    notes: [],
  };
  assert.deepEqual(inferDraftEdgeMeta("s1", "c:pg", draft), { label: "SQL", protocol: "PostgreSQL", sync: true });
  assert.deepEqual(inferDraftEdgeMeta("s1", "c:redis", draft), { label: "GET/SET", protocol: "Redis", sync: true });
  assert.deepEqual(inferDraftEdgeMeta("s1", "t1", draft), { label: "publish", protocol: "Kafka", sync: false });
  assert.deepEqual(inferDraftEdgeMeta("t1", "s2", draft), { label: "consume", protocol: "Kafka", sync: false });
  assert.deepEqual(inferDraftEdgeMeta("s1", "c:rabbit", draft), { label: "publish", protocol: "AMQP", sync: false });
  assert.deepEqual(inferDraftEdgeMeta("s1", "s2", draft), { label: "HTTP", protocol: "HTTP", sync: true });

  const replDraft: DraftOverlay = {
    ...draft,
    addedContainers: [
      ...draft.addedContainers!,
      { id: "c:pg2", name: "PG Replica", kind: "postgres", x: 0, y: 0, w: 200, h: 100 },
    ],
    addedNodes: [
      ...draft.addedNodes,
      { id: "tbl:p", name: "primary_db", kind: "table", containerId: "c:pg", x: 0, y: 0 },
      { id: "tbl:r", name: "replica_db", kind: "table", containerId: "c:pg2", x: 0, y: 0 },
    ],
  };
  assert.deepEqual(inferDraftEdgeMeta("c:pg", "c:pg2", replDraft), {
    label: "replication",
    protocol: "Replication",
    sync: false,
  });
  assert.deepEqual(inferDraftEdgeMeta("tbl:p", "tbl:r", replDraft), {
    label: "replication",
    protocol: "Replication",
    sync: false,
  });
});

test("new system design templates include presets, replication, shards, and zone metadata", () => {
  const highLoad = BOARD_TEMPLATES.find((t) => t.id === "high-load-web")!;
  const builtHighLoad = highLoad.build(80, 120, "hl");
  assert.ok(builtHighLoad.nodes.some((n) => n.presetId === "cdn"));
  assert.ok(builtHighLoad.nodes.some((n) => n.presetId === "client"));
  assert.ok(builtHighLoad.nodes.some((n) => n.presetId === "load-balancer"));
  assert.ok(builtHighLoad.edges.some((e) => e.kind === "replication"));
  assert.ok(builtHighLoad.containers.some((c) => c.zone === "AZ-1"));
  assert.ok(builtHighLoad.containers.some((c) => c.zone === "AZ-2"));

  const cqrs = BOARD_TEMPLATES.find((t) => t.id === "cqrs-search-olap")!;
  const builtCqrs = cqrs.build(80, 120, "cq");
  assert.ok(builtCqrs.nodes.some((n) => n.presetId === "api-gateway"));
  assert.ok(builtCqrs.nodes.some((n) => n.presetId === "cdc-pipeline"));
  assert.ok(builtCqrs.nodes.some((n) => n.presetId === "search-index"));
  assert.ok(builtCqrs.nodes.some((n) => n.presetId === "olap-store"));
  assert.ok(builtCqrs.nodes.some((n) => (n.simProfile?.shards ?? 1) > 1));

  const multiAz = BOARD_TEMPLATES.find((t) => t.id === "multi-az-failover")!;
  const builtMultiAz = multiAz.build(80, 120, "az");
  assert.ok(builtMultiAz.edges.some((e) => e.kind === "replication"));
  assert.ok(builtMultiAz.nodes.some((n) => n.zone === "AZ-1"));
  assert.ok(builtMultiAz.nodes.some((n) => n.zone === "AZ-2"));

  const board: DraftOverlay = {
    id: "b-maz",
    name: "Multi-AZ",
    mode: "standalone",
    removedEdges: [],
    addedContainers: builtMultiAz.containers,
    addedNodes: builtMultiAz.nodes,
    addedEdges: builtMultiAz.edges,
    notes: [],
  };
  const findings = analyzeClientHeuristics(boardToTopology(board), board);
  assert.equal(
    findings.filter((f) => f.kind === "single_az_exposure").length,
    0,
    "multi-az-failover should have 0 single_az_exposure findings"
  );
  assert.equal(
    findings.filter((f) => f.kind === "single_point_of_failure").length,
    0,
    "multi-az-failover should have 0 single_point_of_failure findings"
  );
});

test("all built-in templates reserve roomy horizontal edge corridors and vertical container separation", () => {
  const NODE_W = 164;
  for (const tpl of BOARD_TEMPLATES) {
    const built = tpl.build(80, 120, "space");
    const nodeById = new Map(built.nodes.map((n) => [n.id, n]));
    for (const e of built.edges) {
      const from = nodeById.get(e.from)!;
      const to = nodeById.get(e.to)!;
      if (Math.abs(from.x - to.x) > 40) {
        const left = from.x < to.x ? from : to;
        const right = from.x < to.x ? to : from;
        const clearGap = right.x - (left.x + NODE_W);
        assert.ok(
          clearGap >= 120,
          `${tpl.id} edge ${e.id} horizontal gap ${clearGap}px should be >= 120px`
        );
      }
    }
    const sortedConts = [...built.containers].sort((a, b) => a.y - b.y);
    for (let i = 1; i < sortedConts.length; i++) {
      const prev = sortedConts[i - 1];
      const curr = sortedConts[i];
      if (Math.abs(prev.x - curr.x) < prev.w) {
        const vGap = curr.y - (prev.y + prev.h);
        assert.ok(
          vGap >= 40,
          `${tpl.id} containers ${prev.id}/${curr.id} vertical gap ${vGap}px should be >= 40px`
        );
      }
    }
  }
});

test("Wave 2 resilience templates carry valid sanitized policies and zero resilience heuristic findings", () => {
  const legacyIds = [
    "service-pg-redis",
    "transactional-outbox",
    "api-gateway-bff",
    "event-driven-saga",
    "high-load-web",
    "cqrs-search-olap",
    "multi-az-failover",
  ];
  for (const id of legacyIds) {
    const tpl = BOARD_TEMPLATES.find((t) => t.id === id)!;
    assert.ok(tpl, `legacy template ${id} should exist`);
    const built = tpl.build(80, 120, "leg");
    const board: DraftOverlay = {
      id: `b-${id}`,
      name: id,
      mode: "standalone",
      removedEdges: [],
      addedContainers: built.containers,
      addedNodes: built.nodes,
      addedEdges: built.edges,
      notes: [],
    };
    const findings = analyzeClientHeuristics(boardToTopology(board), board);
    assert.equal(
      findings.filter((f) => f.kind === "retry_storm_risk").length,
      0,
      `${id} should have 0 retry_storm_risk findings`
    );
    assert.equal(
      findings.filter((f) => f.kind === "timeout_cascade").length,
      0,
      `${id} should have 0 timeout_cascade findings`
    );
    assert.equal(
      findings.filter((f) => f.kind === "dual_write_hazard").length,
      0,
      `${id} should have 0 dual_write_hazard findings`
    );
  }

  const resilient3p = BOARD_TEMPLATES.find((t) => t.id === "resilient-third-party")!;
  assert.ok(resilient3p, "resilient-third-party template should exist");
  const built3p = resilient3p.build(80, 120, "r3p");
  for (const e of built3p.edges) {
    if (e.resilience) {
      assert.deepEqual(sanitizeEdgeResiliencePolicy(e.resilience), e.resilience);
    }
  }
  const board3p: DraftOverlay = {
    id: "b-r3p",
    name: "Resilient 3P",
    mode: "standalone",
    removedEdges: [],
    addedContainers: built3p.containers,
    addedNodes: built3p.nodes,
    addedEdges: built3p.edges,
    notes: [],
  };
  const findings3p = analyzeClientHeuristics(boardToTopology(board3p), board3p);
  assert.equal(findings3p.filter((f) => f.kind === "retry_storm_risk").length, 0);
  assert.equal(findings3p.filter((f) => f.kind === "timeout_cascade").length, 0);
  assert.equal(findings3p.filter((f) => f.kind === "dual_write_hazard").length, 0);
  assert.equal(findings3p.filter((f) => f.kind === "single_point_of_failure").length, 0);

  const outboxCdc = BOARD_TEMPLATES.find((t) => t.id === "outbox-cdc-resilient")!;
  assert.ok(outboxCdc, "outbox-cdc-resilient template should exist");
  const builtOutbox = outboxCdc.build(80, 120, "obx");
  for (const e of builtOutbox.edges) {
    if (e.resilience) {
      assert.deepEqual(sanitizeEdgeResiliencePolicy(e.resilience), e.resilience);
    }
  }
  const boardOutbox: DraftOverlay = {
    id: "b-outbox",
    name: "Outbox CDC Resilient",
    mode: "standalone",
    removedEdges: [],
    addedContainers: builtOutbox.containers,
    addedNodes: builtOutbox.nodes,
    addedEdges: builtOutbox.edges,
    notes: [],
  };
  const findingsOutbox = analyzeClientHeuristics(boardToTopology(boardOutbox), boardOutbox);
  assert.deepEqual(
    findingsOutbox.filter((f) =>
      [
        "dual_write_hazard",
        "shared_db_table",
        "orphan_resource",
        "distributed_cycle",
        "retry_storm_risk",
        "timeout_cascade",
        "single_point_of_failure",
        "hot_shard_risk",
        "single_az_exposure",
      ].includes(f.kind)
    ),
    []
  );
  // Existing board-agnostic detectors still emit high_blast_radius (for outbox_events and orders.events)
  // and unowned_service (DraftNode has no owner field).
  assert.deepEqual(
    findingsOutbox.map((f) => f.kind).sort(),
    ["high_blast_radius", "high_blast_radius", "unowned_service"]
  );
});

test("all board templates include non-empty concise tags", () => {
  for (const tpl of BOARD_TEMPLATES) {
    assert.ok(Array.isArray(tpl.tags) && tpl.tags.length >= 2, `${tpl.id} should define tags`);
    for (const tag of tpl.tags!) {
      assert.ok(tag.trim().length > 0, `${tpl.id} tag should be non-empty`);
    }
  }
});

test("getFeaturedStarterTemplates returns the 4 featured templates in order with tags", () => {
  const featured = getFeaturedStarterTemplates();
  assert.deepEqual(
    featured.map((t) => t.id),
    [...FEATURED_STARTER_TEMPLATE_IDS]
  );
  assert.equal(featured.length, 4);
  for (const tpl of featured) {
    assert.ok(Array.isArray(tpl.tags) && tpl.tags.length >= 2, `${tpl.id} should have tags`);
  }
});

test("buildBoardFromTemplate creates a deterministic blank-mode DraftOverlay and returns null for unknown IDs", () => {
  assert.equal(
    buildBoardFromTemplate("does-not-exist", { boardId: "b-miss", suffix: "abc12" }),
    null
  );

  const board = buildBoardFromTemplate("service-pg-redis", {
    boardId: "board-42",
    suffix: "s42",
  });
  assert.ok(board);
  assert.equal(board.id, "board-42");
  assert.equal(board.name, "Microservice + PG + Redis");
  assert.equal(board.mode, "blank");
  assert.deepEqual(board.removedEdges, []);
  assert.deepEqual(board.notes, []);
  assert.deepEqual(board.positions, {});
  assert.ok((board.addedContainers?.length ?? 0) >= 2);
  assert.ok(board.addedNodes.length >= 3);
  assert.ok(board.addedEdges.length >= 2);

  for (const c of board.addedContainers ?? []) {
    assert.ok(c.id.endsWith("-s42"), `container ${c.id} should use deterministic suffix`);
  }
  for (const n of board.addedNodes) {
    assert.ok(n.id.endsWith("-s42"), `node ${n.id} should use deterministic suffix`);
  }
  for (const e of board.addedEdges) {
    assert.ok(e.id.endsWith("-s42"), `edge ${e.id} should use deterministic suffix`);
  }

  const custom = buildBoardFromTemplate("service-pg-redis", {
    boardId: "board-custom",
    suffix: "s42",
    name: "Orders Starter",
    originX: 200,
    originY: 300,
  });
  assert.ok(custom);
  assert.equal(custom.name, "Orders Starter");
  assert.equal(custom.addedNodes[0].x, 200);
  assert.equal(custom.addedNodes[0].y, 360);
});
