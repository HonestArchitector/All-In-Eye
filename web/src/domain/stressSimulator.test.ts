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
import type { DraftOverlay, EdgeResiliencePolicy, StressScenario, Topology } from "./types.ts";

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

function makeGatewayPaymentsTopology(): Topology {
  return {
    schemaVersion: "1.0.0",
    services: [
      { id: "svc:gw", name: "gateway", source: "manual", hasSnapshot: false, lastSeen: "" },
      { id: "svc:pay", name: "payments", source: "manual", hasSnapshot: false, lastSeen: "" },
    ],
    containers: [],
    edges: [
      { id: "e:gp", from: "svc:gw", to: "svc:pay", kind: "http", direction: "out", count: 1, source: "manual" },
    ],
  };
}

describe("Stage 2.2 resilience solver", () => {
  it("rate limit protects downstream, reports shedRps/errorRate, and marks caller rate_limit_shed", () => {
    const topo = makeGatewayPaymentsTopology();
    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 800,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 400, replicas: 1, baseLatencyMs: 20 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { rateLimit: { enabled: true, maxRps: 300 } },
          },
        },
      })
    );

    assert.equal(report.nodeMetrics["svc:pay"].status, "healthy");
    assert.equal(report.nodeMetrics["svc:pay"].incomingRps, 300);
    assert.equal(report.nodeMetrics["svc:pay"].errorRate, 0);
    assert.equal(report.edgeMetrics["e:gp"].rps, 300);
    assert.equal(report.edgeMetrics["e:gp"].shedRps, 500);
    assert.equal(report.edgeMetrics["e:gp"].errorRate, 62.5);
    assert.ok(report.nodeMetrics["svc:gw"].reasons.includes("rate_limit_shed"));

    // Below maxRps: no shedding, healthy overall
    const under = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 400, replicas: 1, baseLatencyMs: 20 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { rateLimit: { enabled: true, maxRps: 300 } },
          },
        },
      })
    );
    assert.equal(under.edgeMetrics["e:gp"].shedRps, undefined);
    assert.equal(under.overallStatus, "healthy");
  });

  it("rate limit enforces global maxRps ceiling across multiple branches in a diamond DAG", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:entry", name: "entry", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:a", name: "branch-a", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:b", name: "branch-b", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:pay", name: "payments", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e:ea", from: "svc:entry", to: "svc:a", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:eb", from: "svc:entry", to: "svc:b", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:ap", from: "svc:a", to: "svc:pay", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:bp", from: "svc:b", to: "svc:pay", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };

    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:entry"],
        targetRps: 500,
        profileOverrides: {
          "svc:entry": { capacityRps: 2000, replicas: 1 },
          "svc:a": { capacityRps: 2000, replicas: 1 },
          "svc:b": { capacityRps: 2000, replicas: 1 },
          "svc:pay": { capacityRps: 1000, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:ap": { sync: true, resilience: { rateLimit: { enabled: true, maxRps: 300 } } },
          "e:bp": { sync: true, resilience: { rateLimit: { enabled: true, maxRps: 300 } } },
        },
      })
    );

    assert.ok(report.edgeMetrics["e:ap"].rps <= 300);
    assert.ok(report.edgeMetrics["e:bp"].rps <= 300);
    assert.equal(report.edgeMetrics["e:ap"].shedRps, 200);
    assert.equal(report.edgeMetrics["e:bp"].shedRps, 200);
    assert.equal(report.nodeMetrics["svc:pay"].incomingRps, 600);

    // Multi-entry fan-in hitting the exact same rate-limited edge twice enforces global cap
    const fanInTopo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:e1", name: "entry-1", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:e2", name: "entry-2", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:gw", name: "gateway", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:pay", name: "payments", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e:1g", from: "svc:e1", to: "svc:gw", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:2g", from: "svc:e2", to: "svc:gw", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:gp", from: "svc:gw", to: "svc:pay", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const fanInReport = runStressTest(
      fanInTopo,
      baseScenario({
        entryNodeIds: ["svc:e1", "svc:e2"],
        targetRps: 800,
        profileOverrides: {
          "svc:e1": { capacityRps: 2000, replicas: 1 },
          "svc:e2": { capacityRps: 2000, replicas: 1 },
          "svc:gw": { capacityRps: 2000, replicas: 1 },
          "svc:pay": { capacityRps: 400, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:gp": { sync: true, resilience: { rateLimit: { enabled: true, maxRps: 300 } } },
        },
      })
    );
    assert.equal(fanInReport.edgeMetrics["e:gp"].rps, 300);
    assert.equal(fanInReport.edgeMetrics["e:gp"].shedRps, 500);
    assert.equal(fanInReport.nodeMetrics["svc:pay"].incomingRps, 300);
    assert.equal(fanInReport.nodeMetrics["svc:pay"].status, "healthy");
  });

  it("circuit breaker isolates overloaded downstream in fail_fast and degraded_ok modes", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 },
    };

    const failFast = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 600,
        retryStormEnabled: true,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(failFast.edgeMetrics["e:gp"].circuitBreakerOpen, true);
    assert.ok(failFast.nodeMetrics["svc:pay"].incomingRps <= 20);
    assert.equal(failFast.nodeMetrics["svc:pay"].status, "healthy");
    assert.ok(failFast.nodeMetrics["svc:gw"].p95LatencyMs < 50);
    assert.ok(failFast.nodeMetrics["svc:gw"].errorRate >= 95);
    assert.equal(failFast.edgeMetrics["e:gp"].retryExtraRps, undefined);

    const degradedOk = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 600,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
            },
          },
        },
      })
    );
    assert.equal(degradedOk.edgeMetrics["e:gp"].circuitBreakerOpen, true);
    assert.ok(degradedOk.nodeMetrics["svc:pay"].incomingRps <= 20);
    assert.equal(degradedOk.nodeMetrics["svc:gw"].status, "degraded");
    assert.ok(degradedOk.nodeMetrics["svc:gw"].errorRate <= 2);
    assert.ok(degradedOk.nodeMetrics["svc:gw"].p95LatencyMs < 50);
  });

  it("circuit breaker handles killed downstream, timeout breach trips, and respects threshold", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 },
    };

    // Killed downstream with degraded_ok survives at <= 2% error
    const killedDegraded = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 400,
        profileOverrides: profiles,
        chaos: { killedNodeIds: ["svc:pay"], latencySpikeNodeIds: {} },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
            },
          },
        },
      })
    );
    assert.equal(killedDegraded.edgeMetrics["e:gp"].circuitBreakerOpen, true);
    assert.ok(killedDegraded.nodeMetrics["svc:gw"].errorRate <= 2);
    assert.equal(killedDegraded.nodeMetrics["svc:gw"].status, "degraded");

    // Without CB, killed downstream cascades 100% critical
    const killedNoCb = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 400,
        profileOverrides: profiles,
        chaos: { killedNodeIds: ["svc:pay"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(killedNoCb.nodeMetrics["svc:gw"].errorRate, 100);
    assert.equal(killedNoCb.nodeMetrics["svc:gw"].status, "critical");

    // Timeout breach trips CB open and collapses edge latency to 2ms
    const timeoutTrip = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 100,
        profileOverrides: profiles,
        chaos: { killedNodeIds: [], latencySpikeNodeIds: { "svc:pay": 600 } },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            timeoutMs: 250,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(timeoutTrip.edgeMetrics["e:gp"].circuitBreakerOpen, true);
    assert.equal(timeoutTrip.edgeMetrics["e:gp"].timeoutBreached, false);
    assert.equal(timeoutTrip.edgeMetrics["e:gp"].p95LatencyMs, 2);
    assert.ok(timeoutTrip.nodeMetrics["svc:gw"].p95LatencyMs < 50);

    // High threshold (90%) does not open CB when downstream error is ~38%
    const belowThreshold = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 300,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 90, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(belowThreshold.edgeMetrics["e:gp"].circuitBreakerOpen, undefined);
    assert.ok(belowThreshold.nodeMetrics["svc:pay"].errorRate > 30);
    assert.ok(belowThreshold.nodeMetrics["svc:pay"].errorRate < 50);
  });

  it("retry policy honors maxAttempts=0, amplifies when >0, and caps via budgetFraction", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 },
    };

    const disabledRetry = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 300,
        retryStormEnabled: true,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { retry: { maxAttempts: 0 } },
          },
        },
      })
    );
    assert.equal(disabledRetry.edgeMetrics["e:gp"].retryExtraRps, undefined);
    assert.ok(!disabledRetry.nodeMetrics["svc:pay"].reasons.includes("retry_storm"));

    const unbounded = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 300,
        retryStormEnabled: false,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { retry: { maxAttempts: 3 } },
          },
        },
      })
    );
    assert.ok((unbounded.edgeMetrics["e:gp"].retryExtraRps ?? 0) > 0);
    assert.ok(unbounded.nodeMetrics["svc:pay"].reasons.includes("retry_storm"));
    assert.ok((unbounded.solverPasses ?? 0) <= 5);

    const budgeted = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 300,
        retryStormEnabled: false,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { retry: { maxAttempts: 3, budgetFraction: 0.15 } },
          },
        },
      })
    );
    assert.ok((budgeted.edgeMetrics["e:gp"].retryExtraRps ?? 0) > 0);
    assert.ok((budgeted.edgeMetrics["e:gp"].retryExtraRps ?? 0) <= 300 * 0.15 + 0.1);
    assert.ok(!budgeted.nodeMetrics["svc:pay"].reasons.includes("retry_storm"));
    assert.ok(
      budgeted.nodeMetrics["svc:pay"].incomingRps < unbounded.nodeMetrics["svc:pay"].incomingRps
    );
  });

  it("bulkhead caps slow downstream via Little's Law, converges under oscillation, and stays idle when healthy", () => {
    const topo = makeGatewayPaymentsTopology();

    // Slow downstream: ~500ms latency, 10 concurrent => ~20 RPS
    const slow = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 1000, replicas: 1, baseLatencyMs: 20 },
        },
        chaos: { killedNodeIds: [], latencySpikeNodeIds: { "svc:pay": 480 } },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { bulkhead: { enabled: true, maxConcurrent: 10 } },
          },
        },
      })
    );
    assert.equal(slow.edgeMetrics["e:gp"].bulkheadSaturated, true);
    assert.ok(slow.nodeMetrics["svc:pay"].incomingRps >= 18 && slow.nodeMetrics["svc:pay"].incomingRps <= 22);
    assert.ok((slow.edgeMetrics["e:gp"].shedRps ?? 0) > 150);

    // Queueing-knee oscillation convergence
    const knee = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 400,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 50 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { bulkhead: { enabled: true, maxConcurrent: 20 } },
          },
        },
      })
    );
    assert.ok((knee.solverPasses ?? 0) <= 5);
    assert.equal(knee.edgeMetrics["e:gp"].bulkheadSaturated, true);
    assert.ok(knee.nodeMetrics["svc:pay"].incomingRps > 100);
    assert.ok(knee.nodeMetrics["svc:pay"].incomingRps < 250);

    // Fast healthy downstream: bulkhead never saturates
    const fast = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 1000, replicas: 1, baseLatencyMs: 10 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { bulkhead: { enabled: true, maxConcurrent: 500 } },
          },
        },
      })
    );
    assert.equal(fast.edgeMetrics["e:gp"].bulkheadSaturated, undefined);
    assert.equal(fast.edgeMetrics["e:gp"].shedRps, undefined);
    assert.equal(fast.edgeMetrics["e:gp"].status, "healthy");
  });

  it("combines RL+CB and RL+Retry safely, preserves legacy path when disabled, and is deterministic", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 400, replicas: 1, baseLatencyMs: 20 },
    };

    // RL keeps downstream healthy => CB remains closed
    const rlCb = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 800,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              rateLimit: { enabled: true, maxRps: 300 },
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(rlCb.nodeMetrics["svc:pay"].errorRate, 0);
    assert.equal(rlCb.edgeMetrics["e:gp"].circuitBreakerOpen, undefined);

    // RL + Retry: delivered edge RPS never exceeds maxRps
    const rlRetry = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 800,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              rateLimit: { enabled: true, maxRps: 300 },
              retry: { maxAttempts: 3 },
            },
          },
        },
      })
    );
    assert.ok(rlRetry.edgeMetrics["e:gp"].rps <= 300);

    // Disabled policies produce identical output to no resilience policy (solverPasses === 1)
    const plain = runStressTest(
      topo,
      baseScenario({ entryNodeIds: ["svc:gw"], targetRps: 250, profileOverrides: profiles })
    );
    const disabled = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 250,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: false, errorThresholdPercent: 10 },
              rateLimit: { enabled: false, maxRps: 50 },
              bulkhead: { enabled: false, maxConcurrent: 5 },
            },
          },
        },
      })
    );
    assert.equal(disabled.solverPasses, 1);
    assert.deepEqual(disabled, plain);

    // Determinism check
    const comboScenario = baseScenario({
      entryNodeIds: ["svc:gw"],
      targetRps: 450,
      profileOverrides: {
        "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
        "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 50 },
      },
      edgeMetaOverrides: {
        "e:gp": {
          sync: true,
          resilience: {
            bulkhead: { enabled: true, maxConcurrent: 20 },
            retry: { maxAttempts: 2, budgetFraction: 0.2 },
          },
        },
      },
    });
    const r1 = runStressTest(topo, comboScenario);
    const r2 = runStressTest(topo, comboScenario);
    assert.deepEqual(r1, r2);
  });

  it("P1-1: bulkhead engages when rawCap < offered even if initialCap >= offered (with and without retry)", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 2000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 50 },
    };

    const withoutRetry = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 190,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: { bulkhead: { enabled: true, maxConcurrent: 20 } },
          },
        },
      })
    );
    assert.equal(withoutRetry.edgeMetrics["e:gp"].bulkheadSaturated, true);
    assert.ok((withoutRetry.edgeMetrics["e:gp"].shedRps ?? 0) > 0);
    assert.ok(withoutRetry.nodeMetrics["svc:pay"].incomingRps < 190);
    assert.ok((withoutRetry.solverPasses ?? 0) <= 5);

    const withRetry = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 190,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              bulkhead: { enabled: true, maxConcurrent: 20 },
              retry: { maxAttempts: 3 },
            },
          },
        },
      })
    );
    assert.equal(withRetry.edgeMetrics["e:gp"].bulkheadSaturated, true);
    assert.ok((withRetry.edgeMetrics["e:gp"].shedRps ?? 0) > 0);
    assert.ok(withRetry.nodeMetrics["svc:pay"].incomingRps < 190);
    assert.ok((withRetry.solverPasses ?? 0) <= 5);
  });

  it("P1-2: cache-aside with killed Redis does not trip CB on cache edge and falls through to DB", () => {
    const topo = makeCacheDbTopology();
    const report = runStressTest(
      topo,
      baseScenario({
        targetRps: 300,
        readWriteRatio: 0.9,
        chaos: { killedNodeIds: ["res:cache"], latencySpikeNodeIds: {} },
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:cache": { capacityRps: 1000, replicas: 1, cacheHitRate: 0.8 },
          "res:db": { capacityRps: 1000, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:cache": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(report.nodeMetrics["res:cache"].status, "killed");
    assert.equal(report.edgeMetrics["e:cache"].circuitBreakerOpen, undefined);
    assert.equal(report.nodeMetrics["svc:api"].errorRate, 0);
    assert.equal(report.nodeMetrics["res:db"].incomingRps, 300);
    assert.ok(report.nodeMetrics["res:db"].reasons.includes("cache_killed_fallthrough"));
  });

  it("P2-1: cache-aside with RL or CB on cache edge sheds to healthy DB without marking API critical", () => {
    const topo = makeCacheDbTopology();
    const rlReport = runStressTest(
      topo,
      baseScenario({
        targetRps: 700,
        readWriteRatio: 0.9,
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:cache": { capacityRps: 1000, replicas: 1, cacheHitRate: 0.8 },
          "res:db": { capacityRps: 1000, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:cache": {
            sync: true,
            resilience: {
              rateLimit: { enabled: true, maxRps: 100 },
            },
          },
        },
      })
    );
    // 630 read RPS -> 100 sent to cache (20 miss), 530 shed -> 550 miss + 70 write = 620 DB RPS
    assert.equal(rlReport.edgeMetrics["e:cache"].shedRps, 530);
    assert.equal(rlReport.nodeMetrics["res:db"].incomingRps, 620);
    assert.equal(rlReport.nodeMetrics["svc:api"].errorRate, 0);
    assert.equal(rlReport.nodeMetrics["svc:api"].status, "healthy");
    assert.equal(rlReport.overallStatus, "degraded");

    const cbReport = runStressTest(
      topo,
      baseScenario({
        targetRps: 700,
        readWriteRatio: 0.9,
        profileOverrides: {
          "svc:api": { capacityRps: 2000, replicas: 1 },
          "res:cache": { capacityRps: 100, replicas: 1, cacheHitRate: 0.8 },
          "res:db": { capacityRps: 1000, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:cache": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(cbReport.edgeMetrics["e:cache"].circuitBreakerOpen, true);
    assert.ok((cbReport.edgeMetrics["e:cache"].shedRps ?? 0) > 500);
    assert.ok(cbReport.nodeMetrics["res:db"].incomingRps > 600);
    assert.equal(cbReport.nodeMetrics["svc:api"].errorRate, 0);
    assert.equal(cbReport.nodeMetrics["svc:api"].status, "healthy");
    assert.equal(cbReport.overallStatus, "degraded");
  });

  it("P2-2: async edge RL shedding and CB open keep caller error 0 and explain the edge in summary", () => {
    const topo = makeGatewayPaymentsTopology();
    const rlAsync = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 800,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1 },
          "svc:pay": { capacityRps: 400, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: false,
            resilience: { rateLimit: { enabled: true, maxRps: 300 } },
          },
        },
      })
    );
    assert.equal(rlAsync.nodeMetrics["svc:gw"].errorRate, 0);
    assert.equal(rlAsync.overallStatus, "critical");
    assert.ok(rlAsync.summary.includes("Rate Limit shedding"));
    assert.ok(rlAsync.summary.includes("gateway -> payments"));
    assert.ok(!rlAsync.summary.includes("max err 0.0%"));

    const cbAsync = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 600,
        profileOverrides: {
          "svc:gw": { capacityRps: 2000, replicas: 1 },
          "svc:pay": { capacityRps: 200, replicas: 1 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: false,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.equal(cbAsync.nodeMetrics["svc:gw"].errorRate, 0);
    assert.equal(cbAsync.edgeMetrics["e:gp"].circuitBreakerOpen, true);
    assert.equal(cbAsync.overallStatus, "critical");
    assert.ok(cbAsync.summary.includes("Circuit Breaker open"));
    assert.ok(cbAsync.summary.includes("gateway -> payments"));
    assert.ok(!cbAsync.summary.includes("max err 0.0%"));
  });

  it("findStressBreakingPoint: CB(fail_fast) breaks near downstream capacity while CB(degraded_ok) stays non-critical", () => {
    const topo = makeGatewayPaymentsTopology();
    const profiles = {
      "svc:gw": { capacityRps: 10000, replicas: 1, baseLatencyMs: 10 },
      "svc:pay": { capacityRps: 200, replicas: 1, baseLatencyMs: 20 },
    };

    const failFastBp = findStressBreakingPoint(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            },
          },
        },
      })
    );
    assert.ok(failFastBp.breakingRps !== null);
    assert.ok(
      failFastBp.breakingRps >= 180 && failFastBp.breakingRps <= 260,
      `Expected breakingRps near ~205, got ${failFastBp.breakingRps}`
    );

    const degradedOkBp = findStressBreakingPoint(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: profiles,
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: {
              circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
            },
          },
        },
      })
    );
    assert.equal(degradedOkBp.breakingRps, null);
  });

  it("cyclic graph (A <-> B) with CB + BH + Retry converges deterministically within 5 passes", () => {
    const topo: Topology = {
      schemaVersion: "1.0.0",
      services: [
        { id: "svc:a", name: "alpha", source: "manual", hasSnapshot: false, lastSeen: "" },
        { id: "svc:b", name: "beta", source: "manual", hasSnapshot: false, lastSeen: "" },
      ],
      containers: [],
      edges: [
        { id: "e:ab", from: "svc:a", to: "svc:b", kind: "http", direction: "out", count: 1, source: "manual" },
        { id: "e:ba", from: "svc:b", to: "svc:a", kind: "http", direction: "out", count: 1, source: "manual" },
      ],
    };
    const scenario = baseScenario({
      entryNodeIds: ["svc:a"],
      targetRps: 300,
      profileOverrides: {
        "svc:a": { capacityRps: 500, replicas: 1, baseLatencyMs: 20 },
        "svc:b": { capacityRps: 200, replicas: 1, baseLatencyMs: 40 },
      },
      edgeMetaOverrides: {
        "e:ab": {
          sync: true,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "fail_fast" },
            bulkhead: { enabled: true, maxConcurrent: 15 },
            retry: { maxAttempts: 2 },
          },
        },
        "e:ba": {
          sync: true,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "degraded_ok" },
            bulkhead: { enabled: true, maxConcurrent: 15 },
            retry: { maxAttempts: 2 },
          },
        },
      },
    });

    const r1 = runStressTest(topo, scenario);
    const r2 = runStressTest(topo, scenario);
    assert.deepEqual(r1, r2);
    assert.ok((r1.solverPasses ?? 0) <= 5);
    assert.ok(Number.isFinite(r1.maxP95LatencyMs));
    assert.ok(Number.isFinite(r1.maxErrorRate));
    for (const nm of Object.values(r1.nodeMetrics)) {
      assert.ok(Number.isFinite(nm.incomingRps));
      assert.ok(Number.isFinite(nm.p95LatencyMs));
      assert.ok(Number.isFinite(nm.errorRate));
    }
    for (const em of Object.values(r1.edgeMetrics)) {
      assert.ok(Number.isFinite(em.rps));
      assert.ok(Number.isFinite(em.p95LatencyMs));
      assert.ok(Number.isFinite(em.errorRate));
    }
  });

  it("sanitizes malformed resilience policies passed directly in edgeMetaOverrides", () => {
    const topo = makeGatewayPaymentsTopology();
    const malformed = {
      circuitBreaker: { enabled: true, errorThresholdPercent: Number.NaN, fallback: "invalid_mode" },
      rateLimit: { enabled: true, maxRps: -100 },
      bulkhead: { enabled: true, maxConcurrent: Number.POSITIVE_INFINITY },
      retry: { maxAttempts: Number.NaN, budgetFraction: -5 },
    } as unknown as EdgeResiliencePolicy;

    const report = runStressTest(
      topo,
      baseScenario({
        entryNodeIds: ["svc:gw"],
        targetRps: 200,
        profileOverrides: {
          "svc:gw": { capacityRps: 1000, replicas: 1, baseLatencyMs: 10 },
          "svc:pay": { capacityRps: 1000, replicas: 1, baseLatencyMs: 20 },
        },
        edgeMetaOverrides: {
          "e:gp": {
            sync: true,
            resilience: malformed,
          },
        },
      })
    );

    assert.ok(Number.isFinite(report.maxP95LatencyMs));
    assert.ok(Number.isFinite(report.maxErrorRate));
    assert.equal(report.edgeMetrics["e:gp"].circuitBreakerOpen, undefined);
    assert.equal(report.edgeMetrics["e:gp"].bulkheadSaturated, undefined);
    assert.equal(report.edgeMetrics["e:gp"].shedRps, undefined);
    assert.equal(report.edgeMetrics["e:gp"].retryExtraRps, undefined);
    assert.equal(report.overallStatus, "healthy");
  });

  it("bounds findLongestSyncChain on dense sync graphs and sanitizes NaN/oversized targetRps", () => {
    const svcCount = 16;
    const denseTopo: Topology = {
      schemaVersion: "1.0.0",
      services: Array.from({ length: svcCount }, (_, i) => ({
        id: `svc:n${i}`,
        name: `n${i}`,
        source: "manual" as const,
        hasSnapshot: false,
        lastSeen: "",
      })),
      containers: [],
      edges: [],
    };
    for (let i = 0; i < svcCount; i++) {
      for (let j = i + 1; j < svcCount; j++) {
        denseTopo.edges.push({
          id: `e:${i}:${j}`,
          from: `svc:n${i}`,
          to: `svc:n${j}`,
          kind: "http",
          direction: "out",
          count: 1,
          source: "manual",
        });
      }
    }
    const scenarios = generateStressScenarios(denseTopo);
    assert.ok(scenarios.some((s) => s.kind === "deep_sync_chain"));

    const topo = makeCacheDbTopology();
    const nanRamp = runStressRampUp(topo, baseScenario({ targetRps: Number.NaN }), {
      maxRps: 5_000_000,
    });
    assert.equal(nanRamp.frames[nanRamp.frames.length - 1].targetRps, 1_000_000);

    const nanBp = findStressBreakingPoint(topo, baseScenario({ targetRps: Number.NaN }));
    assert.ok(nanBp.maxTestedRps <= 1_000_000);

    const oversizedBp = findStressBreakingPoint(topo, baseScenario({ targetRps: 50_000_000 }));
    assert.equal(oversizedBp.maxTestedRps, 1_000_000);
  });

  it("findStressBreakingPoint returns 0 when topology is already critical at 0 RPS", () => {
    const topo = makeCacheDbTopology();
    const bp = findStressBreakingPoint(
      topo,
      baseScenario({
        targetRps: 200,
        chaos: { killedNodeIds: ["svc:api"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(bp.breakingRps, 0);
    assert.equal(bp.bottleneckId, "svc:api");
  });

  it("honors NodeSimProfile.readRatio override and skips forwarding into killed cache node", () => {
    const topo = makeCacheDbTopology();
    const readHeavyDefault = runStressTest(
      topo,
      baseScenario({ targetRps: 500, readWriteRatio: 0.9 })
    );
    const writeOverride = runStressTest(
      topo,
      baseScenario({
        targetRps: 500,
        readWriteRatio: 0.9,
        profileOverrides: {
          "svc:api": { readRatio: 0.1 },
        },
      })
    );
    assert.equal(writeOverride.nodeMetrics["svc:api"].readRps, 50);
    assert.equal(writeOverride.nodeMetrics["svc:api"].writeRps, 450);
    assert.ok(
      writeOverride.nodeMetrics["res:db"].incomingRps >
        readHeavyDefault.nodeMetrics["res:db"].incomingRps
    );

    const killedCache = runStressTest(
      topo,
      baseScenario({
        targetRps: 300,
        readWriteRatio: 0.8,
        chaos: { killedNodeIds: ["res:cache"], latencySpikeNodeIds: {} },
      })
    );
    assert.equal(killedCache.nodeMetrics["res:cache"].status, "killed");
    assert.equal(killedCache.nodeMetrics["res:cache"].incomingRps, 0);
    assert.equal(killedCache.nodeMetrics["res:db"].incomingRps, 300);
    assert.ok(killedCache.nodeMetrics["res:db"].reasons.includes("cache_killed_fallthrough"));
  });

  it("flags significant breaking-point drop as regressed even with slight latency dip", () => {
    const topo = makeCacheDbTopology();
    const before = runStressTest(
      topo,
      baseScenario({
        targetRps: 100,
        readWriteRatio: 0.9,
        profileOverrides: { "svc:api": { baseLatencyMs: 25, capacityRps: 1000, replicas: 2 } },
      })
    );
    const after = runStressTest(
      topo,
      baseScenario({
        targetRps: 100,
        readWriteRatio: 0.9,
        profileOverrides: { "svc:api": { baseLatencyMs: 18, capacityRps: 1000, replicas: 2 } },
      })
    );
    const delta = computeStressBaselineDelta(
      createPinnedBaseline("Before", before, 1000),
      after,
      800
    );
    assert.ok(delta.p95DeltaMs <= -5);
    assert.equal(delta.breakingPointDelta, -200);
    assert.equal(delta.verdict, "regressed");
  });
});
