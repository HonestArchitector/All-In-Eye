import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOARD_TEMPLATES } from "./boardTemplates.ts";
import {
  evaluateArchitectureChallenge,
  formatChallengeResultForAI,
} from "./challengeEvaluator.ts";
import type { ArchitectureChallenge, DraftOverlay, StressScenario } from "./types.ts";

function makeBoard(overrides: Partial<DraftOverlay>): DraftOverlay {
  return {
    id: "board-1",
    name: "Test Board",
    mode: "standalone",
    removedEdges: [],
    addedContainers: [],
    addedNodes: [],
    addedEdges: [],
    notes: [],
    ...overrides,
  };
}

describe("evaluateArchitectureChallenge", () => {
  it("fails refactor challenge with shared DB + cycle and passes after decoupling", () => {
    const initialBoard = makeBoard({
      addedContainers: [
        { id: "cont:pg", name: "Postgres", kind: "postgres", x: 300, y: 200, w: 220, h: 160 },
      ],
      addedNodes: [
        { id: "svc:orders", name: "Orders", kind: "service", x: 80, y: 80 },
        { id: "svc:billing", name: "Billing", kind: "service", x: 80, y: 240 },
        { id: "res:shared_tbl", name: "orders_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 250 },
      ],
      addedEdges: [
        { id: "e1", from: "svc:orders", to: "res:shared_tbl", kind: "db", direction: "out", label: "INSERT" },
        { id: "e2", from: "svc:billing", to: "res:shared_tbl", kind: "db", direction: "out", label: "UPDATE" },
        { id: "e3", from: "svc:orders", to: "svc:billing", kind: "http", direction: "out" },
        { id: "e4", from: "svc:billing", to: "svc:orders", kind: "http", direction: "out" },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-refactor-1",
      title: "Decouple Shared DB and Cycle",
      description: "Eliminate shared DB writes and distributed cycles.",
      mode: "refactor",
      initialBoard,
      acceptanceCriteria: {
        maxSharedDbTables: 0,
        maxCycles: 0,
      },
      hints: ["Give each service its own table and replace synchronous cycle with async events."],
    };

    const failRes = evaluateArchitectureChallenge(initialBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.findingsDelta?.shared_db_table.before, 1);
    assert.equal(failRes.findingsDelta?.shared_db_table.after, 1);
    assert.equal(failRes.findingsDelta?.distributed_cycle.before, 1);

    const fixedBoard = makeBoard({
      addedContainers: [
        { id: "cont:pg", name: "Postgres", kind: "postgres", x: 300, y: 200, w: 220, h: 160 },
      ],
      addedNodes: [
        { id: "svc:orders", name: "Orders", kind: "service", x: 80, y: 80 },
        { id: "svc:billing", name: "Billing", kind: "service", x: 80, y: 240 },
        { id: "res:orders_tbl", name: "orders_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 250 },
        { id: "res:billing_tbl", name: "billing_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 310 },
      ],
      addedEdges: [
        { id: "e1", from: "svc:orders", to: "res:orders_tbl", kind: "db", direction: "out", label: "INSERT" },
        { id: "e2", from: "svc:billing", to: "res:billing_tbl", kind: "db", direction: "out", label: "INSERT" },
        { id: "e3", from: "svc:orders", to: "svc:billing", kind: "http", direction: "out" },
      ],
    });

    const passRes = evaluateArchitectureChallenge(fixedBoard, challenge);
    assert.equal(passRes.passed, true);
    assert.equal(passRes.findingsDelta?.shared_db_table.before, 1);
    assert.equal(passRes.findingsDelta?.shared_db_table.after, 0);
    assert.equal(passRes.findingsDelta?.distributed_cycle.after, 0);
  });

  it("checks requiredNodes for design challenges", () => {
    const empty = makeBoard({});
    const challenge: ArchitectureChallenge = {
      id: "ch-design-1",
      title: "Build Cached API",
      description: "Add service, postgres, redis, and table.",
      mode: "design",
      initialBoard: empty,
      acceptanceCriteria: {
        requiredNodes: [
          { kind: "service", minCount: 1 },
          { kind: "postgres", minCount: 1 },
          { kind: "redis", minCount: 1 },
          { kind: "table", minCount: 1 },
        ],
        maxOrphanResources: 0,
      },
      hints: ["Connect API service to Redis cache and Postgres table."],
    };

    const failRes = evaluateArchitectureChallenge(empty, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.checks.filter((c) => !c.passed).length, 4);

    const solved = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 100, w: 200, h: 120 },
        { id: "c:rd", name: "Redis", kind: "redis", x: 300, y: 260, w: 200, h: 100 },
      ],
      addedNodes: [
        { id: "s:api", name: "API", kind: "service", x: 80, y: 160 },
        { id: "r:users", name: "users", kind: "table", containerId: "c:pg", x: 320, y: 150 },
      ],
      addedEdges: [
        { id: "e1", from: "s:api", to: "c:rd", kind: "cache", direction: "out" },
        { id: "e2", from: "s:api", to: "r:users", kind: "db", direction: "out" },
      ],
    });

    const passRes = evaluateArchitectureChallenge(solved, challenge);
    assert.equal(passRes.passed, true);
  });

  it("evaluates stressTestPass (breaking point, error rate, latency, chaos survival)", () => {
    const scenario: StressScenario = {
      id: "spike-1",
      name: "Read Spike",
      description: "High read traffic",
      kind: "entry_spike",
      entryNodeIds: ["s:api"],
      targetRps: 500,
      readWriteRatio: 0.9,
      coldStart: false,
      retryStormEnabled: true,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const weakBoard = makeBoard({
      addedContainers: [
        {
          id: "c:pg",
          name: "Postgres",
          kind: "postgres",
          x: 340,
          y: 120,
          w: 200,
          h: 120,
          simProfile: { capacityRps: 250, baseLatencyMs: 30, replicas: 1 },
        },
      ],
      addedNodes: [
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 80,
          y: 120,
          simProfile: { capacityRps: 1000, baseLatencyMs: 10, replicas: 2 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "s:api", to: "c:pg", kind: "db", direction: "out", sync: true },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-stress-1",
      title: "Survive 500 RPS Spike",
      description: "Scale DB or add Redis cache to survive 500 RPS.",
      mode: "stress-fix",
      initialBoard: weakBoard,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "spike-1",
          minBreakingPointRps: 700,
          maxErrorRatePercent: 2,
          maxP95LatencyMs: 150,
          mustSurviveChaosNodeIds: ["c:rd"],
        },
      },
      hints: ["Add a Redis cache or increase Postgres replicas."],
    };

    const failRes = evaluateArchitectureChallenge(weakBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.ok(failRes.breakingPointRps !== undefined);

    const strongBoard = makeBoard({
      addedContainers: [
        {
          id: "c:pg",
          name: "Postgres",
          kind: "postgres",
          x: 380,
          y: 120,
          w: 200,
          h: 120,
          simProfile: { capacityRps: 900, baseLatencyMs: 15, replicas: 2 },
        },
        {
          id: "c:rd",
          name: "Redis",
          kind: "redis",
          x: 380,
          y: 280,
          w: 200,
          h: 100,
          simProfile: { capacityRps: 3000, baseLatencyMs: 3, replicas: 1, cacheHitRate: 0.85 },
        },
      ],
      addedNodes: [
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 80,
          y: 120,
          simProfile: { capacityRps: 1500, baseLatencyMs: 10, replicas: 2 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "s:api", to: "c:rd", kind: "cache", direction: "out", sync: true },
        { id: "e2", from: "s:api", to: "c:pg", kind: "db", direction: "out", sync: true },
      ],
    });

    const passRes = evaluateArchitectureChallenge(strongBoard, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
    assert.ok((passRes.breakingPointRps?.after ?? 0) >= 700);
  });

  it("blocks empty-board bypass, deleted chaos node bypass, and unknown scenarioId", () => {
    const scenario: StressScenario = {
      id: "spike-1",
      name: "Read Spike",
      description: "",
      kind: "entry_spike",
      entryNodeIds: ["s:api"],
      targetRps: 300,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };
    const initial = makeBoard({
      addedNodes: [{ id: "s:api", name: "API", kind: "service", x: 0, y: 0 }],
    });
    const challenge: ArchitectureChallenge = {
      id: "ch-anti-bypass",
      title: "Anti Bypass",
      description: "",
      mode: "stress-fix",
      initialBoard: initial,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        maxSharedDbTables: 0,
        stressTestPass: {
          scenarioId: "spike-1",
          minBreakingPointRps: 200,
          maxErrorRatePercent: 5,
          mustSurviveChaosNodeIds: ["c:rd"],
        },
      },
      hints: [],
    };
    // Empty board must fail
    const emptyRes = evaluateArchitectureChallenge(makeBoard({}), challenge);
    assert.equal(emptyRes.passed, false);
    assert.equal(emptyRes.checks.find((c) => c.id === "nonEmptyArchitecture")?.passed, false);

    // Deleting chaos target must fail
    const noRedisRes = evaluateArchitectureChallenge(initial, challenge);
    assert.equal(noRedisRes.checks.find((c) => c.id === "stressTestPass:chaos:c:rd")?.passed, false);

    // Unknown scenarioId must fail instead of silently falling back
    const badScenarioChallenge: ArchitectureChallenge = {
      ...challenge,
      stressScenarios: [],
      acceptanceCriteria: {
        stressTestPass: { scenarioId: "typo:does-not-exist", maxErrorRatePercent: 5 },
      },
    };
    const badRes = evaluateArchitectureChallenge(initial, badScenarioChallenge);
    assert.equal(badRes.passed, false);
    assert.equal(badRes.checks.find((c) => c.id === "stressTestPass:scenario")?.passed, false);
  });

  it("formats compact AI diagnostic brief", () => {
    const board = makeBoard({});
    const challenge: ArchitectureChallenge = {
      id: "ch-brief",
      title: "Brief Test",
      description: "Test",
      mode: "design",
      initialBoard: board,
      acceptanceCriteria: {
        requiredNodes: [{ kind: "service", minCount: 1 }],
        maxCrossTeamSharedDb: 0,
      },
      hints: ["Add a service."],
    };
    const res = evaluateArchitectureChallenge(board, challenge);
    const brief = formatChallengeResultForAI(res, challenge);
    assert.match(brief, /# Challenge Check: Brief Test \(design\)/);
    assert.match(brief, /Status: FAILED/);
    assert.match(brief, /\[FAIL\] Required service nodes/);
    assert.match(brief, /\[PASS\] Cross-Team Shared DB/);
    assert.match(brief, /Next Hint: Add a service\./);
  });

  it("evaluates maxCrossTeamSharedDb using real Team Topologies analysis", () => {
    const sharedBoard = makeBoard({
      addedContainers: [
        { id: "cont:pg", name: "Postgres", kind: "postgres", x: 300, y: 120, w: 220, h: 160 },
      ],
      addedNodes: [
        { id: "svc:orders", name: "Orders", kind: "service", x: 60, y: 80 },
        { id: "svc:billing", name: "Billing", kind: "service", x: 60, y: 220 },
        { id: "res:shared_tbl", name: "orders_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 180 },
      ],
      addedEdges: [
        { id: "e1", from: "svc:orders", to: "res:shared_tbl", kind: "db", direction: "out", label: "INSERT" },
        { id: "e2", from: "svc:billing", to: "res:shared_tbl", kind: "db", direction: "out", label: "UPDATE" },
      ],
      teams: [
        { id: "t:a", name: "Team A", kind: "stream-aligned", serviceIds: ["svc:orders"] },
        { id: "t:b", name: "Team B", kind: "platform", serviceIds: ["svc:billing"] },
      ],
      teamInteractions: [],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-conway-1",
      title: "Eliminate Cross-Team Shared DB",
      description: "Separate table ownership between Team A and Team B.",
      mode: "refactor",
      initialBoard: sharedBoard,
      acceptanceCriteria: {
        maxCrossTeamSharedDb: 0,
      },
      hints: ["Give each team its own table."],
    };

    const failRes = evaluateArchitectureChallenge(sharedBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.findingsDelta?.cross_team_shared_db?.before, 1);
    assert.equal(failRes.findingsDelta?.cross_team_shared_db?.after, 1);
    const check = failRes.checks.find((c) => c.id === "maxCrossTeamSharedDb");
    assert.equal(check?.passed, false);
    assert.equal(check?.actual, 1);

    const fixedBoard = makeBoard({
      ...sharedBoard,
      addedNodes: [
        { id: "svc:orders", name: "Orders", kind: "service", x: 60, y: 80 },
        { id: "svc:billing", name: "Billing", kind: "service", x: 60, y: 220 },
        { id: "res:orders_tbl", name: "orders_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 160 },
        { id: "res:billing_tbl", name: "billing_tbl", kind: "table", containerId: "cont:pg", x: 320, y: 230 },
      ],
      addedEdges: [
        { id: "e1", from: "svc:orders", to: "res:orders_tbl", kind: "db", direction: "out", label: "INSERT" },
        { id: "e2", from: "svc:billing", to: "res:billing_tbl", kind: "db", direction: "out", label: "INSERT" },
      ],
    });

    const passRes = evaluateArchitectureChallenge(fixedBoard, challenge);
    assert.equal(passRes.passed, true);
    assert.equal(passRes.findingsDelta?.cross_team_shared_db?.before, 1);
    assert.equal(passRes.findingsDelta?.cross_team_shared_db?.after, 0);
  });

  it("evaluates maxCrossTeamCoupling for facilitating interaction with sync dependency", () => {
    const coupledBoard = makeBoard({
      addedNodes: [
        { id: "svc:a", name: "A", kind: "service", x: 60, y: 80 },
        { id: "svc:b", name: "B", kind: "service", x: 280, y: 80 },
      ],
      addedEdges: [
        { id: "e1", from: "svc:a", to: "svc:b", kind: "http", direction: "out", sync: true },
      ],
      teams: [
        { id: "t:a", name: "Team A", kind: "stream-aligned", serviceIds: ["svc:a"] },
        { id: "t:b", name: "Team B", kind: "enabling", serviceIds: ["svc:b"] },
      ],
      teamInteractions: [
        { id: "ti:1", fromTeamId: "t:a", toTeamId: "t:b", kind: "facilitating" },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-coupling-1",
      title: "Remove Sync Dependency on Enabling Team",
      description: "Eliminate runtime sync call over facilitating interaction.",
      mode: "refactor",
      initialBoard: coupledBoard,
      acceptanceCriteria: {
        maxCrossTeamCoupling: 0,
      },
      hints: ["Replace sync HTTP call with async event or remove dependency."],
    };

    const failRes = evaluateArchitectureChallenge(coupledBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.findingsDelta?.high_cross_team_coupling?.after, 1);

    const fixedBoard = makeBoard({
      ...coupledBoard,
      addedEdges: [
        { id: "e1", from: "svc:a", to: "svc:b", kind: "queue", direction: "out", sync: false },
      ],
    });
    const passRes = evaluateArchitectureChallenge(fixedBoard, challenge);
    assert.equal(passRes.passed, true);
    assert.equal(passRes.findingsDelta?.high_cross_team_coupling?.before, 1);
    assert.equal(passRes.findingsDelta?.high_cross_team_coupling?.after, 0);
  });

  it("propagates board nodeMetaOverrides (e.g., CDN preset offload) into stressTestPass", () => {
    const scenario: StressScenario = {
      id: "cdn-spike",
      name: "Edge Read Spike",
      description: "High read traffic hitting CDN",
      kind: "entry_spike",
      entryNodeIds: ["n:cdn"],
      targetRps: 2000,
      readWriteRatio: 0.95,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const withCdnPreset = makeBoard({
      addedNodes: [
        {
          id: "n:cdn",
          name: "Edge CDN",
          kind: "cache",
          presetId: "cdn",
          x: 0,
          y: 0,
          simProfile: { capacityRps: 15000, baseLatencyMs: 5, replicas: 2, cacheHitRate: 0.85 },
        },
        {
          id: "n:api",
          name: "Origin API",
          kind: "service",
          x: 304,
          y: 0,
          simProfile: { capacityRps: 500, baseLatencyMs: 15, replicas: 1 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:cdn", to: "n:api", kind: "http", direction: "out", sync: true },
      ],
    });

    const withoutCdnPreset = makeBoard({
      ...withCdnPreset,
      addedNodes: withCdnPreset.addedNodes.map((n) =>
        n.id === "n:cdn" ? { ...n, kind: "service" as const, presetId: undefined, simProfile: { capacityRps: 15000, baseLatencyMs: 5, replicas: 2 } } : n
      ),
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-cdn-offload",
      title: "Protect Origin with CDN",
      description: "Keep origin error rate low using edge cache preset offload.",
      mode: "stress-fix",
      initialBoard: withoutCdnPreset,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "cdn-spike",
          maxErrorRatePercent: 5,
        },
      },
      hints: ["Put a CDN preset in front of the origin API."],
    };

    const failRes = evaluateArchitectureChallenge(withoutCdnPreset, challenge);
    assert.equal(failRes.passed, false);

    const passRes = evaluateArchitectureChallenge(withCdnPreset, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
  });

  it("evaluates mustSurviveChaosZones (fails single-AZ board, passes multi-AZ failover board)", () => {
    const singleAzBoard = makeBoard({
      addedNodes: [
        {
          id: "n:lb",
          name: "Load Balancer",
          kind: "service",
          presetId: "load-balancer",
          x: 0,
          y: 60,
          simProfile: { capacityRps: 8000, baseLatencyMs: 3, replicas: 2 },
        },
        {
          id: "n:api-1",
          name: "API (AZ-1)",
          kind: "service",
          zone: "AZ-1",
          x: 304,
          y: 60,
          simProfile: { capacityRps: 1000, baseLatencyMs: 15, replicas: 2 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:lb", to: "n:api-1", kind: "http", direction: "out", sync: true },
      ],
    });

    const multiAzBoard = makeBoard({
      addedNodes: [
        {
          id: "n:lb",
          name: "Load Balancer",
          kind: "service",
          presetId: "load-balancer",
          x: 0,
          y: 60,
          simProfile: { capacityRps: 8000, baseLatencyMs: 3, replicas: 2 },
        },
        {
          id: "n:api-1",
          name: "API (AZ-1)",
          kind: "service",
          zone: "az-1",
          x: 304,
          y: 0,
          simProfile: { capacityRps: 1000, baseLatencyMs: 15, replicas: 2 },
        },
        {
          id: "n:api-2",
          name: "API (AZ-2)",
          kind: "service",
          zone: "AZ-2",
          x: 304,
          y: 120,
          simProfile: { capacityRps: 1000, baseLatencyMs: 15, replicas: 2 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:lb", to: "n:api-1", kind: "http", direction: "out", sync: true },
        { id: "e2", from: "n:lb", to: "n:api-2", kind: "http", direction: "out", sync: true },
      ],
    });

    const scenario: StressScenario = {
      id: "az-outage",
      name: "AZ-1 Outage",
      description: "Verify failover when AZ-1 goes down",
      kind: "spof_chaos",
      entryNodeIds: [],
      targetRps: 400,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const challenge: ArchitectureChallenge = {
      id: "ch-multi-az",
      title: "Survive AZ-1 Outage",
      description: "Maintain traffic across AZ failover.",
      mode: "stress-fix",
      initialBoard: singleAzBoard,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "az-outage",
          maxErrorRatePercent: 5,
          mustSurviveChaosZones: ["AZ-1"],
        },
      },
      hints: ["Deploy redundant API and DB replicas in AZ-2."],
    };

    const failRes = evaluateArchitectureChallenge(singleAzBoard, challenge);
    assert.equal(failRes.passed, false);
    const singleAzCheck = failRes.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-1");
    assert.equal(singleAzCheck?.passed, false);

    const passRes = evaluateArchitectureChallenge(multiAzBoard, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
    const multiAzCheck = passRes.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-1");
    assert.equal(multiAzCheck?.passed, true);

    const missingZoneChallenge: ArchitectureChallenge = {
      ...challenge,
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "az-outage",
          maxErrorRatePercent: 5,
          mustSurviveChaosZones: ["AZ-3"],
        },
      },
    };
    const missingZoneRes = evaluateArchitectureChallenge(multiAzBoard, missingZoneChallenge);
    assert.equal(missingZoneRes.passed, false);
    assert.equal(
      missingZoneRes.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-3")?.actual,
      "no zoned nodes"
    );
  });

  it("evaluates maxSinglePointsOfFailure, maxHotShardRisks, and maxSingleAzExposure", () => {
    const riskyBoard = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", zone: "AZ-1", x: 304, y: 0, w: 224, h: 116 },
      ],
      addedNodes: [
        {
          id: "n:api",
          name: "API",
          kind: "service",
          zone: "AZ-1",
          x: 0,
          y: 0,
          simProfile: { replicas: 1 },
        },
        {
          id: "n:client",
          name: "Client",
          kind: "service",
          presetId: "client",
          x: -304,
          y: 0,
        },
        {
          id: "n:tbl",
          name: "orders",
          kind: "table",
          containerId: "c:pg",
          zone: "AZ-1",
          x: 334,
          y: 40,
          simProfile: { replicas: 1, shards: 4, hotShardSkew: 0.8 },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:client", to: "n:api", kind: "http", direction: "out" },
        { id: "e2", from: "n:api", to: "n:tbl", kind: "db", direction: "out" },
      ],
    });

    const resilientBoard = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG AZ-1", kind: "postgres", zone: "AZ-1", x: 304, y: 0, w: 224, h: 116 },
        { id: "c:pg2", name: "PG AZ-2", kind: "postgres", zone: "AZ-2", x: 304, y: 160, w: 224, h: 116 },
      ],
      addedNodes: [
        {
          id: "n:client",
          name: "Client",
          kind: "service",
          presetId: "client",
          x: -304,
          y: 0,
        },
        {
          id: "n:api",
          name: "API",
          kind: "service",
          zone: "AZ-1",
          x: 0,
          y: 0,
          simProfile: { replicas: 2 },
        },
        {
          id: "n:tbl",
          name: "orders",
          kind: "table",
          containerId: "c:pg",
          zone: "AZ-1",
          x: 334,
          y: 40,
          simProfile: { replicas: 2, shards: 4, hotShardSkew: 0.3 },
        },
        {
          id: "n:tbl-rep",
          name: "orders_rep",
          kind: "table",
          containerId: "c:pg2",
          zone: "AZ-2",
          x: 334,
          y: 200,
          simProfile: { replicas: 2, role: "replica" },
        },
      ],
      addedEdges: [
        { id: "e1", from: "n:client", to: "n:api", kind: "http", direction: "out" },
        { id: "e2", from: "n:api", to: "n:tbl", kind: "db", direction: "out" },
        { id: "e3", from: "n:tbl", to: "n:tbl-rep", kind: "replication", direction: "out" },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-resilience-1",
      title: "Harden Resilience",
      description: "Fix SPOFs, hot shard skew, and single-AZ exposure.",
      mode: "refactor",
      initialBoard: riskyBoard,
      acceptanceCriteria: {
        maxSinglePointsOfFailure: 0,
        maxHotShardRisks: 0,
        maxSingleAzExposure: 0,
      },
      hints: ["Add replicas, rebalance shard key, and deploy across two AZs."],
    };

    const failRes = evaluateArchitectureChallenge(riskyBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.ok((failRes.findingsDelta?.single_point_of_failure?.after ?? 0) >= 1);
    assert.equal(failRes.findingsDelta?.hot_shard_risk?.after, 1);
    assert.equal(failRes.findingsDelta?.single_az_exposure?.after, 1);

    const passRes = evaluateArchitectureChallenge(resilientBoard, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
    assert.equal(passRes.findingsDelta?.single_point_of_failure?.after, 0);
    assert.equal(passRes.findingsDelta?.hot_shard_risk?.after, 0);
    assert.equal(passRes.findingsDelta?.single_az_exposure?.after, 0);
  });

  it("multi-az-failover template survives mustSurviveChaosZones AZ-1 and AZ-2 at 400 RPS", () => {
    const tpl = BOARD_TEMPLATES.find((t) => t.id === "multi-az-failover");
    assert.ok(tpl, "multi-az-failover template should exist");
    const built = tpl.build(80, 80, "qa");
    const board = makeBoard({
      addedContainers: built.containers,
      addedNodes: built.nodes,
      addedEdges: built.edges,
    });

    const scenario: StressScenario = {
      id: "multi-az-chaos",
      name: "Multi-AZ Outage",
      description: "Verify AZ-1 and AZ-2 failover at 400 RPS",
      kind: "spof_chaos",
      entryNodeIds: [],
      targetRps: 400,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const challenge: ArchitectureChallenge = {
      id: "ch-tpl-multi-az",
      title: "Multi-AZ Template Check",
      description: "Template must survive either AZ outage.",
      mode: "stress-fix",
      initialBoard: board,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "multi-az-chaos",
          maxErrorRatePercent: 5,
          mustSurviveChaosZones: ["AZ-1", "AZ-2"],
        },
      },
      hints: [],
    };

    const res = evaluateArchitectureChallenge(board, challenge);
    assert.equal(res.passed, true, JSON.stringify(res.checks));
    assert.equal(res.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-1")?.passed, true);
    assert.equal(res.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-2")?.passed, true);
  });

  it("evaluates Wave 2 heuristic limits and requiredResiliencePolicies", () => {
    const riskyBoard = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 300, y: 160, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "s:gw", name: "Gateway", kind: "service", presetId: "api-gateway", x: 0, y: 0 },
        { id: "s:ord", name: "Orders", kind: "service", x: 200, y: 0 },
        { id: "t:ord", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
        { id: "q:ev", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 340, y: 200 },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:ord",
          kind: "http",
          direction: "out",
          sync: true,
          timeoutMs: 200,
          resilience: { retry: { maxAttempts: 2 } },
        },
        {
          id: "e2",
          from: "s:ord",
          to: "t:ord",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 500,
        },
        {
          id: "e3",
          from: "s:ord",
          to: "q:ev",
          kind: "queue",
          label: "publish",
          direction: "out",
          sync: false,
        },
      ],
    });

    const hardenedBoard = makeBoard({
      addedContainers: [
        { id: "c:pg", name: "PG", kind: "postgres", x: 300, y: 0, w: 220, h: 120 },
        { id: "c:kafka", name: "Kafka", kind: "kafka", x: 640, y: 120, w: 220, h: 120 },
      ],
      addedNodes: [
        { id: "s:gw", name: "Gateway", kind: "service", presetId: "api-gateway", x: 0, y: 0 },
        { id: "s:ord", name: "Orders", kind: "service", x: 200, y: 0 },
        { id: "t:ord", name: "orders", kind: "table", containerId: "c:pg", x: 340, y: 40 },
        { id: "t:outbox", name: "outbox", kind: "table", containerId: "c:pg", x: 340, y: 90 },
        { id: "s:relay", name: "Relay", kind: "service", presetId: "worker", x: 500, y: 90 },
        { id: "q:ev", name: "orders.events", kind: "topic", containerId: "c:kafka", x: 680, y: 160 },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:ord",
          kind: "http",
          direction: "out",
          sync: true,
          timeoutMs: 1200,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "fail_fast" },
            rateLimit: { enabled: true, maxRps: 1000 },
            bulkhead: { enabled: true, maxConcurrent: 60 },
            retry: { maxAttempts: 1, budgetFraction: 0.2 },
          },
        },
        {
          id: "e2",
          from: "s:ord",
          to: "t:ord",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 400,
        },
        {
          id: "e3",
          from: "s:ord",
          to: "t:outbox",
          kind: "db",
          label: "INSERT",
          direction: "out",
          sync: true,
          timeoutMs: 400,
        },
        {
          id: "e4",
          from: "t:outbox",
          to: "s:relay",
          kind: "db",
          label: "SELECT",
          direction: "out",
          sync: false,
        },
        {
          id: "e5",
          from: "s:relay",
          to: "q:ev",
          kind: "queue",
          label: "publish",
          direction: "out",
          sync: false,
        },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-wave2-heuristics",
      title: "Harden Wave 2 Resilience",
      description: "Eliminate retry storm, timeout cascade, and dual-write risks with full policy coverage.",
      mode: "refactor",
      initialBoard: riskyBoard,
      acceptanceCriteria: {
        maxRetryStormRisks: 0,
        maxTimeoutCascades: 0,
        maxDualWriteHazards: 0,
        requiredResiliencePolicies: ["circuitBreaker", "rateLimit", "bulkhead", "retry"],
      },
      hints: ["Add CB, RL, bulkhead, bounded retry, descending timeouts, and transactional outbox."],
    };

    const failRes = evaluateArchitectureChallenge(riskyBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.findingsDelta?.retry_storm_risk?.after, 1);
    assert.equal(failRes.findingsDelta?.timeout_cascade?.after, 1);
    assert.equal(failRes.findingsDelta?.dual_write_hazard?.after, 1);
    assert.equal(failRes.checks.find((c) => c.id === "requiredResilience:circuitBreaker")?.passed, false);
    assert.equal(failRes.checks.find((c) => c.id === "requiredResilience:rateLimit")?.passed, false);
    assert.equal(failRes.checks.find((c) => c.id === "requiredResilience:bulkhead")?.passed, false);
    assert.equal(failRes.checks.find((c) => c.id === "requiredResilience:retry")?.passed, true);

    const passRes = evaluateArchitectureChallenge(hardenedBoard, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
    assert.equal(passRes.findingsDelta?.retry_storm_risk?.after, 0);
    assert.equal(passRes.findingsDelta?.timeout_cascade?.after, 0);
    assert.equal(passRes.findingsDelta?.dual_write_hazard?.after, 0);
  });

  it("enforces maxOpenCircuitBreakers and maxShedRps anti-cheat checks in stressTestPass", () => {
    const scenario: StressScenario = {
      id: "resilience-load",
      name: "Load Check",
      description: "Verify traffic flows without tripping CB or shedding RPS.",
      kind: "entry_spike",
      entryNodeIds: ["s:gw"],
      targetRps: 500,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const overloadedBoard = makeBoard({
      addedNodes: [
        {
          id: "s:gw",
          name: "Gateway",
          kind: "service",
          x: 0,
          y: 0,
          simProfile: { capacityRps: 2000, baseLatencyMs: 5, replicas: 2 },
        },
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 300,
          y: 0,
          simProfile: { capacityRps: 150, baseLatencyMs: 20, replicas: 1 },
        },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:api",
          kind: "http",
          direction: "out",
          sync: true,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
            rateLimit: { enabled: true, maxRps: 300 },
          },
        },
      ],
    });

    const scaledBoard = makeBoard({
      addedNodes: [
        {
          id: "s:gw",
          name: "Gateway",
          kind: "service",
          x: 0,
          y: 0,
          simProfile: { capacityRps: 2000, baseLatencyMs: 5, replicas: 2 },
        },
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 300,
          y: 0,
          simProfile: { capacityRps: 1000, baseLatencyMs: 20, replicas: 2 },
        },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:api",
          kind: "http",
          direction: "out",
          sync: true,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
            rateLimit: { enabled: true, maxRps: 1000 },
          },
        },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-no-open-cb-no-shed",
      title: "Zero Open CB / Zero Shed RPS",
      description: "Scale cleanly so neither CB opens nor rate limit drops requests.",
      mode: "stress-fix",
      initialBoard: overloadedBoard,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "resilience-load",
          maxErrorRatePercent: 5,
          maxOpenCircuitBreakers: 0,
          maxShedRps: 0,
        },
      },
      hints: ["Scale API capacity and raise rate limit above 500 RPS."],
    };

    const failRes = evaluateArchitectureChallenge(overloadedBoard, challenge);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.checks.find((c) => c.id === "stressTestPass:maxShedRps")?.passed, false);
    assert.ok(
      Number(failRes.checks.find((c) => c.id === "stressTestPass:maxShedRps")?.actual) > 0
    );

    // Also test CB open specifically without rate limit capping it below API capacity
    const cbOpenOnlyBoard = makeBoard({
      addedNodes: [
        {
          id: "s:gw",
          name: "Gateway",
          kind: "service",
          x: 0,
          y: 0,
          simProfile: { capacityRps: 2000, baseLatencyMs: 5, replicas: 2 },
        },
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 300,
          y: 0,
          simProfile: { capacityRps: 100, baseLatencyMs: 20, replicas: 1 },
        },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:gw",
          to: "s:api",
          kind: "http",
          direction: "out",
          sync: true,
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 25, fallback: "degraded_ok" },
          },
        },
      ],
    });
    const cbFailRes = evaluateArchitectureChallenge(cbOpenOnlyBoard, challenge);
    assert.equal(cbFailRes.passed, false);
    assert.equal(
      cbFailRes.checks.find((c) => c.id === "stressTestPass:maxOpenCircuitBreakers")?.passed,
      false
    );

    const passRes = evaluateArchitectureChallenge(scaledBoard, challenge);
    assert.equal(passRes.passed, true, JSON.stringify(passRes.checks));
    assert.equal(passRes.checks.find((c) => c.id === "stressTestPass:maxOpenCircuitBreakers")?.actual, 0);
    assert.equal(passRes.checks.find((c) => c.id === "stressTestPass:maxShedRps")?.actual, 0);
  });

  it("resilient-third-party template survives External Payment API kill and passes healthy load checks", () => {
    const tpl = BOARD_TEMPLATES.find((t) => t.id === "resilient-third-party")!;
    assert.ok(tpl, "resilient-third-party template should exist");
    const built = tpl.build(80, 80, "w2");
    const extApi = built.nodes.find((n) => n.presetId === "external-api")!;
    const board = makeBoard({
      addedContainers: built.containers,
      addedNodes: built.nodes,
      addedEdges: built.edges,
    });

    const healthyScenario: StressScenario = {
      id: "r3p-healthy",
      name: "Healthy 200 RPS",
      description: "Normal load against payment flow",
      kind: "entry_spike",
      entryNodeIds: [],
      targetRps: 200,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };

    const chaosChallenge: ArchitectureChallenge = {
      id: "ch-r3p-chaos",
      title: "Survive External Payment API Outage",
      description: "CB degraded_ok protects callers when External Payment API is killed.",
      mode: "stress-fix",
      initialBoard: board,
      stressScenarios: [healthyScenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "r3p-healthy",
          maxErrorRatePercent: 5,
          mustSurviveChaosNodeIds: [extApi.id],
        },
      },
      hints: [],
    };
    const chaosRes = evaluateArchitectureChallenge(board, chaosChallenge);
    assert.equal(
      chaosRes.checks.find((c) => c.id === `stressTestPass:chaos:${extApi.id}`)?.passed,
      true,
      JSON.stringify(chaosRes.checks)
    );

    const healthyChallenge: ArchitectureChallenge = {
      id: "ch-r3p-healthy",
      title: "Healthy 200 RPS Resilience Check",
      description: "At 200 RPS no CB opens and no RPS is shed.",
      mode: "stress-fix",
      initialBoard: board,
      stressScenarios: [healthyScenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "r3p-healthy",
          maxErrorRatePercent: 5,
          maxOpenCircuitBreakers: 0,
          maxShedRps: 0,
        },
      },
      hints: [],
    };
    const healthyRes = evaluateArchitectureChallenge(board, healthyChallenge);
    assert.equal(healthyRes.passed, true, JSON.stringify(healthyRes.checks));
  });

  it("deduplicates duplicate requiredResiliencePolicies entries so check IDs are unique", () => {
    const board = makeBoard({
      addedNodes: [
        { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
        { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
      ],
      addedEdges: [
        {
          id: "e1",
          from: "s:a",
          to: "s:b",
          kind: "http",
          direction: "out",
          resilience: {
            retry: { maxAttempts: 1, budgetFraction: 0.2 },
            circuitBreaker: { enabled: true },
          },
        },
      ],
    });

    const challenge: ArchitectureChallenge = {
      id: "ch-dedup-policies",
      title: "Deduplicate Required Policies",
      description: "Duplicate policy entries should produce unique checks.",
      mode: "design",
      initialBoard: board,
      acceptanceCriteria: {
        requiredResiliencePolicies: ["retry", "retry", "circuitBreaker"],
      },
      hints: [],
    };

    const res = evaluateArchitectureChallenge(board, challenge);
    assert.equal(res.passed, true);
    const policyChecks = res.checks.filter((c) => c.id.startsWith("requiredResilience:"));
    assert.equal(policyChecks.length, 2);
    assert.deepEqual(
      policyChecks.map((c) => c.id),
      ["requiredResilience:retry", "requiredResilience:circuitBreaker"]
    );
  });

  it("inherits container zone in mustSurviveChaosZones", () => {
    const board = makeBoard({
      addedContainers: [
        { id: "c:pg-az1", name: "PG AZ-1", kind: "postgres", zone: "AZ-1", x: 300, y: 0, w: 200, h: 120 },
        { id: "c:pg-az2", name: "PG AZ-2", kind: "postgres", zone: "AZ-2", x: 300, y: 160, w: 200, h: 120 },
      ],
      addedNodes: [
        {
          id: "s:api",
          name: "API",
          kind: "service",
          x: 0,
          y: 80,
          simProfile: { capacityRps: 1000, baseLatencyMs: 10, replicas: 2 },
        },
        {
          id: "t:orders-1",
          name: "orders_1",
          kind: "table",
          containerId: "c:pg-az1",
          x: 330,
          y: 40,
          simProfile: { capacityRps: 1000, baseLatencyMs: 10, replicas: 1, role: "primary" },
        },
        {
          id: "t:orders-2",
          name: "orders_2",
          kind: "table",
          containerId: "c:pg-az2",
          x: 330,
          y: 200,
          simProfile: { capacityRps: 1000, baseLatencyMs: 10, replicas: 1, role: "replica" },
        },
      ],
      addedEdges: [
        { id: "e1", from: "s:api", to: "t:orders-1", kind: "db", direction: "out", sync: true },
        { id: "e2", from: "s:api", to: "t:orders-2", kind: "db", direction: "out", sync: true },
      ],
    });
    const scenario: StressScenario = {
      id: "cont-az",
      name: "Container AZ Outage",
      description: "",
      kind: "spof_chaos",
      entryNodeIds: ["s:api"],
      targetRps: 200,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: false,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };
    const challenge: ArchitectureChallenge = {
      id: "ch-cont-az",
      title: "Container Zone Inheritance",
      description: "",
      mode: "stress-fix",
      initialBoard: board,
      stressScenarios: [scenario],
      acceptanceCriteria: {
        stressTestPass: {
          scenarioId: "cont-az",
          maxErrorRatePercent: 5,
          mustSurviveChaosZones: ["AZ-1"],
        },
      },
      hints: [],
    };
    const res = evaluateArchitectureChallenge(board, challenge);
    assert.equal(res.checks.find((c) => c.id === "stressTestPass:chaosZone:AZ-1")?.passed, true);
  });

  it("rejects dangling and depends_on edges in requiredResiliencePolicies", () => {
    const board = makeBoard({
      addedNodes: [
        { id: "s:a", name: "A", kind: "service", x: 0, y: 0 },
        { id: "s:b", name: "B", kind: "service", x: 200, y: 0 },
      ],
      addedEdges: [
        {
          id: "e:dangling",
          from: "s:a",
          to: "s:deleted",
          kind: "http",
          direction: "out",
          resilience: { circuitBreaker: { enabled: true } },
        },
        {
          id: "e:dep",
          from: "s:a",
          to: "s:b",
          kind: "depends_on",
          direction: "out",
          resilience: { rateLimit: { enabled: true, maxRps: 100 } },
        },
      ],
    });
    const challenge: ArchitectureChallenge = {
      id: "ch-no-dangling-policies",
      title: "Ignore Dangling and depends_on Policies",
      description: "",
      mode: "design",
      initialBoard: board,
      acceptanceCriteria: {
        requiredResiliencePolicies: ["circuitBreaker", "rateLimit"],
      },
      hints: [],
    };
    const res = evaluateArchitectureChallenge(board, challenge);
    assert.equal(res.passed, false);
    assert.equal(res.checks.find((c) => c.id === "requiredResilience:circuitBreaker")?.actual, 0);
    assert.equal(res.checks.find((c) => c.id === "requiredResilience:rateLimit")?.actual, 0);
  });
});
