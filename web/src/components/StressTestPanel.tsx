import React, { useState } from "react";
import {
  EDUCATIONAL_LOAD_MODEL_DISCLAIMER,
  type StressBreakingPointInfo,
} from "../domain/stressSimulator";
import type { StressRampUpResult, StressReport, StressScenario } from "../domain/types";
import { CloseIcon, CopyIcon } from "./Icons";

export type StressRunMode = "instant" | "rampup";

export interface StressNodeOption {
  id: string;
  label: string;
  kind: string;
}

interface StressTestPanelProps {
  mode: StressRunMode;
  onModeChange: (mode: StressRunMode) => void;
  scenarios: StressScenario[];
  selectedScenarioId: string;
  onSelectScenario: (id: string) => void;
  targetRps: number;
  onTargetRpsChange: (rps: number) => void;
  readWriteRatio: number;
  onReadWriteRatioChange: (ratio: number) => void;
  coldStart: boolean;
  onColdStartChange: (enabled: boolean) => void;
  retryStormEnabled: boolean;
  onRetryStormChange: (enabled: boolean) => void;
  killedNodeId: string;
  onKilledNodeChange: (nodeId: string) => void;
  latencySpikeNodeId: string;
  onLatencySpikeNodeChange: (nodeId: string) => void;
  latencySpikeMs: number;
  onLatencySpikeMsChange: (ms: number) => void;
  nodeOptions: StressNodeOption[];
  report: StressReport;
  rampUpResult: StressRampUpResult | null;
  rampUpPlaying: boolean;
  onToggleRampUpPlay: () => void;
  rampUpFrameIndex: number;
  onRampUpFrameChange: (index: number) => void;
  onFocusNode: (nodeId: string) => void;
  onCopyAiBrief: () => void;
  onClose: () => void;
  breakingPoint?: StressBreakingPointInfo | null;
}

