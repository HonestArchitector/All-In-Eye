import React, { useEffect, useRef, useState } from "react";
import { getArchitecturePreset, resolveNodeArchetype } from "../domain/architecturePresets";
import { computeBlastRadius, inferEdgeProtocol } from "../domain/blastRadius";
import type { HeuristicsDiffMetric, HeuristicsDiffSummary } from "../domain/diff";
import { getEdgeHealthStatus } from "../domain/edgeHealth";
import type { FocusTarget } from "../domain/focus";
import {
  filterFindingsForNode,
  formatConfidencePercent,
  formatHeuristicKindLabel,
} from "../domain/heuristics";
import { getServiceActivityStatus } from "../domain/serviceStatus";
import { safeExternalUrl } from "../domain/url";
import { useScrollFades } from "../hooks/useScrollFades";
import { EdgeResilienceSection } from "./EdgeResilienceSection";
import { ScalingZoneSection, SIM_PROFILE_BOUNDS } from "./ScalingZoneSection";
import type {
  BoardComment,
  BoardStatus,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNode,
  DraftNodeKind,
  DraftOverlay,
  DraftVersion,
  Edge,
  EdgeDirection,
  EdgeKind,
  HeuristicFinding,
  NodeSimProfile,
  Resource,
  ResourceBinding,
  SelectedDraft,
  Service,
  Topology,
  TopologyDiff,
} from "../domain/types";

export type Selection =
  | { type: "service"; service: Service }
  | { type: "resource"; resource: Resource; containerName: string }
  | { type: "edge"; edge: Edge }
  | null;

interface InspectorPanelProps {
  selection: Selection;
  topology: Topology;
  findings: HeuristicFinding[];
  heuristicsEnabled: boolean;
  activeFindingId: string | null;
  onSelectFinding: (id: string | null) => void;
  bindings: ResourceBinding[];
  draftMode: boolean;
  dropzoneMode?: boolean;
  playgroundMode?: boolean;
  canEdit?: boolean;
  onUpdateServiceOwner?: (serviceId: string, owner: string) => Promise<void> | void;
  focusTarget: FocusTarget | null;
  onToggleFocus: (target: FocusTarget | null) => void;
  isEdgeRemoved: (edgeId: string) => boolean;
  onToggleRemoveEdge: (edgeId: string) => void;
  onOpenDrilldown: (service: Service, moduleId?: string) => void;
  onSelectService?: (service: Service) => void;
  onOpenTelemetry?: (tab: "traces" | "logs" | "errors", service?: Service) => void;
  staleServiceIds?: Set<string>;
  boardStatus?: BoardStatus;
  boardComments?: BoardComment[];
  boardVersions?: DraftVersion[];
  onUpdateBoardStatus?: (status: BoardStatus) => void;
  onAddBoardComment?: (targetId: string, text: string) => void;
  onResolveBoardComment?: (commentId: string, resolved: boolean) => void;
  onRestoreBoardVersion?: (versionId: string) => void;
  selectedDraft?: SelectedDraft;
  activeBoard?: DraftOverlay | null;
  onUpdateDraftNode?: (id: string, patch: Partial<Omit<DraftNode, "id">>) => void;
  onUpdateDraftContainer?: (id: string, patch: Partial<Omit<DraftContainer, "id">>) => void;
  onUpdateDraftEdge?: (id: string, patch: Partial<Omit<DraftEdge, "id">>) => void;
  onUpdateDraftNote?: (id: string, text: string) => void;
  onDeleteDraftItem?: (item: NonNullable<SelectedDraft>) => void;
  onDuplicateDraftNode?: (id: string) => void;
  activeDiff?: TopologyDiff | null;
  diffHeuristicsDelta?: HeuristicsDiffSummary | null;
  diffBreakingPointDelta?: { before: number | null; after: number | null } | null;
  stressEnabled?: boolean;
  killedNodeId?: string;
  onToggleKillNode?: (nodeId: string) => void;
  latencySpikeNodeId?: string;
  onToggleLatencySpike?: (nodeId: string) => void;
  onFocusNode?: (nodeId: string) => void;
  onClose: () => void;
}

const DRAFT_NODE_KINDS: DraftNodeKind[] = [
  "service",
  "table",
  "topic",
  "queue",
  "cache",
  "endpoint",
  "database",
];

const DRAFT_CONTAINER_KINDS: DraftContainerKind[] = [
  "postgres",
  "mysql",
  "mongodb",
  "redis",
  "kafka",
  "rabbitmq",
  "http",
  "domain",
];

const DRAFT_EDGE_KINDS: EdgeKind[] = ["http", "db", "cache", "queue", "replication", "depends_on"];

const DRAFT_EDGE_DIRECTIONS: EdgeDirection[] = ["out", "in", "both"];

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function formatDeltaBadge(m: HeuristicsDiffMetric): { text: string; color: string } {
  if (m.delta < 0) return { text: `${m.delta}`, color: "var(--aine-ok-text, #047857)" };
  if (m.delta > 0) return { text: `+${m.delta}`, color: "var(--aine-danger-text, #b91c1c)" };
  return { text: "0", color: "var(--muted)" };
}

