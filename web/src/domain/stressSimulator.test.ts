import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeStressBaselineDelta,
  createPinnedBaseline,
  extractBoardNodeMeta,
  formatStressBriefForAI,
  generateStressScenarios,
  findStressBreakingPoint,
  runStressRampUp,
  runStressTest,
} from "./stressSimulator.ts";
import type { DraftOverlay, StressScenario, Topology } from "./types.ts";

function makeCacheDbTopology(): Topology {
  return {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: "" },
    ],
    containers: [
      {
        id: "cont:redis",
        name: "redis",
        kind: "redis",
        resources: [{ id: "res:cache", containerId: "cont:redis", name: "orders_cache", kind: "cache" }],
      },
      {
        id: "cont:pg",
        name: "postgres",
        kind: "postgres",
        resources: [{ id: "res:db", containerId: "cont:pg", name: "orders", kind: "table" }],
      },
    ],
    edges: [
      { id: "e:cache", from: "svc:api", to: "res:cache", kind: "cache", direction: "out", count: 1, source: "manual" },
      { id: "e:db", from: "svc:api", to: "res:db", kind: "db", direction: "out", count: 1, source: "manual" },
    ],
  };
}

function baseScenario(overrides: Partial<StressScenario> = {}): StressScenario {
  return {
    id: "test",
    name: "Test Scenario",
    description: "",
    kind: "custom",
    entryNodeIds: ["svc:api"],
    targetRps: 700,
    readWriteRatio: 0.9,
    coldStart: false,
    retryStormEnabled: false,
    chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    ...overrides,
  };
}