export const StressTestPanel: React.FC<StressTestPanelProps> = ({
  mode,
  onModeChange,
  scenarios,
  selectedScenarioId,
  onSelectScenario,
  targetRps,
  onTargetRpsChange,
  readWriteRatio,
  onReadWriteRatioChange,
  coldStart,
  onColdStartChange,
  retryStormEnabled,
  onRetryStormChange,
  killedNodeId,
  onKilledNodeChange,
  latencySpikeNodeId,
  onLatencySpikeNodeChange,
  latencySpikeMs,
  onLatencySpikeMsChange,
  nodeOptions,
  report,
  rampUpResult,
  rampUpPlaying,
  onToggleRampUpPlay,
  rampUpFrameIndex,
  onRampUpFrameChange,
  onFocusNode,
  onCopyAiBrief,
  onClose,
  breakingPoint = null,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const statusColor =
    report.overallStatus === "critical"
      ? "var(--aine-danger, #ef4444)"
      : report.overallStatus === "degraded"
        ? "var(--aine-warn, #f59e0b)"
        : "var(--aine-ok, #10b981)";
  const readPct = Math.round(readWriteRatio * 100);
  const writePct = 100 - readPct;
  const frames = rampUpResult?.frames ?? [];
  const activeFrame = frames[Math.min(rampUpFrameIndex, Math.max(0, frames.length - 1))];

  return (
    <div className={`stress-panel ${collapsed ? "stress-panel-collapsed" : ""}`} role="region" aria-label="Stress-Test & Chaos Simulator">
      <div className="stress-panel-header">
        <div className="stress-panel-title-group">
          <span className="status-chip">
            <span className="status-chip-dot" style={{ background: statusColor }} />
            Stress-Test
          </span>
          <span
            className="stress-edu-badge"
            title={`${EDUCATIONAL_LOAD_MODEL_DISCLAIMER} — helps identify architectural bottlenecks, cache, retry, and queue trade-offs.`}
          >
            Estimated / educational load model
          </span>
          {breakingPoint && breakingPoint.maxTestedRps > 0 && (
            breakingPoint.breakingRps !== null ? (
              <span
                className="stress-edu-badge"
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                title={
                  breakingPoint.bottleneckName
                    ? `First critical bottleneck: ${breakingPoint.bottleneckName}`
                    : "Estimated RPS where status becomes critical"
                }
              >
                <span>Breaks @ ~{breakingPoint.breakingRps} RPS</span>
                <button
                  type="button"
                  className="btn-link"
                  style={{ fontSize: 10.5, fontWeight: 700, padding: 0 }}
                  onClick={() => {
                    onModeChange("instant");
                    onTargetRpsChange(breakingPoint.breakingRps!);
                    if (breakingPoint.bottleneckId) {
                      onFocusNode(breakingPoint.bottleneckId);
                    }
                  }}
                >
                  Jump
                </button>
              </span>
            ) : (
              <span className="stress-edu-badge">
                Healthy &gt; {breakingPoint.maxTestedRps} RPS
              </span>
            )
          )}
        </div>

        <div className="stress-panel-actions">
          <div className="stress-mode-toggle" role="group" aria-label="Simulation mode">
            <button
              type="button"
              className={`stress-mode-btn ${mode === "instant" ? "active" : ""}`}
              aria-pressed={mode === "instant"}
              onClick={() => onModeChange("instant")}
            >
              Instant
            </button>
            <button
              type="button"
              className={`stress-mode-btn ${mode === "rampup" ? "active" : ""}`}
              aria-pressed={mode === "rampup"}
              onClick={() => onModeChange("rampup")}
            >
              Ramp-Up
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onCopyAiBrief}
            title="Copy compact AI/MCP brief (~200 tokens) with objective bottleneck facts"
          >
            <CopyIcon size={12} />
            AI Brief
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? "Expand panel" : "Collapse panel"}
          >
            {collapsed ? "Expand" : "Compact"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close Stress-Test"
            title="Close Stress-Test (Esc)"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="stress-controls-row">
            <label className="stress-field">
              <span className="muted">Scenario</span>
              <select
                className="stress-input"
                value={selectedScenarioId}
                onChange={(e) => onSelectScenario(e.target.value)}
              >
                {scenarios.map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    {sc.name}
                  </option>
                ))}
                <option value="custom">Custom</option>
              </select>
            </label>

            <label className="stress-field stress-field-sm">
              <span className="muted">Target RPS</span>
              <input
                type="number"
                min={10}
                max={100000}
                step={50}
                className="stress-input mono"
                value={targetRps}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    onTargetRpsChange(Math.max(0, Math.min(100_000, val)));
                  }
                }}
                disabled={mode === "rampup"}
                title={mode === "rampup" ? "Driven automatically by Ramp-Up sweep" : "Target ingress requests per second"}
              />
            </label>

            <label className="stress-field stress-field-range">
              <span className="muted">
                R/W <strong className="mono">{readPct}/{writePct}%</strong>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={readPct}
                onChange={(e) => onReadWriteRatioChange(Number(e.target.value) / 100)}
              />
            </label>

            <div className="stress-toggles">
              <button
                type="button"
                className={`stress-pill-toggle ${coldStart ? "active-warn" : ""}`}
                aria-pressed={coldStart}
                onClick={() => onColdStartChange(!coldStart)}
                title="Cold Start / Thundering Herd: cache misses hit the DB directly"
              >
                Cold Start
              </button>
              <button
                type="button"
                className={`stress-pill-toggle ${retryStormEnabled ? "active-danger" : ""}`}
                aria-pressed={retryStormEnabled}
                onClick={() => onRetryStormChange(!retryStormEnabled)}
                title="Retry Storm: errors on sync downstream edges amplify RPS via retries"
              >
                Retry Storm
              </button>
            </div>
          </div>

          <div className="stress-chaos-row">
            <label className="stress-field">
              <span className="muted">Chaos: Kill Node</span>
              <select
                className="stress-input"
                value={killedNodeId}
                onChange={(e) => onKilledNodeChange(e.target.value)}
              >
                <option value="">None</option>
                {nodeOptions.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label} ({n.kind})
                  </option>
                ))}
              </select>
            </label>

            <label className="stress-field">
              <span className="muted">Latency Spike</span>
              <select
                className="stress-input"
                value={latencySpikeNodeId}
                onChange={(e) => onLatencySpikeNodeChange(e.target.value)}
              >
                <option value="">None</option>
                {nodeOptions.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label} ({n.kind})
                  </option>
                ))}
              </select>
            </label>

            <label className="stress-field stress-field-sm">
              <span className="muted">Spike (ms)</span>
              <select
                className="stress-input mono"
                value={latencySpikeMs}
                onChange={(e) => onLatencySpikeMsChange(Number(e.target.value))}
                disabled={!latencySpikeNodeId}
              >
                <option value={0}>+0 ms</option>
                <option value={200}>+200 ms</option>
                <option value={500}>+500 ms</option>
                <option value={1000}>+1000 ms</option>
              </select>
            </label>
          </div>
        </>
      )}

      {mode === "rampup" && frames.length > 0 && (
        <div className="stress-rampup-bar">
          <button type="button" className="btn btn-sm btn-accent" onClick={onToggleRampUpPlay}>
            {rampUpPlaying ? "Pause" : "Play"}
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0, frames.length - 1)}
            value={Math.min(rampUpFrameIndex, Math.max(0, frames.length - 1))}
            onChange={(e) => onRampUpFrameChange(Number(e.target.value))}
            style={{ flex: 1 }}
            aria-label="Ramp-Up frame scrub"
          />
          <span className="mono stress-frame-label">
            Frame {Math.min(rampUpFrameIndex + 1, frames.length)}/{frames.length} ·{" "}
            {activeFrame?.targetRps ?? report.targetRps} RPS
          </span>
          <span
            className={`stress-bp-badge ${rampUpResult?.breakingPointRps !== null ? "is-broken" : "is-ok"}`}
          >
            {rampUpResult?.breakingPointRps !== null
              ? `Breaking Point: ~${rampUpResult?.breakingPointRps} RPS`
              : "Breaking Point: Not reached"}
          </span>
        </div>
      )}

      <div className={`stress-summary-strip status-${report.overallStatus}`}>
        {report.firstBottleneck ? (
          <>
            <button
              type="button"
              className="stress-bottleneck-link"
              onClick={() => onFocusNode(report.firstBottleneck!.nodeId)}
              title="Focus node on canvas"
            >
              {report.firstBottleneck.nodeName}
            </button>
            <span className="stress-summary-text">{report.firstBottleneck.primaryCause}</span>
            <span className="mono stress-summary-metrics">
              {Math.round(report.firstBottleneck.utilization * 100)}% · P95{" "}
              {Math.round(report.firstBottleneck.p95LatencyMs)}ms · Err{" "}
              {report.firstBottleneck.errorRate}%
              {report.firstBottleneck.queueLagRps > 0
                ? ` · Lag +${Math.round(report.firstBottleneck.queueLagRps)}/s`
                : ""}
              {report.firstBottleneck.cascadeNodeIds.length > 0
                ? ` · Cascade ${report.firstBottleneck.cascadeNodeIds.length}`
                : ""}
            </span>
          </>
        ) : (
          <>
            <span className="stress-summary-text">{report.summary}</span>
            <span className="mono stress-summary-metrics">
              Max P95 {Math.round(report.maxP95LatencyMs)}ms · Err {report.maxErrorRate}%
            </span>
          </>
        )}
      </div>
    </div>
  );
};
