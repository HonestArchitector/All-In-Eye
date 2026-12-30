import React, { useEffect, useRef, useState } from "react";
import {
  computeStressBaselineDelta,
  EDUCATIONAL_LOAD_MODEL_DISCLAIMER,
  type PinnedStressBaseline,
  type StressBreakingPointInfo,
} from "../domain/stressSimulator";
import type { StressRampUpResult, StressReport, StressScenario } from "../domain/types";
import { CloseIcon } from "./Icons";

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
  availableZones?: string[];
  killedZone?: string;
  onKilledZoneChange?: (zone: string) => void;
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
  rampUpSpeed?: number;
  onRampUpSpeedChange?: (speed: number) => void;
  onFocusNode: (nodeId: string) => void;
  onClose: () => void;
  breakingPoint?: StressBreakingPointInfo | null;
  pinnedBaseline?: PinnedStressBaseline | null;
  onPinBaseline?: () => void;
  onClearBaseline?: () => void;
}

const RPS_PRESETS = [100, 500, 1000, 2500, 5000];
const RAMP_SPEEDS = [0.5, 1, 2];

function formatPresetRps(rps: number): string {
  return rps >= 1000 ? `${rps / 1000}k` : String(rps);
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
  availableZones,
  killedZone = "",
  onKilledZoneChange,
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
  rampUpSpeed = 1,
  onRampUpSpeedChange,
  onFocusNode,
  onClose,
  breakingPoint = null,
  pinnedBaseline = null,
  onPinBaseline,
  onClearBaseline,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [rpsDraft, setRpsDraft] = useState<string>(() => String(targetRps));
  const rpsFocusedRef = useRef(false);
  useEffect(() => {
    if (!rpsFocusedRef.current) {
      setRpsDraft(String(targetRps));
    }
  }, [targetRps]);
  const commitRpsDraft = () => {
    rpsFocusedRef.current = false;
    const trimmed = rpsDraft.trim();
    if (!trimmed) {
      setRpsDraft(String(targetRps));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setRpsDraft(String(targetRps));
      return;
    }
    const clamped = Math.max(10, Math.min(100_000, Math.round(parsed)));
    setRpsDraft(String(clamped));
    onTargetRpsChange(clamped);
  };
  const baselineDelta = pinnedBaseline
    ? computeStressBaselineDelta(pinnedBaseline, report, breakingPoint?.breakingRps ?? null)
    : null;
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
  const rpsSliderMax = Math.max(
    3000,
    Math.ceil(((breakingPoint?.breakingRps ?? 1500) * 1.8) / 100) * 100,
    targetRps
  );
  const beaconClass =
    report.overallStatus === "critical" || report.overallStatus === "degraded"
      ? "status-chip-dot stress-beacon-active"
      : "status-chip-dot";

  return (
    <div className={`stress-panel ${collapsed ? "stress-panel-collapsed" : ""}`} role="region" aria-label="Stress-Test & Chaos Simulator">
      <div className="stress-panel-header">
        <div className="stress-panel-title-group">
          <span className="status-chip">
            <span className={beaconClass} style={{ background: statusColor }} />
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
          {onPinBaseline && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className={`btn btn-sm ${pinnedBaseline ? "btn-accent" : ""}`}
                onClick={onPinBaseline}
                title={
                  pinnedBaseline
                    ? "Replace pinned baseline with current stress run"
                    : "Pin current stress run as baseline to compare deltas after refactoring"
                }
              >
                {pinnedBaseline ? "Re-pin" : "Pin Baseline"}
              </button>
              {pinnedBaseline && onClearBaseline && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onClearBaseline}
                  title="Clear pinned baseline"
                >
                  Unpin
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? "Expand panel" : "Collapse panel"}
          >
            {collapsed ? "Expand" : "Collapse"}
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
            <label className="stress-field" htmlFor="aie-stress-scenario">
              <span className="muted">Scenario</span>
              <select
                id="aie-stress-scenario"
                name="stressScenario"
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

            <label className="stress-field stress-field-sm" htmlFor="aie-stress-target-rps">
              <span className="stress-field-label-row">
                <span className="muted">Target RPS</span>
                {mode === "rampup" && (
                  <span id="aie-stress-rps-auto-hint" className="stress-label-hint">
                    Auto-swept
                  </span>
                )}
              </span>
              <input
                id="aie-stress-target-rps"
                name="stressTargetRps"
                type="number"
                min={10}
                max={100000}
                step={1}
                className="stress-input mono"
                value={rpsDraft}
                onFocus={() => {
                  rpsFocusedRef.current = true;
                }}
                onChange={(e) => setRpsDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                onBlur={commitRpsDraft}
                disabled={mode === "rampup"}
                aria-describedby={mode === "rampup" ? "aie-stress-rps-auto-hint" : undefined}
                title={mode === "rampup" ? "Driven automatically by Ramp-Up sweep" : "Target ingress requests per second"}
              />
            </label>

            <label className="stress-field stress-field-range" htmlFor="aie-stress-rw-ratio">
              <span className="muted">
                R/W <strong className="mono">{readPct}/{writePct}%</strong>
              </span>
              <input
                id="aie-stress-rw-ratio"
                name="stressReadWriteRatio"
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

          {mode === "instant" && (
            <div className="stress-rps-slider-row">
              <div className="stress-rps-slider-wrap">
                <span className="muted" style={{ fontSize: 10.5, whiteSpace: "nowrap" }}>Load</span>
                <input
                  id="aie-stress-rps-slider"
                  name="stressRpsSlider"
                  type="range"
                  className="stress-rps-slider"
                  min={10}
                  max={rpsSliderMax}
                  step={10}
                  value={Math.min(targetRps, rpsSliderMax)}
                  aria-label="Interactive target RPS slider"
                  onChange={(e) => onTargetRpsChange(Number(e.target.value))}
                />
                <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)", whiteSpace: "nowrap" }}>
                  {targetRps} / {rpsSliderMax}
                </span>
              </div>
              <div className="stress-rps-chips" role="group" aria-label="Quick RPS presets">
                {RPS_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`stress-rps-chip ${targetRps === preset ? "active" : ""}`}
                    onClick={() => onTargetRpsChange(preset)}
                  >
                    {formatPresetRps(preset)}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="stress-chaos-row">
            <label className="stress-field" htmlFor="aie-stress-kill-node">
              <span className="muted">Chaos: Kill Node</span>
              <select
                id="aie-stress-kill-node"
                name="stressKilledNode"
                className={`stress-input ${killedNodeId ? "stress-input-chaos-active" : ""}`}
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

            <label className="stress-field stress-field-az" htmlFor="aie-stress-kill-az">
              <span className="muted">Chaos: Kill AZ</span>
              {!availableZones || availableZones.length === 0 ? (
                <>
                  <select
                    id="aie-stress-kill-az"
                    name="stressKilledZone"
                    className="stress-input"
                    value=""
                    disabled
                    aria-describedby="aie-stress-kill-az-hint"
                    title="Assign a Failure Zone (AZ) in the node or container inspector to simulate AZ outages."
                  >
                    <option value="">No AZs set</option>
                  </select>
                  <span id="aie-stress-kill-az-hint" className="inspector-inline-hint">
                    Set AZ in inspector to enable
                  </span>
                </>
              ) : (
                <select
                  id="aie-stress-kill-az"
                  name="stressKilledZone"
                  className={`stress-input ${killedZone ? "stress-input-chaos-active" : ""}`}
                  value={killedZone}
                  onChange={(e) => onKilledZoneChange?.(e.target.value)}
                >
                  <option value="">None</option>
                  {availableZones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
              )}
            </label>

            <label className="stress-field" htmlFor="aie-stress-spike-node">
              <span className="muted">Latency Spike</span>
              <select
                id="aie-stress-spike-node"
                name="stressLatencySpikeNode"
                className={`stress-input ${latencySpikeNodeId ? "stress-input-chaos-active" : ""}`}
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

            <label className="stress-field stress-field-sm" htmlFor="aie-stress-spike-ms">
              <span className="muted">Spike (ms)</span>
              <select
                id="aie-stress-spike-ms"
                name="stressLatencySpikeMs"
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

            {(killedNodeId || killedZone || latencySpikeNodeId) && (
              <button
                type="button"
                className="btn btn-sm stress-clear-chaos-btn"
                onClick={() => {
                  if (killedNodeId) onKilledNodeChange("");
                  if (killedZone) onKilledZoneChange?.("");
                  if (latencySpikeNodeId) {
                    onLatencySpikeNodeChange("");
                    onLatencySpikeMsChange(0);
                  }
                }}
                title="Clear all active chaos faults (killed node, killed AZ, latency spike)"
              >
                Clear Chaos
              </button>
            )}
          </div>
        </>
      )}

      {mode === "rampup" && frames.length > 0 && (
        <div className="stress-rampup-bar">
          <button type="button" className="btn btn-sm btn-accent" onClick={onToggleRampUpPlay}>
            {rampUpPlaying ? "Pause" : "Play"}
          </button>
          {onRampUpSpeedChange && (
            <div className="stress-speed-group" role="group" aria-label="Playback speed">
              {RAMP_SPEEDS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`stress-speed-btn ${rampUpSpeed === spd ? "active" : ""}`}
                  aria-pressed={rampUpSpeed === spd}
                  onClick={() => onRampUpSpeedChange(spd)}
                >
                  {spd}×
                </button>
              ))}
            </div>
          )}
          <div className="stress-sparkline" role="group" aria-label="Interactive Ramp-Up load curve">
            {frames.map((frame, idx) => {
              const vals = Object.values(frame.report.nodeMetrics);
              const maxUtil = vals.reduce((acc, m) => Math.max(acc, m.utilization), 0);
              const heightPct = Math.max(18, Math.min(100, Math.round(maxUtil * 100)));
              const isActive = idx === Math.min(rampUpFrameIndex, frames.length - 1);
              const isBp =
                rampUpResult?.breakingPointRps !== null &&
                frame.targetRps === rampUpResult?.breakingPointRps;
              return (
                <button
                  key={frame.stepIndex}
                  type="button"
                  className={`stress-spark-bar status-${frame.report.overallStatus} ${isActive ? "is-active" : ""} ${isBp ? "is-bp" : ""}`}
                  style={{ height: `${heightPct}%` }}
                  aria-pressed={isActive}
                  title={`Frame ${idx + 1}: ${frame.targetRps} RPS · ${frame.report.overallStatus} · Max P95 ${Math.round(frame.report.maxP95LatencyMs)}ms`}
                  aria-label={`Jump to frame ${idx + 1} (${frame.targetRps} RPS)`}
                  onClick={() => onRampUpFrameChange(idx)}
                />
              );
            })}
          </div>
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

      {pinnedBaseline && baselineDelta && (
        <div className="stress-baseline-strip" role="status" aria-label="Pinned baseline comparison">
          <span className="stress-baseline-label">
            vs <strong>{pinnedBaseline.label}</strong>
          </span>
          {pinnedBaseline.targetRps !== report.targetRps && (
            <span
              className="stress-delta-badge is-neutral"
              title="Baseline and current run were evaluated at different target RPS values"
            >
              Target: {pinnedBaseline.targetRps} → {report.targetRps} RPS
            </span>
          )}
          <span className="mono stress-baseline-metric">
            BP:{" "}
            {baselineDelta.breakingPointBefore ?? "∞"} → {baselineDelta.breakingPointAfter ?? "∞"}{" "}
            {baselineDelta.breakingPointDelta !== null && baselineDelta.breakingPointDelta !== 0 && (
              <span
                className={`stress-delta-badge ${baselineDelta.breakingPointDelta > 0 ? "is-good" : "is-bad"}`}
              >
                {baselineDelta.breakingPointDelta > 0 ? "+" : ""}
                {baselineDelta.breakingPointDelta} RPS
              </span>
            )}
          </span>
          <span className="mono stress-baseline-metric">
            P95: {baselineDelta.p95BeforeMs} → {baselineDelta.p95AfterMs}ms{" "}
            {baselineDelta.p95DeltaMs !== 0 && (
              <span
                className={`stress-delta-badge ${baselineDelta.p95DeltaMs < 0 ? "is-good" : "is-bad"}`}
              >
                {baselineDelta.p95DeltaMs > 0 ? "+" : ""}
                {baselineDelta.p95DeltaMs}ms
              </span>
            )}
          </span>
          <span className="mono stress-baseline-metric">
            Err: {baselineDelta.errorRateBefore}% → {baselineDelta.errorRateAfter}%{" "}
            {baselineDelta.errorRateDelta !== 0 && (
              <span
                className={`stress-delta-badge ${baselineDelta.errorRateDelta < 0 ? "is-good" : "is-bad"}`}
              >
                {baselineDelta.errorRateDelta > 0 ? "+" : ""}
                {baselineDelta.errorRateDelta}%
              </span>
            )}
          </span>
          <span
            className={`stress-delta-badge stress-baseline-verdict ${
              baselineDelta.verdict === "improved"
                ? "is-good"
                : baselineDelta.verdict === "regressed"
                  ? "is-bad"
                  : "is-neutral"
            }`}
          >
            {baselineDelta.verdict === "improved"
              ? "Improved"
              : baselineDelta.verdict === "regressed"
                ? "Regressed"
                : "Same"}
          </span>
        </div>
      )}

      <div className={`stress-summary-strip status-${report.overallStatus}`} role="status" aria-live="polite">
        {killedZone && (
          <span className="stress-az-outage-chip" role="status">
            <span className="stress-az-outage-text">Zone outage: {killedZone}</span>
            <button
              type="button"
              className="stress-az-restore-btn"
              onClick={() => onKilledZoneChange?.("")}
            >
              Restore AZ
            </button>
          </span>
        )}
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
            {report.firstBottleneck.cascadeNodeIds.length > 0 && (
              <span className="stress-cascade-chips" aria-label="Affected cascade nodes">
                {report.firstBottleneck.cascadeNodeIds.slice(0, 3).map((cid) => (
                  <button
                    key={cid}
                    type="button"
                    className="stress-cascade-chip"
                    onClick={() => onFocusNode(cid)}
                    title="Focus cascade node on canvas"
                  >
                    ↳ {report.nodeMetrics[cid]?.name ?? cid}
                  </button>
                ))}
                {report.firstBottleneck.cascadeNodeIds.length > 3 && (
                  <span className="muted" style={{ fontSize: 10 }}>
                    +{report.firstBottleneck.cascadeNodeIds.length - 3} more
                  </span>
                )}
              </span>
            )}
            <span className="mono stress-summary-metrics">
              {Math.round(report.firstBottleneck.utilization * 100)}% · P95{" "}
              {Math.round(report.firstBottleneck.p95LatencyMs)}ms · Err{" "}
              {report.firstBottleneck.errorRate}%
              {report.firstBottleneck.queueLagRps > 0
                ? ` · Lag +${Math.round(report.firstBottleneck.queueLagRps)}/s`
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