function formatLatency(ms?: number): string {
  if (!ms || ms <= 0) return "—";
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = React.memo(({
  selection,
  topology,
  findings,
  heuristicsEnabled,
  activeFindingId,
  onSelectFinding,
  bindings,
  draftMode,
  dropzoneMode = false,
  playgroundMode = false,
  canEdit = false,
  onUpdateServiceOwner,
  focusTarget,
  onToggleFocus,
  isEdgeRemoved,
  onToggleRemoveEdge,
  onOpenDrilldown,
  onSelectService,
  onOpenTelemetry,
  staleServiceIds,
  boardStatus,
  boardComments,
  boardVersions,
  onUpdateBoardStatus,
  onAddBoardComment,
  onResolveBoardComment,
  onRestoreBoardVersion,
  selectedDraft = null,
  activeBoard = null,
  onUpdateDraftNode,
  onUpdateDraftContainer,
  onUpdateDraftEdge,
  onUpdateDraftNote,
  onDeleteDraftItem,
  onDuplicateDraftNode,
  activeDiff = null,
  diffHeuristicsDelta = null,
  diffBreakingPointDelta = null,
  stressEnabled = false,
  killedNodeId = "",
  onToggleKillNode,
  latencySpikeNodeId = "",
  onToggleLatencySpike,
  onFocusNode,
  onClose,
}) => {
  const effectiveDraftMode = draftMode && !playgroundMode;
  const effectiveCanEdit = canEdit && !playgroundMode && !dropzoneMode;
  const [commentText, setCommentText] = useState("");
  const [editingOwner, setEditingOwner] = useState(false);
  const [ownerDraft, setOwnerDraft] = useState("");
  const [savingOwner, setSavingOwner] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const selectedServiceId = selection?.type === "service" ? selection.service.id : null;
  const selectedServiceIdRef = useRef<string | null>(selectedServiceId);
  selectedServiceIdRef.current = selectedServiceId;

  const selectionScrollKey = selection
    ? selection.type === "service"
      ? `svc:${selection.service.id}`
      : selection.type === "resource"
        ? `res:${selection.resource.id}`
        : `edge:${selection.edge.id}`
    : selectedDraft
      ? `draft:${selectedDraft.kind}:${selectedDraft.id}`
      : activeDiff
        ? `diff:${activeDiff.from.id}:${activeDiff.to.id}`
        : `empty:${heuristicsEnabled ? 1 : 0}:${findings.length}`;
  const scrollFades = useScrollFades(
    scrollRef,
    `${selectionScrollKey}:${editingOwner ? 1 : 0}:${boardComments?.length ?? 0}:${boardVersions?.length ?? 0}`
  );

  useEffect(() => {
    setEditingOwner(false);
    setOwnerDraft("");
    setSavingOwner(false);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [selectionScrollKey]);

  const wrapInspector = (
    header: React.ReactNode,
    body: React.ReactNode,
    extraClass = ""
  ) => (
    <aside className={`floating-panel floating-inspector ${extraClass}`}>
      {header}
      <div
        className={`inspector-scroll-wrap ${scrollFades.hasScrollTop ? "has-scroll-top" : ""} ${scrollFades.hasScrollBottom ? "has-scroll-bottom" : ""}`}
      >
        <div className="inspector-scroll" ref={scrollRef} onScroll={scrollFades.onScroll}>
          {body}
        </div>
      </div>
    </aside>
  );

  const serviceById = new Map<string, Service>();
  for (const s of topology.services) serviceById.set(s.id, s);

  const renderCollaborationSection = (targetId: string) => {
    if (!effectiveDraftMode) return null;
    const items = (boardComments ?? []).filter((c) => c.targetId === targetId || (targetId === "board" && c.targetId === "board"));
    return (
      <div style={{ marginTop: 14 }}>
        <h4>Comments ({items.length})</h4>
        {items.length > 0 && (
          <ul className="edge-list" style={{ marginBottom: 8 }}>
            {items.map((c) => (
              <li key={c.id} className="edge-item" style={{ opacity: c.resolved ? 0.55 : 1 }}>
                <div className="edge-item-row">
                  <strong>{c.author}</strong>
                  {onResolveBoardComment && (
                    <button
                      className="btn btn-sm"
                      style={{ padding: "1px 6px", fontSize: 10 }}
                      onClick={() => onResolveBoardComment(c.id, !c.resolved)}
                    >
                      {c.resolved ? "Reopen" : "Resolve"}
                    </button>
                  )}
                </div>
                <div style={{ fontSize: 12, marginTop: 2 }}>{c.text}</div>
              </li>
            ))}
          </ul>
        )}
        {onAddBoardComment && (
          <form
            style={{ display: "flex", gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = commentText.trim();
              if (!trimmed) return;
              onAddBoardComment(targetId, trimmed);
              setCommentText("");
            }}
          >
            <input
              id={`aie-comment-${targetId}`}
              name="boardComment"
              type="text"
              aria-label="Review comment"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Add review comment..."
              style={{
                flex: 1,
                fontSize: 12,
                padding: "5px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                color: "var(--text)",
              }}
            />
            <button type="submit" className="btn btn-sm btn-accent">
              Post
            </button>
          </form>
        )}
      </div>
    );
  };

  const renderFindingsList = (items: HeuristicFinding[], heading: string) => {
    if (!heuristicsEnabled || items.length === 0) return null;
    return (
      <>
        <h4>{heading} ({items.length})</h4>
        <ul className="edge-list">
          {items.map((f) => {
            const isActive = activeFindingId === f.id;
            return (
              <li
                key={f.id}
                role="button"
                tabIndex={0}
                aria-pressed={isActive}
                className={`finding-card ${isActive ? "finding-card-active" : ""}`}
                onClick={() => onSelectFinding(isActive ? null : f.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectFinding(isActive ? null : f.id);
                  }
                }}
              >
                <div className="edge-item-row">
                  <span className="finding-kind">{formatHeuristicKindLabel(f.kind)}</span>
                  <span className="confidence-pill">
                    {formatConfidencePercent(f.confidence)} confidence
                  </span>
                </div>
                <div className="finding-fact">{f.fact}</div>
                {f.evidence.length > 0 && (
                  <div className="finding-evidence muted">
                    {f.evidence.join(" · ")}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </>
    );
  };

  const renderChaosActions = (nodeId: string) => {
    if (!stressEnabled || (!onToggleKillNode && !onToggleLatencySpike)) return null;
    const isKilled = killedNodeId === nodeId;
    const hasSpike = latencySpikeNodeId === nodeId;
    return (
      <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <div className="muted" style={{ fontSize: 11, fontWeight: 700, marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.04em" }}>
          Chaos Actions
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {onToggleKillNode && (
            <button
              type="button"
              className={`btn btn-sm ${isKilled ? "btn-accent" : "btn-chaos-warn"}`}
              style={{ flex: 1, justifyContent: "center" }}
              title={isKilled ? "Restore simulated node" : "Simulate node outage (reversible)"}
              onClick={() => onToggleKillNode(nodeId)}
            >
              {isKilled ? "Restore Node" : "Kill Node"}
            </button>
          )}
          {onToggleLatencySpike && (
            <button
              type="button"
              className={`btn btn-sm ${hasSpike ? "btn-accent" : ""}`}
              style={{ flex: 1, justifyContent: "center" }}
              onClick={() => onToggleLatencySpike(nodeId)}
            >
              {hasSpike ? "Clear Spike" : "+500ms Spike"}
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderSimProfileFields = (
    profile: NodeSimProfile | undefined,
    showCacheHitRate: boolean,
    onChange: (next: NodeSimProfile | undefined) => void,
    idPrefix = "sim"
  ) => {
    type NumericBaseSimKey = "capacityRps" | "baseLatencyMs" | "replicas" | "cacheHitRate";
    const updateField = (key: NumericBaseSimKey, raw: string) => {
      const value = parseOptionalNumber(raw);
      const next: NodeSimProfile = { ...(profile ?? {}) };
      if (value === undefined) {
        delete next[key];
      } else {
        const bounds: Record<NumericBaseSimKey, [number, number]> = {
          capacityRps: [SIM_PROFILE_BOUNDS.capacityRps[0], SIM_PROFILE_BOUNDS.capacityRps[1]],
          baseLatencyMs: [SIM_PROFILE_BOUNDS.baseLatencyMs[0], SIM_PROFILE_BOUNDS.baseLatencyMs[1]],
          replicas: [SIM_PROFILE_BOUNDS.replicas[0], SIM_PROFILE_BOUNDS.replicas[1]],
          cacheHitRate: [SIM_PROFILE_BOUNDS.cacheHitRate[0], SIM_PROFILE_BOUNDS.cacheHitRate[1]],
        };
        const [min, max] = bounds[key];
        const clamped = Math.max(min, Math.min(max, value));
        next[key] = key === "replicas" ? Math.round(clamped) : clamped;
      }
      onChange(Object.keys(next).length > 0 ? next : undefined);
    };
    const fieldStyle: React.CSSProperties = {
      width: "100%",
      fontSize: 12,
      padding: "4px 7px",
      borderRadius: 6,
      border: "1px solid var(--border)",
      background: "var(--surface)",
      color: "var(--text)",
    };
    return (
      <div style={{ marginTop: 12 }}>
        <h4>Simulation Profile (optional)</h4>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 6 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }}>
            <span className="muted">Capacity (RPS)</span>
            <input
              id={`aie-${idPrefix}-capacity-rps`}
              name="capacityRps"
              type="number"
              min={SIM_PROFILE_BOUNDS.capacityRps[0]}
              max={SIM_PROFILE_BOUNDS.capacityRps[1]}
              step="any"
              style={fieldStyle}
              placeholder="auto"
              value={profile?.capacityRps ?? ""}
              onChange={(e) => updateField("capacityRps", e.target.value)}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }}>
            <span className="muted">Base Latency (ms)</span>
            <input
              id={`aie-${idPrefix}-base-latency`}
              name="baseLatencyMs"
              type="number"
              min={SIM_PROFILE_BOUNDS.baseLatencyMs[0]}
              max={SIM_PROFILE_BOUNDS.baseLatencyMs[1]}
              step="any"
              style={fieldStyle}
              placeholder="auto"
              value={profile?.baseLatencyMs ?? ""}
              onChange={(e) => updateField("baseLatencyMs", e.target.value)}
            />
          </label>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 3,
              fontSize: 11,
              gridColumn: showCacheHitRate ? undefined : "1 / -1",
            }}
          >
            <span className="muted">Replicas</span>
            <input
              id={`aie-${idPrefix}-replicas`}
              name="replicas"
              type="number"
              min={SIM_PROFILE_BOUNDS.replicas[0]}
              max={SIM_PROFILE_BOUNDS.replicas[1]}
              step={1}
              style={fieldStyle}
              placeholder="1"
              value={profile?.replicas ?? ""}
              onChange={(e) => updateField("replicas", e.target.value)}
            />
          </label>
          {showCacheHitRate && (
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }}>
              <span className="muted">Cache Hit Rate (0..0.99)</span>
              <input
                id={`aie-${idPrefix}-cache-hit-rate`}
                name="cacheHitRate"
                type="number"
                min={SIM_PROFILE_BOUNDS.cacheHitRate[0]}
                max={SIM_PROFILE_BOUNDS.cacheHitRate[1]}
                step={0.05}
                style={fieldStyle}
                placeholder="0.8"
                value={profile?.cacheHitRate ?? ""}
                onChange={(e) => updateField("cacheHitRate", e.target.value)}
              />
            </label>
          )}
        </div>
      </div>
    );
  };

  const renderDraftInspector = () => {
    if (!effectiveDraftMode || !selectedDraft || !activeBoard) return null;
    const inputStyle: React.CSSProperties = {
      width: "100%",
      fontSize: 12,
      padding: "5px 8px",
      borderRadius: 6,
      border: "1px solid var(--border)",
      background: "var(--surface)",
      color: "var(--text)",
    };

    const zoneSuggestions: string[] = [];
    for (const c of activeBoard.addedContainers ?? []) {
      if (c.zone?.trim()) zoneSuggestions.push(c.zone.trim());
    }
    for (const n of activeBoard.addedNodes) {
      if (n.zone?.trim()) zoneSuggestions.push(n.zone.trim());
    }

    if (selectedDraft.kind === "node") {
      const node = activeBoard.addedNodes.find((n) => n.id === selectedDraft.id);
      if (!node) return null;
      const preset = getArchitecturePreset(node.presetId);
      const parentContainer = node.containerId
        ? (activeBoard.addedContainers ?? []).find((c) => c.id === node.containerId)
        : undefined;
      const parentKind =
        parentContainer && parentContainer.kind !== "domain"
          ? parentContainer.kind
          : undefined;
      const isDatastore =
        resolveNodeArchetype(node.kind, parentKind, node.presetId) === "datastore";
      return wrapInspector(
        <div className="inspector-header">
          <div>
            <span className="pill">Draft · {preset ? preset.shortLabel : node.kind}</span>
            <h3>{node.name}</h3>
          </div>
          <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
            ×
          </button>
        </div>,
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Name</span>
              <input
                id="aie-draft-node-name"
                name="draftNodeName"
                type="text"
                style={inputStyle}
                value={node.name}
                onChange={(e) => onUpdateDraftNode?.(node.id, { name: e.target.value })}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Kind</span>
              <select
                id="aie-draft-node-kind"
                name="draftNodeKind"
                style={inputStyle}
                value={node.kind}
                onChange={(e) =>
                  onUpdateDraftNode?.(node.id, { kind: e.target.value as DraftNodeKind })
                }
              >
                {DRAFT_NODE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Parent Container</span>
              <select
                id="aie-draft-node-container"
                name="draftNodeContainer"
                style={inputStyle}
                value={node.containerId ?? ""}
                onChange={(e) =>
                  onUpdateDraftNode?.(node.id, {
                    containerId: e.target.value || undefined,
                  })
                }
              >
                <option value="">None (top-level)</option>
                {(activeBoard.addedContainers ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.kind})
                  </option>
                ))}
              </select>
            </label>
          </div>
          {renderSimProfileFields(node.simProfile, node.kind === "cache", (simProfile) =>
            onUpdateDraftNode?.(node.id, { simProfile }),
            "draft-node"
          )}
          <ScalingZoneSection
            selectionKey={`node:${node.id}`}
            idPrefix="draft-node"
            zone={node.zone}
            simProfile={node.simProfile}
            isDatastore={isDatastore}
            zoneSuggestions={zoneSuggestions}
            onZoneChange={(zone) => onUpdateDraftNode?.(node.id, { zone })}
            onSimProfileChange={(simProfile) => onUpdateDraftNode?.(node.id, { simProfile })}
          />
          {renderChaosActions(node.id)}
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            {onDuplicateDraftNode && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ flex: 1, justifyContent: "center" }}
                onClick={() => onDuplicateDraftNode(node.id)}
              >
                Duplicate
              </button>
            )}
            {onDeleteDraftItem && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                style={{ flex: 1, justifyContent: "center" }}
                onClick={() => onDeleteDraftItem(selectedDraft)}
              >
                Delete
              </button>
            )}
          </div>
          {renderCollaborationSection(node.id)}
        </>
      );
    }

    if (selectedDraft.kind === "container") {
      const cont = (activeBoard.addedContainers ?? []).find((c) => c.id === selectedDraft.id);
      if (!cont) return null;
      const contKind = cont.kind !== "domain" ? cont.kind : undefined;
      const isDatastore =
        resolveNodeArchetype(cont.kind, contKind, cont.presetId) === "datastore";
      return wrapInspector(
        <div className="inspector-header">
          <div>
            <span className="pill">Draft Container · {cont.kind}</span>
            <h3>{cont.name}</h3>
          </div>
          <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
            ×
          </button>
        </div>,
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Name</span>
              <input
                id="aie-draft-container-name"
                name="draftContainerName"
                type="text"
                style={inputStyle}
                value={cont.name}
                onChange={(e) => onUpdateDraftContainer?.(cont.id, { name: e.target.value })}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Kind</span>
              <select
                id="aie-draft-container-kind"
                name="draftContainerKind"
                style={inputStyle}
                value={cont.kind}
                onChange={(e) =>
                  onUpdateDraftContainer?.(cont.id, {
                    kind: e.target.value as DraftContainerKind,
                  })
                }
              >
                {DRAFT_CONTAINER_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {renderSimProfileFields(cont.simProfile, cont.kind === "redis", (simProfile) =>
            onUpdateDraftContainer?.(cont.id, { simProfile }),
            "draft-cont"
          )}
          <ScalingZoneSection
            selectionKey={`container:${cont.id}`}
            idPrefix="draft-cont"
            zone={cont.zone}
            simProfile={cont.simProfile}
            isDatastore={isDatastore}
            zoneSuggestions={zoneSuggestions}
            onZoneChange={(zone) => onUpdateDraftContainer?.(cont.id, { zone })}
            onSimProfileChange={(simProfile) => onUpdateDraftContainer?.(cont.id, { simProfile })}
          />
          {renderChaosActions(cont.id)}
          {onDeleteDraftItem && (
            <button
              type="button"
              className="btn btn-sm btn-danger full-width"
              style={{ marginTop: 14, justifyContent: "center" }}
              onClick={() => onDeleteDraftItem(selectedDraft)}
            >
              Delete Container
            </button>
          )}
          {renderCollaborationSection(cont.id)}
        </>
      );
    }

    if (selectedDraft.kind === "edge") {
      const edge = activeBoard.addedEdges.find((e) => e.id === selectedDraft.id);
      if (!edge) return null;
      const effectiveKind: EdgeKind = edge.kind ?? "http";
      const effectiveSync =
        edge.sync ?? (effectiveKind !== "queue" && effectiveKind !== "replication");
      return wrapInspector(
        <div className="inspector-header">
          <div>
            <span className="pill">Draft Edge · {effectiveKind}</span>
            <h3>{edge.label || edge.protocol || "Connection"}</h3>
          </div>
          <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
            ×
          </button>
        </div>,
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Label / Operation</span>
              <input
                id="aie-draft-edge-label"
                name="draftEdgeLabel"
                type="text"
                style={inputStyle}
                placeholder="e.g. GET /orders, INSERT, publish"
                value={edge.label ?? ""}
                onChange={(e) =>
                  onUpdateDraftEdge?.(edge.id, { label: e.target.value || undefined })
                }
              />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span className="muted">Kind</span>
                <select
                  id="aie-draft-edge-kind"
                  name="draftEdgeKind"
                  style={inputStyle}
                  value={effectiveKind}
                  onChange={(e) => {
                    const nextKind = e.target.value as EdgeKind;
                    const patch: Partial<Omit<DraftEdge, "id">> = { kind: nextKind };
                    if (nextKind === "replication" || nextKind === "queue") {
                      patch.sync = false;
                    } else if (effectiveKind === "replication" || effectiveKind === "queue") {
                      patch.sync = true;
                    }
                    onUpdateDraftEdge?.(edge.id, patch);
                  }}
                >
                  {DRAFT_EDGE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span className="muted">Direction</span>
                <select
                  id="aie-draft-edge-direction"
                  name="draftEdgeDirection"
                  style={inputStyle}
                  value={edge.direction ?? "out"}
                  onChange={(e) =>
                    onUpdateDraftEdge?.(edge.id, { direction: e.target.value as EdgeDirection })
                  }
                >
                  {DRAFT_EDGE_DIRECTIONS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span className="muted">Protocol</span>
              <input
                id="aie-draft-edge-protocol"
                name="draftEdgeProtocol"
                type="text"
                style={inputStyle}
                placeholder="HTTP, gRPC, PostgreSQL, Redis, Kafka..."
                value={edge.protocol ?? ""}
                onChange={(e) =>
                  onUpdateDraftEdge?.(edge.id, { protocol: e.target.value || undefined })
                }
              />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, alignItems: "end" }}>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  padding: "6px 0",
                  cursor: "pointer",
                }}
              >
                <input
                  id="aie-draft-edge-sync"
                  name="draftEdgeSync"
                  type="checkbox"
                  checked={effectiveSync}
                  onChange={(e) => onUpdateDraftEdge?.(edge.id, { sync: e.target.checked })}
                />
                <span>{effectiveSync ? "Synchronous" : "Async"}</span>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span className="muted">Timeout (ms)</span>
                <input
                  id="aie-draft-edge-timeout"
                  name="draftEdgeTimeoutMs"
                  type="number"
                  min={1}
                  max={300000}
                  step={1}
                  style={inputStyle}
                  placeholder="auto"
                  value={edge.timeoutMs ?? ""}
                  onChange={(e) => {
                    const parsed = parseOptionalNumber(e.target.value);
                    onUpdateDraftEdge?.(edge.id, {
                      timeoutMs:
                        parsed !== undefined && parsed > 0
                          ? Math.min(300_000, parsed)
                          : undefined,
                    });
                  }}
                />
              </label>
            </div>
            {effectiveKind === "replication" && (
              <span className="inspector-inline-hint">
                Async by default; enable for sync quorum replication.
              </span>
            )}
          </div>
          <EdgeResilienceSection
            selectionKey={`edge:${edge.id}`}
            idPrefix="draft-edge"
            resilience={edge.resilience}
            inputStyle={inputStyle}
            onResilienceChange={(resilience) =>
              onUpdateDraftEdge?.(edge.id, { resilience })
            }
          />
          {onDeleteDraftItem && (
            <button
              type="button"
              className="btn btn-sm btn-danger full-width"
              style={{ marginTop: 14, justifyContent: "center" }}
              onClick={() => onDeleteDraftItem(selectedDraft)}
            >
              Delete Edge
            </button>
          )}
          {renderCollaborationSection(edge.id)}
        </>
      );
    }

    if (selectedDraft.kind === "note") {
      const note = activeBoard.notes.find((n) => n.id === selectedDraft.id);
      if (!note) return null;
      return wrapInspector(
        <div className="inspector-header">
          <div>
            <span className="pill">Draft Note</span>
            <h3>Architectural Note</h3>
          </div>
          <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
            ×
          </button>
        </div>,
        <>
          <textarea
            id="aie-draft-note-text"
            name="draftNoteText"
            rows={5}
            style={{ ...inputStyle, resize: "vertical" }}
            value={note.text}
            onChange={(e) => onUpdateDraftNote?.(note.id, e.target.value)}
          />
          {onDeleteDraftItem && (
            <button
              type="button"
              className="btn btn-sm btn-danger full-width"
              style={{ marginTop: 12, justifyContent: "center" }}
              onClick={() => onDeleteDraftItem(selectedDraft)}
            >
              Delete Note
            </button>
          )}
        </>
      );
    }

    return null;
  };

  if (!selection) {
    const draftView = renderDraftInspector();
    if (draftView) return draftView;

    if (activeDiff && diffHeuristicsDelta) {
      const rows: Array<{ label: string; metric: HeuristicsDiffMetric }> = [
        { label: "Shared DB Tables", metric: diffHeuristicsDelta.sharedDbTables },
        { label: "Distributed Cycles", metric: diffHeuristicsDelta.distributedCycles },
        { label: "Orphan Topics / Queues", metric: diffHeuristicsDelta.orphanResources },
        { label: "Max Blast Radius", metric: diffHeuristicsDelta.maxBlastRadius },
        ...(diffHeuristicsDelta.singlePointsOfFailure &&
        (diffHeuristicsDelta.singlePointsOfFailure.before > 0 ||
          diffHeuristicsDelta.singlePointsOfFailure.after > 0)
          ? [
              {
                label: "Single Points of Failure",
                metric: diffHeuristicsDelta.singlePointsOfFailure,
              },
            ]
          : []),
        ...(diffHeuristicsDelta.hotShardRisks &&
        (diffHeuristicsDelta.hotShardRisks.before > 0 ||
          diffHeuristicsDelta.hotShardRisks.after > 0)
          ? [
              {
                label: "Hot Shard Risks",
                metric: diffHeuristicsDelta.hotShardRisks,
              },
            ]
          : []),
        ...(diffHeuristicsDelta.singleAzExposure &&
        (diffHeuristicsDelta.singleAzExposure.before > 0 ||
          diffHeuristicsDelta.singleAzExposure.after > 0)
          ? [
              {
                label: "Single-AZ Exposure",
                metric: diffHeuristicsDelta.singleAzExposure,
              },
            ]
          : []),
        ...(diffHeuristicsDelta.retryStormRisks &&
        (diffHeuristicsDelta.retryStormRisks.before > 0 ||
          diffHeuristicsDelta.retryStormRisks.after > 0)
          ? [
              {
                label: "Retry Storm Risks",
                metric: diffHeuristicsDelta.retryStormRisks,
              },
            ]
          : []),
        ...(diffHeuristicsDelta.timeoutCascades &&
        (diffHeuristicsDelta.timeoutCascades.before > 0 ||
          diffHeuristicsDelta.timeoutCascades.after > 0)
          ? [
              {
                label: "Timeout Cascades",
                metric: diffHeuristicsDelta.timeoutCascades,
              },
            ]
          : []),
        ...(diffHeuristicsDelta.dualWriteHazards &&
        (diffHeuristicsDelta.dualWriteHazards.before > 0 ||
          diffHeuristicsDelta.dualWriteHazards.after > 0)
          ? [
              {
                label: "Dual-Write Hazards",
                metric: diffHeuristicsDelta.dualWriteHazards,
              },
            ]
          : []),
        { label: "Total Findings", metric: diffHeuristicsDelta.totalFindings },
      ];
      return wrapInspector(
        <div className="inspector-header">
          <div>
            <span className="pill">Diff Comparison</span>
            <h3>
              {activeDiff.from.label} → {activeDiff.to.label}
            </h3>
          </div>
          <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
            ×
          </button>
        </div>,
        <>
          <div className="stats-grid">
            <div className="stat-card">
              <span className="stat-val" style={{ color: "var(--aine-ok-text, #047857)" }}>
                +{activeDiff.summary.addedServices + activeDiff.summary.addedResources}
              </span>
              <span className="stat-lbl">Added Nodes</span>
            </div>
            <div className="stat-card">
              <span className="stat-val" style={{ color: "var(--aine-danger-text, #b91c1c)" }}>
                −{activeDiff.summary.removedServices + activeDiff.summary.removedResources}
              </span>
              <span className="stat-lbl">Removed Nodes</span>
            </div>
            <div className="stat-card">
              <span className="stat-val mono">
                +{activeDiff.summary.addedEdges} / −{activeDiff.summary.removedEdges}
              </span>
              <span className="stat-lbl">Edges</span>
            </div>
          </div>

          <h4 style={{ marginTop: 14 }}>Architecture Delta (Heuristics)</h4>
          <ul className="edge-list">
            {rows.map(({ label, metric }) => {
              const badge = formatDeltaBadge(metric);
              return (
                <li key={label} className="edge-item">
                  <div className="edge-item-row">
                    <span>{label}</span>
                    <span className="mono" style={{ fontWeight: 700, color: badge.color }}>
                      {metric.before} → {metric.after} ({badge.text})
                    </span>
                  </div>
                </li>
              );
            })}
            {diffBreakingPointDelta && (
              <li className="edge-item">
                <div className="edge-item-row">
                  <span>Breaking Point RPS (est.)</span>
                  {(() => {
                    const b = diffBreakingPointDelta.before;
                    const a = diffBreakingPointDelta.after;
                    const bLabel = b !== null ? `${b}` : "Not reached";
                    const aLabel = a !== null ? `${a}` : "Not reached";
                    let color = "var(--muted)";
                    let deltaText = "0";
                    if (b !== null && a !== null) {
                      const d = a - b;
                      deltaText = d > 0 ? `+${d}` : `${d}`;
                      if (d > 0) color = "var(--aine-ok-text, #047857)";
                      else if (d < 0) color = "var(--aine-danger-text, #b91c1c)";
                    } else if (b !== null && a === null) {
                      color = "var(--aine-ok-text, #047857)";
                      deltaText = "↑";
                    } else if (b === null && a !== null) {
                      color = "var(--aine-danger-text, #b91c1c)";
                      deltaText = "↓";
                    }
                    return (
                      <span className="mono" style={{ fontWeight: 700, color }}>
                        {bLabel} → {aLabel} ({deltaText})
                      </span>
                    );
                  })()}
                </div>
              </li>
            )}
          </ul>
          {(activeDiff.addedServices.length > 0 ||
            activeDiff.removedServices.length > 0 ||
            activeDiff.addedContainers.length > 0 ||
            activeDiff.removedContainers.length > 0) && (
            <>
              <h4 style={{ marginTop: 14 }}>Changed Elements</h4>
              <ul className="edge-list">
                {activeDiff.addedServices.map((s) => (
                  <li key={`add-s-${s.id}`} className="edge-item">
                    <button
                      type="button"
                      className="btn-link"
                      style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", fontSize: 12, textDecoration: "none", color: "var(--text)" }}
                      onClick={() => onFocusNode?.(s.id)}
                    >
                      <span>{s.name}</span>
                      <span className="mono" style={{ color: "var(--aine-ok-text, #047857)", fontWeight: 700 }}>+ svc</span>
                    </button>
                  </li>
                ))}
                {activeDiff.removedServices.map((s) => (
                  <li key={`rem-s-${s.id}`} className="edge-item">
                    <button
                      type="button"
                      className="btn-link"
                      style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", fontSize: 12, textDecoration: "none", color: "var(--text)" }}
                      onClick={() => onFocusNode?.(s.id)}
                    >
                      <span>{s.name}</span>
                      <span className="mono" style={{ color: "var(--aine-danger-text, #b91c1c)", fontWeight: 700 }}>− svc</span>
                    </button>
                  </li>
                ))}
                {activeDiff.addedContainers.map((c) => (
                  <li key={`add-c-${c.id}`} className="edge-item">
                    <button
                      type="button"
                      className="btn-link"
                      style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", fontSize: 12, textDecoration: "none", color: "var(--text)" }}
                      onClick={() => onFocusNode?.(c.id)}
                    >
                      <span>{c.name}</span>
                      <span className="mono" style={{ color: "var(--aine-ok-text, #047857)", fontWeight: 700 }}>+ {c.kind}</span>
                    </button>
                  </li>
                ))}
                {activeDiff.removedContainers.map((c) => (
                  <li key={`rem-c-${c.id}`} className="edge-item">
                    <button
                      type="button"
                      className="btn-link"
                      style={{ width: "100%", textAlign: "left", display: "flex", justifyContent: "space-between", fontSize: 12, textDecoration: "none", color: "var(--text)" }}
                      onClick={() => onFocusNode?.(c.id)}
                    >
                      <span>{c.name}</span>
                      <span className="mono" style={{ color: "var(--aine-danger-text, #b91c1c)", fontWeight: 700 }}>− {c.kind}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="muted" style={{ marginTop: 10, fontSize: 11.5 }}>
            Click any highlighted node or edge on the canvas to inspect its details.
          </p>
        </>
      );
    }

    return wrapInspector(
      <div className="inspector-header">
        <h3>{heuristicsEnabled ? "Findings & Overview" : "Overview"}</h3>
        <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
          ×
        </button>
      </div>,
      <>
        <p className="muted">
          {dropzoneMode
            ? "Local read-only inspection — owner, protocols, findings, and blast radius."
            : "Click any service, resource, or connection to inspect telemetry, owner, protocols, and blast radius. Double-click a service to open its internal architecture."}
        </p>
        <div className="stats-grid">
          <div className="stat-card">
            <span className="stat-val">{topology.services.length}</span>
            <span className="stat-lbl">Services</span>
          </div>
          <div className="stat-card">
            <span className="stat-val">{topology.containers.length}</span>
            <span className="stat-lbl">Containers</span>
          </div>
          <div className="stat-card">
            <span className="stat-val">{topology.edges.length}</span>
            <span className="stat-lbl">Connections</span>
          </div>
        </div>
        {heuristicsEnabled && findings.length === 0 && (() => {
          const totalResources = topology.containers.reduce((acc, c) => acc + c.resources.length, 0);
          return topology.services.length > 0 && totalResources === 0 ? (
            <p className="muted" style={{ marginTop: 12 }}>
              Static YAML only captures service-to-container links. Connect OTLP telemetry or use + Connect live discovery to unlock table-level Shared DB, Orphan Topic/Queue, and runtime cycle findings.
            </p>
          ) : (
            <p className="muted" style={{ marginTop: 12 }}>
              No cross-service heuristic findings observed for the current topology.
            </p>
          );
        })()}
        {renderFindingsList(findings, "Architectural Findings")}
        {effectiveDraftMode && onUpdateBoardStatus && (
          <div style={{ marginTop: 14 }}>
            <h4>Approval Workflow</h4>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
              {(["draft", "in_review", "approved", "archived"] as BoardStatus[]).map((st) => (
                <button
                  key={st}
                  className={`btn btn-sm ${(boardStatus ?? "draft") === st ? "btn-accent" : ""}`}
                  onClick={() => onUpdateBoardStatus(st)}
                >
                  {st.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>
        )}
        {effectiveDraftMode && boardVersions && boardVersions.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <h4>Version History ({boardVersions.length})</h4>
            <ul className="edge-list">
              {boardVersions.slice(0, 8).map((v) => (
                <li key={v.id} className="edge-item">
                  <div className="edge-item-row">
                    <strong>v{v.version} · {v.status.replace("_", " ")}</strong>
                    {onRestoreBoardVersion && (
                      <button
                        className="btn btn-sm"
                        style={{ padding: "1px 6px", fontSize: 10 }}
                        onClick={() => onRestoreBoardVersion(v.id)}
                      >
                        Restore
                      </button>
                    )}
                  </div>
                  <span className="muted" style={{ fontSize: 11 }}>{v.summary || v.author || "Saved"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {renderCollaborationSection("board")}
      </>,
      "inspector-empty"
    );
  }

  const labelById = new Map<string, string>();
  for (const s of topology.services) labelById.set(s.id, s.name);
  for (const c of topology.containers) {
    labelById.set(c.id, c.name);
    for (const r of c.resources) labelById.set(r.id, `${c.name} / ${r.name}`);
  }

  if (selection.type === "service") {
    const svc = selection.service;
    const activity = getServiceActivityStatus(svc);
    const blast = computeBlastRadius(topology, svc.id);
    const relatedEdges = topology.edges.filter((e) => e.from === svc.id || e.to === svc.id);

    return wrapInspector(
      <div className="inspector-header">
        <div>
          <div className="inspector-badges">
            <span className="pill">Service</span>
            <span className={`status-badge ${activity.isActive ? "status-badge-active" : ""}`}>
              <span className="status-badge-dot" />
              {activity.label}
            </span>
          </div>
          <h3>{svc.name}</h3>
        </div>
        <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
          ×
        </button>
      </div>,
      <>

        {/* Key Runtime Telemetry: Latency & Throughput */}
        {(svc.avgLatencyMs || svc.throughput) && (
          <div className="telemetry-grid">
            <div className="telemetry-card">
              <span className="telemetry-lbl">Latency</span>
              <span className="telemetry-val mono">{formatLatency(svc.avgLatencyMs)}</span>
            </div>
            <div className="telemetry-card">
              <span className="telemetry-lbl">Throughput</span>
              <span className="telemetry-val mono">{svc.throughput || "—"}</span>
            </div>
          </div>
        )}

        <dl className="meta-list">
          <dt>Health</dt>
          <dd className="health-val">
            {staleServiceIds?.has(svc.id)
              ? "Stale (no traffic in window)"
              : svc.health || (activity.isActive ? "Healthy" : "Idle")}
          </dd>
          {svc.domain && (
            <>
              <dt>Domain</dt>
              <dd className="mono">{svc.domain}</dd>
            </>
          )}
          <dt>Owner</dt>
          <dd className="owner-meta-cell">
            {editingOwner && effectiveCanEdit && onUpdateServiceOwner ? (
              <form
                className="owner-edit-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (savingOwner) return;
                  const targetId = svc.id;
                  setSavingOwner(true);
                  try {
                    await onUpdateServiceOwner(targetId, ownerDraft.trim());
                    if (selectedServiceIdRef.current === targetId) {
                      setEditingOwner(false);
                    }
                  } catch {
                    // Keep editor open with current draft when save fails.
                  } finally {
                    if (selectedServiceIdRef.current === targetId) {
                      setSavingOwner(false);
                    }
                  }
                }}
              >
                <input
                  id="aie-service-owner"
                  name="serviceOwner"
                  type="text"
                  className="input input-sm owner-edit-input"
                  value={ownerDraft}
                  maxLength={128}
                  autoFocus
                  disabled={savingOwner}
                  placeholder="Team or owner (blank to unlock)"
                  title="Team or owner (blank to unlock)"
                  aria-label="Service owner"
                  onChange={(e) => setOwnerDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingOwner(false);
                    }
                  }}
                />
                <div className="owner-edit-actions">
                  <button type="submit" className="btn btn-sm btn-accent" disabled={savingOwner}>
                    {savingOwner ? "Saving..." : "Save"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={savingOwner}
                    onClick={() => setEditingOwner(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="owner-display-row">
                <span className="owner-display-value">{svc.owner || "Unassigned"}</span>
                {svc.ownerLocked && (
                  <span
                    className="owner-lock-pill"
                    title="Manually locked (protected from automated ingest)"
                  >
                    Manual
                  </span>
                )}
                {effectiveCanEdit && onUpdateServiceOwner && (
                  <button
                    type="button"
                    className="owner-edit-btn"
                    onClick={() => {
                      setOwnerDraft(svc.owner ?? "");
                      setEditingOwner(true);
                    }}
                  >
                    Edit
                  </button>
                )}
              </div>
            )}
          </dd>
          {svc.catalog?.tier && (
            <>
              <dt>Tier</dt>
              <dd>{svc.catalog.tier}</dd>
            </>
          )}
          {svc.catalog?.onCall && (
            <>
              <dt>On-Call</dt>
              <dd className="mono">{svc.catalog.onCall}</dd>
            </>
          )}
          {svc.language && (
            <>
              <dt>Runtime</dt>
              <dd>{[svc.language, svc.snapshotVersion].filter(Boolean).join(" · ")}</dd>
            </>
          )}
          <dt>Protocols</dt>
          <dd>
            <div className="protocol-tags">
              {blast.protocols.length > 0 ? (
                blast.protocols.map((p) => (
                  <span key={p} className="protocol-tag">
                    {p}
                  </span>
                ))
              ) : (
                <span className="muted">—</span>
              )}
            </div>
          </dd>
        </dl>

        {(() => {
          const safeRepo = safeExternalUrl(svc.catalog?.repoUrl);
          const safeRunbook = safeExternalUrl(svc.catalog?.runbookUrl);
          const safeDash = safeExternalUrl(svc.catalog?.dashboardUrl);
          const hasLinks = Boolean(safeRepo || safeRunbook || safeDash);
          if (!svc.catalog?.description && !hasLinks) return null;
          return (
            <div style={{ marginBottom: 14 }}>
              <h4>Service Catalog</h4>
              {svc.catalog?.description && (
                <p className="muted" style={{ margin: "4px 0 8px", fontSize: 12, lineHeight: 1.45 }}>
                  {svc.catalog.description}
                </p>
              )}
              {hasLinks && (
                <div className="protocol-tags">
                  {safeRepo && (
                    <a className="protocol-tag" href={safeRepo} target="_blank" rel="noopener noreferrer">
                      Repository ↗
                    </a>
                  )}
                  {safeRunbook && (
                    <a className="protocol-tag" href={safeRunbook} target="_blank" rel="noopener noreferrer">
                      Runbook ↗
                    </a>
                  )}
                  {safeDash && (
                    <a className="protocol-tag" href={safeDash} target="_blank" rel="noopener noreferrer">
                      Dashboard ↗
                    </a>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {(!dropzoneMode || svc.hasSnapshot) && (
          <div className="inspector-actions-row">
            {!dropzoneMode && (
              <button
                className={`btn ${focusTarget?.id === svc.id ? "btn-accent" : ""}`}
                onClick={() =>
                  onToggleFocus(
                    focusTarget?.id === svc.id
                      ? null
                      : { type: "service", id: svc.id, label: svc.name }
                  )
                }
              >
                {focusTarget?.id === svc.id ? "Exit Focus" : "Focus"}
              </button>
            )}

            {svc.hasSnapshot && (
              <button className="btn btn-accent" onClick={() => onOpenDrilldown(svc)}>
                Architecture →
              </button>
            )}
          </div>
        )}

        {onOpenTelemetry && (
          <div className="inspector-telemetry-shortcuts">
            <button className="btn btn-sm" onClick={() => onOpenTelemetry("traces", svc)}>
              Traces
            </button>
            <button className="btn btn-sm" onClick={() => onOpenTelemetry("logs", svc)}>
              Logs
            </button>
            <button className="btn btn-sm" onClick={() => onOpenTelemetry("errors", svc)}>
              Errors
            </button>
          </div>
        )}

        {/* Related Heuristic Findings */}
        {renderFindingsList(filterFindingsForNode(findings, svc.id), "Related Findings")}
        {renderCollaborationSection(svc.id)}

        {/* Blast Radius Section */}
        <h4>Blast Radius ({blast.totalImpactedCount} impacted)</h4>
        {blast.affectedServices.length > 0 ? (
          <ul className="edge-list">
            {blast.affectedServices.map(({ service: peer, via }) => (
              <li
                key={peer.id}
                className={`edge-item ${onSelectService ? "binding-item-clickable" : ""}`}
                onClick={() => onSelectService?.(peer)}
                title={onSelectService ? `Inspect ${peer.name}` : undefined}
              >
                <div className="edge-item-row">
                  <strong>{peer.name}</strong>
                  <span className="protocol-tag">Peer Service</span>
                </div>
                <span className="muted">via {via}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted" style={{ margin: "0 0 8px" }}>
            Isolated service (no downstream peer services via shared resources).
          </p>
        )}

        {/* Connected Resources Section */}
        <h4>Connected Resources ({relatedEdges.length})</h4>
        <ul className="edge-list">
          {relatedEdges.map((e) => {
            const peerId = e.from === svc.id ? e.to : e.from;
            const arrow = e.direction === "both" ? "⇄" : e.from === svc.id ? "→" : "←";
            const proto = inferEdgeProtocol(e);
            return (
              <li key={e.id} className="edge-item">
                <div className="edge-item-row">
                  <span>
                    {arrow} {labelById.get(peerId) ?? peerId}
                  </span>
                  <span className="protocol-tag">{proto}</span>
                </div>
                <div className="edge-item-meta mono muted">
                  <span>{e.operations?.join(", ") || "connected"}</span>
                  {(e.avgLatencyMs || e.throughput) && (
                    <span>
                      {[
                        e.avgLatencyMs ? formatLatency(e.avgLatencyMs) : null,
                        e.throughput || null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  if (selection.type === "resource") {
    const { resource, containerName } = selection;
    const relatedEdges = topology.edges.filter((e) => e.from === resource.id || e.to === resource.id);
    const blast = computeBlastRadius(topology, resource.id);
    const resourceBindings = bindings.filter((b) => b.resourceId === resource.id);
    const resourceFindings = filterFindingsForNode(findings, resource.id);

    return wrapInspector(
      <div className="inspector-header">
        <div>
          <span className="pill">{containerName} · {resource.kind}</span>
          <h3>{resource.name}</h3>
        </div>
        <button className="btn-icon" onClick={onClose} title="Hide Inspector" aria-label="Close inspector">
          ×
        </button>
      </div>,
      <>

        <dl className="meta-list">
          <dt>Protocols</dt>
          <dd>
            <div className="protocol-tags">
              {blast.protocols.map((p) => (
                <span key={p} className="protocol-tag">
                  {p}
                </span>
              ))}
            </div>
          </dd>
          <dt>Impacted</dt>
          <dd>{blast.affectedServices.length} {blast.affectedServices.length === 1 ? "service" : "services"}</dd>
        </dl>

        {!dropzoneMode && (
          <div className="inspector-actions">
            <button
              className={`btn full-width ${focusTarget?.id === resource.id ? "btn-accent" : ""}`}
              onClick={() =>
                onToggleFocus(
                  focusTarget?.id === resource.id
                    ? null
                    : { type: "resource", id: resource.id, label: `${containerName} / ${resource.name}` }
                )
              }
            >
              {focusTarget?.id === resource.id ? "Exit Subsystem Focus" : "Focus on Resource"}
            </button>
          </div>
        )}

        {renderFindingsList(resourceFindings, "Findings")}

        {/* Code Bindings (Modules & Files from Iris facts.json) */}
        {resourceBindings.length > 0 && (
          <>
            <h4>Code Bindings ({resourceBindings.length})</h4>
            <ul className="edge-list">
              {resourceBindings.map((b, idx) => {
                const targetSvc = serviceById.get(b.serviceId);
                const canOpen = Boolean(targetSvc?.hasSnapshot);
                return (
                  <li
                    key={`${b.serviceId}-${b.moduleId}-${idx}`}
                    className={`edge-item ${canOpen ? "binding-item-clickable" : ""}`}
                    onClick={() => {
                      if (targetSvc && targetSvc.hasSnapshot) {
                        onOpenDrilldown(targetSvc, b.moduleId);
                      }
                    }}
                    title={canOpen ? `Open ${b.serviceName} architecture at module ${b.moduleId}` : undefined}
                  >
                    <div className="edge-item-row">
                      <strong>{b.serviceName}</strong>
                      <span className="protocol-tag">
                        {b.operation || b.source}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: "var(--accent)" }}>
                      {b.moduleId}
                      {b.symbol ? ` · ${b.symbol}` : ""}
                    </div>
                    {b.filePath && (
                      <div className="mono muted" style={{ fontSize: 11 }}>
                        {b.filePath}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <h4>Blast Radius ({relatedEdges.length} connections)</h4>
        <ul className="edge-list">
          {relatedEdges.map((e) => {
            const peerId = e.from === resource.id ? e.to : e.from;
            return (
              <li key={e.id} className="edge-item">
                <div className="edge-item-row">
                  <span>{labelById.get(peerId) ?? peerId}</span>
                  <span className="protocol-tag">{inferEdgeProtocol(e)}</span>
                </div>
                <div className="edge-item-meta mono muted">
                  <span>{e.operations?.join(", ") || "—"}</span>
                  {(e.avgLatencyMs || e.throughput) && (
                    <span>
                      {[
                        e.avgLatencyMs ? formatLatency(e.avgLatencyMs) : null,
                        e.throughput || null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  const { edge } = selection;
  const removed = isEdgeRemoved(edge.id);
  const proto = inferEdgeProtocol(edge);
  const edgeHealth = getEdgeHealthStatus(edge);
  return wrapInspector(
    <div className="inspector-header">
      <div>
        <span className="pill">Connection · {proto}</span>
        <h3>
          {labelById.get(edge.from) ?? edge.from} → {labelById.get(edge.to) ?? edge.to}
        </h3>
      </div>
      <button className="btn-icon" onClick={onClose} title="Hide Inspector">
        ×
      </button>
    </div>,
    <>

      <div className={`edge-status-badge edge-status-${edgeHealth.status}`}>
        <span className="edge-status-dot" />
        <span>{edgeHealth.reason}</span>
      </div>

      {(edge.avgLatencyMs || edge.p95LatencyMs || edge.throughput || edge.rps || edge.errorRate !== undefined) && (
        <div className="telemetry-grid">
          <div className="telemetry-card">
            <span className="telemetry-lbl">Avg / P95 Latency</span>
            <span className="telemetry-val mono">
              {formatLatency(edge.avgLatencyMs)}
              {edge.p95LatencyMs ? ` / ${formatLatency(edge.p95LatencyMs)}` : ""}
            </span>
          </div>
          <div className="telemetry-card">
            <span className="telemetry-lbl">Rate / Errors</span>
            <span className="telemetry-val mono">
              {edge.rps ? `${edge.rps} rps` : edge.throughput || "—"}
              {edge.errorRate ? ` · ${edge.errorRate}% err` : ""}
            </span>
          </div>
        </div>
      )}

      <dl className="meta-list">
        <dt>Endpoints</dt>
        <dd style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {(() => {
            const fromSvc = serviceById.get(edge.from);
            const toSvc = serviceById.get(edge.to);
            return (
              <>
                {fromSvc && onSelectService ? (
                  <button className="btn-link" onClick={() => onSelectService(fromSvc)}>
                    {fromSvc.name}
                  </button>
                ) : (
                  <span>{labelById.get(edge.from) ?? edge.from}</span>
                )}
                <span className="muted">→</span>
                {toSvc && onSelectService ? (
                  <button className="btn-link" onClick={() => onSelectService(toSvc)}>
                    {toSvc.name}
                  </button>
                ) : (
                  <span>{labelById.get(edge.to) ?? edge.to}</span>
                )}
              </>
            );
          })()}
        </dd>
        <dt>Protocol</dt>
        <dd>{proto}</dd>
        <dt>Direction</dt>
        <dd>{edge.direction}</dd>
        <dt>Operations</dt>
        <dd className="mono">{edge.operations?.join(", ") || "—"}</dd>
        <dt>Observed spans</dt>
        <dd>
          {edge.count}
          {edge.errorCount ? ` (${edge.errorCount} errors · ${edge.errorRate ?? 0}%)` : ""}
        </dd>
        <dt>Source</dt>
        <dd>{edge.source}</dd>
      </dl>

      {onOpenTelemetry && (
        <div className="inspector-telemetry-shortcuts" style={{ marginBottom: 10 }}>
          <button
            className="btn btn-sm"
            onClick={() =>
              onOpenTelemetry("traces", serviceById.get(edge.from) ?? serviceById.get(edge.to))
            }
          >
            View Traces
          </button>
          {(edge.errorCount ?? 0) > 0 && (
            <button
              className="btn btn-sm"
              onClick={() =>
                onOpenTelemetry("errors", serviceById.get(edge.to) ?? serviceById.get(edge.from))
              }
            >
              View Errors
            </button>
          )}
        </div>
      )}

      {effectiveDraftMode && (
        <button
          className={`btn full-width ${removed ? "" : "btn-danger"}`}
          onClick={() => onToggleRemoveEdge(edge.id)}
          title="Shortcut: Delete key"
        >
          {removed ? "Restore Connection in Plan" : "Mark for Removal (Del)"}
        </button>
      )}
      {renderCollaborationSection(edge.id)}
    </>,
  );
});
InspectorPanel.displayName = "InspectorPanel";
