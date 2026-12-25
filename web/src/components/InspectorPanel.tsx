import React, { useEffect, useRef, useState } from "react";
import { computeBlastRadius, inferEdgeProtocol } from "../domain/blastRadius";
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
import type {
  BoardComment,
  BoardStatus,
  DraftVersion,
  Edge,
  HeuristicFinding,
  Resource,
  ResourceBinding,
  Service,
  Topology,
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
  onClose: () => void;
}

function formatLatency(ms?: number): string {
  if (!ms || ms <= 0) return "—";
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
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
              type="text"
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
                className={`finding-card ${isActive ? "finding-card-active" : ""}`}
                onClick={() => onSelectFinding(isActive ? null : f.id)}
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

  if (!selection) {
    return wrapInspector(
      <div className="inspector-header">
        <h3>{heuristicsEnabled ? "Findings & Overview" : "Overview"}</h3>
        <button className="btn-icon" onClick={onClose} title="Hide Inspector">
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
        <button className="btn-icon" onClick={onClose} title="Hide Inspector">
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
        <button className="btn-icon" onClick={onClose} title="Hide Inspector">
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
};
