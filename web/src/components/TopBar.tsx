import React, { useEffect, useRef, useState } from "react";
import { MAX_BOARD_JSON_BYTES } from "../domain/boardStorage";
import type { DomainSummary, TimeWindow } from "../domain/domains";
import { getInitials } from "../domain/collaboration";
import type { AuthMe, DraftOverlay, ScrapeTargetStatus, TopologySnapshotMeta, UserFlow, Workspace } from "../domain/types";
import {
  AineLogo,
  BoardIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  MoonIcon,
  SearchIcon,
  SidebarIcon,
  SunIcon,
} from "./Icons";

export interface SearchResultItem {
  id: string;
  label: string;
  kind: "service" | "resource" | "domain";
  meta?: string;
}

interface TopBarProps {
  search: string;
  onSearchChange: (val: string) => void;
  onOpenCommandPalette?: () => void;
  onSelectMapLens?: () => void;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (name: string) => void;
  authMe: AuthMe | null;
  playgroundMode?: boolean;
  boards: DraftOverlay[];
  activeBoardId: string | null; // null = Live System (Read-Only)
  boardDirty?: boolean;
  onRenameBoard?: (boardId: string, nextName: string) => void;
  onSelectLive: () => void;
  onSelectBoard: (boardId: string) => void;
  onDuplicateLive: () => void;
  onCreateBlankBoard: () => void;
  onImportBoardJson?: (rawJson: string) => void;
  onDeleteBoard: (boardId: string) => void;
  liveRefresh: boolean;
  onToggleLiveRefresh: () => void;
  heuristicsEnabled: boolean;
  findingsCount: number;
  onToggleHeuristics: () => void;
  stressEnabled?: boolean;
  onToggleStress?: () => void;
  teamsEnabled?: boolean;
  teamsCount?: number;
  onToggleTeams?: () => void;
  scrapeStatuses: ScrapeTargetStatus[];
  onRunScrapers: () => void;
  releaseSnapshots: TopologySnapshotMeta[];
  activeDiffLabel: string | null;
  hasLiveDrift?: boolean;
  onCreateReleaseSnapshot: (label: string) => void;
  onCompareReleaseSnapshot: (snapshotId: string) => void;
  onComparePair?: (fromKey: string, toKey: string) => void;
  onDeleteReleaseSnapshot: (snapshotId: string) => void;
  onExitDiff: () => void;
  onOpenChangeFeed?: () => void;
  explorerOpen: boolean;
  onToggleExplorer: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onSeedDemo: () => void;
  onResetWorkspace: () => void;
  onUploadCompose: (yamlContent: string) => void;
  onUploadKubernetes: (yamlContent: string) => void;
  onUploadCodeowners?: (content: string) => void;
  onUploadCatalog?: (yamlContent: string) => void;
  onOpenConnect?: () => void;
  onOpenDropzone?: () => void;
  onExportPng: () => void;
  onExportSvg: () => void;
  onExportMermaid: () => void;
  timeWindow: TimeWindow;
  onTimeWindowChange: (w: TimeWindow) => void;
  showEdgeFlow: boolean;
  onToggleEdgeFlow: () => void;
  domains: DomainSummary[];
  activeDomain: string | null;
  collapsedDomains: Set<string>;
  onSelectDomain: (domain: string | null) => void;
  onToggleCollapseDomain: (domain: string) => void;
  flows: UserFlow[];
  activeFlowId: string | null;
  onSelectFlow: (flowId: string | null) => void;
  onCopyEmbedSnippet: () => void;
  onOpenTeamSettings?: () => void;
  onSignOut?: () => void;
  isEmpty?: boolean;
  isLiveEmpty?: boolean;
  isBlankBoard?: boolean;
  isBusy: boolean;
}

