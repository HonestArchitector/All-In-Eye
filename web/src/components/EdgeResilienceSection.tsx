import React, { useEffect, useRef, useState } from "react";
import {
  describeEdgeResiliencePolicy,
  formatEdgeResiliencePill,
  hasActiveResiliencePolicy,
  RESILIENCE_BOUNDS,
  sanitizeEdgeResiliencePolicy,
} from "../domain/edgeResilience";
import type {
  CircuitBreakerFallback,
  EdgeResiliencePolicy,
} from "../domain/types";
import { ChevronRightIcon } from "./Icons";

export interface EdgeResilienceSectionProps {
  selectionKey: string;
  idPrefix: string;
  resilience?: EdgeResiliencePolicy;
  onResilienceChange: (next: EdgeResiliencePolicy | undefined) => void;
  inputClassName?: string;
  inputStyle?: React.CSSProperties;
  labelClassName?: string;
}

type DraftFieldKey =
  | "cbThreshold"
  | "rlMaxRps"
  | "rtMaxAttempts"
  | "rtBudgetPct"
  | "bhMaxConcurrent";

const DEFAULT_RATE_LIMIT_RPS = 200;
const DEFAULT_RETRY_ATTEMPTS = 1;
const DEFAULT_BULKHEAD_MAX_CONCURRENT = 50;
const RETRY_BUDGET_PCT_MIN = RESILIENCE_BOUNDS.retryBudgetMin * 100;
const RETRY_BUDGET_PCT_MAX = RESILIENCE_BOUNDS.retryBudgetMax * 100;

function formatBudgetPct(budgetFraction?: number): string {
  if (budgetFraction === undefined || !Number.isFinite(budgetFraction)) return "";
  return String(Number((budgetFraction * 100).toFixed(2)));
}

