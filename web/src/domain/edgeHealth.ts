import type { Edge } from "./types.ts";

export type EdgeHealthStatus = "healthy" | "degraded" | "critical" | "static";

export interface EdgeHealthInfo {
  status: EdgeHealthStatus;
  /** True when the edge carries observed runtime traffic/telemetry rather than static YAML config. */
  isLive: boolean;
  /** Human-readable objective reason derived strictly from RED metrics (no subjective verdicts). */
  reason: string;
}

export interface EdgeHealthThresholds {
  degradedErrorRatePct: number;
  criticalErrorRatePct: number;
  degradedLatencyMs: number;
  criticalLatencyMs: number;
}

export const DEFAULT_EDGE_HEALTH_THRESHOLDS: EdgeHealthThresholds = {
  degradedErrorRatePct: 0.5,
  criticalErrorRatePct: 5,
  degradedLatencyMs: 250,
  criticalLatencyMs: 1000,
};

function formatMs(ms: number): string {
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

function formatErrorRate(rate: number): string {
  return rate < 1 ? `${rate.toFixed(2)}%` : `${rate.toFixed(1)}%`;
}

/**
 * Determines objective live network health status for an edge based on its RED metrics.
 * Declarative edges (docker-compose / K8s depends_on without runtime traffic) return "static".
 */
export function getEdgeHealthStatus(
  edge: Pick<
    Edge,
    "kind" | "source" | "count" | "errorRate" | "errorCount" | "p95LatencyMs" | "avgLatencyMs" | "rps" | "throughput"
  >,
  thresholds: EdgeHealthThresholds = DEFAULT_EDGE_HEALTH_THRESHOLDS
): EdgeHealthInfo {
  const errorRate = edge.errorRate ?? 0;
  const errorCount = edge.errorCount ?? 0;
  const latencyMs =
    edge.p95LatencyMs !== undefined && edge.p95LatencyMs > 0
      ? edge.p95LatencyMs
      : edge.avgLatencyMs !== undefined && edge.avgLatencyMs > 0
        ? edge.avgLatencyMs
        : 0;
  const latencyLabel =
    edge.p95LatencyMs !== undefined && edge.p95LatencyMs > 0 ? "p95" : "avg";
  const rps = edge.rps ?? 0;

  const hasTelemetryMetrics =
    errorRate > 0 || errorCount > 0 || latencyMs > 0 || rps > 0 || Boolean(edge.throughput);
  const isRuntimeSource = edge.source === "otlp" || edge.source === "beyla" || edge.source === "scrape";
  const isLive = edge.kind !== "depends_on" && (hasTelemetryMetrics || (isRuntimeSource && edge.count > 0));

  if (!isLive) {
    return {
      status: "static",
      isLive: false,
      reason: `Declarative link (${edge.source}) · no live traffic telemetry`,
    };
  }

  const criticalReasons: string[] = [];
  if (errorRate >= thresholds.criticalErrorRatePct) {
    criticalReasons.push(`${formatErrorRate(errorRate)} errors`);
  }
  if (latencyMs >= thresholds.criticalLatencyMs) {
    criticalReasons.push(`${latencyLabel} ${formatMs(latencyMs)}`);
  }
  if (criticalReasons.length > 0) {
    return {
      status: "critical",
      isLive: true,
      reason: `Critical · ${criticalReasons.join(" · ")}`,
    };
  }

  const degradedReasons: string[] = [];
  if (errorRate >= thresholds.degradedErrorRatePct) {
    degradedReasons.push(
      errorCount > 0
        ? `${formatErrorRate(errorRate)} errors (${errorCount})`
        : `${formatErrorRate(errorRate)} errors`
    );
  } else if (errorCount > 0) {
    degradedReasons.push(`${errorCount} ${errorCount === 1 ? "error" : "errors"}`);
  }
  if (latencyMs >= thresholds.degradedLatencyMs) {
    degradedReasons.push(`${latencyLabel} ${formatMs(latencyMs)}`);
  }
  if (degradedReasons.length > 0) {
    return {
      status: "degraded",
      isLive: true,
      reason: `Degraded · ${degradedReasons.join(" · ")}`,
    };
  }

  const healthyParts: string[] = [];
  if (latencyMs > 0) {
    healthyParts.push(`${latencyLabel} ${formatMs(latencyMs)}`);
  }
  if (edge.throughput) {
    healthyParts.push(edge.throughput);
  } else if (rps > 0) {
    healthyParts.push(`${rps < 10 ? rps.toFixed(1) : Math.round(rps)} rps`);
  }

  return {
    status: "healthy",
    isLive: true,
    reason: healthyParts.length > 0 ? `Healthy · ${healthyParts.join(" · ")}` : "Healthy · active traffic",
  };
}
