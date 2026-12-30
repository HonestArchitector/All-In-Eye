import { boardToTopology } from "./boardTopology.ts";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import { computeHeuristicsDelta } from "./diff.ts";
import {
  computeBreakingPointRps,
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
  generateStressScenarios,
  runStressRampUp,
  runStressTest,
} from "./stressSimulator.ts";
import { analyzeTeamTopologies } from "./teamTopologies.ts";
import type {
  ArchitectureChallenge,
  ChallengeCheckResult,
  ChallengeResult,
  DraftOverlay,
  StressScenario,
  Topology,
} from "./types.ts";

function countNodesByKind(topology: Topology, board: DraftOverlay, kind: string): number {
  if (kind === "service") {
    return topology.services.length;
  }
  if (kind === "domain") {
    return (board.addedContainers ?? []).filter((c) => c.kind === "domain").length;
  }
  let count = 0;
  for (const c of topology.containers) {
    if (c.kind === kind) count += 1;
    for (const r of c.resources) {
      if (r.kind === kind) count += 1;
    }
  }
  return count;
}

function resolveScenario(
  challenge: ArchitectureChallenge,
  currentTopo: Topology,
  board: DraftOverlay,
  scenarioId: string
): StressScenario | null {
  const custom = (challenge.stressScenarios ?? []).find((s) => s.id === scenarioId);
  if (custom) return custom;
  const generated = generateStressScenarios(currentTopo, board);
  if (!scenarioId || scenarioId === "default") {
    return generated[0] ?? null;
  }
  return generated.find((s) => s.id === scenarioId) ?? null;
}

// Intentional anti-cheat caps for challenge evaluation (tighter than storage/UI bounds
// so learners cannot bypass stress checks with unrealistic capacities or replicas).
function clampStudentProfile(p: {
  capacityRps?: number;
  baseLatencyMs?: number;
  replicas?: number;
  cacheHitRate?: number;
  shards?: number;
  hotShardSkew?: number;
  readRatio?: number;
  role?: "primary" | "replica";
}) {
  return {
    ...(typeof p.capacityRps === "number" && Number.isFinite(p.capacityRps)
      ? { capacityRps: Math.max(10, Math.min(20_000, p.capacityRps)) }
      : {}),
    ...(typeof p.baseLatencyMs === "number" && Number.isFinite(p.baseLatencyMs)
      ? { baseLatencyMs: Math.max(1, Math.min(10_000, p.baseLatencyMs)) }
      : {}),
    ...(typeof p.replicas === "number" && Number.isFinite(p.replicas)
      ? { replicas: Math.max(1, Math.min(32, Math.round(p.replicas))) }
      : {}),
    ...(typeof p.cacheHitRate === "number" && Number.isFinite(p.cacheHitRate)
      ? { cacheHitRate: Math.max(0, Math.min(0.99, p.cacheHitRate)) }
      : {}),
    ...(typeof p.shards === "number" && Number.isFinite(p.shards)
      ? { shards: Math.max(1, Math.min(64, Math.round(p.shards))) }
      : {}),
    ...(typeof p.hotShardSkew === "number" && Number.isFinite(p.hotShardSkew)
      ? { hotShardSkew: Math.max(0, Math.min(1, p.hotShardSkew)) }
      : {}),
    ...(typeof p.readRatio === "number" && Number.isFinite(p.readRatio)
      ? { readRatio: Math.max(0, Math.min(1, p.readRatio)) }
      : {}),
    ...(p.role === "primary" || p.role === "replica" ? { role: p.role } : {}),
  };
}

function withBoardOverrides(scenario: StressScenario, board: DraftOverlay): StressScenario {
  const rawBoardProfiles = extractBoardSimProfiles(board);
  const clampedBoardProfiles: typeof rawBoardProfiles = {};
  for (const [id, prof] of Object.entries(rawBoardProfiles)) {
    clampedBoardProfiles[id] = clampStudentProfile(prof);
  }
  const profileOverrides = {
    ...clampedBoardProfiles,
    ...(scenario.profileOverrides ?? {}),
  };
  const edgeMetaOverrides = {
    ...extractBoardEdgeMeta(board),
    ...(scenario.edgeMetaOverrides ?? {}),
  };
  const nodeMetaOverrides = {
    ...extractBoardNodeMeta(board),
    ...(scenario.nodeMetaOverrides ?? {}),
  };
  return {
    ...scenario,
    profileOverrides,
    edgeMetaOverrides,
    nodeMetaOverrides,
  };
}

