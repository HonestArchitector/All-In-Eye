import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import { boardToTopology, inferDraftEdgeKind, isBlankBoardMode } from "./boardTopology.ts";
import type { DraftOverlay, Topology } from "./types.ts";

describe("boardTopology", () => {
  it("recognizes blank and standalone modes as blank boards", () => {
    assert.equal(isBlankBoardMode({ mode: "blank" }), true);
    assert.equal(isBlankBoardMode({ mode: "standalone" }), true);
    assert.equal(isBlankBoardMode({ mode: "fork" }), false);
    assert.equal(isBlankBoardMode({ mode: "overlay" }), false);
    assert.equal(isBlankBoardMode({}), false);
    assert.equal(isBlankBoardMode(null), false);
  });

  it("infers edge kinds from explicit kind, target node/container kind, or protocol", () => {
    assert.equal(
      inferDraftEdgeKind({ id: "e", from: "a", to: "b", kind: "cache" }, "service"),
      "cache"
    );
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "table"), "db");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "database"), "db");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "cache"), "cache");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "topic"), "queue");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "queue"), "queue");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, "endpoint"), "http");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }, undefined, "redis"), "cache");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b", protocol: "PostgreSQL" }), "db");
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b", protocol: "Kafka" }), "queue");
    assert.equal(
      inferDraftEdgeKind({ id: "e", from: "a", to: "b", kind: "replication" }, "database"),
      "replication"
    );
    assert.equal(
      inferDraftEdgeKind({ id: "e", from: "a", to: "b", protocol: "WAL replication" }, "database"),
      "replication"
    );
    assert.equal(
      inferDraftEdgeKind({ id: "e", from: "a", to: "b", label: "replication" }, "database"),
      "replication"
    );
    assert.equal(
      inferDraftEdgeKind({ id: "e", from: "a", to: "b", label: "reply" }, "service"),
      "http"
    );
    assert.equal(inferDraftEdgeKind({ id: "e", from: "a", to: "b" }), "http");
  });

  it("converts a standalone/blank board ignoring liveBase and auto-containerizes loose resources", () => {
    const liveBase: Topology = {
      schemaVersion: "1.0.0",
      services: [{ id: "svc:live", name: "Live Only", source: "otlp", hasSnapshot: false, lastSeen: "" }],
      containers: [],
      edges: [],
    };

    const blankBoard: DraftOverlay = {
      id: "b1",
      name: "Greenfield",
      mode: "standalone",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "Orders DB", kind: "postgres", x: 0, y: 0, w: 200, h: 120 },
        { id: "c:dom", name: "Core Domain", kind: "domain", x: 0, y: 0, w: 300, h: 200 },
      ],
      addedNodes: [
        { id: "n:api", name: "API", kind: "service", containerId: "c:dom", x: 0, y: 0 },
        { id: "n:orders", name: "orders", kind: "table", containerId: "c:pg", x: 10, y: 10 },
        { id: "n:events", name: "order.events", kind: "topic", x: 20, y: 20 },
        { id: "n:jobs", name: "email.jobs", kind: "queue", x: 30, y: 30 },
        { id: "n:sess", name: "sessions", kind: "cache", x: 40, y: 40 },
        { id: "n:ep", name: "/checkout", kind: "endpoint", x: 50, y: 50 },
        { id: "n:legacy", name: "legacy_db", kind: "database", x: 60, y: 60 },
      ],
      addedEdges: [
        { id: "e1", from: "n:api", to: "n:orders", label: "INSERT", direction: "out" },
        { id: "e2", from: "n:api", to: "n:events", label: "publish", direction: "out" },
        { id: "e3", from: "n:api", to: "n:sess", protocol: "Redis" },
      ],
      notes: [],
    };

    const topo = boardToTopology(blankBoard, liveBase);
    assert.equal(topo.services.length, 1);
    assert.equal(topo.services[0].id, "n:api");
    // domain container must not appear as infra container
    assert.equal(topo.containers.some((c) => c.id === "c:dom"), false);
    // explicit pg container holds both orders table (explicit) and legacy_db? No, legacy_db is auto-containerized
    const pgCont = topo.containers.find((c) => c.id === "c:pg");
    assert.ok(pgCont);
    assert.equal(pgCont.resources.some((r) => r.id === "n:orders"), true);
    const allResources = topo.containers.flatMap((c) => c.resources);
    assert.equal(allResources.length, 6);
    assert.equal(topo.edges.find((e) => e.id === "e1")?.kind, "db");
    assert.equal(topo.edges.find((e) => e.id === "e2")?.kind, "queue");
    assert.equal(topo.edges.find((e) => e.id === "e3")?.kind, "cache");
  });

  it("merges fork/overlay board with liveBase and excludes removedEdges", () => {
    const liveBase: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "Service A", source: "otlp", hasSnapshot: false, lastSeen: "" },
        { id: "svc:b", name: "Service B", source: "otlp", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "edge:ab", from: "svc:a", to: "svc:b", kind: "http", direction: "out", count: 10, source: "otlp" },
      ],
    };

    const forkBoard: DraftOverlay = {
      id: "fork-1",
      name: "Refactor",
      mode: "fork",
      removedEdges: ["edge:ab"],
      addedContainers: [{ id: "c:kafka", name: "Kafka", kind: "kafka", x: 0, y: 0, w: 200, h: 100 }],
      addedNodes: [{ id: "n:topic", name: "events", kind: "topic", containerId: "c:kafka", x: 0, y: 0 }],
      addedEdges: [
        { id: "e:at", from: "svc:a", to: "n:topic", direction: "out" },
        { id: "e:tb", from: "n:topic", to: "svc:b", direction: "out" },
      ],
      notes: [],
    };

    const topo = boardToTopology(forkBoard, liveBase);
    assert.equal(topo.services.length, 2);
    assert.equal(topo.edges.some((e) => e.id === "edge:ab"), false);
    assert.equal(topo.edges.length, 2);
    assert.equal(topo.edges[0].kind, "queue");
    assert.equal(topo.edges[1].kind, "queue");
  });

  it("enables analyzeClientHeuristics on a pure blank board", () => {
    const board: DraftOverlay = {
      id: "b-heur",
      name: "Bad Arch",
      mode: "blank",
      removedEdges: [],
      addedContainers: [
        { id: "c:pg", name: "Shared PG", kind: "postgres", x: 0, y: 0, w: 200, h: 120 },
        { id: "c:k", name: "Kafka", kind: "kafka", x: 0, y: 0, w: 200, h: 120 },
      ],
      addedNodes: [
        { id: "s:a", name: "Orders", kind: "service", x: 0, y: 0 },
        { id: "s:b", name: "Billing", kind: "service", x: 0, y: 0 },
        { id: "t:orders", name: "orders", kind: "table", containerId: "c:pg", x: 0, y: 0 },
        { id: "q:orphan", name: "dead.topic", kind: "topic", containerId: "c:k", x: 0, y: 0 },
      ],
      addedEdges: [
        { id: "e1", from: "s:a", to: "t:orders", label: "INSERT", direction: "out" },
        { id: "e2", from: "s:b", to: "t:orders", label: "UPDATE", direction: "out" },
        { id: "e3", from: "s:a", to: "s:b", label: "POST", direction: "out" },
        { id: "e4", from: "s:b", to: "s:a", label: "GET", direction: "out" },
        { id: "e5", from: "s:a", to: "q:orphan", label: "publish", direction: "out" },
      ],
      notes: [],
    };

    const findings = analyzeClientHeuristics(boardToTopology(board));
    const kinds = new Set(findings.map((f) => f.kind));
    assert.equal(kinds.has("shared_db_table"), true);
    assert.equal(kinds.has("orphan_resource"), true);
    assert.equal(kinds.has("distributed_cycle"), true);
  });
});