export const TopBar: React.FC<TopBarProps> = React.memo(({
  search,
  onSearchChange,
  onOpenCommandPalette,
  onSelectMapLens,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  authMe,
  playgroundMode = false,
  boards,
  activeBoardId,
  boardDirty = false,
  onRenameBoard,
  onSelectLive,
  onSelectBoard,
  onDuplicateLive,
  onCreateBlankBoard,
  onImportBoardJson,
  onDeleteBoard,
  liveRefresh,
  onToggleLiveRefresh,
  heuristicsEnabled,
  findingsCount,
  onToggleHeuristics,
  stressEnabled = false,
  onToggleStress,
  teamsEnabled = false,
  teamsCount = 0,
  onToggleTeams,
  scrapeStatuses,
  onRunScrapers,
  releaseSnapshots,
  activeDiffLabel,
  hasLiveDrift = false,
  onCreateReleaseSnapshot,
  onCompareReleaseSnapshot,
  onComparePair,
  onDeleteReleaseSnapshot,
  onExitDiff,
  onOpenChangeFeed,
  explorerOpen,
  onToggleExplorer,
  theme,
  onToggleTheme,
  onSeedDemo,
  onResetWorkspace,
  onUploadCompose,
  onUploadKubernetes,
  onUploadCodeowners,
  onUploadCatalog,
  onOpenConnect,
  onOpenDropzone,
  onExportPng,
  onExportSvg,
  onExportMermaid,
  timeWindow,
  onTimeWindowChange,
  showEdgeFlow,
  onToggleEdgeFlow,
  domains,
  activeDomain,
  collapsedDomains,
  onSelectDomain,
  onToggleCollapseDomain,
  flows,
  activeFlowId,
  onSelectFlow,
  onCopyEmbedSnippet,
  onOpenTeamSettings,
  onSignOut,
  isEmpty = false,
  isLiveEmpty = false,
  isBlankBoard = false,
  isBusy,
}) => {
  const [openMenu, setOpenMenu] = useState<"spaces" | "export" | "sources" | "diff" | "view" | "flows" | "user" | null>(null);
  const [snapshotLabel, setSnapshotLabel] = useState("");
  const [diffFromKey, setDiffFromKey] = useState("");
  const [diffToKey, setDiffToKey] = useState("");
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [editingBoardName, setEditingBoardName] = useState(false);
  const [boardNameDraft, setBoardNameDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const k8sInputRef = useRef<HTMLInputElement | null>(null);
  const codeownersInputRef = useRef<HTMLInputElement | null>(null);
  const catalogInputRef = useRef<HTMLInputElement | null>(null);
  const boardImportInputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);

  const canEdit = !playgroundMode && (!authMe || authMe.role === "editor" || authMe.role === "admin");
  const isAdmin = !playgroundMode && (!authMe || authMe.role === "admin");
  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const activeBoard = boards.find((b) => b.id === activeBoardId) ?? null;
  const diffOptions = [
    ...(!isLiveEmpty ? [{ key: "live", label: "Live Architecture" }] : []),
    ...boards.map((b) => ({ key: `board:${b.id}`, label: `Board: ${b.name}` })),
  ];
  const resolvedDiffFrom = diffOptions.some((o) => o.key === diffFromKey)
    ? diffFromKey
    : (diffOptions[0]?.key ?? "");
  const resolvedDiffTo = diffOptions.some((o) => o.key === diffToKey)
    ? diffToKey
    : (diffOptions.find((o) => o.key !== resolvedDiffFrom)?.key ?? diffOptions[0]?.key ?? "");
  const isMapLensActive = !heuristicsEnabled && !stressEnabled && !teamsEnabled && !activeFlowId && !activeDiffLabel;

  useEffect(() => {
    setEditingBoardName(false);
  }, [activeBoardId]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenu]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      onUploadCompose(text);
    } finally {
      e.target.value = "";
    }
  };

  const handleK8sFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      onUploadKubernetes(text);
    } finally {
      e.target.value = "";
    }
  };

  const handleCodeownersFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onUploadCodeowners) return;
    try {
      const text = await file.text();
      onUploadCodeowners(text);
    } finally {
      e.target.value = "";
    }
  };

  const handleCatalogFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onUploadCatalog) return;
    try {
      const text = await file.text();
      onUploadCatalog(text);
    } finally {
      e.target.value = "";
    }
  };

  const commitBoardRename = () => {
    if (activeBoard && onRenameBoard && boardNameDraft.trim() && boardNameDraft.trim() !== activeBoard.name) {
      onRenameBoard(activeBoard.id, boardNameDraft.trim());
    }
    setEditingBoardName(false);
  };

  const handleMapLensClick = () => {
    setOpenMenu(null);
    if (onSelectMapLens) {
      onSelectMapLens();
      return;
    }
    if (heuristicsEnabled) onToggleHeuristics();
    if (stressEnabled && onToggleStress) onToggleStress();
    if (teamsEnabled && onToggleTeams) onToggleTeams();
    if (activeFlowId) onSelectFlow(null);
    if (activeDiffLabel) onExitDiff();
  };

  const activeViewFilters =
    (activeDomain ? 1 : 0) +
    (timeWindow !== "all" ? 1 : 0) +
    (collapsedDomains.size > 0 ? 1 : 0) +
    (activeFlowId ? 1 : 0);

  const wsPrefix =
    activeWorkspace && activeWorkspace.id !== "default" ? `${activeWorkspace.name} / ` : "";

  return (
    <header className="floating-topbar" ref={barRef}>
      {/* Left Floating Island: Explorer + Brand + Space Selector + 1 Contextual CTA */}
      <div className="island island-left">
        {!isEmpty && (
          <button
            className={`btn-icon-square ${explorerOpen ? "btn-icon-square-active" : ""}`}
            onClick={onToggleExplorer}
            title={explorerOpen ? "Hide Explorer sidebar" : "Show Explorer sidebar"}
          >
            <SidebarIcon size={15} />
          </button>
        )}

        <div className="brand" title="All In Eye (AINE)">
          <AineLogo size={24} />
          <span className="brand-title">All In Eye</span>
        </div>

        <div className="island-divider" />

        {/* Space selector dropdown (Workspace + Live Read-Only + Editable Boards) */}
        <div className="dropdown">
          <button
            className="space-selector-btn"
            onClick={() => setOpenMenu((m) => (m === "spaces" ? null : "spaces"))}
            title="Switch between Live Architecture and editable Boards"
          >
            {activeBoard ? (
              <>
                <BoardIcon size={13} color="var(--accent)" />
                <span className="space-selector-label">
                  {wsPrefix}
                  {activeBoard.name}
                </span>
                <span className="space-mode-pill">
                  {activeBoard.mode === "blank" ? "Blank" : "Fork"}
                </span>
              </>
            ) : (
              <>
                <span className="live-indicator-dot" />
                <LockIcon size={12} color="var(--muted)" />
                <span className="space-selector-label">
                  {wsPrefix ? `${wsPrefix}Live` : "Live Architecture"}
                </span>
              </>
            )}
            <ChevronDownIcon size={12} color="var(--muted)" />
          </button>

          {openMenu === "spaces" && (
            <div className="dropdown-menu dropdown-menu-left" style={{ minWidth: 260 }}>
              {workspaces.length > 0 && (
                <>
                  <div className="dropdown-label">
                    Workspace{authMe?.authEnabled ? ` · ${authMe.role}` : ""}
                  </div>
                  {workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      className={`dropdown-item ${activeWorkspaceId === ws.id ? "dropdown-item-active" : ""}`}
                      onClick={() => {
                        onSelectWorkspace(ws.id);
                        setOpenMenu(null);
                      }}
                    >
                      <span>{ws.name}</span>
                      <span className="dropdown-hint">{ws.id}</span>
                    </button>
                  ))}
                  {isAdmin && (
                    <form
                      style={{ display: "flex", gap: 6, padding: "4px 8px 6px" }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!newWorkspaceName.trim()) return;
                        onCreateWorkspace(newWorkspaceName.trim());
                        setNewWorkspaceName("");
                        setOpenMenu(null);
                      }}
                    >
                      <input
                        id="aie-new-workspace-name"
                        name="newWorkspaceName"
                        type="text"
                        className="input input-sm"
                        placeholder="New workspace..."
                        value={newWorkspaceName}
                        onChange={(e) => setNewWorkspaceName(e.target.value)}
                        style={{ flex: 1, minWidth: 0 }}
                      />
                      <button type="submit" className="btn btn-sm" disabled={isBusy}>
                        +
                      </button>
                    </form>
                  )}
                  <div className="dropdown-sep" />
                </>
              )}
              <div className="dropdown-label">Live Space</div>
              <button
                className={`dropdown-item ${activeBoardId === null ? "dropdown-item-active" : ""}`}
                onClick={() => {
                  onSelectLive();
                  setOpenMenu(null);
                }}
              >
                <span className="dropdown-item-lead">
                  <span className="live-indicator-dot" />
                  <span>Live Architecture</span>
                </span>
                <span className="dropdown-hint">Read-only</span>
              </button>

              {boards.length > 0 && (
                <>
                  <div className="dropdown-sep" />
                  <div className="dropdown-label">Editable Boards ({boards.length})</div>
                  {boards.map((board) => (
                    <div
                      key={board.id}
                      className={`dropdown-item ${activeBoardId === board.id ? "dropdown-item-active" : ""}`}
                      style={{ padding: 0 }}
                    >
                      <button
                        type="button"
                        className="dropdown-item-lead"
                        style={{
                          flex: 1,
                          border: "none",
                          background: "transparent",
                          color: "inherit",
                          padding: "7px 10px",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                        onClick={() => {
                          onSelectBoard(board.id);
                          setOpenMenu(null);
                        }}
                      >
                        <BoardIcon size={13} color="var(--accent)" />
                        <span>{board.name}</span>
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          className="space-tab-close"
                          style={{ marginRight: 6 }}
                          title={`Delete board "${board.name}"`}
                          aria-label={`Delete board ${board.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`Delete board "${board.name}"?`)) {
                              onDeleteBoard(board.id);
                            }
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </>
              )}

              {canEdit && (
                <>
                  <div className="dropdown-sep" />
                  <div className="dropdown-label">Create Board</div>
                  {!isEmpty && (
                    <button
                      className="dropdown-item"
                      disabled={isBusy}
                      onClick={() => {
                        setOpenMenu(null);
                        onDuplicateLive();
                      }}
                    >
                      <span>Fork Live Architecture</span>
                      <span className="dropdown-hint">As-Is → To-Be</span>
                    </button>
                  )}
                  <button
                    className="dropdown-item"
                    disabled={isBusy}
                    onClick={() => {
                      setOpenMenu(null);
                      onCreateBlankBoard();
                    }}
                  >
                    <span>+ New Blank Board</span>
                    <span className="dropdown-hint">Scratch</span>
                  </button>
                  {onImportBoardJson && (
                    <button
                      className="dropdown-item"
                      disabled={isBusy}
                      onClick={() => {
                        setOpenMenu(null);
                        boardImportInputRef.current?.click();
                      }}
                    >
                      <span>Import Board (.json)</span>
                      <span className="dropdown-hint">JSON</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Single contextual CTA on the left island */}
        {canEdit && !activeBoard && !isEmpty && (
          <button
            className="btn btn-sm btn-accent"
            onClick={onDuplicateLive}
            disabled={isBusy}
            title="Fork Live Architecture into an isolated editable board"
          >
            <CopyIcon size={12} color="#ffffff" />
            <span>Fork</span>
          </button>
        )}

        {activeBoard && (
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {editingBoardName ? (
              <input
                id="aie-rename-board"
                name="boardName"
                className="input-sm"
                autoFocus
                style={{ width: 140 }}
                value={boardNameDraft}
                onChange={(e) => setBoardNameDraft(e.target.value)}
                onBlur={commitBoardRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitBoardRename();
                  if (e.key === "Escape") setEditingBoardName(false);
                }}
              />
            ) : (
              canEdit &&
              onRenameBoard && (
                <button
                  className="btn btn-sm"
                  style={{ padding: "4px 8px", fontSize: 11.5 }}
                  onClick={() => {
                    setBoardNameDraft(activeBoard.name);
                    setEditingBoardName(true);
                  }}
                  title="Rename this board"
                >
                  Rename
                </button>
              )
            )}
            {boardDirty && (
              <span className="unsaved-pill" title="You have unsaved changes on this board">
                • Unsaved
              </span>
            )}
          </div>
        )}
      </div>

      {/* Right Floating Island: Command Trigger + Lens Switcher + Controls + Export + Theme */}
      <div className="island island-right">
        {!isEmpty && (
          <div className="topbar-search-cluster">
            <button
              type="button"
              className="cmdk-trigger"
              onClick={onOpenCommandPalette}
              title="Open Command Palette (Cmd/Ctrl+K or /)"
              aria-label="Open Command Palette"
            >
              <SearchIcon size={13} />
              <span className="cmdk-trigger-label">Search / Commands</span>
              <kbd className="search-kbd">⌘K</kbd>
            </button>
            {search.trim().length > 0 && (
              <span className="active-search-chip" title={`Filtering canvas by "${search}"`}>
                <span className="active-search-chip-text">{search}</span>
                <button
                  type="button"
                  className="active-search-chip-clear"
                  aria-label="Clear search filter"
                  onClick={() => onSearchChange("")}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        )}

        {!isEmpty && (
          <>
            <div className="island-divider" />
            <div className="lens-switcher" role="group" aria-label="View lens">
              <button
                type="button"
                className={`lens-btn ${isMapLensActive ? "lens-btn-active" : ""}`}
                onClick={handleMapLensClick}
                title="Default architecture map view"
              >
                Map
              </button>
              <button
                type="button"
                className={`lens-btn ${heuristicsEnabled ? "lens-btn-findings-active" : ""}`}
                onClick={onToggleHeuristics}
                title="Toggle factual cross-service heuristics layer (shared tables, orphan topics, cycles, blast radius)"
              >
                <span>Findings</span>
                {findingsCount > 0 && <span className="findings-count-badge">{findingsCount}</span>}
              </button>
              {onToggleStress && (
                <button
                  type="button"
                  className={`lens-btn ${stressEnabled ? "lens-btn-stress-active" : ""}`}
                  onClick={onToggleStress}
                  title="Deterministic Visual Stress-Test & Chaos Simulator (Zero-AI)"
                >
                  Stress
                </button>
              )}
              {onToggleTeams && (
                <button
                  type="button"
                  className={`lens-btn ${teamsEnabled ? "lens-btn-teams-active" : ""}`}
                  onClick={onToggleTeams}
                  title="Team Topologies & Conway's Law overlay"
                >
                  <span>Teams</span>
                  {teamsCount > 0 && <span className="findings-count-badge">{teamsCount}</span>}
                </button>
              )}
              {!isBlankBoard && flows.length > 0 && (
                <div className="dropdown">
                  <button
                    type="button"
                    className={`lens-btn ${activeFlowId ? "lens-btn-active" : ""}`}
                    onClick={() => setOpenMenu((m) => (m === "flows" ? null : "flows"))}
                    title="Inspect step-by-step user flows"
                  >
                    <span>Flows</span>
                    <ChevronDownIcon size={11} />
                  </button>
                  {openMenu === "flows" && (
                    <div className="dropdown-menu" style={{ minWidth: 220 }}>
                      <div className="dropdown-label">User Flows ({flows.length})</div>
                      {flows.map((f) => {
                        const isPlaying = activeFlowId === f.id;
                        return (
                          <button
                            key={f.id}
                            className={`dropdown-item ${isPlaying ? "dropdown-item-active" : ""}`}
                            onClick={() => {
                              onSelectFlow(isPlaying ? null : f.id);
                              setOpenMenu(null);
                            }}
                          >
                            <span>{f.name}</span>
                            <span className="dropdown-hint">{f.steps.length} steps</span>
                          </button>
                        );
                      })}
                      {activeFlowId && (
                        <>
                          <div className="dropdown-sep" />
                          <button
                            className="dropdown-item"
                            onClick={() => {
                              onSelectFlow(null);
                              setOpenMenu(null);
                            }}
                          >
                            <span>Exit Flow</span>
                            <span className="dropdown-hint">Esc</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              {activeDiffLabel && (
                <span className="lens-btn lens-btn-diff-active">
                  <span className="lens-diff-label" title={`Diff active: ${activeDiffLabel}`}>
                    Diff
                  </span>
                  <button
                    type="button"
                    className="lens-diff-exit"
                    aria-label="Exit diff mode"
                    title="Exit Diff Mode (Esc)"
                    onClick={onExitDiff}
                  >
                    ×
                  </button>
                </span>
              )}
            </div>
          </>
        )}

        {!isEmpty && !isBlankBoard && <div className="island-divider" />}

        {!isBlankBoard && (
          <div className="dropdown">
            <button
              data-sources-trigger="true"
              className={`btn btn-sm ${liveRefresh ? "btn-live" : ""}`}
              onClick={() => setOpenMenu((m) => (m === "sources" ? null : "sources"))}
            >
              {liveRefresh && <span className="live-dot live-dot-on" style={{ marginRight: 0 }} />}
              <span>Sources</span>
              <ChevronDownIcon size={12} />
            </button>
            {openMenu === "sources" && (
              <div className="dropdown-menu" style={{ minWidth: 276 }}>
                {!playgroundMode && (
                  <>
                    {isAdmin && onOpenConnect && (
                      <>
                        <button
                          className="dropdown-item"
                          disabled={isBusy}
                          onClick={() => {
                            setOpenMenu(null);
                            onOpenConnect();
                          }}
                        >
                          <span style={{ fontWeight: 600 }}>+ Connect Infrastructure</span>
                          <span className="dropdown-hint">Live</span>
                        </button>
                        <div className="dropdown-sep" />
                      </>
                    )}
                    <button
                      className="dropdown-item"
                      disabled={isBusy || !isAdmin}
                      onClick={() => {
                        setOpenMenu(null);
                        onSeedDemo();
                      }}
                    >
                      <span>Load Demo Architecture</span>
                      <span className="dropdown-hint">Replaces</span>
                    </button>
                    <button
                      className="dropdown-item"
                      disabled={isBusy || !isAdmin || isEmpty}
                      style={{ color: "var(--danger)" }}
                      onClick={() => {
                        setOpenMenu(null);
                        onResetWorkspace();
                      }}
                    >
                      <span>Reset Workspace</span>
                      <span className="dropdown-hint">Clear</span>
                    </button>
                    <button
                      className="dropdown-item"
                      disabled={isBusy || !canEdit}
                      onClick={() => {
                        setOpenMenu(null);
                        fileInputRef.current?.click();
                      }}
                    >
                      <span>Import docker-compose.yml</span>
                      <span className="dropdown-hint">YAML</span>
                    </button>
                    <button
                      className="dropdown-item"
                      disabled={isBusy || !canEdit}
                      onClick={() => {
                        setOpenMenu(null);
                        k8sInputRef.current?.click();
                      }}
                    >
                      <span>Import Kubernetes YAML</span>
                      <span className="dropdown-hint">K8s</span>
                    </button>
                    {onUploadCodeowners && (
                      <button
                        className="dropdown-item"
                        disabled={isBusy || !canEdit}
                        onClick={() => {
                          setOpenMenu(null);
                          codeownersInputRef.current?.click();
                        }}
                      >
                        <span>Import CODEOWNERS</span>
                        <span className="dropdown-hint">OWNERS</span>
                      </button>
                    )}
                    {onUploadCatalog && (
                      <button
                        className="dropdown-item"
                        disabled={isBusy || !canEdit}
                        onClick={() => {
                          setOpenMenu(null);
                          catalogInputRef.current?.click();
                        }}
                      >
                        <span>Import Backstage catalog-info.yaml</span>
                        <span className="dropdown-hint">Catalog</span>
                      </button>
                    )}
                  </>
                )}
                {onOpenDropzone && (
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onOpenDropzone();
                    }}
                  >
                    <span>Drop Your YAML (Browser)</span>
                    <span className="dropdown-hint">Local</span>
                  </button>
                )}
                {!playgroundMode && (
                  <>
                    <div className="dropdown-sep" />
                    <button
                      className="dropdown-item"
                      onClick={() => {
                        onToggleLiveRefresh();
                        setOpenMenu(null);
                      }}
                    >
                      <span>Live Auto-Refresh (5s)</span>
                      <span className={`dropdown-pill ${liveRefresh ? "dropdown-pill-on" : ""}`}>
                        {liveRefresh ? "ON" : "OFF"}
                      </span>
                    </button>
                  </>
                )}
                {!playgroundMode && scrapeStatuses.length > 0 && (
                  <>
                    <div className="dropdown-sep" />
                    <div className="dropdown-label">Pull Scrapers ({scrapeStatuses.length})</div>
                    {scrapeStatuses.map((st) => (
                      <div key={`${st.kind}-${st.name}`} className="dropdown-item" style={{ cursor: "default" }}>
                        <span>{st.name}</span>
                        <span className="dropdown-hint">
                          {st.lastError ? "Error" : `${st.discoveredResources} res`}
                        </span>
                      </div>
                    ))}
                    <button
                      className="dropdown-item"
                      disabled={isBusy}
                      onClick={() => {
                        setOpenMenu(null);
                        onRunScrapers();
                      }}
                    >
                      <span>Run Pull Scrapers Now</span>
                      <span className="dropdown-hint">Sync</span>
                    </button>
                  </>
                )}
                <div className="dropdown-sep" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    window.alert(
                      "All In Eye (AINE) OSS\nCopyright (c) 2026 All In Eye (AINE) Contributors (HonestArchitector)\n\nLicensed under GNU AGPL v3.0 (SPDX: AGPL-3.0-only).\nProvided AS-IS, without warranty of any kind.\nFull license & notices: see LICENSE and NOTICE in the repository."
                    );
                  }}
                >
                  <span>About & License</span>
                  <span className="dropdown-hint">AGPL-3.0</span>
                </button>
              </div>
            )}
          </div>
        )}

        {!isEmpty && !isBlankBoard && (
          <>
            <div className="dropdown">
              <button
                className={`btn btn-sm ${activeViewFilters > 0 ? "btn-findings-active" : ""}`}
                onClick={() => setOpenMenu((m) => (m === "view" ? null : "view"))}
                title="Display options: Activity window, Live Traffic Flow, Domains, and User Flows"
              >
                <span>
                  {activeViewFilters > 0 ? `View · ${activeViewFilters}` : "View"}
                </span>
                <ChevronDownIcon size={12} />
              </button>
              {openMenu === "view" && (
                <div className="dropdown-menu" style={{ minWidth: 244 }}>
                  <div className="dropdown-label">Activity Window</div>
                  <div style={{ display: "flex", gap: 4, padding: "4px 8px 8px" }}>
                    {(["15m", "24h", "7d", "all"] as TimeWindow[]).map((w) => (
                      <button
                        key={w}
                        className={`btn btn-sm ${timeWindow === w ? "btn-accent" : ""}`}
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() => onTimeWindowChange(w)}
                      >
                        {w === "all" ? "All" : w}
                      </button>
                    ))}
                  </div>
                  <div className="dropdown-sep" />
                  <div className="dropdown-label">Network Links</div>
                  <button
                    className="dropdown-item"
                    onClick={() => onToggleEdgeFlow()}
                    title="Animate live network traffic edges colored by objective RED metrics (healthy / degraded / critical)"
                  >
                    <span>Live Traffic Flow</span>
                    <span className={`dropdown-pill ${showEdgeFlow ? "dropdown-pill-on" : ""}`}>
                      {showEdgeFlow ? "ON" : "OFF"}
                    </span>
                  </button>
                  {domains.length > 0 && (
                    <>
                      <div className="dropdown-sep" />
                      <div className="dropdown-label">Domains / Namespaces ({domains.length})</div>
                      {activeDomain && (
                        <button
                          className="dropdown-item"
                          onClick={() => {
                            onSelectDomain(null);
                            setOpenMenu(null);
                          }}
                        >
                          <span>← All Domains</span>
                          <span className="dropdown-hint">Reset</span>
                        </button>
                      )}
                      {domains.map((d) => {
                        const isCollapsed = collapsedDomains.has(d.name);
                        const isActive = activeDomain === d.name;
                        return (
                          <div key={d.name} className="dropdown-item" style={{ gap: 6 }}>
                            <button
                              style={{
                                flex: 1,
                                textAlign: "left",
                                background: "transparent",
                                border: "none",
                                color: "inherit",
                                cursor: "pointer",
                                padding: 0,
                                fontWeight: isActive ? 700 : 500,
                              }}
                              onClick={() => {
                                onSelectDomain(isActive ? null : d.name);
                                setOpenMenu(null);
                              }}
                              title="Drill into this domain"
                            >
                              {d.name} <span className="muted">({d.serviceCount})</span>
                            </button>
                            {!activeDomain && d.serviceCount >= 1 && (
                              <button
                                className="btn btn-sm"
                                style={{ padding: "2px 6px", fontSize: 10 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleCollapseDomain(d.name);
                                }}
                                title={isCollapsed ? "Expand domain block" : "Collapse domain into single block"}
                              >
                                {isCollapsed ? "Expand" : "Fold"}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                  {flows.length > 0 && (
                    <>
                      <div className="dropdown-sep" />
                      <div className="dropdown-label">User Flows ({flows.length})</div>
                      {flows.map((f) => {
                        const isPlaying = activeFlowId === f.id;
                        return (
                          <button
                            key={f.id}
                            className="dropdown-item"
                            onClick={() => {
                              onSelectFlow(isPlaying ? null : f.id);
                              setOpenMenu(null);
                            }}
                          >
                            <span style={{ fontWeight: isPlaying ? 700 : 500 }}>
                              {isPlaying ? "▶ " : ""}
                              {f.name}
                            </span>
                            <span className="dropdown-hint">{f.steps.length} steps</span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {(!isEmpty || boards.length > 0 || releaseSnapshots.length > 0) && (
          <div className="dropdown">
            <button
              className={`btn btn-sm ${activeDiffLabel ? "btn-findings-active" : ""}`}
              onClick={() => setOpenMenu((m) => (m === "diff" ? null : "diff"))}
              title={
                activeDiffLabel
                  ? `Comparing ${activeDiffLabel}`
                  : hasLiveDrift
                    ? "Changes observed since latest snapshot — save or compare snapshots"
                    : "Compare Live, Boards, or Release Snapshots"
              }
            >
              <span>Diff</span>
              {hasLiveDrift && !activeDiffLabel && (
                <span className="diff-drift-dot" aria-hidden="true" />
              )}
              <ChevronDownIcon size={12} />
            </button>
            {openMenu === "diff" && (
              <div className="dropdown-menu" style={{ minWidth: 274 }}>
                {onComparePair && diffOptions.length >= 2 && (
                  <>
                    <div className="dropdown-label">Compare Boards / Live</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "4px 8px 8px" }}>
                      <select
                        id="aie-diff-from"
                        name="diffFrom"
                        className="input input-sm"
                        aria-label="Diff base"
                        value={resolvedDiffFrom}
                        onChange={(e) => setDiffFromKey(e.target.value)}
                      >
                        {diffOptions.map((o) => (
                          <option key={o.key} value={o.key}>
                            From: {o.label}
                          </option>
                        ))}
                      </select>
                      <select
                        id="aie-diff-to"
                        name="diffTo"
                        className="input input-sm"
                        aria-label="Diff target"
                        value={resolvedDiffTo}
                        onChange={(e) => setDiffToKey(e.target.value)}
                      >
                        {diffOptions.map((o) => (
                          <option key={o.key} value={o.key}>
                            To: {o.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ justifyContent: "center" }}
                        disabled={!resolvedDiffFrom || !resolvedDiffTo || resolvedDiffFrom === resolvedDiffTo}
                        onClick={() => {
                          setDiffFromKey(resolvedDiffTo);
                          setDiffToKey(resolvedDiffFrom);
                        }}
                        title="Swap From and To comparison targets"
                      >
                        ⇄ Swap
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-accent"
                        style={{ justifyContent: "center" }}
                        disabled={
                          isBusy || !resolvedDiffFrom || !resolvedDiffTo || resolvedDiffFrom === resolvedDiffTo
                        }
                        onClick={() => {
                          onComparePair(resolvedDiffFrom, resolvedDiffTo);
                          setOpenMenu(null);
                        }}
                      >
                        Compare Selected
                      </button>
                      {activeBoard && !isLiveEmpty && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ justifyContent: "center" }}
                          onClick={() => {
                            onComparePair("live", `board:${activeBoard.id}`);
                            setOpenMenu(null);
                          }}
                        >
                          Live → {activeBoard.name}
                        </button>
                      )}
                    </div>
                    <div className="dropdown-sep" />
                  </>
                )}
                {canEdit && !isBlankBoard && !isLiveEmpty && (
                  <>
                    <div className="dropdown-label">Save Current Topology</div>
                    <form
                      style={{ display: "flex", gap: 6, padding: "4px 8px 8px" }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const label = snapshotLabel.trim() || `v1.${releaseSnapshots.length}.0`;
                        onCreateReleaseSnapshot(label);
                        setSnapshotLabel("");
                      }}
                    >
                      <input
                        id="aie-snapshot-label"
                        name="snapshotLabel"
                        type="text"
                        className="input input-sm"
                        placeholder={`e.g. v1.${releaseSnapshots.length}.0`}
                        value={snapshotLabel}
                        onChange={(e) => setSnapshotLabel(e.target.value)}
                        style={{ flex: 1, minWidth: 0 }}
                      />
                      <button type="submit" className="btn btn-sm btn-accent" disabled={isBusy}>
                        Save
                      </button>
                    </form>
                    <div className="dropdown-sep" />
                  </>
                )}
                {(!isLiveEmpty || releaseSnapshots.length > 0) && (
                  <>
                    <div className="dropdown-label">Compare Release → Live ({releaseSnapshots.length})</div>
                    {releaseSnapshots.length === 0 ? (
                      <div className="dropdown-item" style={{ cursor: "default", opacity: 0.7 }}>
                        <span>No saved snapshots yet</span>
                      </div>
                    ) : (
                      releaseSnapshots.map((snap) => (
                        <div key={snap.id} className="dropdown-board-row">
                          <button
                            className={`dropdown-item dropdown-board-btn ${activeDiffLabel === snap.label ? "dropdown-item-active" : ""}`}
                            onClick={() => {
                              onCompareReleaseSnapshot(snap.id);
                              setOpenMenu(null);
                            }}
                          >
                            <span>{snap.label}</span>
                            <span className="dropdown-hint">
                              {snap.servicesCount}s · {snap.edgesCount}e
                            </span>
                          </button>
                          {canEdit && (
                            <button
                              className="dropdown-delete-btn"
                              title={`Delete snapshot ${snap.label}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteReleaseSnapshot(snap.id);
                              }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </>
                )}

                {activeDiffLabel && (
                  <>
                    <div className="dropdown-sep" />
                    <button
                      className="dropdown-item"
                      onClick={() => {
                        onExitDiff();
                        setOpenMenu(null);
                      }}
                    >
                      <span>Exit Diff Mode</span>
                      <span className="dropdown-hint">Esc</span>
                    </button>
                  </>
                )}
                {onOpenChangeFeed && (
                  <>
                    <div className="dropdown-sep" />
                    <button
                      className="dropdown-item"
                      onClick={() => {
                        onOpenChangeFeed();
                        setOpenMenu(null);
                      }}
                    >
                      <span>Open Change Feed…</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <input
          id="aie-import-board-file"
          name="importBoardFile"
          ref={boardImportInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f && onImportBoardJson) {
              if (f.size > MAX_BOARD_JSON_BYTES) {
                window.alert(`Board file is too large (max ${MAX_BOARD_JSON_BYTES / (1024 * 1024)} MiB).`);
              } else {
                const text = await f.text();
                onImportBoardJson(text);
              }
            }
            e.target.value = "";
          }}
        />

        <input
          id="aie-upload-compose"
          name="composeFile"
          ref={fileInputRef}
          type="file"
          accept=".yml,.yaml"
          style={{ display: "none" }}
          onChange={handleFileChange}
        />
        <input
          id="aie-upload-k8s"
          name="k8sFile"
          ref={k8sInputRef}
          type="file"
          accept=".yml,.yaml"
          style={{ display: "none" }}
          onChange={handleK8sFileChange}
        />
        <input
          id="aie-upload-codeowners"
          name="codeownersFile"
          ref={codeownersInputRef}
          type="file"
          style={{ display: "none" }}
          onChange={handleCodeownersFileChange}
        />
        <input
          id="aie-upload-catalog"
          name="catalogFile"
          ref={catalogInputRef}
          type="file"
          accept=".yml,.yaml"
          style={{ display: "none" }}
          onChange={handleCatalogFileChange}
        />

        {!isEmpty && (
          <>
            <div className="island-divider" />

            <div className="dropdown">
              <button
                className="btn btn-sm"
                onClick={() => setOpenMenu((m) => (m === "export" ? null : "export"))}
              >
                <DownloadIcon size={13} />
                <span>Export</span>
                <ChevronDownIcon size={12} />
              </button>
              {openMenu === "export" && (
                <div className="dropdown-menu">
                  <div className="dropdown-label">Export Image & Code</div>
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onExportPng();
                    }}
                  >
                    <span>Image PNG (2x Retina)</span>
                    <span className="dropdown-hint">.png</span>
                  </button>
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onExportSvg();
                    }}
                  >
                    <span>Vector SVG</span>
                    <span className="dropdown-hint">.svg</span>
                  </button>
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onExportMermaid();
                    }}
                  >
                    <span>Copy Mermaid Code</span>
                    <span className="dropdown-hint">.mmd</span>
                  </button>
                  <div className="dropdown-sep" />
                  <div className="dropdown-label">Embed</div>
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onCopyEmbedSnippet();
                    }}
                  >
                    <span>Copy Embed Widget (iframe / SVG)</span>
                    <span className="dropdown-hint">Embed</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}

        <button
          className="btn-icon-square"
          onClick={onToggleTheme}
          title={theme === "light" ? "Switch to Technical Blueprint Dark" : "Switch to Crisp Daylight Light"}
        >
          {theme === "light" ? <MoonIcon size={15} /> : <SunIcon size={15} />}
        </button>

        {authMe?.authEnabled && authMe?.localAuthEnabled && authMe?.user && !playgroundMode && (
          <div className="dropdown">
            <button
              type="button"
              className="user-menu-chip"
              onClick={() => setOpenMenu((m) => (m === "user" ? null : "user"))}
              title={`${authMe.user.displayName || authMe.user.email} (${authMe.role})`}
              aria-label="Account menu"
            >
              <span className="user-menu-initials">
                {getInitials(authMe.user.displayName || authMe.user.email)}
              </span>
            </button>
            {openMenu === "user" && (
              <div className="dropdown-menu" style={{ minWidth: 232 }}>
                <div className="user-menu-header">
                  <div className="user-menu-name">
                    {authMe.user.displayName || authMe.user.email}
                  </div>
                  <div className="user-menu-email">{authMe.user.email}</div>
                  <span className="user-menu-role">{authMe.role}</span>
                </div>
                <div className="dropdown-sep" />
                {isAdmin && onOpenTeamSettings && (
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onOpenTeamSettings();
                    }}
                  >
                    <span>Team &amp; Invites</span>
                    <span className="dropdown-hint">Admin</span>
                  </button>
                )}
                {onSignOut && (
                  <button
                    type="button"
                    className="dropdown-item"
                    style={{ color: "var(--danger)" }}
                    onClick={() => {
                      setOpenMenu(null);
                      onSignOut();
                    }}
                  >
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
});
TopBar.displayName = "TopBar";
