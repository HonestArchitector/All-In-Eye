import type { StressRampUpResult, StressReport, StressScenario } from "./types.ts";

/**
 * Formats a compact, token-efficient diagnostic brief (~150-250 tokens)
 * suitable for copying into an AI chat or MCP context without wasting tokens.
 */
export function formatStressBriefForAI(
  report: StressReport,
  scenario: StressScenario,
  rampUp?: StressRampUpResult | null
): string {
  const mods: string[] = [
    `R/W ${Math.round(scenario.readWriteRatio * 100)}/${Math.round((1 - scenario.readWriteRatio) * 100)}%`,
  ];
  if (scenario.coldStart) mods.push("coldStart=ON");
  if (scenario.retryStormEnabled) mods.push("retryStorm=ON");
  if (scenario.chaos.killedNodeIds.length > 0) {
    const names = scenario.chaos.killedNodeIds.map((id) => report.nodeMetrics[id]?.name ?? id);
    mods.push(`killed=[${names.join(",")}]`);
  }
  const spikes = Object.entries(scenario.chaos.latencySpikeNodeIds).filter(
    ([, ms]) => Number.isFinite(ms) && ms > 0
  );
  if (spikes.length > 0) {
    mods.push(
      `spikes=[${spikes.map(([id, ms]) => `${report.nodeMetrics[id]?.name ?? id}+${ms}ms`).join(",")}]`
    );
  }
  const edgeSpikes = Object.entries(scenario.chaos.latencySpikeEdgeIds ?? {}).filter(
    ([, ms]) => Number.isFinite(ms) && ms > 0
  );
  if (edgeSpikes.length > 0) {
    mods.push(
      `edgeSpikes=[${edgeSpikes
        .map(([id, ms]) => {
          const em = report.edgeMetrics[id];
          const label = em
            ? `${report.nodeMetrics[em.from]?.name ?? em.from}->${report.nodeMetrics[em.to]?.name ?? em.to}`
            : id;
          return `${label}+${ms}ms`;
        })
        .join(",")}]`
    );
  }

  const lines: string[] = [
    `### AINE Stress Brief: ${scenario.name}`,
    `- Status: **${report.overallStatus.toUpperCase()}** | Target: ${report.targetRps} RPS | Max P95: ${report.maxP95LatencyMs}ms | Max Err: ${report.maxErrorRate}%`,
  ];
  if (rampUp) {
    lines.push(
      `- Breaking Point RPS (est.): ${rampUp.breakingPointRps !== null ? `${rampUp.breakingPointRps} RPS` : "not reached"}`
    );
  }
  lines.push(`- Modifiers: ${mods.join(", ")}`);

  if (report.firstBottleneck) {
    const fb = report.firstBottleneck;
    lines.push(
      `- First Bottleneck: **${fb.nodeName}** (${fb.kind}) — ${fb.primaryCause} [util ${Math.round(fb.utilization * 100)}%, p95 ${fb.p95LatencyMs}ms, err ${fb.errorRate}%${fb.queueLagRps > 0 ? `, lag ${fb.queueLagRps}/s` : ""}]`
    );
  }

  const topNodes = Object.values(report.nodeMetrics)
    .filter((n) => n.status !== "healthy")
    .sort((a, b) => b.errorRate - a.errorRate || b.utilization - a.utilization)
    .slice(0, 5);

  if (topNodes.length > 0) {
    lines.push("- Impacted Nodes:");
    for (const n of topNodes) {
      const reasonTag = n.reasons.length > 0 ? ` (${n.reasons.join(",")})` : "";
      lines.push(
        `  - ${n.name} | ${Math.round(n.utilization * 100)}% | ${n.p95LatencyMs}ms | ${n.errorRate}%${n.queueLagRps > 0 ? ` | lag:${n.queueLagRps}/s` : ""}${reasonTag}`
      );
    }
  }

  const breachedEdges = Object.values(report.edgeMetrics).filter((e) => e.timeoutBreached);
  if (breachedEdges.length > 0) {
    lines.push(
      `- Timeout Breaches: ${breachedEdges
        .map((e) => {
          const fromName = report.nodeMetrics[e.from]?.name ?? e.from;
          const toName = report.nodeMetrics[e.to]?.name ?? e.to;
          return `${fromName}->${toName} (${e.p95LatencyMs}ms > ${e.timeoutMs}ms)`;
        })
        .join("; ")}`
    );
  }

  lines.push(
    "Objective simulation facts from All In Eye Educational Load Model. Suggest concrete architectural changes to raise Breaking Point RPS."
  );
  return lines.join("\n");
}

