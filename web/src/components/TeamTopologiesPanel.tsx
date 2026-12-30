import React, { useMemo, useState } from "react";
import { sanitizeColorToken } from "../domain/boardStorage";
import {
  TEAM_INTERACTION_META,
  TEAM_KIND_META,
} from "../domain/teamTopologies";
import type { UserTeamTemplate } from "../domain/userTemplates";
import type {
  Team,
  TeamInteraction,
  TeamInteractionKind,
  TeamKind,
  TeamTopologiesFindings,
} from "../domain/types";
import { CloseIcon } from "./Icons";

export interface TeamTopologiesPanelProps {
  teams: Team[];
  interactions: TeamInteraction[];
  findings: TeamTopologiesFindings;
  serviceOptions: Array<{ id: string; name: string; owner?: string }>;
  resourceOptions: Array<{ id: string; name: string; containerName: string }>;
  theme?: "light" | "dark";
  readOnly?: boolean;
  isLocalOnly?: boolean;
  onUpsertTeam: (team: Team) => void;
  onDeleteTeam: (teamId: string) => void;
  onAddInteraction: (interaction: TeamInteraction) => void;
  onDeleteInteraction: (interactionId: string) => void;
  onSyncFromOwners?: () => void;
  onFocusNode: (nodeId: string) => void;
  onClose: () => void;
  teamTemplates?: UserTeamTemplate[];
  onSaveTeamTemplate?: (name: string) => void;
  onApplyTeamTemplate?: (tpl: UserTeamTemplate) => void;
  onDeleteTeamTemplate?: (id: string) => void;
  lassoActive?: boolean;
  onToggleLasso?: () => void;
}

type PanelTab = "teams" | "interactions" | "conway";

const TEAM_KINDS: TeamKind[] = [
  "stream-aligned",
  "platform",
  "enabling",
  "complicated-subsystem",
];

const INTERACTION_KINDS: TeamInteractionKind[] = [
  "collaboration",
  "x-as-a-service",
  "facilitating",
];