/**
 * 100% deterministic evaluator for ArchitectureChallenge criteria.
 * Works completely without AI or backend calls.
 */
export function evaluateArchitectureChallenge(
  board: DraftOverlay,
  challenge: ArchitectureChallenge,
  liveBase?: Topology
): ChallengeResult {
  const initialTopo = boardToTopology(challenge.initialBoard, liveBase);
  const currentTopo = boardToTopology(board, liveBase);
  const delta = computeHeuristicsDelta(initialTopo, currentTopo, challenge.initialBoard, board);
  const initialFindings = analyzeClientHeuristics(initialTopo, challenge.initialBoard);
  const currentFindings = analyzeClientHeuristics(currentTopo, board);

  const countKind = (list: typeof initialFindings, kind: string) =>
    list.filter((f) => f.kind === kind).length;

  const spofBefore = countKind(initialFindings, "single_point_of_failure");
  const spofAfter = countKind(currentFindings, "single_point_of_failure");
  const hotShardBefore = countKind(initialFindings, "hot_shard_risk");
  const hotShardAfter = countKind(currentFindings, "hot_shard_risk");
  const singleAzBefore = countKind(initialFindings, "single_az_exposure");
  const singleAzAfter = countKind(currentFindings, "single_az_exposure");
  const retryStormBefore = countKind(initialFindings, "retry_storm_risk");
  const retryStormAfter = countKind(currentFindings, "retry_storm_risk");
  const timeoutCascadeBefore = countKind(initialFindings, "timeout_cascade");
  const timeoutCascadeAfter = countKind(currentFindings, "timeout_cascade");
  const dualWriteBefore = countKind(initialFindings, "dual_write_hazard");
  const dualWriteAfter = countKind(currentFindings, "dual_write_hazard");

  const findingsDelta: Record<string, { before: number; after: number }> = {
    shared_db_table: {
      before: delta.sharedDbTables.before,
      after: delta.sharedDbTables.after,
    },
    distributed_cycle: {
      before: delta.distributedCycles.before,
      after: delta.distributedCycles.after,
    },
    orphan_resource: {
      before: delta.orphanResources.before,
      after: delta.orphanResources.after,
    },
    max_blast_radius: {
      before: delta.maxBlastRadius.before,
      after: delta.maxBlastRadius.after,
    },
  };

  const criteria = challenge.acceptanceCriteria;
  if (criteria.maxSinglePointsOfFailure !== undefined || spofBefore > 0 || spofAfter > 0) {
    findingsDelta.single_point_of_failure = { before: spofBefore, after: spofAfter };
  }
  if (criteria.maxHotShardRisks !== undefined || hotShardBefore > 0 || hotShardAfter > 0) {
    findingsDelta.hot_shard_risk = { before: hotShardBefore, after: hotShardAfter };
  }
  if (criteria.maxSingleAzExposure !== undefined || singleAzBefore > 0 || singleAzAfter > 0) {
    findingsDelta.single_az_exposure = { before: singleAzBefore, after: singleAzAfter };
  }
  if (
    criteria.maxRetryStormRisks !== undefined ||
    retryStormBefore > 0 ||
    retryStormAfter > 0
  ) {
    findingsDelta.retry_storm_risk = { before: retryStormBefore, after: retryStormAfter };
  }
  if (
    criteria.maxTimeoutCascades !== undefined ||
    timeoutCascadeBefore > 0 ||
    timeoutCascadeAfter > 0
  ) {
    findingsDelta.timeout_cascade = { before: timeoutCascadeBefore, after: timeoutCascadeAfter };
  }
  if (
    criteria.maxDualWriteHazards !== undefined ||
    dualWriteBefore > 0 ||
    dualWriteAfter > 0
  ) {
    findingsDelta.dual_write_hazard = { before: dualWriteBefore, after: dualWriteAfter };
  }
  const checks: ChallengeCheckResult[] = [];
  let breakingPointRps: { before?: number; after?: number } | undefined;

  if (initialTopo.services.length > 0 && currentTopo.services.length === 0) {
    checks.push({
      id: "nonEmptyArchitecture",
      label: "Non-Empty Architecture",
      passed: false,
      actual: 0,
      expected: ">= 1 service",
    });
  }

  if (criteria.maxSharedDbTables !== undefined) {
    const actual = delta.sharedDbTables.after;
    checks.push({
      id: "maxSharedDbTables",
      label: "Shared DB Tables",
      passed: actual <= criteria.maxSharedDbTables,
      actual,
      expected: `<= ${criteria.maxSharedDbTables}`,
    });
  }

  if (criteria.maxCycles !== undefined) {
    const actual = delta.distributedCycles.after;
    checks.push({
      id: "maxCycles",
      label: "Distributed Cycles",
      passed: actual <= criteria.maxCycles,
      actual,
      expected: `<= ${criteria.maxCycles}`,
    });
  }

  if (criteria.maxOrphanResources !== undefined) {
    const actual = delta.orphanResources.after;
    checks.push({
      id: "maxOrphanResources",
      label: "Orphan Resources",
      passed: actual <= criteria.maxOrphanResources,
      actual,
      expected: `<= ${criteria.maxOrphanResources}`,
    });
  }

  if (criteria.maxBlastRadius !== undefined) {
    const actual = delta.maxBlastRadius.after;
    checks.push({
      id: "maxBlastRadius",
      label: "Max Blast Radius",
      passed: actual <= criteria.maxBlastRadius,
      actual,
      expected: `<= ${criteria.maxBlastRadius}`,
    });
  }

  if (criteria.maxSinglePointsOfFailure !== undefined) {
    checks.push({
      id: "maxSinglePointsOfFailure",
      label: "Single Points of Failure",
      passed: spofAfter <= criteria.maxSinglePointsOfFailure,
      actual: spofAfter,
      expected: `<= ${criteria.maxSinglePointsOfFailure}`,
    });
  }

  if (criteria.maxHotShardRisks !== undefined) {
    checks.push({
      id: "maxHotShardRisks",
      label: "Hot Shard Skew Risks",
      passed: hotShardAfter <= criteria.maxHotShardRisks,
      actual: hotShardAfter,
      expected: `<= ${criteria.maxHotShardRisks}`,
    });
  }

  if (criteria.maxSingleAzExposure !== undefined) {
    checks.push({
      id: "maxSingleAzExposure",
      label: "Single-AZ Exposure",
      passed: singleAzAfter <= criteria.maxSingleAzExposure,
      actual: singleAzAfter,
      expected: `<= ${criteria.maxSingleAzExposure}`,
    });
  }

  if (criteria.maxRetryStormRisks !== undefined) {
    checks.push({
      id: "maxRetryStormRisks",
      label: "Retry Storm Risks",
      passed: retryStormAfter <= criteria.maxRetryStormRisks,
      actual: retryStormAfter,
      expected: `<= ${criteria.maxRetryStormRisks}`,
    });
  }

  if (criteria.maxTimeoutCascades !== undefined) {
    checks.push({
      id: "maxTimeoutCascades",
      label: "Timeout Cascades",
      passed: timeoutCascadeAfter <= criteria.maxTimeoutCascades,
      actual: timeoutCascadeAfter,
      expected: `<= ${criteria.maxTimeoutCascades}`,
    });
  }

  if (criteria.maxDualWriteHazards !== undefined) {
    checks.push({
      id: "maxDualWriteHazards",
      label: "Dual-Write Hazards",
      passed: dualWriteAfter <= criteria.maxDualWriteHazards,
      actual: dualWriteAfter,
      expected: `<= ${criteria.maxDualWriteHazards}`,
    });
  }

  if (criteria.requiredResiliencePolicies && criteria.requiredResiliencePolicies.length > 0) {
    const validNodeIds = new Set<string>();
    for (const s of currentTopo.services) validNodeIds.add(s.id);
    for (const c of currentTopo.containers) {
      validNodeIds.add(c.id);
      for (const r of c.resources) validNodeIds.add(r.id);
    }
    const edgeMetaMap = extractBoardEdgeMeta(board);
    const liveEdgeMetas = currentTopo.edges
      .filter((e) => e.kind !== "depends_on" && validNodeIds.has(e.from) && validNodeIds.has(e.to))
      .map((e) => edgeMetaMap[e.id])
      .filter((m): m is NonNullable<typeof m> => Boolean(m?.resilience));
    const policyLabels: Record<"circuitBreaker" | "rateLimit" | "retry" | "bulkhead", string> = {
      circuitBreaker: "Required Circuit Breaker",
      rateLimit: "Required Rate Limit",
      retry: "Required Retry Policy",
      bulkhead: "Required Bulkhead",
    };
    for (const policy of Array.from(new Set(criteria.requiredResiliencePolicies))) {
      let count = 0;
      for (const meta of liveEdgeMetas) {
        const res = meta.resilience;
        if (!res) continue;
        if (policy === "circuitBreaker" && res.circuitBreaker?.enabled === true) count += 1;
        else if (policy === "rateLimit" && res.rateLimit?.enabled === true) count += 1;
        else if (policy === "retry" && res.retry !== undefined) count += 1;
        else if (policy === "bulkhead" && res.bulkhead?.enabled === true) count += 1;
      }
      checks.push({
        id: `requiredResilience:${policy}`,
        label: policyLabels[policy],
        passed: count >= 1,
        actual: count,
        expected: ">= 1",
      });
    }
  }

  if (criteria.requiredNodes && criteria.requiredNodes.length > 0) {
    for (const req of criteria.requiredNodes) {
      const actual = countNodesByKind(currentTopo, board, req.kind);
      checks.push({
        id: `requiredNode:${req.kind}`,
        label: `Required ${req.kind} nodes`,
        passed: actual >= req.minCount,
        actual,
        expected: `>= ${req.minCount}`,
      });
    }
  }

  if (criteria.stressTestPass) {
    const st = criteria.stressTestPass;
    const baseScenario = resolveScenario(challenge, currentTopo, board, st.scenarioId);
    const beforeBp = computeBreakingPointRps(initialTopo, challenge.initialBoard);

    if (!baseScenario) {
      checks.push({
        id: "stressTestPass:scenario",
        label: `Stress Scenario (${st.scenarioId})`,
        passed: false,
        actual: "missing",
        expected: "valid scenario",
      });
    } else {
      const effectiveScenario = withBoardOverrides(baseScenario, board);
      const report = runStressTest(currentTopo, effectiveScenario);
      const totalRoutedRps = Object.values(report.nodeMetrics).reduce(
        (sum, nm) => sum + nm.incomingRps,
        0
      );
      const hasRoutedTraffic = effectiveScenario.targetRps <= 0 || totalRoutedRps > 0;
      const maxRampRps =
        st.minBreakingPointRps !== undefined
          ? Math.max(st.minBreakingPointRps * 1.5, effectiveScenario.targetRps * 2, 1200)
          : undefined;
      const rampUp = runStressRampUp(currentTopo, effectiveScenario, {
        maxRps: maxRampRps,
      });
      const lastFrameRps = rampUp.frames[rampUp.frames.length - 1]?.targetRps;
      const afterBp = rampUp.breakingPointRps ?? lastFrameRps ?? undefined;

      breakingPointRps = {
        before: beforeBp ?? undefined,
        after: afterBp,
      };

      if (st.minBreakingPointRps !== undefined) {
        const survivedAll = rampUp.breakingPointRps === null;
        const passed =
          hasRoutedTraffic && (survivedAll || rampUp.breakingPointRps! >= st.minBreakingPointRps);
        checks.push({
          id: "stressTestPass:minBreakingPointRps",
          label: "Breaking Point RPS",
          passed,
          actual: !hasRoutedTraffic
            ? 0
            : survivedAll
              ? `>${lastFrameRps ?? st.minBreakingPointRps}`
              : rampUp.breakingPointRps!,
          expected: `>= ${st.minBreakingPointRps}`,
        });
      }

      if (st.maxErrorRatePercent !== undefined) {
        const actual = Number(report.maxErrorRate.toFixed(1));
        checks.push({
          id: "stressTestPass:maxErrorRatePercent",
          label: "Max Error Rate (%)",
          passed: hasRoutedTraffic && report.maxErrorRate <= st.maxErrorRatePercent,
          actual: hasRoutedTraffic ? actual : "no traffic",
          expected: `<= ${st.maxErrorRatePercent}`,
        });
      }

      if (st.maxP95LatencyMs !== undefined) {
        const actual = Math.round(report.maxP95LatencyMs);
        checks.push({
          id: "stressTestPass:maxP95LatencyMs",
          label: "Max P95 Latency (ms)",
          passed: hasRoutedTraffic && report.maxP95LatencyMs <= st.maxP95LatencyMs,
          actual: hasRoutedTraffic ? actual : "no traffic",
          expected: `<= ${st.maxP95LatencyMs}`,
        });
      }

      if (st.maxOpenCircuitBreakers !== undefined) {
        const openCount = Object.values(report.edgeMetrics).filter(
          (em) => em.circuitBreakerOpen === true
        ).length;
        checks.push({
          id: "stressTestPass:maxOpenCircuitBreakers",
          label: "Open Circuit Breakers",
          passed: hasRoutedTraffic && openCount <= st.maxOpenCircuitBreakers,
          actual: hasRoutedTraffic ? openCount : "no traffic",
          expected: `<= ${st.maxOpenCircuitBreakers}`,
        });
      }

      if (st.maxShedRps !== undefined) {
        const totalShed = Object.values(report.edgeMetrics).reduce(
          (sum, em) => sum + (em.shedRps ?? 0),
          0
        );
        const roundedShed = Number(totalShed.toFixed(1));
        checks.push({
          id: "stressTestPass:maxShedRps",
          label: "Total Shed RPS",
          passed: hasRoutedTraffic && totalShed <= st.maxShedRps,
          actual: hasRoutedTraffic ? roundedShed : "no traffic",
          expected: `<= ${st.maxShedRps}`,
        });
      }

      if (st.mustSurviveChaosNodeIds && st.mustSurviveChaosNodeIds.length > 0) {
        const errLimit = st.maxErrorRatePercent ?? 5;
        for (const chaosNodeId of st.mustSurviveChaosNodeIds) {
          const existingKilled = effectiveScenario.chaos.killedNodeIds ?? [];
          const killedSet = new Set([...existingKilled, chaosNodeId]);
          const chaosReport = runStressTest(currentTopo, {
            ...effectiveScenario,
            chaos: {
              ...effectiveScenario.chaos,
              killedNodeIds: Array.from(killedSet),
            },
          });
          const targetExists = Boolean(chaosReport.nodeMetrics[chaosNodeId]);
          let survivorMaxErr = 0;
          let survivingRps = 0;
          for (const [nodeId, metrics] of Object.entries(chaosReport.nodeMetrics)) {
            if (killedSet.has(nodeId) || metrics.status === "killed") continue;
            if (metrics.errorRate > survivorMaxErr) survivorMaxErr = metrics.errorRate;
            survivingRps += metrics.incomingRps;
          }
          const actual = !targetExists
            ? "missing"
            : survivingRps <= 0 && effectiveScenario.targetRps > 0
              ? "no traffic"
              : Number(survivorMaxErr.toFixed(1));
          checks.push({
            id: `stressTestPass:chaos:${chaosNodeId}`,
            label: `Survive kill(${chaosNodeId}) err%`,
            passed:
              targetExists &&
              (effectiveScenario.targetRps <= 0 || survivingRps > 0) &&
              survivorMaxErr <= errLimit,
            actual,
            expected: `<= ${errLimit}`,
          });
        }
      }

      if (st.mustSurviveChaosZones && st.mustSurviveChaosZones.length > 0) {
        const errLimit = st.maxErrorRatePercent ?? 5;
        const boardMeta = extractBoardNodeMeta(board);
        const mergedMeta = effectiveScenario.nodeMetaOverrides ?? boardMeta;
        const containerByResourceId = new Map<string, string>();
        for (const cont of currentTopo.containers) {
          for (const res of cont.resources) {
            containerByResourceId.set(res.id, cont.id);
          }
        }
        const resolveNodeZone = (nodeId: string): string | undefined => {
          const explicit = mergedMeta[nodeId]?.zone?.trim() || boardMeta[nodeId]?.zone?.trim();
          if (explicit) return explicit.toUpperCase();
          const contId = containerByResourceId.get(nodeId);
          if (!contId) return undefined;
          const contZone = mergedMeta[contId]?.zone?.trim() || boardMeta[contId]?.zone?.trim();
          return contZone ? contZone.toUpperCase() : undefined;
        };
        const baselineKilledZones = effectiveScenario.chaos.killedZones ?? [];
        for (const zone of st.mustSurviveChaosZones) {
          const normalizedZone = zone.trim().toUpperCase();
          const matchingZones = new Set<string>([zone]);
          for (const meta of Object.values(mergedMeta)) {
            if (meta?.zone && meta.zone.trim().toUpperCase() === normalizedZone) {
              matchingZones.add(meta.zone.trim());
            }
          }
          const chaosReport = runStressTest(currentTopo, {
            ...effectiveScenario,
            chaos: {
              ...effectiveScenario.chaos,
              killedZones: Array.from(new Set([...baselineKilledZones, ...matchingZones])),
            },
          });
          let killedInZoneCount = 0;
          let survivorMaxErr = 0;
          let survivingRps = 0;
          for (const [nodeId, metrics] of Object.entries(chaosReport.nodeMetrics)) {
            const nodeZone = resolveNodeZone(nodeId);
            if (nodeZone === normalizedZone && metrics.status === "killed") {
              killedInZoneCount += 1;
            }
            if (metrics.status === "killed") continue;
            if (metrics.errorRate > survivorMaxErr) survivorMaxErr = metrics.errorRate;
            survivingRps += metrics.incomingRps;
          }
          const passed =
            killedInZoneCount > 0 &&
            (effectiveScenario.targetRps <= 0 || survivingRps > 0) &&
            survivorMaxErr <= errLimit;
          const actual =
            killedInZoneCount === 0
              ? "no zoned nodes"
              : survivingRps <= 0 && effectiveScenario.targetRps > 0
                ? "no traffic"
                : Number(survivorMaxErr.toFixed(1));
          checks.push({
            id: `stressTestPass:chaosZone:${zone}`,
            label: `Survive killZone(${zone}) err%`,
            passed,
            actual,
            expected: `<= ${errLimit}`,
          });
        }
      }
    }
  }

  if (
    criteria.maxCrossTeamSharedDb !== undefined ||
    criteria.maxCrossTeamCoupling !== undefined ||
    (board.teams && board.teams.length > 0) ||
    (challenge.initialBoard.teams && challenge.initialBoard.teams.length > 0)
  ) {
    const initialTT = analyzeTeamTopologies(
      initialTopo,
      challenge.initialBoard.teams ?? [],
      challenge.initialBoard.teamInteractions ?? [],
      challenge.initialBoard
    );
    const currentTT = analyzeTeamTopologies(
      currentTopo,
      board.teams ?? [],
      board.teamInteractions ?? [],
      board
    );

    findingsDelta.cross_team_shared_db = {
      before: initialTT.crossTeamSharedDbs.length,
      after: currentTT.crossTeamSharedDbs.length,
    };
    findingsDelta.high_cross_team_coupling = {
      before: initialTT.highCrossTeamCoupling.length,
      after: currentTT.highCrossTeamCoupling.length,
    };

    if (criteria.maxCrossTeamSharedDb !== undefined) {
      const actual = currentTT.crossTeamSharedDbs.length;
      checks.push({
        id: "maxCrossTeamSharedDb",
        label: "Cross-Team Shared DB",
        passed: actual <= criteria.maxCrossTeamSharedDb,
        actual,
        expected: `<= ${criteria.maxCrossTeamSharedDb}`,
      });
    }

    if (criteria.maxCrossTeamCoupling !== undefined) {
      const actual = currentTT.highCrossTeamCoupling.length;
      checks.push({
        id: "maxCrossTeamCoupling",
        label: "Cross-Team Coupling Issues",
        passed: actual <= criteria.maxCrossTeamCoupling,
        actual,
        expected: `<= ${criteria.maxCrossTeamCoupling}`,
      });
    }
  }

  return {
    passed: checks.length > 0 ? checks.every((c) => c.passed) : true,
    checks,
    findingsDelta,
    ...(breakingPointRps ? { breakingPointRps } : {}),
  };
}

/**
 * Compact (~120–180 token) deterministic diagnostic brief for AI/MCP tutors.
 */
export function formatChallengeResultForAI(
  result: ChallengeResult,
  challenge: ArchitectureChallenge
): string {
  const lines: string[] = [
    `# Challenge Check: ${challenge.title} (${challenge.mode})`,
    `Status: ${result.passed ? "PASSED" : "FAILED"}`,
  ];
  if (result.breakingPointRps) {
    lines.push(
      `Breaking Point RPS: ${result.breakingPointRps.before ?? "n/a"} -> ${result.breakingPointRps.after ?? "n/a"}`
    );
  }
  lines.push("Checks:");
  for (const c of result.checks) {
    lines.push(`- [${c.passed ? "PASS" : "FAIL"}] ${c.label}: actual=${c.actual}, expected=${c.expected}`);
  }
  const failing = result.checks.filter((c) => !c.passed);
  if (failing.length > 0 && challenge.hints.length > 0) {
    lines.push(`Next Hint: ${challenge.hints[0]}`);
  }
  return lines.join("\n");
}
