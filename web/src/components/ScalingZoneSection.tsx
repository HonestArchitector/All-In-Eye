import React, { useEffect, useMemo, useRef, useState } from "react";
import type { DatastoreRole, NodeSimProfile } from "../domain/types";
import { ChevronRightIcon } from "./Icons";

export const SIM_PROFILE_BOUNDS = {
  capacityRps: [10, 50_000],
  baseLatencyMs: [1, 10_000],
  replicas: [1, 64],
  cacheHitRate: [0, 0.99],
  shards: [1, 64],
  hotShardSkew: [0, 0.95],
} as const;

const CANONICAL_AZ_SUGGESTIONS = [
  "AZ-1",
  "AZ-2",
  "AZ-3",
  "us-east-1a",
  "us-east-1b",
  "eu-central-1a",
];

export interface ScalingZoneSectionProps {
  selectionKey: string;
  idPrefix: string;
  zone?: string;
  simProfile?: NodeSimProfile;
  isDatastore: boolean;
  zoneSuggestions: string[];
  onZoneChange: (zone: string | undefined) => void;
  onSimProfileChange: (next: NodeSimProfile | undefined) => void;
  inputClassName?: string;
  inputStyle?: React.CSSProperties;
  labelClassName?: string;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function hasPopulatedValues(zone?: string, simProfile?: NodeSimProfile): boolean {
  const effectiveShards = simProfile?.shards ?? 1;
  return Boolean(
    zone?.trim() ||
      simProfile?.role ||
      effectiveShards > 1 ||
      (effectiveShards > 1 && (simProfile?.hotShardSkew ?? 0) > 0)
  );
}

export const ScalingZoneSection: React.FC<ScalingZoneSectionProps> = ({
  selectionKey,
  idPrefix,
  zone,
  simProfile,
  isDatastore,
  zoneSuggestions,
  onZoneChange,
  onSimProfileChange,
  inputClassName,
  inputStyle,
  labelClassName,
}) => {
  const populatedRef = useRef(false);
  populatedRef.current = hasPopulatedValues(zone, simProfile);

  const [expanded, setExpanded] = useState<boolean>(() => populatedRef.current);
  const prevSelectionKeyRef = useRef(selectionKey);
  const focusedFieldRef = useRef<"zone" | "shards" | null>(null);
  const [zoneDraft, setZoneDraft] = useState<string>(() => zone ?? "");
  const [shardsDraft, setShardsDraft] = useState<string>(() =>
    simProfile?.shards !== undefined ? String(simProfile.shards) : ""
  );

  // Auto-expand only when the selected item changes; never auto-collapse while editing.
  useEffect(() => {
    if (prevSelectionKeyRef.current !== selectionKey) {
      prevSelectionKeyRef.current = selectionKey;
      focusedFieldRef.current = null;
      setExpanded(populatedRef.current);
      setZoneDraft(zone ?? "");
      setShardsDraft(simProfile?.shards !== undefined ? String(simProfile.shards) : "");
    }
  }, [selectionKey, zone, simProfile?.shards]);

  // Keep unfocused buffered drafts synced with external changes (e.g., undo/redo).
  useEffect(() => {
    if (focusedFieldRef.current !== "zone") {
      setZoneDraft(zone ?? "");
    }
  }, [zone]);

  useEffect(() => {
    if (focusedFieldRef.current !== "shards") {
      setShardsDraft(simProfile?.shards !== undefined ? String(simProfile.shards) : "");
    }
  }, [simProfile?.shards]);

  const mergedSuggestions = useMemo(() => {
    const set = new Set<string>(CANONICAL_AZ_SUGGESTIONS);
    for (const z of zoneSuggestions) {
      const trimmed = z.trim();
      if (trimmed) set.add(trimmed);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [zoneSuggestions]);

  const summaryTokens = useMemo(() => {
    const tokens: string[] = [];
    if (simProfile?.role === "replica") tokens.push("RO");
    else if (simProfile?.role === "primary") tokens.push("Primary");
    const trimmedZone = zone?.trim();
    if (trimmedZone) tokens.push(trimmedZone);
    const effectiveShards = simProfile?.shards ?? 1;
    if (effectiveShards > 1) {
      tokens.push(`${effectiveShards}sh`);
      if ((simProfile?.hotShardSkew ?? 0) > 0) {
        tokens.push(`${Math.round(simProfile!.hotShardSkew! * 100)}% hot`);
      }
    }
    return tokens;
  }, [simProfile, zone]);

  const visibleSummary = summaryTokens.slice(0, 2).join(" · ");
  const fullSummary = summaryTokens.join(" · ");

  const shardsValue = simProfile?.shards;
  const skewDisabled = (shardsValue ?? 1) <= 1;
  const skewValue = simProfile?.hotShardSkew;
  const skewPercent =
    !skewDisabled && skewValue !== undefined && skewValue > 0
      ? `${Math.round(skewValue * 100)}% hot`
      : null;

  const patchProfile = (patch: Partial<NodeSimProfile>) => {
    const next: NodeSimProfile = { ...(simProfile ?? {}) };
    for (const [k, v] of Object.entries(patch) as Array<[keyof NodeSimProfile, unknown]>) {
      if (v === undefined) {
        delete next[k];
      } else {
        (next as Record<string, unknown>)[k] = v;
      }
    }
    onSimProfileChange(Object.keys(next).length > 0 ? next : undefined);
  };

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
  const bodyId = `${idPrefix}-scaling-zone-body`;
  const datalistId = `${idPrefix}-az-suggestions`;

  return (
    <div className="inspector-collapsible">
      <button
        type="button"
        className="inspector-collapsible-trigger"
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
          Scaling &amp; Failure Zone
        </span>
        {!expanded && visibleSummary && (
          <span className="inspector-collapsible-summary" title={fullSummary}>
            {visibleSummary}
          </span>
        )}
      </button>

      {expanded && (
        <div id={bodyId} className="inspector-collapsible-body">
          <label
            className={`inspector-collapsible-span ${labelClassName ?? ""}`.trim()}
            style={
              labelClassName
                ? undefined
                : { display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }
            }
          >
            <span className="muted">Availability Zone</span>
            <input
              id={`${idPrefix}-zone`}
              name="zone"
              type="text"
              list={datalistId}
              className={inputClassName}
              style={resolvedInputStyle}
              placeholder="e.g. AZ-1, us-east-1a"
              value={zoneDraft}
              onFocus={() => {
                focusedFieldRef.current = "zone";
              }}
              onChange={(e) => setZoneDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              onBlur={() => {
                focusedFieldRef.current = null;
                const trimmed = zoneDraft.trim();
                setZoneDraft(trimmed);
                if (trimmed !== (zone ?? "")) {
                  onZoneChange(trimmed || undefined);
                }
              }}
            />
            <datalist id={datalistId}>
              {mergedSuggestions.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </label>

          {isDatastore && (
            <>
              <label
                className={`inspector-collapsible-span ${labelClassName ?? ""}`.trim()}
                style={
                  labelClassName
                    ? undefined
                    : { display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }
                }
              >
                <span className="muted">Role</span>
                <select
                  id={`${idPrefix}-role`}
                  name="datastoreRole"
                  className={inputClassName}
                  style={resolvedInputStyle}
                  value={simProfile?.role ?? ""}
                  onChange={(e) => {
                    const raw = e.target.value as "" | DatastoreRole;
                    patchProfile({ role: raw || undefined });
                  }}
                >
                  <option value="">Default</option>
                  <option value="primary">Primary</option>
                  <option value="replica">Replica (RO)</option>
                </select>
              </label>

              <label
                className={labelClassName}
                style={
                  labelClassName
                    ? undefined
                    : { display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }
                }
              >
                <span className="muted">Shards</span>
                <input
                  id={`${idPrefix}-shards`}
                  name="shards"
                  type="number"
                  min={SIM_PROFILE_BOUNDS.shards[0]}
                  max={SIM_PROFILE_BOUNDS.shards[1]}
                  step={1}
                  className={inputClassName}
                  style={resolvedInputStyle}
                  placeholder="1"
                  value={shardsDraft}
                  onFocus={() => {
                    focusedFieldRef.current = "shards";
                  }}
                  onChange={(e) => {
                    // Buffer raw text while focused so backspacing "2" -> "" to type "4"
                    // does not wipe hotShardSkew mid-typing.
                    setShardsDraft(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    focusedFieldRef.current = null;
                    const parsed = parseOptionalNumber(shardsDraft);
                    if (parsed === undefined) {
                      setShardsDraft("");
                      if (simProfile?.shards !== undefined || simProfile?.hotShardSkew !== undefined) {
                        patchProfile({ shards: undefined, hotShardSkew: undefined });
                      }
                      return;
                    }
                    const [min, max] = SIM_PROFILE_BOUNDS.shards;
                    const clamped = Math.round(Math.max(min, Math.min(max, parsed)));
                    setShardsDraft(String(clamped));
                    if (clamped <= 1) {
                      patchProfile({ shards: clamped, hotShardSkew: undefined });
                    } else {
                      patchProfile({ shards: clamped });
                    }
                  }}
                />
              </label>

              <label
                className={labelClassName}
                style={
                  labelClassName
                    ? undefined
                    : { display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }
                }
                title={
                  skewDisabled
                    ? "Hot-Shard Skew (0 to 0.95) — set Shards > 1 to configure"
                    : "Hot-Shard Skew (0 to 0.95)"
                }
              >
                <span className="inspector-field-label-row">
                  <span className="muted">Skew</span>
                  {skewPercent && <span className="inspector-skew-readout">{skewPercent}</span>}
                </span>
                <input
                  id={`${idPrefix}-hot-shard-skew`}
                  name="hotShardSkew"
                  type="number"
                  aria-label="Hot-Shard Skew (0 to 0.95)"
                  aria-describedby={skewDisabled ? `${idPrefix}-skew-hint` : undefined}
                  min={SIM_PROFILE_BOUNDS.hotShardSkew[0]}
                  max={SIM_PROFILE_BOUNDS.hotShardSkew[1]}
                  step={0.05}
                  disabled={skewDisabled}
                  className={inputClassName}
                  style={resolvedInputStyle}
                  placeholder="0"
                  title={
                    skewDisabled
                      ? "Hot-Shard Skew (0 to 0.95) — set Shards > 1 to configure"
                      : "Hot-Shard Skew (0 to 0.95)"
                  }
                  value={skewDisabled ? "" : (skewValue ?? "")}
                  onChange={(e) => {
                    const parsed = parseOptionalNumber(e.target.value);
                    if (parsed === undefined) {
                      patchProfile({ hotShardSkew: undefined });
                      return;
                    }
                    const [min, max] = SIM_PROFILE_BOUNDS.hotShardSkew;
                    const clamped = Math.max(min, Math.min(max, parsed));
                    patchProfile({ hotShardSkew: clamped });
                  }}
                />
                {skewDisabled && (
                  <span id={`${idPrefix}-skew-hint`} className="inspector-inline-hint">
                    Set Shards ≥ 2 to model skew
                  </span>
                )}
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );
};