export interface PinnedStressBaseline {
  id: string;
  label: string;
  pinnedAt: string;
  targetRps: number;
  overallStatus: "healthy" | "degraded" | "critical";
  breakingPointRps: number | null;
  maxP95LatencyMs: number;
  maxErrorRate: number;
  firstBottleneckName: string | null;
}

export interface StressBaselineDelta {
  breakingPointBefore: number | null;
  breakingPointAfter: number | null;
  breakingPointDelta: number | null;
  p95BeforeMs: number;
  p95AfterMs: number;
  p95DeltaMs: number;
  errorRateBefore: number;
  errorRateAfter: number;
  errorRateDelta: number;
  statusBefore: "healthy" | "degraded" | "critical";
  statusAfter: "healthy" | "degraded" | "critical";
  verdict: "improved" | "regressed" | "unchanged";
}

export function createPinnedBaseline(
  label: string,
  report: StressReport,
  breakingPointRps: number | null
): PinnedStressBaseline {
  return {
    id: `baseline-${Date.now().toString(36)}`,
    label: label.trim() || `Baseline @ ${report.targetRps} RPS`,
    pinnedAt: new Date().toISOString(),
    targetRps: report.targetRps,
    overallStatus: report.overallStatus,
    breakingPointRps,
    maxP95LatencyMs: Math.round(report.maxP95LatencyMs),
    maxErrorRate: Math.round(report.maxErrorRate * 10) / 10,
    firstBottleneckName: report.firstBottleneck?.nodeName ?? null,
  };
}

export function computeStressBaselineDelta(
  baseline: PinnedStressBaseline,
  currentReport: StressReport,
  currentBreakingPointRps: number | null
): StressBaselineDelta {
  const statusRank: Record<"healthy" | "degraded" | "critical", number> = {
    healthy: 0,
    degraded: 1,
    critical: 2,
  };

  const p95AfterMs = Math.round(currentReport.maxP95LatencyMs);
  const p95DeltaMs = p95AfterMs - baseline.maxP95LatencyMs;
  const errorRateAfter = Math.round(currentReport.maxErrorRate * 10) / 10;
  const errorRateDelta = Math.round((errorRateAfter - baseline.maxErrorRate) * 10) / 10;
  const breakingPointDelta =
    baseline.breakingPointRps !== null && currentBreakingPointRps !== null
      ? currentBreakingPointRps - baseline.breakingPointRps
      : null;

  const statusDiff =
    statusRank[currentReport.overallStatus] - statusRank[baseline.overallStatus];

  const significantBpDrop =
    breakingPointDelta !== null &&
    baseline.breakingPointRps !== null &&
    breakingPointDelta <= -Math.max(50, baseline.breakingPointRps * 0.05);

  const hasRegression =
    statusDiff > 0 ||
    errorRateDelta >= 1 ||
    p95DeltaMs >= 5 ||
    (breakingPointDelta !== null && breakingPointDelta < 0);
  const hasImprovement =
    statusDiff < 0 ||
    errorRateDelta <= -1 ||
    p95DeltaMs <= -5 ||
    (breakingPointDelta !== null && breakingPointDelta > 0);

  let verdict: "improved" | "regressed" | "unchanged" = "unchanged";
  if (hasRegression && !hasImprovement) {
    verdict = "regressed";
  } else if (hasImprovement && !hasRegression) {
    verdict = "improved";
  } else if (hasRegression && hasImprovement) {
    // Mixed deltas: degraded/critical status, error/latency spikes, or large BP drops outweigh minor improvements.
    if (statusDiff > 0 || errorRateDelta >= 1 || p95DeltaMs >= 5 || significantBpDrop) {
      verdict = "regressed";
    } else if (statusDiff < 0 || errorRateDelta <= -1 || p95DeltaMs <= -5) {
      verdict = "improved";
    } else {
      verdict = "unchanged";
    }
  }

  return {
    breakingPointBefore: baseline.breakingPointRps,
    breakingPointAfter: currentBreakingPointRps,
    breakingPointDelta,
    p95BeforeMs: baseline.maxP95LatencyMs,
    p95AfterMs,
    p95DeltaMs,
    errorRateBefore: baseline.maxErrorRate,
    errorRateAfter,
    errorRateDelta,
    statusBefore: baseline.overallStatus,
    statusAfter: currentReport.overallStatus,
    verdict,
  };
}
