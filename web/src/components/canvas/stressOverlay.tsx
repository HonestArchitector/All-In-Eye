import React from "react";
import type { StressNodeMetrics } from "../../domain/types";

export function formatStressBadge(
  m: StressNodeMetrics,
  theme: "light" | "dark"
): { text: string; bg: string; fg: string; border: string } {
  const isDark = theme === "dark";
  const critBg = isDark ? "#3b1219" : "#fef2f2";
  const critFg = isDark ? "#fca5a5" : "#b91c1c";
  const warnBg = isDark ? "#36250b" : "#fffbeb";
  const warnFg = isDark ? "#fcd34d" : "#92400e";
  const okBg = isDark ? "#0c2b21" : "#ecfdf5";
  const okFg = isDark ? "#6ee7b7" : "#047857";
  if (m.status === "killed") {
    if (m.reasons.includes("az_outage")) {
      return {
        text: "AZ DOWN",
        bg: "#991b1b",
        fg: "#ffffff",
        border: isDark ? "#dc2626" : "#7f1d1d",
      };
    }
    return { text: "KILLED", bg: "#991b1b", fg: "#ffffff", border: "#7f1d1d" };
  }
  if (m.queueLagRps > 0) {
    return {
      text: `LAG +${Math.round(m.queueLagRps)}/s`,
      bg: m.status === "critical" ? critBg : warnBg,
      fg: m.status === "critical" ? critFg : warnFg,
      border: m.status === "critical" ? "#ef4444" : "#f59e0b",
    };
  }
  if (m.errorRate >= 0.5) {
    return {
      text: `ERR ${m.errorRate < 1 ? m.errorRate.toFixed(1) : Math.round(m.errorRate)}%`,
      bg: m.status === "critical" ? critBg : warnBg,
      fg: m.status === "critical" ? critFg : warnFg,
      border: m.status === "critical" ? "#ef4444" : "#f59e0b",
    };
  }
  const uPct = Math.round(m.utilization * 100);
  const p95 = Math.round(m.p95LatencyMs);
  if (m.status === "critical") {
    return { text: `${uPct}% · ${p95}ms`, bg: critBg, fg: critFg, border: "#ef4444" };
  }
  if (m.status === "degraded") {
    return { text: `${uPct}% · ${p95}ms`, bg: warnBg, fg: warnFg, border: "#f59e0b" };
  }
  return { text: `${uPct}% · ${p95}ms`, bg: okBg, fg: okFg, border: "#10b981" };
}

export function stressStrokeColor(
  status: StressNodeMetrics["status"] | undefined,
  theme?: "light" | "dark"
): string | null {
  if (!status || status === "healthy") return null;
  if (status === "killed") return theme === "dark" ? "#f87171" : "#dc2626";
  if (status === "critical") return "#ef4444";
  return "#f59e0b";
}

export function stressUtilColor(utilization: number, status?: StressNodeMetrics["status"]): string {
  if (status === "killed" || status === "critical" || utilization >= 0.95) return "#ef4444";
  if (status === "degraded" || utilization >= 0.7) return "#f59e0b";
  return "#10b981";
}

export function stressParticleCount(rps: number): number {
  if (rps >= 800) return 3;
  if (rps >= 150) return 2;
  return 1;
}

export function stressParticleDur(rps: number): number {
  return Math.max(0.65, Math.min(2.2, 2.2 - Math.log10(Math.max(10, rps)) * 0.48));
}

export function renderStressParticles(
  edgeKey: string,
  d: string,
  rps: number,
  color: string,
  enabled: boolean
): React.ReactNode {
  if (!enabled || rps <= 0 || !d) return null;
  const count = stressParticleCount(rps);
  const dur = stressParticleDur(rps);
  return (
    <g pointerEvents="none" className="stress-particles">
      {Array.from({ length: count }).map((_, idx) => {
        const begin = ((idx * dur) / count).toFixed(2);
        return (
          <g key={`${edgeKey}-p-${idx}`}>
            <circle r={5.4} fill={color} opacity={0.22}>
              <animateMotion dur={`${dur.toFixed(2)}s`} begin={`${begin}s`} repeatCount="indefinite" path={d} />
            </circle>
            <circle r={2.6} fill={color} stroke="#ffffff" strokeWidth={0.7}>
              <animateMotion dur={`${dur.toFixed(2)}s`} begin={`${begin}s`} repeatCount="indefinite" path={d} />
            </circle>
          </g>
        );
      })}
    </g>
  );
}