function parseFinite(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function toDraftStrings(policy?: EdgeResiliencePolicy) {
  return {
    cbThreshold:
      policy?.circuitBreaker?.errorThresholdPercent !== undefined
        ? String(policy.circuitBreaker.errorThresholdPercent)
        : "",
    rlMaxRps:
      policy?.rateLimit?.maxRps !== undefined
        ? String(policy.rateLimit.maxRps)
        : "",
    rtMaxAttempts:
      policy?.retry?.maxAttempts !== undefined
        ? String(policy.retry.maxAttempts)
        : "",
    rtBudgetPct: formatBudgetPct(policy?.retry?.budgetFraction),
    bhMaxConcurrent:
      policy?.bulkhead?.maxConcurrent !== undefined
        ? String(policy.bulkhead.maxConcurrent)
        : "",
  };
}

export const EdgeResilienceSection: React.FC<EdgeResilienceSectionProps> = ({
  selectionKey,
  idPrefix,
  resilience,
  onResilienceChange,
  inputClassName,
  inputStyle,
  labelClassName,
}) => {
  const activeRef = useRef(false);
  activeRef.current = hasActiveResiliencePolicy(resilience);

  const [expanded, setExpanded] = useState<boolean>(() => activeRef.current);
  const prevSelectionKeyRef = useRef(selectionKey);
  const focusedFieldRef = useRef<DraftFieldKey | null>(null);

  const initialDrafts = toDraftStrings(resilience);
  const [cbThreshold, setCbThreshold] = useState<string>(initialDrafts.cbThreshold);
  const [rlMaxRps, setRlMaxRps] = useState<string>(initialDrafts.rlMaxRps);
  const [rtMaxAttempts, setRtMaxAttempts] = useState<string>(initialDrafts.rtMaxAttempts);
  const [rtBudgetPct, setRtBudgetPct] = useState<string>(initialDrafts.rtBudgetPct);
  const [bhMaxConcurrent, setBhMaxConcurrent] = useState<string>(initialDrafts.bhMaxConcurrent);

  // Auto-expand only when the selected edge changes; never auto-collapse while editing.
  useEffect(() => {
    if (prevSelectionKeyRef.current !== selectionKey) {
      prevSelectionKeyRef.current = selectionKey;
      focusedFieldRef.current = null;
      setExpanded(activeRef.current);
      const next = toDraftStrings(resilience);
      setCbThreshold(next.cbThreshold);
      setRlMaxRps(next.rlMaxRps);
      setRtMaxAttempts(next.rtMaxAttempts);
      setRtBudgetPct(next.rtBudgetPct);
      setBhMaxConcurrent(next.bhMaxConcurrent);
    }
  }, [selectionKey, resilience]);

  // Keep unfocused numeric drafts synced with external changes (e.g., undo/redo).
  useEffect(() => {
    const next = toDraftStrings(resilience);
    if (focusedFieldRef.current !== "cbThreshold") setCbThreshold(next.cbThreshold);
    if (focusedFieldRef.current !== "rlMaxRps") setRlMaxRps(next.rlMaxRps);
    if (focusedFieldRef.current !== "rtMaxAttempts") setRtMaxAttempts(next.rtMaxAttempts);
    if (focusedFieldRef.current !== "rtBudgetPct") setRtBudgetPct(next.rtBudgetPct);
    if (focusedFieldRef.current !== "bhMaxConcurrent") setBhMaxConcurrent(next.bhMaxConcurrent);
  }, [
    resilience?.circuitBreaker?.errorThresholdPercent,
    resilience?.rateLimit?.maxRps,
    resilience?.retry?.maxAttempts,
    resilience?.retry?.budgetFraction,
    resilience?.bulkhead?.maxConcurrent,
  ]);

  const emitPolicy = (draft: EdgeResiliencePolicy) => {
    const sanitized = sanitizeEdgeResiliencePolicy(draft);
    onResilienceChange(sanitized);
  };

  const updatePolicy = (updater: (current: EdgeResiliencePolicy) => EdgeResiliencePolicy) => {
    const base: EdgeResiliencePolicy = {
      ...(resilience?.circuitBreaker ? { circuitBreaker: { ...resilience.circuitBreaker } } : {}),
      ...(resilience?.rateLimit ? { rateLimit: { ...resilience.rateLimit } } : {}),
      ...(resilience?.retry ? { retry: { ...resilience.retry } } : {}),
      ...(resilience?.bulkhead ? { bulkhead: { ...resilience.bulkhead } } : {}),
    };
    const next = updater(base);
    if (!hasActiveResiliencePolicy(next)) {
      onResilienceChange(undefined);
      return;
    }
    emitPolicy(next);
  };

  const summaryPill = formatEdgeResiliencePill(resilience);
  const fullSummary = describeEdgeResiliencePolicy(resilience).join(" · ");

  const defaultFieldStyle: React.CSSProperties | undefined = inputClassName
    ? undefined
    : {
        width: "100%",
        fontSize: 12,
        padding: "4px 7px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: "var(--surface)",
        color: "var(--text)",
      };
  const resolvedInputStyle = inputStyle ?? defaultFieldStyle;
  const resolvedLabelClass = labelClassName ?? "edge-resilience-field";
  const bodyId = `${idPrefix}-resilience-body`;

  const cbEnabled = resilience?.circuitBreaker?.enabled === true;
  const rlEnabled = resilience?.rateLimit?.enabled === true;
  const rtEnabled = resilience?.retry !== undefined;
  const rtDisabled = resilience?.retry?.maxAttempts === 0;
  const bhEnabled = resilience?.bulkhead?.enabled === true;

  const rtDefaultHintId = `${idPrefix}-rt-default-hint`;
  const rtAttemptsHintId = `${idPrefix}-rt-attempts-hint`;
  const rtBudgetHintId = `${idPrefix}-rt-budget-hint`;

  return (
    <div className="inspector-collapsible">
      <button
        type="button"
        className="inspector-collapsible-trigger"
        aria-label="Resilience Policy"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="inspector-collapsible-title">
          <span
            className={`inspector-collapsible-chevron ${expanded ? "is-open" : ""}`}
            aria-hidden="true"
          >
            <ChevronRightIcon size={12} />
          </span>
          {!expanded && summaryPill ? "Resilience" : "Resilience Policy"}
        </span>
        {!expanded && summaryPill && (
          <span
            className="inspector-collapsible-summary inspector-collapsible-summary--resilience"
            title={fullSummary}
          >
            {summaryPill}
          </span>
        )}
      </button>

      {expanded && (
        <div id={bodyId} className="edge-resilience-body">
          {/* 1. Circuit Breaker */}
          <fieldset className="edge-resilience-group">
            <legend className="edge-resilience-sr-only">Circuit Breaker</legend>
            <label
              htmlFor={`${idPrefix}-cb-enabled`}
              className="edge-resilience-toggle"
            >
              <input
                id={`${idPrefix}-cb-enabled`}
                name="cbEnabled"
                type="checkbox"
                checked={cbEnabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  if (checked) {
                    setCbThreshold(String(RESILIENCE_BOUNDS.cbErrorThresholdDefault));
                    updatePolicy((p) => ({
                      ...p,
                      circuitBreaker: {
                        enabled: true,
                        errorThresholdPercent: RESILIENCE_BOUNDS.cbErrorThresholdDefault,
                        fallback: "fail_fast",
                      },
                    }));
                  } else {
                    updatePolicy((p) => {
                      delete p.circuitBreaker;
                      return p;
                    });
                  }
                }}
              />
              <span>Circuit Breaker</span>
              <span className="edge-resilience-code">CB</span>
            </label>
            {cbEnabled && (
              <div className="edge-resilience-grid">
                <label className={resolvedLabelClass}>
                  <span className="muted">Threshold %</span>
                  <input
                    id={`${idPrefix}-cb-threshold`}
                    name="cbThreshold"
                    type="number"
                    min={RESILIENCE_BOUNDS.cbErrorThresholdMin}
                    max={RESILIENCE_BOUNDS.cbErrorThresholdMax}
                    step={1}
                    placeholder={String(RESILIENCE_BOUNDS.cbErrorThresholdDefault)}
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={cbThreshold}
                    onFocus={() => {
                      focusedFieldRef.current = "cbThreshold";
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCbThreshold(raw);
                      const parsed = parseFinite(raw);
                      if (parsed === undefined) {
                        if (!raw.trim()) {
                          updatePolicy((p) => ({
                            ...p,
                            circuitBreaker: {
                              enabled: true,
                              ...(p.circuitBreaker?.fallback
                                ? { fallback: p.circuitBreaker.fallback }
                                : {}),
                            },
                          }));
                        }
                        return;
                      }
                      if (
                        parsed >= RESILIENCE_BOUNDS.cbErrorThresholdMin &&
                        parsed <= RESILIENCE_BOUNDS.cbErrorThresholdMax
                      ) {
                        updatePolicy((p) => ({
                          ...p,
                          circuitBreaker: {
                            enabled: true,
                            errorThresholdPercent: parsed,
                            ...(p.circuitBreaker?.fallback
                              ? { fallback: p.circuitBreaker.fallback }
                              : {}),
                          },
                        }));
                      }
                    }}
                    onBlur={() => {
                      focusedFieldRef.current = null;
                      const parsed = parseFinite(cbThreshold);
                      if (parsed === undefined) {
                        setCbThreshold("");
                        updatePolicy((p) => ({
                          ...p,
                          circuitBreaker: {
                            enabled: true,
                            ...(p.circuitBreaker?.fallback
                              ? { fallback: p.circuitBreaker.fallback }
                              : {}),
                          },
                        }));
                        return;
                      }
                      const clamped = clamp(
                        parsed,
                        RESILIENCE_BOUNDS.cbErrorThresholdMin,
                        RESILIENCE_BOUNDS.cbErrorThresholdMax
                      );
                      setCbThreshold(String(clamped));
                      updatePolicy((p) => ({
                        ...p,
                        circuitBreaker: {
                          enabled: true,
                          errorThresholdPercent: clamped,
                          ...(p.circuitBreaker?.fallback
                            ? { fallback: p.circuitBreaker.fallback }
                            : {}),
                        },
                      }));
                    }}
                  />
                </label>

                <label className={resolvedLabelClass}>
                  <span className="muted">Fallback</span>
                  <select
                    id={`${idPrefix}-cb-fallback`}
                    name="cbFallback"
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={resilience?.circuitBreaker?.fallback ?? "fail_fast"}
                    onChange={(e) => {
                      const fallback = e.target.value as CircuitBreakerFallback;
                      updatePolicy((p) => ({
                        ...p,
                        circuitBreaker: {
                          enabled: true,
                          ...(p.circuitBreaker?.errorThresholdPercent !== undefined
                            ? { errorThresholdPercent: p.circuitBreaker.errorThresholdPercent }
                            : {}),
                          fallback,
                        },
                      }));
                    }}
                  >
                    <option value="fail_fast">Fail-fast</option>
                    <option value="degraded_ok">Degraded OK</option>
                  </select>
                </label>
              </div>
            )}
          </fieldset>

          {/* 2. Rate Limit */}
          <fieldset className="edge-resilience-group">
            <legend className="edge-resilience-sr-only">Rate Limit</legend>
            <label
              htmlFor={`${idPrefix}-rl-enabled`}
              className="edge-resilience-toggle"
            >
              <input
                id={`${idPrefix}-rl-enabled`}
                name="rlEnabled"
                type="checkbox"
                checked={rlEnabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  if (checked) {
                    setRlMaxRps(String(DEFAULT_RATE_LIMIT_RPS));
                    updatePolicy((p) => ({
                      ...p,
                      rateLimit: { enabled: true, maxRps: DEFAULT_RATE_LIMIT_RPS },
                    }));
                  } else {
                    updatePolicy((p) => {
                      delete p.rateLimit;
                      return p;
                    });
                  }
                }}
              />
              <span>Rate Limit</span>
              <span className="edge-resilience-code">RL</span>
            </label>
            {rlEnabled && (
              <div className="edge-resilience-grid">
                <label className={`${resolvedLabelClass} inspector-collapsible-span`}>
                  <span className="muted">Max RPS</span>
                  <input
                    id={`${idPrefix}-rl-max-rps`}
                    name="rlMaxRps"
                    type="number"
                    min={RESILIENCE_BOUNDS.rateLimitMaxRpsMin}
                    max={RESILIENCE_BOUNDS.rateLimitMaxRpsMax}
                    step={1}
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={rlMaxRps}
                    onFocus={() => {
                      focusedFieldRef.current = "rlMaxRps";
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setRlMaxRps(raw);
                      const parsed = parseFinite(raw);
                      if (
                        parsed !== undefined &&
                        parsed >= RESILIENCE_BOUNDS.rateLimitMaxRpsMin &&
                        parsed <= RESILIENCE_BOUNDS.rateLimitMaxRpsMax
                      ) {
                        updatePolicy((p) => ({
                          ...p,
                          rateLimit: { enabled: true, maxRps: parsed },
                        }));
                      }
                    }}
                    onBlur={() => {
                      focusedFieldRef.current = null;
                      const parsed = parseFinite(rlMaxRps);
                      const fallbackValue =
                        resilience?.rateLimit?.maxRps ?? DEFAULT_RATE_LIMIT_RPS;
                      const clamped =
                        parsed === undefined
                          ? fallbackValue
                          : clamp(
                              parsed,
                              RESILIENCE_BOUNDS.rateLimitMaxRpsMin,
                              RESILIENCE_BOUNDS.rateLimitMaxRpsMax
                            );
                      setRlMaxRps(String(clamped));
                      updatePolicy((p) => ({
                        ...p,
                        rateLimit: { enabled: true, maxRps: clamped },
                      }));
                    }}
                  />
                </label>
              </div>
            )}
          </fieldset>

          {/* 3. Retry Policy */}
          <fieldset className="edge-resilience-group">
            <legend className="edge-resilience-sr-only">Retry Policy</legend>
            <label
              htmlFor={`${idPrefix}-rt-enabled`}
              className="edge-resilience-toggle"
            >
              <input
                id={`${idPrefix}-rt-enabled`}
                name="rtEnabled"
                type="checkbox"
                checked={rtEnabled}
                aria-describedby={!rtEnabled ? rtDefaultHintId : undefined}
                onChange={(e) => {
                  const checked = e.target.checked;
                  if (checked) {
                    setRtMaxAttempts(String(DEFAULT_RETRY_ATTEMPTS));
                    setRtBudgetPct("");
                    updatePolicy((p) => ({
                      ...p,
                      retry: { maxAttempts: DEFAULT_RETRY_ATTEMPTS },
                    }));
                  } else {
                    updatePolicy((p) => {
                      delete p.retry;
                      return p;
                    });
                  }
                }}
              />
              <span>Retry Policy</span>
              <span className="edge-resilience-code">
                {rtEnabled && resilience?.retry?.maxAttempts === 0 ? "RT0" : "RT"}
              </span>
            </label>
            {!rtEnabled && (
              <span id={rtDefaultHintId} className="inspector-inline-hint">
                Simulator default (follows Retry Storm)
              </span>
            )}
            {rtEnabled && (
              <div className="edge-resilience-grid">
                <label className={resolvedLabelClass}>
                  <span className="muted">Attempts</span>
                  <input
                    id={`${idPrefix}-rt-max-attempts`}
                    name="rtMaxAttempts"
                    type="number"
                    min={RESILIENCE_BOUNDS.retryMaxAttemptsMin}
                    max={RESILIENCE_BOUNDS.retryMaxAttemptsMax}
                    step={1}
                    aria-describedby={rtAttemptsHintId}
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={rtMaxAttempts}
                    onFocus={() => {
                      focusedFieldRef.current = "rtMaxAttempts";
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setRtMaxAttempts(raw);
                      const parsed = parseFinite(raw);
                      if (
                        parsed !== undefined &&
                        parsed >= RESILIENCE_BOUNDS.retryMaxAttemptsMin &&
                        parsed <= RESILIENCE_BOUNDS.retryMaxAttemptsMax
                      ) {
                        // Normalize -0 to 0 so serialized JSON and inputs never display "-0".
                        const normalized = Math.floor(parsed);
                        updatePolicy((p) => ({
                          ...p,
                          retry: {
                            maxAttempts: normalized === 0 ? 0 : normalized,
                            ...(p.retry?.budgetFraction !== undefined
                              ? { budgetFraction: p.retry.budgetFraction }
                              : {}),
                          },
                        }));
                      }
                    }}
                    onBlur={() => {
                      focusedFieldRef.current = null;
                      const parsed = parseFinite(rtMaxAttempts);
                      const fallbackValue =
                        resilience?.retry?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS;
                      const clamped =
                        parsed === undefined
                          ? fallbackValue
                          : Math.floor(
                              clamp(
                                parsed,
                                RESILIENCE_BOUNDS.retryMaxAttemptsMin,
                                RESILIENCE_BOUNDS.retryMaxAttemptsMax
                              )
                            );
                      // Normalize -0 to 0 so serialized JSON and inputs never display "-0".
                      const normalized = clamped === 0 ? 0 : clamped;
                      setRtMaxAttempts(String(normalized));
                      updatePolicy((p) => ({
                        ...p,
                        retry: {
                          maxAttempts: normalized,
                          ...(p.retry?.budgetFraction !== undefined
                            ? { budgetFraction: p.retry.budgetFraction }
                            : {}),
                        },
                      }));
                    }}
                  />
                  <span id={rtAttemptsHintId} className="inspector-inline-hint">
                    0 = disable retries
                  </span>
                </label>

                <label className={resolvedLabelClass}>
                  <span className="muted">Budget %</span>
                  <input
                    id={`${idPrefix}-rt-budget-pct`}
                    name="rtBudgetPct"
                    type="number"
                    min={RETRY_BUDGET_PCT_MIN}
                    max={RETRY_BUDGET_PCT_MAX}
                    step={5}
                    placeholder="none"
                    disabled={rtDisabled}
                    aria-describedby={rtBudgetHintId}
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={rtBudgetPct}
                    onFocus={() => {
                      focusedFieldRef.current = "rtBudgetPct";
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setRtBudgetPct(raw);
                      const parsed = parseFinite(raw);
                      if (parsed === undefined) {
                        if (!raw.trim()) {
                          updatePolicy((p) => ({
                            ...p,
                            retry: {
                              maxAttempts:
                                p.retry?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS,
                            },
                          }));
                        }
                        return;
                      }
                      if (
                        parsed >= RETRY_BUDGET_PCT_MIN &&
                        parsed <= RETRY_BUDGET_PCT_MAX
                      ) {
                        updatePolicy((p) => ({
                          ...p,
                          retry: {
                            maxAttempts:
                              p.retry?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS,
                            budgetFraction: Number((parsed / 100).toFixed(4)),
                          },
                        }));
                      }
                    }}
                    onBlur={() => {
                      focusedFieldRef.current = null;
                      const parsed = parseFinite(rtBudgetPct);
                      if (parsed === undefined) {
                        setRtBudgetPct("");
                        updatePolicy((p) => ({
                          ...p,
                          retry: {
                            maxAttempts:
                              p.retry?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS,
                          },
                        }));
                        return;
                      }
                      const clampedPct = clamp(
                        parsed,
                        RETRY_BUDGET_PCT_MIN,
                        RETRY_BUDGET_PCT_MAX
                      );
                      const fraction = Number((clampedPct / 100).toFixed(4));
                      setRtBudgetPct(formatBudgetPct(fraction));
                      updatePolicy((p) => ({
                        ...p,
                        retry: {
                          maxAttempts:
                            p.retry?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS,
                          budgetFraction: fraction,
                        },
                      }));
                    }}
                  />
                  <span id={rtBudgetHintId} className="inspector-inline-hint">
                    {rtDisabled
                      ? "Disabled when Attempts = 0"
                      : `${RETRY_BUDGET_PCT_MIN}–${RETRY_BUDGET_PCT_MAX}% of base RPS`}
                  </span>
                </label>
              </div>
            )}
          </fieldset>

          {/* 4. Bulkhead */}
          <fieldset className="edge-resilience-group">
            <legend className="edge-resilience-sr-only">Bulkhead</legend>
            <label
              htmlFor={`${idPrefix}-bh-enabled`}
              className="edge-resilience-toggle"
            >
              <input
                id={`${idPrefix}-bh-enabled`}
                name="bhEnabled"
                type="checkbox"
                checked={bhEnabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  if (checked) {
                    setBhMaxConcurrent(String(DEFAULT_BULKHEAD_MAX_CONCURRENT));
                    updatePolicy((p) => ({
                      ...p,
                      bulkhead: {
                        enabled: true,
                        maxConcurrent: DEFAULT_BULKHEAD_MAX_CONCURRENT,
                      },
                    }));
                  } else {
                    updatePolicy((p) => {
                      delete p.bulkhead;
                      return p;
                    });
                  }
                }}
              />
              <span>Bulkhead</span>
              <span className="edge-resilience-code">BH</span>
            </label>
            {bhEnabled && (
              <div className="edge-resilience-grid">
                <label className={`${resolvedLabelClass} inspector-collapsible-span`}>
                  <span className="muted">Max concurrent</span>
                  <input
                    id={`${idPrefix}-bh-max-concurrent`}
                    name="bhMaxConcurrent"
                    type="number"
                    min={RESILIENCE_BOUNDS.bulkheadMaxConcurrentMin}
                    max={RESILIENCE_BOUNDS.bulkheadMaxConcurrentMax}
                    step={1}
                    className={inputClassName}
                    style={resolvedInputStyle}
                    value={bhMaxConcurrent}
                    onFocus={() => {
                      focusedFieldRef.current = "bhMaxConcurrent";
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setBhMaxConcurrent(raw);
                      const parsed = parseFinite(raw);
                      if (
                        parsed !== undefined &&
                        parsed >= RESILIENCE_BOUNDS.bulkheadMaxConcurrentMin &&
                        parsed <= RESILIENCE_BOUNDS.bulkheadMaxConcurrentMax
                      ) {
                        updatePolicy((p) => ({
                          ...p,
                          bulkhead: {
                            enabled: true,
                            maxConcurrent: Math.floor(parsed),
                          },
                        }));
                      }
                    }}
                    onBlur={() => {
                      focusedFieldRef.current = null;
                      const parsed = parseFinite(bhMaxConcurrent);
                      const fallbackValue =
                        resilience?.bulkhead?.maxConcurrent ??
                        DEFAULT_BULKHEAD_MAX_CONCURRENT;
                      const clamped =
                        parsed === undefined
                          ? fallbackValue
                          : Math.floor(
                              clamp(
                                parsed,
                                RESILIENCE_BOUNDS.bulkheadMaxConcurrentMin,
                                RESILIENCE_BOUNDS.bulkheadMaxConcurrentMax
                              )
                            );
                      setBhMaxConcurrent(String(clamped));
                      updatePolicy((p) => ({
                        ...p,
                        bulkhead: { enabled: true, maxConcurrent: clamped },
                      }));
                    }}
                  />
                </label>
              </div>
            )}
          </fieldset>
        </div>
      )}
    </div>
  );
};
