import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BOARD_JSON_BYTES,
  parseBoardFromJson,
  sanitizeColorToken,
  serializeBoardToJson,
} from "./boardStorage.ts";
import type { DraftOverlay } from "./types.ts";

describe("boardStorage", () => {
  it("round-trips a board preserving mode, simProfile, and edge fields while stripping shareToken", () => {
    const board: DraftOverlay = {
      id: "board-lab-1",
      name: "Lab Architecture",
      mode: "blank",
      isShared: true,
      shareToken: "secret-should-not-export",
      removedEdges: ["edge:old"],
      addedContainers: [
        {
          id: "c:redis",
          name: "Redis Cache",
          kind: "redis",
          x: 100,
          y: 200,
          w: 220,
          h: 120,
          simProfile: { capacityRps: 5000, baseLatencyMs: 2, replicas: 2, cacheHitRate: 0.85 },
        },
      ],
      addedNodes: [
        {
          id: "n:api",
          name: "Gateway",
          kind: "service",
          x: 40,
          y: 80,
          simProfile: { capacityRps: 1200, baseLatencyMs: 12, replicas: 3 },
        },
      ],
      addedEdges: [
        {
          id: "e:1",
          from: "n:api",
          to: "c:redis",
          kind: "cache",
          label: "GET",
          protocol: "Redis",
          direction: "out",
          sync: true,
          timeoutMs: 150,
        },
      ],
      notes: [{ id: "note:1", text: "Cache read path", x: 10, y: 10 }],
      positions: { "n:api": { x: 40, y: 80 } },
    };

    const json = serializeBoardToJson(board);
    assert.equal(json.includes("secret-should-not-export"), false);
    assert.equal(json.includes("shareToken"), false);

    const parsed = parseBoardFromJson(json);
    assert.equal(parsed.id, "board-lab-1");
    assert.equal(parsed.name, "Lab Architecture");
    assert.equal(parsed.mode, "blank");
    assert.equal(parsed.shareToken, undefined);
    assert.equal(parsed.isShared, undefined);
    assert.deepEqual(parsed.addedContainers?.[0].simProfile, {
      capacityRps: 5000,
      baseLatencyMs: 2,
      replicas: 2,
      cacheHitRate: 0.85,
    });
    assert.deepEqual(parsed.addedNodes[0].simProfile, {
      capacityRps: 1200,
      baseLatencyMs: 12,
      replicas: 3,
    });
    assert.equal(parsed.addedEdges[0].kind, "cache");
    assert.equal(parsed.addedEdges[0].sync, true);
    assert.equal(parsed.addedEdges[0].timeoutMs, 150);
  });

  it("rejects malformed JSON or missing required fields", () => {
    assert.throws(() => parseBoardFromJson("{not json"), /Invalid board JSON/);
    assert.throws(() => parseBoardFromJson(JSON.stringify([])), /must be an object/);
    assert.throws(() => parseBoardFromJson(JSON.stringify({ name: "No ID" })), /id/);
    assert.throws(() => parseBoardFromJson(JSON.stringify({ id: "x" })), /name/);
  });

  it("preserves valid teams and interactions while dropping malformed or self-referential entries", () => {
    const raw = JSON.stringify({
      id: "board-teams",
      name: "Teams Board",
      mode: "standalone",
      teams: [
        { id: "t1", name: "Checkout", kind: "stream-aligned", serviceIds: ["svc:a", 123], resourceIds: ["res:x"] },
        { id: "t2", name: "Platform", kind: "platform" },
        { id: "bad1", name: "Invalid Kind", kind: "squad", serviceIds: [] },
        null,
      ],
      teamInteractions: [
        { id: "i1", fromTeamId: "t1", toTeamId: "t2", kind: "x-as-a-service", notes: "API" },
        { id: "self", fromTeamId: "t1", toTeamId: "t1", kind: "collaboration" },
        { id: "badKind", fromTeamId: "t1", toTeamId: "t2", kind: "email" },
      ],
    });
    const parsed = parseBoardFromJson(raw);
    assert.equal(parsed.teams?.length, 2);
    assert.deepEqual(parsed.teams?.[0].serviceIds, ["svc:a"]);
    assert.deepEqual(parsed.teams?.[1].serviceIds, []);
    assert.equal(parsed.teamInteractions?.length, 1);
    assert.equal(parsed.teamInteractions?.[0].id, "i1");
  });

  it("strips unsafe colorTokens, drops malformed nodes/positions, rejects __proto__ and oversized JSON", () => {
    assert.equal(sanitizeColorToken("#10b981"), "#10b981");
    assert.equal(sanitizeColorToken("var(--aine-accent)"), "var(--aine-accent)");
    assert.equal(sanitizeColorToken("url(https://evil.example/beacon)"), undefined);
    assert.equal(sanitizeColorToken("red; background-image: url(x)"), undefined);

    const raw =
      '{"id":"b-sec","name":"Sec","unexpectedKey":"drop-me","addedNodes":[null,{"id":"n1","name":"bad","kind":"bogus","x":0,"y":0},{"id":"n2","name":"API","kind":"service","x":10,"y":20,"simProfile":{"capacityRps":500,"replicas":2}}],"addedContainers":[{"id":"c1","name":"Bad","kind":"postgres","x":0,"y":0,"w":null,"h":100}],"positions":{"__proto__":{"x":1,"y":2},"constructor":{"x":1,"y":2},"ok":{"x":5,"y":6},"bad":{"x":"NaN","y":0}},"teams":[{"id":"t1","name":"Core","kind":"platform","colorToken":"url(https://evil.example)","serviceIds":[]}]}';
    const parsed = parseBoardFromJson(raw);
    assert.equal("unexpectedKey" in parsed, false);
    assert.equal(parsed.addedNodes.length, 1);
    assert.equal(parsed.addedNodes[0].id, "n2");
    assert.equal(parsed.addedContainers?.length, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.positions, "__proto__"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.positions, "constructor"), false);
    assert.deepEqual(parsed.positions, { ok: { x: 5, y: 6 } });
    assert.equal(parsed.teams?.[0].colorToken, undefined);

    const huge = " ".repeat(MAX_BOARD_JSON_BYTES + 1);
    assert.throws(() => parseBoardFromJson(huge), /exceeds maximum size/);
  });

  it("round-trips Wave 1 presetId, zone, extended simProfile fields, and replication edge kind", () => {
    const board: DraftOverlay = {
      id: "board-v130",
      name: "High-Load Multi-AZ",
      mode: "blank",
      removedEdges: [],
      addedContainers: [
        {
          id: "c:pg-cluster",
          name: "Orders PG",
          kind: "postgres",
          x: 0,
          y: 0,
          w: 240,
          h: 140,
          presetId: "object-storage",
          zone: "AZ-1",
          simProfile: { capacityRps: 2000, shards: 4, hotShardSkew: 0.65, readRatio: 0.8, role: "primary" },
        },
      ],
      addedNodes: [
        {
          id: "n:primary",
          name: "Orders Primary",
          kind: "database",
          containerId: "c:pg-cluster",
          x: 20,
          y: 20,
          presetId: "search-index",
          zone: "AZ-1",
          simProfile: { shards: 4, hotShardSkew: 0.7, readRatio: 0.3, role: "primary" },
        },
        {
          id: "n:replica",
          name: "Orders Replica",
          kind: "database",
          x: 260,
          y: 20,
          zone: "AZ-2",
          simProfile: { role: "replica", readRatio: 1 },
        },
      ],
      addedEdges: [
        {
          id: "e:repl",
          from: "n:primary",
          to: "n:replica",
          kind: "replication",
          protocol: "WAL replication",
          label: "async",
        },
      ],
      notes: [],
    };

    const parsed = parseBoardFromJson(serializeBoardToJson(board));
    assert.equal(parsed.addedContainers?.[0].presetId, "object-storage");
    assert.equal(parsed.addedContainers?.[0].zone, "AZ-1");
    assert.deepEqual(parsed.addedContainers?.[0].simProfile, {
      capacityRps: 2000,
      shards: 4,
      hotShardSkew: 0.65,
      readRatio: 0.8,
      role: "primary",
    });
    assert.equal(parsed.addedNodes[0].presetId, "search-index");
    assert.equal(parsed.addedNodes[0].zone, "AZ-1");
    assert.deepEqual(parsed.addedNodes[0].simProfile, {
      shards: 4,
      hotShardSkew: 0.7,
      readRatio: 0.3,
      role: "primary",
    });
    assert.equal(parsed.addedNodes[1].zone, "AZ-2");
    assert.equal(parsed.addedNodes[1].simProfile?.role, "replica");
    assert.equal(parsed.addedEdges[0].kind, "replication");
  });

  it("strips invalid/out-of-bounds Wave 1 fields while keeping valid ones and legacy v1.2.0 boards", () => {
    const raw = JSON.stringify({
      id: "b-sanitize",
      name: "Sanitize Test",
      mode: "blank",
      addedNodes: [
        {
          id: "n:1",
          name: "DB",
          kind: "database",
          x: 0,
          y: 0,
          presetId: "bad preset <script>",
          zone: "AZ 1; drop",
          simProfile: {
            capacityRps: 500,
            shards: 0,
            hotShardSkew: 2,
            readRatio: -0.1,
            role: "standby",
          },
        },
        {
          id: "n:legacy",
          name: "Legacy Service",
          kind: "service",
          x: 10,
          y: 10,
        },
      ],
      addedEdges: [],
      notes: [],
    });

    const parsed = parseBoardFromJson(raw);
    assert.equal(parsed.addedNodes[0].presetId, undefined);
    assert.equal(parsed.addedNodes[0].zone, undefined);
    assert.deepEqual(parsed.addedNodes[0].simProfile, { capacityRps: 500 });
    assert.equal(parsed.addedNodes[1].presetId, undefined);
    assert.equal(parsed.addedNodes[1].zone, undefined);
    assert.equal(parsed.addedNodes[1].simProfile, undefined);
  });

  it("round-trips Wave 2.1 edge resilience policies including all 4 sub-policies and retry.maxAttempts === 0", () => {
    const board: DraftOverlay = {
      id: "board-v21",
      name: "Resilience Policies Board",
      mode: "blank",
      removedEdges: [],
      addedNodes: [
        { id: "n:gw", name: "Gateway", kind: "service", x: 0, y: 0 },
        { id: "n:orders", name: "Orders", kind: "service", x: 200, y: 0 },
      ],
      addedEdges: [
        {
          id: "e:all",
          from: "n:gw",
          to: "n:orders",
          kind: "http",
          sync: true,
          timeoutMs: 300,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "degraded_ok" },
            rateLimit: { enabled: true, maxRps: 500 },
            retry: { maxAttempts: 2, budgetFraction: 0.25 },
            bulkhead: { enabled: true, maxConcurrent: 64 },
          },
        },
        {
          id: "e:rt0",
          from: "n:orders",
          to: "n:gw",
          kind: "http",
          resilience: {
            retry: { maxAttempts: 0 },
          },
        },
      ],
      notes: [],
    };

    const parsed = parseBoardFromJson(serializeBoardToJson(board));
    assert.deepEqual(parsed.addedEdges[0].resilience, {
      circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "degraded_ok" },
      rateLimit: { enabled: true, maxRps: 500 },
      retry: { maxAttempts: 2, budgetFraction: 0.25 },
      bulkhead: { enabled: true, maxConcurrent: 64 },
    });
    assert.deepEqual(parsed.addedEdges[1].resilience, {
      retry: { maxAttempts: 0 },
    });
  });

  it("strips malformed resilience sub-policies while keeping valid sibling ones and legacy v1.2/v1.3 boards", () => {
    const raw = JSON.stringify({
      id: "b-res-sanitize",
      name: "Resilience Sanitize",
      mode: "blank",
      addedNodes: [],
      addedEdges: [
        {
          id: "e:mixed",
          from: "a",
          to: "b",
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 150, fallback: "invalid" },
            rateLimit: { enabled: true, maxRps: 0 },
            retry: { maxAttempts: 2, budgetFraction: 0.049 },
            bulkhead: { enabled: false, maxConcurrent: 32.9 },
          },
        },
        {
          id: "e:all-bad",
          from: "b",
          to: "c",
          resilience: {
            rateLimit: { enabled: true, maxRps: -10 },
            retry: { maxAttempts: -2 },
          },
        },
        {
          id: "e:legacy",
          from: "c",
          to: "d",
          kind: "replication",
          sync: false,
        },
      ],
      notes: [],
    });

    const parsed = parseBoardFromJson(raw);
    assert.deepEqual(parsed.addedEdges[0].resilience, {
      circuitBreaker: { enabled: true },
      retry: { maxAttempts: 2 },
      bulkhead: { enabled: false, maxConcurrent: 32 },
    });
    assert.equal(parsed.addedEdges[1].resilience, undefined);
    assert.equal(parsed.addedEdges[2].kind, "replication");
    assert.equal(parsed.addedEdges[2].sync, false);
    assert.equal(parsed.addedEdges[2].resilience, undefined);
  });

  it("preserves valid comments and drops malformed comment entries", () => {
    const raw = JSON.stringify({
      id: "board-comments",
      name: "Comments Board",
      removedEdges: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      comments: [
        {
          id: "c1",
          targetId: "svc:api",
          author: "alice",
          text: "Add rate limiting here",
          x: 100,
          y: 200,
          resolved: false,
          createdAt: "2026-01-01T00:00:00Z",
        },
        {
          id: "c2",
          targetId: "svc:api",
          author: "bob",
          text: "Missing resolved boolean",
          createdAt: "2026-01-01T00:00:00Z",
        },
        null,
      ],
    });

    const parsed = parseBoardFromJson(raw);
    assert.equal(parsed.comments?.length, 1);
    assert.deepEqual(parsed.comments?.[0], {
      id: "c1",
      targetId: "svc:api",
      author: "alice",
      text: "Add rate limiting here",
      x: 100,
      y: 200,
      resolved: false,
      createdAt: "2026-01-01T00:00:00Z",
    });
  });
});