describe("stressSimulator", () => {
  it("readWriteRatio: cache shields read-heavy load but write-heavy saturates DB", () => {
    const topo = makeCacheDbTopology();
    const readHeavy = runStressTest(topo, baseScenario({ targetRps: 700, readWriteRatio: 0.9 }));
    const writeHeavy = runStressTest(topo, baseScenario({ targetRps: 700, readWriteRatio: 0.1 }));

    assert.equal(readHeavy.nodeMetrics["res:db"].status, "healthy");
    assert.ok(readHeavy.nodeMetrics["res:db"].incomingRps < 250);

    assert.equal(writeHeavy.nodeMetrics["res:db"].status, "critical");
    assert.ok(writeHeavy.nodeMetrics["res:db"].incomingRps > 600);
    assert.equal(writeHeavy.firstBottleneck?.nodeId, "res:db");
    assert.equal(writeHeavy.firstBottleneck?.causeCode, "write_heavy");
  });

  it("coldStart / Thundering Herd bypasses cache hits and saturates DB", () => {
    const topo = makeCacheDbTopology();
    const warm = runStressTest(topo, baseScenario({ targetRps: 700, readWriteRatio: 0.9, coldStart: false }));
    const cold = runStressTest(topo, baseScenario({ targetRps: 700, readWriteRatio: 0.9, coldStart: true }));

    assert.equal(warm.nodeMetrics["res:db"].status, "healthy");
    assert.equal(cold.nodeMetrics["res:db"].status, "critical");
    assert.equal(cold.firstBottleneck?.causeCode, "cold_start");
    assert.ok(cold.nodeMetrics["res:db"].incomingRps > warm.nodeMetrics["res:db"].incomingRps * 2);
  });

  it("Retry Storm amplifies downstream RPS and errors on failing sync edge", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:gw", name: "gateway", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:pay", name: "payments", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:gw", to: "svc:pay", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const profiles = { "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 } };
    const noRetry = runStressTest(
      topo,
      baseScenario({ entryNodeIds: ["svc:gw"], targetRps: 300, retryStormEnabled: false, profileOverrides: profiles })
    );
    const withRetry = runStressTest(
      topo,
      baseScenario({ entryNodeIds: ["svc:gw"], targetRps: 300, retryStormEnabled: true, profileOverrides: profiles })
    );

    assert.ok(withRetry.nodeMetrics["svc:pay"].incomingRps > noRetry.nodeMetrics["svc:pay"].incomingRps);
    assert.ok(withRetry.nodeMetrics["svc:pay"].reasons.includes("retry_storm"));
    assert.ok(withRetry.nodeMetrics["svc:pay"].errorRate >= noRetry.nodeMetrics["svc:pay"].errorRate);
  });

  it("Queue Consumer Lag buffers producer burst while topic accumulates lag", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:prod", name: "orders", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:cons", name: "analytics", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:kafka",
          name: "kafka",
          kind: "kafka",
          resources: [{ id: "res:topic", containerId: "cont:kafka", name: "orders.created", kind: "topic" }],
        },
      ],
      edges: [
        { id: "e1", from: "svc:prod", to: "res:topic", kind: "queue", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "res:topic", to: "svc:cons", kind: "queue", direction: "out", count: 1, source: "manual" },
      ],
    };
    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:prod"],
        targetRps: 800,
        profileOverrides: {
          "svc:prod": { capacityRps: 1500, replicas: 1 },
          "svc:cons": { capacityRps: 200, replicas: 1 },
        },
      })
    );

    assert.equal(report.nodeMetrics["svc:prod"].status, "healthy");
    assert.equal(report.nodeMetrics["svc:prod"].errorRate, 0);
    assert.ok(report.nodeMetrics["res:topic"].queueLagRps > 0);
    assert.equal(report.nodeMetrics["res:topic"].queueLagRps, 600);
    assert.ok(report.nodeMetrics["res:topic"].reasons.includes("queue_consumer_lag"));
    assert.equal(report.firstBottleneck?.causeCode, "consumer_lag");
  });

  it("Kill Node marks node killed and cascades errors to synchronous callers", () => {
    const topo = makeCacheDbTopology();
    const report = runStressTest(
      topo,
      baseScenario({
        targetRps: 100,
        readWriteRatio: 0.5,
        chaos: { killedNodeIds: ["res:db"], latencySpikeNodeIds: {} },
      })
    );

    assert.equal(report.nodeMetrics["res:db"].status, "killed");
    assert.equal(report.nodeMetrics["res:db"].errorRate, 100);
    assert.equal(report.nodeMetrics["svc:api"].errorRate, 100);
    assert.equal(report.overallStatus, "critical");
    assert.equal(report.firstBottleneck?.causeCode, "killed");
  });

  it("Latency Spike accumulates P95 and breaches edge timeoutMs", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "gateway", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:b", name: "billing", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e:ab", from: "svc:a", to: "svc:b", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:a"],
        targetRps: 100,
        chaos: { killedNodeIds: [], latencySpikeNodeIds: { "svc:b": 400 } },
        edgeMetaOverrides: { "e:ab": { sync: true, timeoutMs: 250 } },
      })
    );

    assert.ok(report.edgeMetrics["e:ab"].timeoutBreached);
    assert.equal(report.edgeMetrics["e:ab"].status, "critical");
    assert.ok(report.nodeMetrics["svc:a"].p95LatencyMs > 400);
    assert.equal(report.overallStatus, "critical");
  });

  it("runStressRampUp produces 10-15 monotonic frames and computes Breaking Point RPS", () => {
    const topo = makeCacheDbTopology();
    const ramp = runStressRampUp(topo, baseScenario({ readWriteRatio: 0.2 }), { frames: 12, maxRps: 1200 });

    assert.equal(ramp.frames.length, 12);
    for (let i = 1; i < ramp.frames.length; i++) {
      assert.ok(ramp.frames[i].targetRps >= ramp.frames[i - 1].targetRps);
    }
    assert.ok(ramp.breakingPointRps !== null && ramp.breakingPointRps > 0 && ramp.breakingPointRps <= 1200);
    assert.ok(ramp.firstBottleneckAtBreak !== null);
  });

  it("generateStressScenarios detects entry_spike, shared_db_contention, deep_sync_chain, and spof_chaos", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:gw", name: "gateway", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:orders", name: "orders", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:billing", name: "billing", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:pg",
          name: "postgres",
          kind: "postgres",
          resources: [{ id: "res:orders_tbl", containerId: "cont:pg", name: "orders_tbl", kind: "table" }],
        },
      ],
      edges: [
        { id: "e1", from: "svc:gw", to: "svc:orders", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:orders", to: "res:orders_tbl", kind: "db", direction: "out", count: 1, source: "manual" },
        { id: "e3", from: "svc:billing", to: "res:orders_tbl", kind: "db", direction: "out", count: 1, source: "manual" },
      ],
    };

    const scenarios = generateStressScenarios(topo);
    const kinds = new Set(scenarios.map((s) => s.kind));
    assert.ok(kinds.has("entry_spike"));
    assert.ok(kinds.has("shared_db_contention"));
    assert.ok(kinds.has("deep_sync_chain"));
    assert.ok(kinds.has("spof_chaos"));
  });

  it("formatStressBriefForAI outputs a compact diagnostic brief with root cause", () => {
    const topo = makeCacheDbTopology();
    const scenario = baseScenario({ targetRps: 700, readWriteRatio: 0.1, retryStormEnabled: true });
    const report = runStressTest(topo, scenario);
    const ramp = runStressRampUp(topo, scenario, { frames: 10, maxRps: 1200 });
    const brief = formatStressBriefForAI(report, scenario, ramp);

    assert.ok(brief.includes("AINE Stress Brief"));
    assert.ok(brief.includes("Breaking Point RPS"));
    assert.ok(brief.includes("orders"));
    assert.ok(brief.includes("Write-Heavy"));
    assert.ok(brief.length < 1500);
  });

  it("cache-aside survives killing Redis even with default sync=true edge", () => {
    const topo = makeCacheDbTopology();
    const report = runStressTest(
      topo,
      baseScenario({
        targetRps: 200,
        readWriteRatio: 0.9,
        chaos: { killedNodeIds: ["res:cache"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(report.nodeMetrics["res:cache"].status, "killed");
    assert.equal(report.nodeMetrics["svc:api"].errorRate, 0);
    assert.ok(report.nodeMetrics["res:db"].reasons.includes("cache_killed_fallthrough"));
  });

  it("does not inflate P95 on an idle synchronous cycle A <-> B", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "A", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:b", name: "B", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:a", to: "svc:b", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:b", to: "svc:a", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:a"],
        targetRps: 10,
        profileOverrides: {
          "svc:a": { baseLatencyMs: 20, capacityRps: 1000, replicas: 1 },
          "svc:b": { baseLatencyMs: 20, capacityRps: 1000, replicas: 1 },
        },
      })
    );
    assert.ok(report.nodeMetrics["svc:a"].p95LatencyMs < 80, `Expected < 80ms, got ${report.nodeMetrics["svc:a"].p95LatencyMs}`);
  });

  it("sanitizes NaN/Infinity/negative spikes and keeps ramp-up monotonic for small maxRps", () => {
    const topo = makeCacheDbTopology();
    const nanReport = runStressTest(
      topo,
      baseScenario({
        targetRps: Number.NaN,
        chaos: {
          killedNodeIds: [],
          latencySpikeNodeIds: { "svc:api": Number.NaN },
          latencySpikeEdgeIds: { "e:db": -500 },
        },
      })
    );
    assert.equal(nanReport.targetRps, 0);
    assert.ok(Number.isFinite(nanReport.maxP95LatencyMs));
    assert.ok(Number.isFinite(nanReport.maxErrorRate));

    const ramp = runStressRampUp(topo, baseScenario({}), { frames: 10, maxRps: 30 });
    assert.ok(ramp.frames[0].targetRps <= ramp.frames[ramp.frames.length - 1].targetRps);
    assert.equal(ramp.frames[ramp.frames.length - 1].targetRps, 30);
  });

  it("findStressBreakingPoint locates critical RPS and bottleneck deterministically", () => {
    const topo = makeCacheDbTopology();
    const bp = findStressBreakingPoint(topo, baseScenario({ targetRps: 200, readWriteRatio: 0.5 }));
    assert.ok(bp.breakingRps !== null && bp.breakingRps > 0, "Expected breaking point RPS");
    assert.ok(bp.bottleneckId !== null, "Expected bottleneck node ID");
    assert.ok(bp.bottleneckName !== null, "Expected bottleneck node name");
    const check = runStressTest(topo, baseScenario({ targetRps: bp.breakingRps!, readWriteRatio: 0.5 }));
    assert.equal(check.overallStatus, "critical");
  });

  it("createPinnedBaseline and computeStressBaselineDelta compute verdict accurately", () => {
    const topo = makeCacheDbTopology();
    const beforeReport = runStressTest(
      topo,
      baseScenario({ targetRps: 700, readWriteRatio: 0.1, coldStart: true })
    );
    const baseline = createPinnedBaseline("Before Redis", beforeReport, 350);
    assert.equal(baseline.label, "Before Redis");
    assert.equal(baseline.breakingPointRps, 350);
    assert.equal(baseline.targetRps, 700);

    const sameDelta = computeStressBaselineDelta(baseline, beforeReport, 350);
    assert.equal(sameDelta.verdict, "unchanged");
    assert.equal(sameDelta.breakingPointDelta, 0);

    const improvedReport = runStressTest(
      topo,
      baseScenario({ targetRps: 700, readWriteRatio: 0.9, coldStart: false })
    );
    const improvedDelta = computeStressBaselineDelta(baseline, improvedReport, 900);
    assert.equal(improvedDelta.verdict, "improved");
    assert.equal(improvedDelta.breakingPointDelta, 550);
    assert.ok(improvedDelta.p95DeltaMs < 0);

    const regressedDelta = computeStressBaselineDelta(
      createPinnedBaseline("Healthy", improvedReport, 900),
      beforeReport,
      350
    );
    assert.equal(regressedDelta.verdict, "regressed");
    assert.equal(regressedDelta.breakingPointDelta, -550);

    // Regression: tiny positive BP jitter (+2 RPS) must NOT mask status/P95/error spikes as "improved".
    const healthyAtLowRps = runStressTest(topo, baseScenario({ targetRps: 200, readWriteRatio: 0.9 }));
    const criticalAtHighRps = runStressTest(topo, baseScenario({ targetRps: 900, readWriteRatio: 0.9 }));
    const maskedRegression = computeStressBaselineDelta(
      createPinnedBaseline("Low RPS", healthyAtLowRps, 731),
      criticalAtHighRps,
      733
    );
    assert.equal(maskedRegression.verdict, "regressed");
    assert.equal(maskedRegression.breakingPointDelta, 2);
    assert.ok(maskedRegression.errorRateDelta > 0 || maskedRegression.p95DeltaMs > 0);
  });

  it("CDN inline edge_cache offloads reads when warm and hits origin on coldStart", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:client", name: "client", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:cdn", name: "cdn", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:origin", name: "origin", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:client", to: "svc:cdn", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:cdn", to: "svc:origin", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const meta = {
      "svc:client": { presetId: "client" },
      "svc:cdn": { presetId: "cdn" },
    };
    const profiles = {
      "svc:cdn": { cacheHitRate: 0.85 },
      "svc:origin": { capacityRps: 400, replicas: 1, baseLatencyMs: 20 },
    };

    const warm = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:client"],
        targetRps: 1000,
        readWriteRatio: 0.9,
        coldStart: false,
        nodeMetaOverrides: meta,
        profileOverrides: profiles,
      })
    );
    assert.equal(warm.nodeMetrics["svc:origin"].status, "healthy");
    assert.ok(warm.nodeMetrics["svc:origin"].incomingRps < 260, `Expected < 260 RPS, got ${warm.nodeMetrics["svc:origin"].incomingRps}`);

    const cold = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:client"],
        targetRps: 1000,
        readWriteRatio: 0.9,
        coldStart: true,
        nodeMetaOverrides: meta,
        profileOverrides: profiles,
      })
    );
    assert.equal(cold.nodeMetrics["svc:origin"].status, "critical");
    assert.ok(cold.nodeMetrics["svc:origin"].incomingRps > 900);
    assert.equal(cold.firstBottleneck?.causeCode, "cold_start");
  });

  it("Load Balancer splits traffic evenly and fails over when 1 of 2 targets is killed", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:lb", name: "lb", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:api1", name: "api-1", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:api2", name: "api-2", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:lb", to: "svc:api1", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:lb", to: "svc:api2", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const meta = { "svc:lb": { presetId: "load-balancer" } };
    const profiles = {
      "svc:api1": { capacityRps: 1200, replicas: 1 },
      "svc:api2": { capacityRps: 1200, replicas: 1 },
    };

    const healthy = runStressTest(
      topo,
      baseScenario({ entryNodeIds: ["svc:lb"], targetRps: 800, nodeMetaOverrides: meta, profileOverrides: profiles })
    );
    assert.equal(healthy.nodeMetrics["svc:api1"].incomingRps, 400);
    assert.equal(healthy.nodeMetrics["svc:api2"].incomingRps, 400);
    assert.equal(healthy.nodeMetrics["svc:lb"].status, "healthy");

    const oneDown = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:lb"],
        targetRps: 800,
        nodeMetaOverrides: meta,
        profileOverrides: profiles,
        chaos: { killedNodeIds: ["svc:api2"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(oneDown.nodeMetrics["svc:api1"].incomingRps, 800);
    assert.equal(oneDown.nodeMetrics["svc:api2"].status, "killed");
    assert.equal(oneDown.nodeMetrics["svc:lb"].errorRate, 0);
    assert.equal(oneDown.nodeMetrics["svc:lb"].status, "healthy");

    const bothDown = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:lb"],
        targetRps: 800,
        nodeMetaOverrides: meta,
        profileOverrides: profiles,
        chaos: { killedNodeIds: ["svc:api1", "svc:api2"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(bothDown.nodeMetrics["svc:lb"].errorRate, 100);
    assert.equal(bothDown.nodeMetrics["svc:lb"].status, "critical");
  });

  it("Primary -> Read Replica splits reads, fails over back to primary, and still saturates on write-heavy", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:pg",
          name: "postgres",
          kind: "postgres",
          resources: [
            { id: "res:primary", containerId: "cont:pg", name: "orders_primary", kind: "database" },
            { id: "res:replica", containerId: "cont:pg", name: "orders_replica", kind: "database" },
          ],
        },
      ],
      edges: [
        { id: "e:db", from: "svc:api", to: "res:primary", kind: "db", direction: "out", count: 1, source: "manual" },
        { id: "e:repl", from: "res:primary", to: "res:replica", kind: "replication", direction: "out", count: 1, source: "manual" },
      ],
    };
    const profiles = {
      "svc:api": { capacityRps: 2000, replicas: 1 },
      "res:primary": { capacityRps: 450, replicas: 1, role: "primary" as const },
      "res:replica": { capacityRps: 450, replicas: 1, role: "replica" as const },
    };

    const readHeavy = runStressTest(
      topo,
      baseScenario({ targetRps: 600, readWriteRatio: 0.9, profileOverrides: profiles })
    );
    assert.equal(readHeavy.nodeMetrics["res:primary"].status, "healthy");
    assert.equal(readHeavy.nodeMetrics["res:replica"].status, "healthy");
    assert.equal(readHeavy.nodeMetrics["res:primary"].incomingRps, 330);
    assert.equal(readHeavy.nodeMetrics["res:replica"].incomingRps, 330);

    const replicaDown = runStressTest(
      topo,
      baseScenario({
        targetRps: 600,
        readWriteRatio: 0.9,
        profileOverrides: profiles,
        chaos: { killedNodeIds: ["res:replica"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(replicaDown.nodeMetrics["res:replica"].status, "killed");
    assert.equal(replicaDown.nodeMetrics["res:primary"].incomingRps, 600);
    assert.ok(replicaDown.nodeMetrics["res:primary"].errorRate < 100);
    assert.equal(replicaDown.nodeMetrics["res:primary"].status, "critical");

    const writeHeavy = runStressTest(
      topo,
      baseScenario({ targetRps: 600, readWriteRatio: 0.1, profileOverrides: profiles })
    );
    assert.equal(writeHeavy.nodeMetrics["res:primary"].status, "critical");
    assert.ok(writeHeavy.nodeMetrics["res:primary"].incomingRps > 500);
  });

  it("Sharding scales total capacity while hotShardSkew flags hot_shard bottleneck", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:pg",
          name: "postgres",
          kind: "postgres",
          resources: [{ id: "res:db", containerId: "cont:pg", name: "events", kind: "database" }],
        },
      ],
      edges: [
        { id: "e:db", from: "svc:api", to: "res:db", kind: "db", direction: "out", count: 1, source: "manual" },
      ],
    };

    const uniform = runStressTest(
      topo,
      baseScenario({
        targetRps: 800,
        readWriteRatio: 0.8,
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:db": { capacityRps: 400, replicas: 1, shards: 4, hotShardSkew: 0 },
        },
      })
    );
    assert.equal(uniform.nodeMetrics["res:db"].effectiveCapacityRps, 1600);
    assert.equal(uniform.nodeMetrics["res:db"].utilization, 0.5);
    assert.equal(uniform.nodeMetrics["res:db"].status, "healthy");

    const skewed = runStressTest(
      topo,
      baseScenario({
        targetRps: 800,
        readWriteRatio: 0.8,
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:db": { capacityRps: 400, replicas: 1, shards: 4, hotShardSkew: 0.7 },
        },
      })
    );
    assert.equal(skewed.nodeMetrics["res:db"].status, "critical");
    assert.ok(skewed.nodeMetrics["res:db"].reasons.includes("hot_shard_skew"));
    assert.equal(skewed.firstBottleneck?.causeCode, "hot_shard");
    assert.equal(skewed.nodeMetrics["res:db"].utilization, 1.4);
  });

  it("Chaos Kill AZ kills all nodes in the targeted zone while other AZ survives", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:lb", name: "lb", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:a1", name: "api-az1", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:a2", name: "api-az2", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:lb", to: "svc:a1", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:lb", to: "svc:a2", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };

    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:lb"],
        targetRps: 600,
        nodeMetaOverrides: {
          "svc:lb": { presetId: "load-balancer" },
          "svc:a1": { zone: "AZ-1" },
          "svc:a2": { zone: "AZ-2" },
        },
        profileOverrides: {
          "svc:a1": { capacityRps: 1000, replicas: 1 },
          "svc:a2": { capacityRps: 1000, replicas: 1 },
        },
        chaos: { killedNodeIds: [], killedZones: ["AZ-1"], latencySpikeNodeIds: {} },
      })
    );

    assert.equal(report.nodeMetrics["svc:a1"].status, "killed");
    assert.ok(report.nodeMetrics["svc:a1"].reasons.includes("az_outage"));
    assert.equal(report.nodeMetrics["svc:a2"].status, "healthy");
    assert.equal(report.nodeMetrics["svc:a2"].incomingRps, 600);
    assert.equal(report.nodeMetrics["svc:lb"].status, "healthy");
    assert.equal(report.firstBottleneck?.nodeId, "svc:a1");
  });

  it("extractBoardNodeMeta extracts presetId/zone and inherits container zone", () => {
    const board: DraftOverlay = {
      id: "b1",
      name: "Multi-AZ",
      addedContainers: [
        { id: "c:pg", name: "pg-cluster", kind: "postgres", zone: "AZ-1" },
      ],
      addedNodes: [
        { id: "n:cdn", name: "CDN", kind: "cache", presetId: "cdn", zone: "edge" },
        { id: "n:tbl", name: "orders", kind: "database", containerId: "c:pg" },
        { id: "n:rep", name: "orders_rep", kind: "database", containerId: "c:pg", zone: "AZ-2" },
      ],
      addedEdges: [],
      removedNodeIds: [],
      removedEdgeIds: [],
    };
    const meta = extractBoardNodeMeta(board);
    assert.deepEqual(meta["c:pg"], { zone: "AZ-1" });
    assert.deepEqual(meta["n:cdn"], { presetId: "cdn", zone: "edge" });
    assert.deepEqual(meta["n:tbl"], { zone: "AZ-1" });
    assert.deepEqual(meta["n:rep"], { zone: "AZ-2" });
  });

  it("QA-2: killedZones matching is case-insensitive and trimmed", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:lb", name: "lb", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:a1", name: "api-az1", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:a2", name: "api-az2", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e1", from: "svc:lb", to: "svc:a1", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e2", from: "svc:lb", to: "svc:a2", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };

    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:lb"],
        targetRps: 400,
        nodeMetaOverrides: {
          "svc:lb": { presetId: "load-balancer" },
          "svc:a1": { zone: " AZ-1 " },
          "svc:a2": { zone: "az-2" },
        },
        profileOverrides: {
          "svc:a1": { capacityRps: 1000, replicas: 1 },
          "svc:a2": { capacityRps: 1000, replicas: 1 },
        },
        chaos: { killedNodeIds: [], killedZones: ["az-1"], latencySpikeNodeIds: {} },
      })
    );

    assert.equal(report.nodeMetrics["svc:a1"].status, "killed");
    assert.ok(report.nodeMetrics["svc:a1"].reasons.includes("az_outage"));
    assert.equal(report.nodeMetrics["svc:a2"].status, "healthy");
    assert.equal(report.nodeMetrics["svc:a2"].incomingRps, 400);
    assert.equal(report.nodeMetrics["svc:lb"].status, "healthy");
  });

  it("QA-1: primary+replica automatic failover promotes replica, cascades on total outage, and fails over active-active primaries", () => {
    const splitTopo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:pg",
          name: "postgres",
          kind: "postgres",
          resources: [
            { id: "res:p1", containerId: "cont:pg", name: "primary_1", kind: "table" },
            { id: "res:r1", containerId: "cont:pg", name: "replica_1", kind: "table" },
          ],
        },
      ],
      edges: [
        { id: "e:p1", from: "svc:api", to: "res:p1", kind: "db", direction: "out", count: 1, source: "manual" },
        { id: "e:r1", from: "svc:api", to: "res:r1", kind: "db", direction: "out", count: 1, source: "manual" },
      ],
    };

    const splitProfiles = {
      "svc:api": { capacityRps: 2000, replicas: 1 },
      "res:p1": { capacityRps: 1000, replicas: 1, role: "primary" as const },
      "res:r1": { capacityRps: 1000, replicas: 1, role: "replica" as const },
    };

    // Primary killed -> replica promoted, 0% error on API and promoted replica
    const promoted = runStressTest(
      splitTopo,
      baseScenario({
        targetRps: 400,
        readWriteRatio: 0.75,
        profileOverrides: splitProfiles,
        chaos: { killedNodeIds: ["res:p1"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(promoted.nodeMetrics["res:p1"].status, "killed");
    assert.equal(promoted.nodeMetrics["res:p1"].incomingRps, 0);
    assert.equal(promoted.nodeMetrics["res:r1"].status, "healthy");
    assert.equal(promoted.nodeMetrics["res:r1"].incomingRps, 400);
    assert.ok(promoted.nodeMetrics["res:r1"].reasons.includes("failover_promoted"));
    assert.equal(promoted.nodeMetrics["svc:api"].errorRate, 0);
    assert.equal(promoted.nodeMetrics["svc:api"].status, "healthy");

    // Both primary and replica killed -> total outage cascades 100% error to API
    const totalOutage = runStressTest(
      splitTopo,
      baseScenario({
        targetRps: 400,
        readWriteRatio: 0.75,
        profileOverrides: splitProfiles,
        chaos: { killedNodeIds: ["res:p1", "res:r1"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(totalOutage.nodeMetrics["res:p1"].status, "killed");
    assert.equal(totalOutage.nodeMetrics["res:r1"].status, "killed");
    assert.equal(totalOutage.nodeMetrics["svc:api"].errorRate, 100);
    assert.equal(totalOutage.overallStatus, "critical");

    // Active-active peer failover with cache + 2 primaries (fallback branch of forwardDbEdges)
    const activeActiveTopo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:api", name: "api", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [
        {
          id: "cont:redis",
          name: "redis",
          kind: "redis",
          resources: [{ id: "res:cache", containerId: "cont:redis", name: "cache", kind: "cache" }],
        },
        {
          id: "cont:pg",
          name: "postgres",
          kind: "postgres",
          resources: [
            { id: "res:p1", containerId: "cont:pg", name: "primary_1", kind: "table" },
            { id: "res:p2", containerId: "cont:pg", name: "primary_2", kind: "table" },
          ],
        },
      ],
      edges: [
        { id: "e:cache", from: "svc:api", to: "res:cache", kind: "cache", direction: "out", count: 1, source: "manual" },
        { id: "e:p1", from: "svc:api", to: "res:p1", kind: "db", direction: "out", count: 1, source: "manual" },
        { id: "e:p2", from: "svc:api", to: "res:p2", kind: "db", direction: "out", count: 1, source: "manual" },
      ],
    };

    const peerFailover = runStressTest(
      activeActiveTopo,
      baseScenario({
        targetRps: 500,
        readWriteRatio: 0.5,
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:cache": { capacityRps: 5000, replicas: 1, cacheHitRate: 0.8 },
          "res:p1": { capacityRps: 1000, replicas: 1, role: "primary" as const },
          "res:p2": { capacityRps: 1000, replicas: 1, role: "primary" as const },
        },
        chaos: { killedNodeIds: ["res:p1"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(peerFailover.nodeMetrics["res:p1"].status, "killed");
    assert.equal(peerFailover.nodeMetrics["res:p1"].incomingRps, 0);
    assert.equal(peerFailover.nodeMetrics["res:p2"].status, "healthy");
    assert.equal(peerFailover.nodeMetrics["res:p2"].incomingRps, 300);
    assert.equal(peerFailover.nodeMetrics["svc:api"].errorRate, 0);
  });
});