function makeId(prefix: string): string {
  return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const TeamTopologiesPanel: React.FC<TeamTopologiesPanelProps> = ({
  teams,
  interactions,
  findings,
  serviceOptions,
  resourceOptions,
  theme = "light",
  readOnly = false,
  isLocalOnly = false,
  onUpsertTeam,
  onDeleteTeam,
  onAddInteraction,
  onDeleteInteraction,
  onSyncFromOwners,
  onFocusNode,
  onClose,
  teamTemplates = [],
  onSaveTeamTemplate,
  onApplyTeamTemplate,
  onDeleteTeamTemplate,
  lassoActive = false,
  onToggleLasso,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [tab, setTab] = useState<PanelTab>("teams");
  const [confirmDeleteTeamId, setConfirmDeleteTeamId] = useState<string | null>(null);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState("");

  // Team create/edit form state
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [teamName, setTeamName] = useState("");
  const [teamKind, setTeamKind] = useState<TeamKind>("stream-aligned");
  const [teamDesc, setTeamDesc] = useState("");
  const [teamServiceIds, setTeamServiceIds] = useState<string[]>([]);
  const [teamResourceIds, setTeamResourceIds] = useState<string[]>([]);
  const [showTeamForm, setShowTeamForm] = useState(false);

  // Interaction create form state
  const [fromTeamId, setFromTeamId] = useState("");
  const [toTeamId, setToTeamId] = useState("");
  const [interactionKind, setInteractionKind] = useState<TeamInteractionKind>("x-as-a-service");
  const [interactionNotes, setInteractionNotes] = useState("");

  const hasOwners = useMemo(
    () => serviceOptions.some((s) => Boolean(s.owner?.trim())),
    [serviceOptions]
  );

  const teamById = useMemo(() => {
    const map = new Map<string, Team>();
    for (const t of teams) map.set(t.id, t);
    return map;
  }, [teams]);

  const ownerByServiceId = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of teams) {
      if (t.id === editingTeamId) continue;
      for (const sid of t.serviceIds ?? []) {
        if (!map.has(sid)) map.set(sid, t.name);
      }
    }
    return map;
  }, [teams, editingTeamId]);

  const ownerByResourceId = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of teams) {
      if (t.id === editingTeamId) continue;
      for (const rid of t.resourceIds ?? []) {
        if (!map.has(rid)) map.set(rid, t.name);
      }
    }
    return map;
  }, [teams, editingTeamId]);

  const unassignedServiceCount = useMemo(() => {
    const owned = new Set<string>();
    for (const t of teams) {
      for (const sid of t.serviceIds ?? []) owned.add(sid);
    }
    return serviceOptions.filter((s) => !owned.has(s.id)).length;
  }, [teams, serviceOptions]);

  const issueCount =
    findings.crossTeamSharedDbs.length + findings.highCrossTeamCoupling.length;

  const startNewTeam = () => {
    setEditingTeamId(null);
    setTeamName("");
    setTeamKind("stream-aligned");
    setTeamDesc("");
    setTeamServiceIds([]);
    setTeamResourceIds([]);
    setShowTeamForm(true);
  };

  const startEditTeam = (team: Team) => {
    setEditingTeamId(team.id);
    setTeamName(team.name);
    setTeamKind(team.kind);
    setTeamDesc(team.description ?? "");
    setTeamServiceIds([...(team.serviceIds ?? [])]);
    setTeamResourceIds([...(team.resourceIds ?? [])]);
    setShowTeamForm(true);
  };

  const handleSaveTeam = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = teamName.trim();
    if (!trimmed) return;
    onUpsertTeam({
      id: editingTeamId ?? makeId("team"),
      name: trimmed,
      description: teamDesc.trim() || undefined,
      kind: teamKind,
      serviceIds: teamServiceIds,
      resourceIds: teamResourceIds.length > 0 ? teamResourceIds : undefined,
    });
    setShowTeamForm(false);
    setEditingTeamId(null);
    setTeamName("");
    setTeamDesc("");
    setTeamServiceIds([]);
    setTeamResourceIds([]);
  };

  const toggleService = (id: string) => {
    setTeamServiceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleResource = (id: string) => {
    setTeamResourceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const effectiveFrom = teamById.has(fromTeamId) ? fromTeamId : (teams[0]?.id ?? "");
  const effectiveTo = teamById.has(toTeamId)
    ? toTeamId
    : (teams.find((t) => t.id !== effectiveFrom)?.id ?? "");

  const handleSaveInteraction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveFrom || !effectiveTo || effectiveFrom === effectiveTo) return;
    onAddInteraction({
      id: makeId("ti"),
      fromTeamId: effectiveFrom,
      toTeamId: effectiveTo,
      kind: interactionKind,
      notes: interactionNotes.trim() || undefined,
    });
    setInteractionNotes("");
  };

  return (
    <div
      className={`stress-panel teams-panel ${collapsed ? "stress-panel-collapsed" : ""}`}
      role="region"
      aria-label="Team Topologies & Conway's Law"
    >
      <div className="stress-panel-header">
        <div className="stress-panel-title-group">
          <span className="status-chip">
            <span
              className="status-chip-dot"
              style={{
                background:
                  issueCount > 0 ? "var(--aine-warn, #f59e0b)" : "var(--aine-ok, #10b981)",
              }}
            />
            Teams ({teams.length})
          </span>
          {isLocalOnly && (
            <span
              className="stress-edu-badge"
              title="Live-mode teams are stored only in this browser's localStorage"
            >
              Local only
            </span>
          )}
          {issueCount > 0 && (
            <span className="stress-edu-badge">
              {issueCount} Conway {issueCount === 1 ? "issue" : "issues"}
            </span>
          )}
          {unassignedServiceCount > 0 && (
            <span
              className="stress-edu-badge"
              title="Services not yet assigned to any team"
            >
              Unassigned: {unassignedServiceCount}
            </span>
          )}
        </div>

        <div className="stress-panel-actions">
          {!readOnly && onToggleLasso && (
            <button
              type="button"
              className={`btn btn-sm ${lassoActive ? "btn-accent" : ""}`}
              aria-pressed={lassoActive}
              onClick={onToggleLasso}
              title="Drag a box on the canvas to create a team from enclosed nodes"
            >
              {lassoActive ? "Cancel Lasso" : "+ Lasso Team"}
            </button>
          )}
          {(onSaveTeamTemplate || onApplyTeamTemplate) && (
            <button
              type="button"
              className={`btn btn-sm ${presetsOpen ? "btn-accent" : ""}`}
              onClick={() => setPresetsOpen((v) => !v)}
              aria-expanded={presetsOpen}
              title="Save or apply reusable Team Topologies presets"
            >
              Presets{teamTemplates.length > 0 ? ` (${teamTemplates.length})` : ""}
            </button>
          )}
          <div className="stress-mode-toggle" role="tablist" aria-label="Team Topologies tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "teams"}
              className={`stress-mode-btn ${tab === "teams" ? "active" : ""}`}
              onClick={() => setTab("teams")}
            >
              Teams
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "interactions"}
              className={`stress-mode-btn ${tab === "interactions" ? "active" : ""}`}
              onClick={() => setTab("interactions")}
            >
              Interactions ({interactions.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "conway"}
              className={`stress-mode-btn ${tab === "conway" ? "active" : ""}`}
              onClick={() => setTab("conway")}
            >
              Conway & Load{issueCount > 0 ? ` (${issueCount})` : ""}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? "Expand Team Topologies panel" : "Collapse Team Topologies panel"}
          >
            {collapsed ? "Expand" : "Collapse"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close Team Topologies"
            title="Close Teams overlay"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      {!collapsed && presetsOpen && (onSaveTeamTemplate || onApplyTeamTemplate) && (
        <div
          className="teams-section"
          style={{
            padding: "8px 12px",
            borderBottom: "1px solid var(--border)",
            background: "var(--surface-alt)",
          }}
        >
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            {onSaveTeamTemplate && (
              <>
                <input
                  id="aie-save-team-preset"
                  name="saveTeamPresetName"
                  type="text"
                  className="input input-sm"
                  placeholder="Save current teams as preset..."
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && teams.length > 0 && newPresetName.trim()) {
                      onSaveTeamTemplate(newPresetName.trim());
                      setNewPresetName("");
                    }
                  }}
                  disabled={teams.length === 0}
                  style={{ width: 220, fontSize: 11.5 }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-accent"
                  disabled={teams.length === 0 || !newPresetName.trim()}
                  onClick={() => {
                    if (!newPresetName.trim()) return;
                    onSaveTeamTemplate(newPresetName.trim());
                    setNewPresetName("");
                  }}
                >
                  Save Preset
                </button>
              </>
            )}
            {teamTemplates.length === 0 ? (
              <span className="teams-muted" style={{ fontSize: 11.5 }}>
                No saved team presets yet.
              </span>
            ) : (
              teamTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    padding: "2px 6px",
                    background: "var(--surface)",
                  }}
                >
                  <button
                    type="button"
                    className="btn-link"
                    title={tpl.description}
                    onClick={() => onApplyTeamTemplate?.(tpl)}
                    style={{ fontSize: 11.5, fontWeight: 600 }}
                  >
                    + {tpl.name}
                  </button>
                  {onDeleteTeamTemplate && (
                    <button
                      type="button"
                      className="btn-icon"
                      title={`Delete preset "${tpl.name}"`}
                      aria-label={`Delete preset ${tpl.name}`}
                      onClick={() => onDeleteTeamTemplate(tpl.id)}
                      style={{ fontSize: 13, padding: "0 2px", color: "var(--muted)" }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {!collapsed && (
        <div className="teams-panel-body">
          {tab === "teams" && (
            <div className="teams-section">
              <div className="teams-toolbar-row">
                <span className="teams-muted">{findings.summary}</span>
                {!readOnly && (
                  <div style={{ display: "flex", gap: 6 }}>
                    {onSyncFromOwners && hasOwners && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={onSyncFromOwners}
                        title="Create teams from Service.owner metadata (CODEOWNERS / Backstage)"
                      >
                        Sync from Owners
                      </button>
                    )}
                    {!showTeamForm && (
                      <button
                        type="button"
                        className="btn btn-sm btn-accent"
                        onClick={startNewTeam}
                      >
                        + Team
                      </button>
                    )}
                  </div>
                )}
              </div>

              {showTeamForm && !readOnly && (
                <form className="teams-form" onSubmit={handleSaveTeam}>
                  <div className="teams-form-row">
                    <input
                      id="aie-team-name"
                      name="teamName"
                      type="text"
                      className="teams-input"
                      autoFocus
                      aria-label="Team name"
                      placeholder="Team name (e.g. Checkout)"
                      value={teamName}
                      onChange={(e) => setTeamName(e.target.value)}
                      required
                    />
                    <select
                      id="aie-team-kind"
                      name="teamKind"
                      className="teams-select"
                      value={teamKind}
                      onChange={(e) => setTeamKind(e.target.value as TeamKind)}
                      aria-label="Team kind"
                    >
                      {TEAM_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {TEAM_KIND_META[k].label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    id="aie-team-desc"
                    name="teamDescription"
                    type="text"
                    className="teams-input"
                    placeholder="Optional description / charter"
                    value={teamDesc}
                    onChange={(e) => setTeamDesc(e.target.value)}
                  />
                  {serviceOptions.length > 0 && (
                    <div className="teams-checklist-group">
                      <div className="teams-checklist-label">Services ({teamServiceIds.length})</div>
                      <div className="teams-checklist">
                        {serviceOptions.map((svc) => {
                          const otherOwner = ownerByServiceId.get(svc.id);
                          return (
                            <label key={svc.id} className="teams-check-item">
                              <input
                                id={`aie-team-svc-${svc.id}`}
                                name="teamServiceIds"
                                type="checkbox"
                                checked={teamServiceIds.includes(svc.id)}
                                onChange={() => toggleService(svc.id)}
                              />
                              <span>
                                {svc.name}
                                {otherOwner && (
                                  <small className="teams-muted"> (owned by {otherOwner})</small>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {resourceOptions.length > 0 && (
                    <div className="teams-checklist-group">
                      <div className="teams-checklist-label">Owned Resources ({teamResourceIds.length})</div>
                      <div className="teams-checklist">
                        {resourceOptions.map((res) => {
                          const otherOwner = ownerByResourceId.get(res.id);
                          return (
                            <label key={res.id} className="teams-check-item">
                              <input
                                id={`aie-team-res-${res.id}`}
                                name="teamResourceIds"
                                type="checkbox"
                                checked={teamResourceIds.includes(res.id)}
                                onChange={() => toggleResource(res.id)}
                              />
                              <span>
                                {res.name} <small>({res.containerName})</small>
                                {otherOwner && (
                                  <small className="teams-muted"> · owned by {otherOwner}</small>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="teams-form-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowTeamForm(false)}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="btn btn-sm btn-accent">
                      {editingTeamId ? "Update Team" : "Create Team"}
                    </button>
                  </div>
                </form>
              )}

              {teams.length === 0 ? (
                !showTeamForm && (
                  <div className="teams-empty">
                    No teams defined yet. Add a team to map ownership zones and detect Conway&apos;s Law issues.
                  </div>
                )
              ) : (
                <div className="teams-list">
                  {teams.map((t) => {
                    const meta = TEAM_KIND_META[t.kind] ?? TEAM_KIND_META["stream-aligned"];
                    const accent = sanitizeColorToken(t.colorToken) ?? meta.color;
                    const linkedInteractions = interactions.filter(
                      (ti) => ti.fromTeamId === t.id || ti.toTeamId === t.id
                    ).length;
                    const isConfirming = confirmDeleteTeamId === t.id;
                    return (
                      <div key={t.id} className="teams-card">
                        <div className="teams-card-main">
                          <span className="teams-dot" style={{ background: accent }} />
                          <strong className="teams-card-name">{t.name}</strong>
                          <span
                            className="teams-kind-badge"
                            style={{
                              color: theme === "dark" ? meta.textColorDark : meta.textColorLight,
                              borderColor: accent,
                            }}
                          >
                            {meta.shortLabel}
                          </span>
                          <span className="teams-muted">
                            {(t.serviceIds ?? []).length} svc · {(t.resourceIds ?? []).length} res
                          </span>
                        </div>
                        {!readOnly && (
                          <div className="teams-card-actions">
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => startEditTeam(t)}
                            >
                              Edit
                            </button>
                            {isConfirming ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{ color: "var(--aine-danger-text, #b91c1c)", fontWeight: 700 }}
                                  onClick={() => {
                                    setConfirmDeleteTeamId(null);
                                    onDeleteTeam(t.id);
                                  }}
                                >
                                  Confirm{linkedInteractions > 0 ? ` (+${linkedInteractions})` : ""}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setConfirmDeleteTeamId(null)}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ color: "var(--aine-danger-text, #b91c1c)" }}
                                onClick={() =>
                                  linkedInteractions > 0
                                    ? setConfirmDeleteTeamId(t.id)
                                    : onDeleteTeam(t.id)
                                }
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "interactions" && (
            <div className="teams-section">
              {!readOnly && teams.length >= 2 && (
                <form className="teams-form teams-form-inline" onSubmit={handleSaveInteraction}>
                  <select
                    id="aie-ti-from"
                    name="fromTeamId"
                    className="teams-select"
                    value={effectiveFrom}
                    onChange={(e) => setFromTeamId(e.target.value)}
                    aria-label="From team"
                  >
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <span className="teams-muted">→</span>
                  <select
                    id="aie-ti-to"
                    name="toTeamId"
                    className="teams-select"
                    value={effectiveTo}
                    onChange={(e) => setToTeamId(e.target.value)}
                    aria-label="To team"
                  >
                    {teams
                      .filter((t) => t.id !== effectiveFrom)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  <select
                    id="aie-ti-kind"
                    name="interactionKind"
                    className="teams-select"
                    value={interactionKind}
                    onChange={(e) => setInteractionKind(e.target.value as TeamInteractionKind)}
                    aria-label="Interaction kind"
                  >
                    {INTERACTION_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {TEAM_INTERACTION_META[k].label}
                      </option>
                    ))}
                  </select>
                  <input
                    id="aie-ti-notes"
                    name="interactionNotes"
                    type="text"
                    className="teams-input"
                    placeholder="Contract / notes"
                    value={interactionNotes}
                    onChange={(e) => setInteractionNotes(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-sm btn-accent"
                    disabled={!effectiveFrom || !effectiveTo || effectiveFrom === effectiveTo}
                  >
                    Add
                  </button>
                </form>
              )}

              {teams.length < 2 ? (
                <div className="teams-empty">
                  Create at least 2 teams to declare inter-team interactions.
                </div>
              ) : interactions.length === 0 ? (
                <div className="teams-empty">
                  No team interactions declared yet (Collaboration, X-as-a-Service, Facilitating).
                </div>
              ) : (
                <div className="teams-list">
                  {interactions.map((ti) => {
                    const meta = TEAM_INTERACTION_META[ti.kind] ?? TEAM_INTERACTION_META["x-as-a-service"];
                    const fromName = teamById.get(ti.fromTeamId)?.name ?? ti.fromTeamId;
                    const toName = teamById.get(ti.toTeamId)?.name ?? ti.toTeamId;
                    return (
                      <div key={ti.id} className="teams-card">
                        <div className="teams-card-main">
                          <strong className="teams-card-name">
                            {fromName} → {toName}
                          </strong>
                          <span
                            className="teams-kind-badge"
                            style={{
                              color: theme === "dark" ? meta.textColorDark : meta.textColorLight,
                              borderColor: meta.color,
                            }}
                          >
                            {meta.label}
                          </span>
                          {ti.notes && <span className="teams-muted">{ti.notes}</span>}
                        </div>
                        {!readOnly && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ color: "var(--aine-danger, #ef4444)" }}
                            onClick={() => onDeleteInteraction(ti.id)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "conway" && (
            <div className="teams-section teams-conway-grid">
              <div className="teams-conway-col">
                <div className="teams-subhead">
                  Cross-Team Shared DBs ({findings.crossTeamSharedDbs.length})
                </div>
                {findings.crossTeamSharedDbs.length === 0 ? (
                  <div className="teams-empty-compact">None detected.</div>
                ) : (
                  <div className="teams-list">
                    {findings.crossTeamSharedDbs.map((db) => (
                      <button
                        key={db.resourceId}
                        type="button"
                        className="teams-finding-row"
                        onClick={() => onFocusNode(db.resourceId)}
                      >
                        <strong>
                          {db.resourceName} <small>({db.containerName})</small>
                        </strong>
                        <span className="teams-muted">
                          Shared by: {db.teamNames.join(", ")}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="teams-subhead" style={{ marginTop: 10 }}>
                  High Cross-Team Coupling ({findings.highCrossTeamCoupling.length})
                </div>
                {findings.highCrossTeamCoupling.length === 0 ? (
                  <div className="teams-empty-compact">No coupling mismatches detected.</div>
                ) : (
                  <div className="teams-list">
                    {findings.highCrossTeamCoupling.map((c) => {
                      const fromTeam = teamById.get(c.fromTeamId);
                      const toTeam = teamById.get(c.toTeamId);
                      const focusId =
                        fromTeam?.serviceIds?.[0] ??
                        toTeam?.serviceIds?.[0] ??
                        fromTeam?.resourceIds?.[0] ??
                        toTeam?.resourceIds?.[0];
                      return (
                        <button
                          key={`${c.fromTeamId}->${c.toTeamId}`}
                          type="button"
                          className="teams-finding-row"
                          disabled={!focusId}
                          onClick={() => {
                            if (focusId) onFocusNode(focusId);
                          }}
                          title={focusId ? "Click to focus involved team service on canvas" : undefined}
                        >
                          <strong>
                            {c.fromTeamName} → {c.toTeamName} ({c.syncEdgeCount} sync)
                          </strong>
                          <span className="teams-muted">{c.mismatchReason}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="teams-conway-col">
                <div className="teams-subhead">Cognitive Load (Objective Counts)</div>
                {findings.cognitiveLoad.length === 0 ? (
                  <div className="teams-empty-compact">No teams defined.</div>
                ) : (
                  <div className="teams-table-wrap">
                    <table className="teams-load-table">
                      <thead>
                        <tr>
                          <th>Team</th>
                          <th>Kind</th>
                          <th title="Assigned services">Svcs</th>
                          <th title="Owned or solely accessed resources">Res</th>
                          <th title="Outgoing + incoming cross-team edges">X-Team Deps</th>
                        </tr>
                      </thead>
                      <tbody>
                        {findings.cognitiveLoad.map((cl) => {
                          const meta = TEAM_KIND_META[cl.kind] ?? TEAM_KIND_META["stream-aligned"];
                          return (
                            <tr key={cl.teamId}>
                              <td>{cl.teamName}</td>
                              <td>{meta.shortLabel}</td>
                              <td>{cl.serviceCount}</td>
                              <td>{cl.resourceCount}</td>
                              <td>
                                {cl.activeCrossTeamDeps}
                                {cl.activeCrossTeamDeps > 0 && (
                                  <span className="teams-muted">
                                    {" "}
                                    ({cl.outgoingCrossTeamDeps}↗ {cl.incomingCrossTeamDeps}↙)
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
