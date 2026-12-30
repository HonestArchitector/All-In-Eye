import {
  describeEdgeResiliencePolicy,
  formatEdgeResiliencePill,
  hasActiveResiliencePolicy,
} from "../../domain/edgeResilience.ts";
import type { DraftEdge, StressEdgeMetrics } from "../../domain/types.ts";

export type DraftEdgePillTone =
  | "neutral"
  | "policy"
  | "healthy"
  | "shed"
  | "bulkhead"
  | "timeout"
  | "cb_open";

export interface DraftEdgePillInfo {
  pillLabel: string;
  suffix: string | null;
  tone: DraftEdgePillTone;
  showPill: boolean;
  pillW: number;
  priority: number;
  tooltip: string;
  isBoldAlert: boolean;
}

export interface DraftEdgePillColors {
  fill: string;
  stroke: string;
  text: string;
}

export const TRIPPED_BREAKER_DASH = "8 6";

const MAX_PILL_CHARS = 28;
const MIN_BASE_CHARS = 6;

const PILL_PALETTES: Record<
  DraftEdgePillTone,
  Record<"light" | "dark", DraftEdgePillColors>
> = {
  policy: {
    light: { fill: "#f0fdfa", stroke: "#0d9488", text: "#0f766e" },
    dark: { fill: "#0c2424", stroke: "#2dd4bf", text: "#5eead4" },
  },
  cb_open: {
    light: { fill: "#991b1b", stroke: "#7f1d1d", text: "#ffffff" },
    dark: { fill: "#991b1b", stroke: "#f87171", text: "#ffffff" },
  },
  timeout: {
    light: { fill: "#fef2f2", stroke: "#dc2626", text: "#b91c1c" },
    dark: { fill: "#3b1219", stroke: "#f87171", text: "#fca5a5" },
  },
  shed: {
    light: { fill: "#fffbeb", stroke: "#b45309", text: "#92400e" },
    dark: { fill: "#36250b", stroke: "#f59e0b", text: "#fcd34d" },
  },
  bulkhead: {
    light: { fill: "#fff7ed", stroke: "#c2410c", text: "#9a3412" },
    dark: { fill: "#31170a", stroke: "#fb923c", text: "#fdba74" },
  },
  healthy: {
    light: { fill: "#ecfdf5", stroke: "#059669", text: "#047857" },
    dark: { fill: "#0c2b21", stroke: "#34d399", text: "#6ee7b7" },
  },
  neutral: {
    light: { fill: "#ffffff", stroke: "#d2dbe7", text: "#52627a" },
    dark: { fill: "#0f1624", stroke: "#253654", text: "#94a3b8" },
  },
};

export function isCircuitBreakerOpen(
  simEdge?: Pick<StressEdgeMetrics, "circuitBreakerOpen">
): boolean {
  return simEdge?.circuitBreakerOpen === true;
}

export function shouldShowStressParticles(
  simEdge?: Pick<StressEdgeMetrics, "circuitBreakerOpen" | "rps">
): boolean {
  return Boolean(simEdge && simEdge.rps > 0 && !simEdge.circuitBreakerOpen);
}

export function formatStressEdgeFlags(simEdge?: StressEdgeMetrics): string[] {
  if (!simEdge) return [];
  const flags: string[] = [];
  if (simEdge.circuitBreakerOpen) {
    flags.push("Circuit breaker open");
  }
  if (simEdge.timeoutBreached) {
    flags.push("Timeout breached");
  }
  if ((simEdge.shedRps ?? 0) >= 1) {
    flags.push(`Shedding ${Math.round(simEdge.shedRps!)}/s`);
  }
  if ((simEdge.retryExtraRps ?? 0) >= 1) {
    flags.push(`Retry +${Math.round(simEdge.retryExtraRps!)}/s`);
  }
  if (simEdge.bulkheadSaturated) {
    flags.push("Bulkhead saturated");
  }
  return flags;
}

export function getDraftEdgePillColors(
  tone: DraftEdgePillTone,
  theme: "light" | "dark",
  isSelected: boolean
): DraftEdgePillColors {
  const base = PILL_PALETTES[tone][theme];
  if (!isSelected) return { ...base };
  return {
    fill: base.fill,
    stroke: theme === "dark" ? "#3b82f6" : "#2563eb",
    text:
      tone === "cb_open"
        ? base.text
        : theme === "dark"
          ? "#60a5fa"
          : "#1d4ed8",
  };
}

