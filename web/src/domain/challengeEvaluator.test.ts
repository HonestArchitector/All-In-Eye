import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
});