export function renderStressNodeDecorations(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  simNode: StressNodeMetrics,
  isFirstBottleneck: boolean,
  isSpikeActive: boolean,
  spikeMs: number,
  theme: "light" | "dark" = "light"
): React.ReactNode {
  const isDark = theme === "dark";
  const spikeFill = isDark ? "#36250b" : "#fffbeb";
  const spikeStroke = isDark ? "#d97706" : "#f59e0b";
  const spikeText = isDark ? "#fcd34d" : "#92400e";
  const isTallContainer = h > 70;
  const spikeX = isTallContainer ? x + 6 : x + w - 48;
  const spikeY = isTallContainer ? y - 9 : y - 10;
  const spikeW = 44;
  const spikeH = isTallContainer ? 15 : 14;
  const pulseClass =
    simNode.status === "critical" || isFirstBottleneck
      ? "stress-node-pulse-critical"
      : simNode.status === "degraded"
        ? "stress-node-pulse-degraded"
        : null;
  const pulseColor = simNode.status === "critical" || isFirstBottleneck ? "#ef4444" : "#f59e0b";
  const utilPct = Math.max(0, Math.min(1, simNode.status === "killed" ? 1 : simNode.utilization));
  const barX = x + 6;
  const barY = y + h - 6;
  const barW = Math.max(12, w - 12);
  const fillW = Math.max(0, Math.round(barW * utilPct));
  const barColor = stressUtilColor(simNode.utilization, simNode.status);

  return (
    <g pointerEvents="none">
      {pulseClass && (
        <rect
          x={x - 2.5}
          y={y - 2.5}
          width={w + 5}
          height={h + 5}
          rx={rx + 2}
          fill="none"
          stroke={pulseColor}
          className={pulseClass}
        />
      )}
      {simNode.status === "killed" && (
        <rect
          x={x + 1}
          y={y + 1}
          width={Math.max(0, w - 2)}
          height={Math.max(0, h - 2)}
          rx={Math.max(0, rx - 1)}
          fill="url(#stress-killed-hatch)"
        />
      )}
      <rect
        x={barX}
        y={barY}
        width={barW}
        height={3.5}
        rx={1.75}
        fill="rgba(148, 163, 184, 0.25)"
      />
      {fillW > 0 && (
        <rect
          className="stress-util-fill"
          x={barX}
          y={barY}
          width={fillW}
          height={3.5}
          rx={1.75}
          fill={barColor}
        />
      )}
      {isSpikeActive && spikeMs > 0 && (
        <g key={`spike-${id}`}>
          <rect
            x={spikeX}
            y={spikeY}
            width={spikeW}
            height={spikeH}
            rx={4}
            fill={spikeFill}
            stroke={spikeStroke}
            strokeWidth={0.9}
          />
          <text
            x={spikeX + spikeW / 2}
            y={spikeY + spikeH / 2}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill={spikeText}
          >
            {`+${spikeMs}ms`}
          </text>
        </g>
      )}
    </g>
  );
}

export function renderStressHoverActions(
  nodeId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  isKilled: boolean,
  hasSpike: boolean,
  theme: "light" | "dark",
  onToggleKillNode?: (id: string) => void,
  onToggleLatencySpike?: (id: string) => void,
  topOffset = 4
): React.ReactNode {
  if (!onToggleKillNode && !onToggleLatencySpike) return null;
  const isDark = theme === "dark";
  const warnBg = isDark ? "#2b1d0a" : "#fffbeb";
  const warnStroke = isDark ? "#f59e0b" : "#d97706";
  const warnFg = isDark ? "#fcd34d" : "#b45309";
  const pillY = y + h + topOffset;
  const killW = isKilled ? 32 : 34;
  const spikeW = hasSpike ? 36 : 44;
  const totalW =
    (onToggleKillNode ? killW : 0) +
    (onToggleLatencySpike ? spikeW : 0) +
    (onToggleKillNode && onToggleLatencySpike ? 4 : 0);
  const killX = x + w - totalW;
  const spikeX = killX + (onToggleKillNode ? killW + 4 : 0);
  const handlePillKeyDown = (
    e: React.KeyboardEvent,
    action: (id: string) => void
  ) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      action(nodeId);
    }
  };
  return (
    <g
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {onToggleKillNode && (
        <g
          role="button"
          tabIndex={0}
          aria-label={isKilled ? "Restore simulated node" : "Simulate node outage"}
          style={{ cursor: "pointer" }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleKillNode(nodeId);
          }}
          onKeyDown={(e) => handlePillKeyDown(e, onToggleKillNode)}
        >
          <title>{isKilled ? "Click to restore simulated node" : "Click to simulate node outage"}</title>
          <rect
            x={killX}
            y={pillY}
            width={killW}
            height={17}
            rx={4}
            fill={isKilled ? "#047857" : warnBg}
            stroke={isKilled ? "#065f46" : warnStroke}
            strokeWidth={1.1}
          />
          <text
            x={killX + killW / 2}
            y={pillY + 8.5}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8.5"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill={isKilled ? "#ffffff" : warnFg}
          >
            {isKilled ? "UP" : "KILL"}
          </text>
        </g>
      )}
      {onToggleLatencySpike && (
        <g
          role="button"
          tabIndex={0}
          aria-label={hasSpike ? "Clear latency spike" : "Inject +500ms latency spike"}
          style={{ cursor: "pointer" }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLatencySpike(nodeId);
          }}
          onKeyDown={(e) => handlePillKeyDown(e, onToggleLatencySpike)}
        >
          <title>{hasSpike ? "Click to clear latency spike" : "Click to inject +500ms latency spike"}</title>
          <rect
            x={spikeX}
            y={pillY}
            width={spikeW}
            height={17}
            rx={4}
            fill={hasSpike ? "#b45309" : warnBg}
            stroke={hasSpike ? "#92400e" : warnStroke}
            strokeWidth={1.1}
          />
          <text
            x={spikeX + spikeW / 2}
            y={pillY + 8.5}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8.5"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill={hasSpike ? "#ffffff" : warnFg}
          >
            {hasSpike ? "0ms" : "+500ms"}
          </text>
        </g>
      )}
    </g>
  );
}