export function formatDraftEdgePill(
  edge: Pick<DraftEdge, "label" | "protocol" | "kind" | "sync" | "timeoutMs" | "resilience">,
  simEdge?: StressEdgeMetrics
): DraftEdgePillInfo {
  const rawBase =
    edge.label?.trim() || edge.protocol?.trim() || edge.kind || "";
  const staticPill = formatEdgeResiliencePill(edge.resilience);

  let suffix: string | null = null;
  let tone: DraftEdgePillTone = "neutral";
  let priority = 0;
  let isBoldAlert = false;

  if (simEdge) {
    if (simEdge.circuitBreakerOpen) {
      suffix = "CB OPEN";
      tone = "cb_open";
      priority = 20;
      isBoldAlert = true;
    } else if (simEdge.timeoutBreached) {
      suffix = "TIMEOUT";
      tone = "timeout";
      priority = 12;
    } else if ((simEdge.shedRps ?? 0) >= 1) {
      suffix = `SHED -${Math.round(simEdge.shedRps!)}/s`;
      tone = "shed";
      priority = 8;
    } else if (simEdge.bulkheadSaturated) {
      suffix = "BH FULL";
      tone = "bulkhead";
      priority = 12;
    } else if (simEdge.rps > 0) {
      suffix = `${Math.round(simEdge.rps)}/s ${Math.round(simEdge.p95LatencyMs)}ms`;
      tone =
        simEdge.status === "critical"
          ? "timeout"
          : simEdge.status === "degraded"
            ? "shed"
            : "healthy";
      priority = simEdge.status === "critical" ? 12 : 0;
    } else if (staticPill) {
      suffix = staticPill;
      tone = "policy";
      priority = 0;
    }
  } else if (staticPill) {
    suffix = staticPill;
    tone = "policy";
    priority = 0;
  }

  let pillLabel: string;
  if (rawBase && suffix) {
    const maxBaseLen = Math.max(MIN_BASE_CHARS, MAX_PILL_CHARS - suffix.length - 3);
    const trimmedBase =
      rawBase.length > maxBaseLen
        ? `${rawBase.slice(0, maxBaseLen - 1)}…`
        : rawBase;
    pillLabel = `${trimmedBase} · ${suffix}`;
  } else if (suffix) {
    pillLabel = suffix;
  } else if (rawBase) {
    pillLabel =
      rawBase.length > MAX_PILL_CHARS
        ? `${rawBase.slice(0, MAX_PILL_CHARS - 1)}…`
        : rawBase;
  } else {
    pillLabel = "double-click";
  }

  const charW = isBoldAlert ? 6.7 : 6.4;
  const minW = suffix ? 56 : 44;
  const maxW = 204;
  const pillW = Math.min(maxW, Math.max(minW, Math.ceil(pillLabel.length * charW + 20)));

  const hasPolicy = hasActiveResiliencePolicy(edge.resilience);
  const showPill = Boolean(
    edge.label?.trim() ||
      edge.protocol?.trim() ||
      edge.kind ||
      hasPolicy ||
      suffix
  );

  const identity = `${edge.label?.trim() || edge.protocol?.trim() || edge.kind || "Edge"} (${
    edge.sync === false ? "async" : "sync"
  }${edge.timeoutMs ? `, timeout ${edge.timeoutMs}ms` : ""})`;

  const tooltipLines: string[] = [identity];
  tooltipLines.push(...describeEdgeResiliencePolicy(edge.resilience));

  if (simEdge) {
    tooltipLines.push(
      `Stress: ${Math.round(simEdge.rps)} RPS · p95 ${Math.round(simEdge.p95LatencyMs)}ms · err ${Math.round(simEdge.errorRate)}%`
    );
    const flags = formatStressEdgeFlags(simEdge);
    if (flags.length > 0) {
      tooltipLines.push(flags.join(" · "));
    }
  } else if (!hasPolicy) {
    tooltipLines.push("Double-click to label");
  }

  return {
    pillLabel,
    suffix,
    tone,
    showPill,
    pillW,
    priority,
    tooltip: tooltipLines.join("\n"),
    isBoldAlert,
  };
}
