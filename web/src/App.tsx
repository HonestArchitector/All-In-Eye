import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { atlasApi, setApiWorkspace } from "./api/client";
import { AtlasCanvas } from "./components/AtlasCanvas";
import { DropzoneView } from "./components/DropzoneView";
import { ExplorerSidebar } from "./components/ExplorerSidebar";
import { FlowPlayerBar } from "./components/FlowPlayerBar";
import { InspectorPanel, type Selection } from "./components/InspectorPanel";
import { ServiceDrilldown } from "./components/ServiceDrilldown";
import { TelemetryDrawer, type TelemetryTab } from "./components/TelemetryDrawer";
import { TopBar, type SearchResultItem } from "./components/TopBar";
import { autoLayoutDraftOverlay, BOARD_TEMPLATES } from "./domain/boardTemplates";
import { parseDeepLink } from "./domain/deeplink";
import { buildMergedDiffView } from "./domain/diff";
import {
  applyDomainView,
  extractDomains,
  getStaleServiceIds,
  type TimeWindow,
} from "./domain/domains";
import { exportFlowToMarkdown, getFlowHighlightSets } from "./domain/flows";
import { filterTopologyByFocus, type FocusTarget } from "./domain/focus";
import { getFindingHighlightSets } from "./domain/heuristics";
import { exportToMermaid } from "./domain/mermaid";
import type {
  AuthMe,
  BoardStatus,
  DraftContainerKind,
  DraftNode,
  DraftOverlay,
  DraftVersion,
  HeuristicFinding,
  NodePosition,
  ResourceBinding,
  ScrapeTargetStatus,
  Service,
  ServiceSnapshotResponse,
  SharedDraftView,
  TelemetrySummary,
  Topology,
  TopologyDiff,
  TopologySnapshotMeta,
  UserFlow,
  Workspace,
} from "./domain/types";
import { downloadPng2x, downloadSvg } from "./export/canvasExport";
import { isDropzoneDisabled } from "./dropzone/runDropzoneWorker";
import { computeStyle2Layout } from "./layout/style2Layout";
import { ATLAS_THEME_TOKENS } from "./theme/tokens";

const EMPTY_TOPOLOGY: Topology = {
  schemaVersion: "1.0.0",
  services: [],
  containers: [],
  edges: [],
};

const EMPTY_BOARD: DraftOverlay = {
  id: "live-readonly",
  name: "Live System",
  removedEdges: [],
  addedNodes: [],
  addedEdges: [],
  notes: [],
  positions: {},
};

const THEME_STORAGE_KEY = "aine-theme";

function loadInitialTheme(): "light" | "dark" {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

export const App: React.FC = () => {
  const [topology, setTopology] = useState<Topology>(EMPTY_TOPOLOGY);
  const [boards, setBoards] = useState<DraftOverlay[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null); // null = Live System (Read-Only)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [selection, setSelection] = useState<Selection>(null);

  const [search, setSearch] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">(loadInitialTheme);
  const [liveRefresh, setLiveRefresh] = useState(false);
  const [showEdgeFlow, setShowEdgeFlow] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("aine.edgeFlow") !== "0";
    } catch {
      return true;
    }
  });
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("all");
  const [activeDomain, setActiveDomain] = useState<string | null>(null);
  const [collapsedDomains, setCollapsedDomains] = useState<Set<string>>(() => new Set());
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [heuristicsEnabled, setHeuristicsEnabled] = useState(false);
  const [findings, setFindings] = useState<HeuristicFinding[]>([]);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [bindings, setBindings] = useState<ResourceBinding[]>([]);
  const [scrapeStatuses, setScrapeStatuses] = useState<ScrapeTargetStatus[]>([]);
  const [releaseSnapshots, setReleaseSnapshots] = useState<TopologySnapshotMeta[]>([]);
  const [activeDiff, setActiveDiff] = useState<TopologyDiff | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() => {
    const initial = parseDeepLink(window.location.search).workspace || "default";
    setApiWorkspace(initial);
    return initial;
  });
  const [authMe, setAuthMe] = useState<AuthMe | null>(null);
  const [sharedView, setSharedView] = useState<SharedDraftView | null>(null);
  const [flows, setFlows] = useState<UserFlow[]>([]);
  const [activeFlowId, setActiveFlowId] = useState<string | null>(null);
  const [flowStepIndex, setFlowStepIndex] = useState(0);
  const [boardVersions, setBoardVersions] = useState<DraftVersion[]>([]);
  const embedMode = useMemo(() => Boolean(parseDeepLink(window.location.search).embed), []);
  const dropzoneDisabled = isDropzoneDisabled(window.location.search);
  const [dropzoneMode, setDropzoneMode] = useState<boolean>(() => {
    const link = parseDeepLink(window.location.search);
    return Boolean(link.dropzone);
  });
  const deepLinkAppliedRef = useRef(false);
  const initialDemoRedirectRef = useRef(false);
  const activeWorkspaceIdRef = useRef(activeWorkspaceId);
  activeWorkspaceIdRef.current = activeWorkspaceId;

  const [drilldownService, setDrilldownService] = useState<Service | null>(null);
  const [drilldownModuleId, setDrilldownModuleId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<ServiceSnapshotResponse | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const [isBusy, setIsBusy] = useState(false);
  const [savingBoard, setSavingBoard] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const loadGenRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const loadAll = useCallback(async () => {
    if (dropzoneMode) return;
    const gen = ++loadGenRef.current;
    const link = parseDeepLink(window.location.search);
    if (link.share) {
      try {
        const view = await atlasApi.getSharedDraft(link.share);
        if (gen !== loadGenRef.current) return;
        setSharedView(view);
        setTopology(view.topology);
        setBoards([]);
        setActiveBoardId(null);
        setTelemetrySummary(null);
        return;
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        showToast(`Shared plan unavailable: ${(err as Error).message}`);
      }
    }
    if (gen !== loadGenRef.current) return;
    setSharedView(null);

    try {
      const [topo, drafts, heuristics, codeBindings, scrapers, relSnaps, wsList, me, flowList, teleSummary] =
        await Promise.all([
          atlasApi.getTopology(),
          atlasApi.listDrafts(),
          atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
          atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
          atlasApi.getScrapeStatus().catch(() => [] as ScrapeTargetStatus[]),
          atlasApi.listTopologySnapshots().catch(() => [] as TopologySnapshotMeta[]),
          atlasApi.listWorkspaces().catch(() => [] as Workspace[]),
          atlasApi.getAuthMe().catch(() => null as AuthMe | null),
          atlasApi.listFlows().catch(() => [] as UserFlow[]),
          atlasApi.getTelemetrySummary().catch(() => null as TelemetrySummary | null),
        ]);
      if (gen !== loadGenRef.current) return;
      if (!initialDemoRedirectRef.current) {
        initialDemoRedirectRef.current = true;
        if (
          !link.workspace &&
          activeWorkspaceIdRef.current === "default" &&
          topo.services.length === 0 &&
          topo.containers.length === 0 &&
          wsList.some((w) => w.id === "demo")
        ) {
          setApiWorkspace("demo");
          activeWorkspaceIdRef.current = "demo";
          setActiveWorkspaceId("demo");
          void loadAll();
          return;
        }
      }
      setTopology(topo);
      setBoards(drafts);
      setFindings(heuristics);
      setBindings(codeBindings);
      setScrapeStatuses(scrapers);
      setReleaseSnapshots(relSnaps);
      setWorkspaces(wsList);
      setAuthMe(me);
      setFlows(flowList);
      setTelemetrySummary(teleSummary);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      showToast(`Failed to load topology: ${(err as Error).message}`);
    }
  }, [dropzoneMode, showToast]);

  const enterDropzoneMode = useCallback(() => {
    if (isDropzoneDisabled(window.location.search)) {
      showToast("Local Dropzone is disabled by configuration (?dropzone=0).");
      return;
    }
    setActiveBoardId(null);
    setLiveRefresh(false);
    setDropzoneMode(true);
    const url = new URL(window.location.href);
    url.searchParams.set("dropzone", "1");
    url.searchParams.delete("mode");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [showToast]);

  const exitDropzoneMode = useCallback(() => {
    setDropzoneMode(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("dropzone");
    url.searchParams.delete("mode");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, []);

  useEffect(() => {
    if (dropzoneMode) return;
    void loadAll();
  }, [dropzoneMode, loadAll]);

  useEffect(() => {
    if (!liveRefresh || dropzoneMode) return;
    const id = window.setInterval(() => {
      const gen = loadGenRef.current;
      void Promise.all([
        atlasApi.getTopology(),
        atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
        atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
        atlasApi.getTelemetrySummary().catch(() => null as TelemetrySummary | null),
      ])
        .then(([topo, heuristics, codeBindings, teleSummary]) => {
          if (gen !== loadGenRef.current) return;
          setTopology(topo);
          setFindings(heuristics);
          setBindings(codeBindings);
          if (teleSummary) setTelemetrySummary(teleSummary);
        })
        .catch(() => {});
    }, 5000);
    return () => window.clearInterval(id);
  }, [dropzoneMode, liveRefresh]);

  useEffect(() => {
    if (dropzoneMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "/" && !inInput && !drilldownService) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === "Escape") {
        if (drilldownService || inInput) return;
        if (activeDiff) {
          setActiveDiff(null);
          return;
        }
        if (focusTarget) {
          setFocusTarget(null);
          return;
        }
        if (selection) {
          setSelection(null);
          if (!heuristicsEnabled) {
            setInspectorOpen(false);
          }
        }
        return;
      }

      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !inInput &&
        activeBoardId !== null &&
        selection?.type === "edge"
      ) {
        e.preventDefault();
        const edgeId = selection.edge.id;
        setBoards((prev) =>
          prev.map((b) => {
            if (b.id !== activeBoardId) return b;
            const exists = b.removedEdges.includes(edgeId);
            return {
              ...b,
              removedEdges: exists
                ? b.removedEdges.filter((id) => id !== edgeId)
                : [...b.removedEdges, edgeId],
            };
          })
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dropzoneMode, activeDiff, focusTarget, selection, heuristicsEnabled, drilldownService, activeBoardId]);

  const activeBoard = useMemo(
    () => boards.find((b) => b.id === activeBoardId) ?? null,
    [boards, activeBoardId]
  );

  const mergedDiffView = useMemo(
    () => (activeDiff ? buildMergedDiffView(activeDiff) : null),
    [activeDiff]
  );

  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerHeight : 900
  );
  const clampTelemetryHeight = useCallback((raw: number, vh?: number) => {
    const h = vh ?? (typeof window !== "undefined" ? window.innerHeight : 900);
    const maxH = Math.max(260, Math.min(h - 92, Math.round(h * 0.82)));
    return Math.max(220, Math.min(maxH, Math.round(raw)));
  }, []);
  const [telemetryHeight, setTelemetryHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("aine.telemetryHeight"));
      if (Number.isFinite(saved) && saved >= 220) {
        const h = typeof window !== "undefined" ? window.innerHeight : 900;
        const maxH = Math.max(260, Math.min(h - 92, Math.round(h * 0.82)));
        return Math.max(220, Math.min(maxH, Math.round(saved)));
      }
    } catch {
      // ignore storage errors
    }
    return 360;
  });
  const handleTelemetryHeightChange = useCallback(
    (next: number) => {
      const clamped = clampTelemetryHeight(next);
      setTelemetryHeight(clamped);
      try {
        localStorage.setItem("aine.telemetryHeight", String(clamped));
      } catch {
        // ignore storage errors
      }
    },
    [clampTelemetryHeight]
  );
  useEffect(() => {
    const onWinResize = () => {
      const vh = window.innerHeight;
      setViewportHeight(vh);
      setTelemetryHeight((prev) => clampTelemetryHeight(prev, vh));
    };
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, [clampTelemetryHeight]);
  const [telemetryTab, setTelemetryTab] = useState<TelemetryTab>("traces");
  const [telemetrySummary, setTelemetrySummary] = useState<TelemetrySummary | null>(null);
  const [highlightedTraceId, setHighlightedTraceId] = useState<string | null>(null);
  const [highlightedTraceNodes, setHighlightedTraceNodes] = useState<string[]>([]);

  const [boardPast, setBoardPast] = useState<DraftOverlay[]>([]);
  const [boardFuture, setBoardFuture] = useState<DraftOverlay[]>([]);
  const [boardDirty, setBoardDirty] = useState(false);
  const [centerNodeRequest, setCenterNodeRequest] = useState<{ id: string; seq: number } | null>(null);
  const dragStartBoardRef = useRef<DraftOverlay | null>(null);
  const onboardingComposeRef = useRef<HTMLInputElement | null>(null);
  const onboardingK8sRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setBoardPast([]);
    setBoardFuture([]);
    setBoardDirty(false);
    dragStartBoardRef.current = null;
  }, [activeBoardId]);

  const confirmLeaveDirtyBoard = useCallback(() => {
    if (!activeBoardId || !boardDirty) return true;
    return window.confirm("You have unsaved changes on this board. Leave without saving?");
  }, [activeBoardId, boardDirty]);

  const isReadOnly = activeBoard === null || activeDiff !== null || sharedView !== null || embedMode;
  const currentDraft = sharedView ? sharedView.draft : (activeBoard ?? EMPTY_BOARD);
  const showDraftOverlay = !isReadOnly || sharedView !== null;

  const updateActiveBoard = useCallback(
    (updater: (board: DraftOverlay) => DraftOverlay, recordHistory = true) => {
      if (!activeBoardId) return;
      setBoards((prev) =>
        prev.map((b) => {
          if (b.id !== activeBoardId) return b;
          const next = updater(b);
          if (next !== b) {
            setBoardDirty(true);
            if (recordHistory) {
              setBoardPast((p) => (p.length >= 50 ? [...p.slice(1), b] : [...p, b]));
              setBoardFuture([]);
            } else if (!dragStartBoardRef.current) {
              dragStartBoardRef.current = b;
            }
          }
          return next;
        })
      );
    },
    [activeBoardId]
  );

  const handleCommitMove = useCallback(() => {
    const start = dragStartBoardRef.current;
    if (!start) return;
    dragStartBoardRef.current = null;
    setBoardPast((p) => (p.length >= 50 ? [...p.slice(1), start] : [...p, start]));
    setBoardFuture([]);
  }, []);

  const handleUndoBoard = useCallback(() => {
    if (!activeBoardId || boardPast.length === 0) return;
    const previous = boardPast[boardPast.length - 1];
    setBoardPast((p) => p.slice(0, -1));
    setBoards((prev) =>
      prev.map((b) => {
        if (b.id !== activeBoardId) return b;
        setBoardFuture((f) => [b, ...f]);
        return previous;
      })
    );
  }, [activeBoardId, boardPast]);

  const handleRedoBoard = useCallback(() => {
    if (!activeBoardId || boardFuture.length === 0) return;
    const next = boardFuture[0];
    setBoardFuture((f) => f.slice(1));
    setBoards((prev) =>
      prev.map((b) => {
        if (b.id !== activeBoardId) return b;
        setBoardPast((p) => [...p, b]);
        return next;
      })
    );
  }, [activeBoardId, boardFuture]);

  const effectiveTopology =
    currentDraft.mode === "blank"
      ? EMPTY_TOPOLOGY
      : mergedDiffView
        ? mergedDiffView.topology
        : topology;

  const domainSummaries = useMemo(
    () => extractDomains(effectiveTopology.services),
    [effectiveTopology.services]
  );

  const staleServiceIds = useMemo(
    () => getStaleServiceIds(effectiveTopology.services, timeWindow),
    [effectiveTopology.services, timeWindow]
  );

  const domainFilteredTopology = useMemo(
    () => applyDomainView(effectiveTopology, { activeDomain, collapsedDomains }),
    [effectiveTopology, activeDomain, collapsedDomains]
  );

  const visibleTopology = useMemo(
    () => filterTopologyByFocus(domainFilteredTopology, focusTarget),
    [domainFilteredTopology, focusTarget]
  );

  const handleToggleCollapseDomain = useCallback((domainName: string) => {
    setCollapsedDomains((prev) => {
      const next = new Set(prev);
      if (next.has(domainName)) {
        next.delete(domainName);
      } else {
        next.add(domainName);
      }
      return next;
    });
  }, []);

  // Live System always uses automatic clean layout (zero drift from accidental drags).
  // Editable Boards and Shared Plans use their own isolated `positions` map.
  const activePositions = useMemo(
    () => (sharedView?.draft.positions ? sharedView.draft.positions : activeBoard?.positions ? activeBoard.positions : {}),
    [activeBoard, sharedView]
  );

  const layout = useMemo(
    () => computeStyle2Layout(visibleTopology, activePositions, expandedGroups),
    [visibleTopology, activePositions, expandedGroups]
  );

  useEffect(() => {
    if (dropzoneMode || !activeBoardId) {
      setBoardVersions([]);
      return;
    }
    void atlasApi
      .listDraftVersions(activeBoardId)
      .then(setBoardVersions)
      .catch(() => setBoardVersions([]));
  }, [activeBoardId, dropzoneMode]);

  const activeFlow = useMemo(
    () => flows.find((f) => f.id === activeFlowId) ?? null,
    [flows, activeFlowId]
  );

  const findingHighlights = useMemo(
    () => getFindingHighlightSets(findings, heuristicsEnabled, activeFindingId),
    [findings, heuristicsEnabled, activeFindingId]
  );

  const flowHighlights = useMemo(
    () => getFlowHighlightSets(activeFlow, flowStepIndex),
    [activeFlow, flowStepIndex]
  );

  const combinedHighlightedNodes = useMemo(() => {
    const out = new Set<string>(findingHighlights.nodeIds);
    for (const id of flowHighlights.nodeIds) out.add(id);
    for (const id of highlightedTraceNodes) out.add(id);
    return out;
  }, [findingHighlights.nodeIds, flowHighlights.nodeIds, highlightedTraceNodes]);

  const combinedHighlightedEdges = useMemo(() => {
    const out = new Set<string>(findingHighlights.edgeIds);
    for (const id of flowHighlights.edgeIds) out.add(id);
    return out;
  }, [findingHighlights.edgeIds, flowHighlights.edgeIds]);

  const handleCreateBlankBoard = async () => {
    const nextIndex = boards.length + 1;
    const newBoard: DraftOverlay = {
      id: `board-${Date.now()}`,
      name: `Blank Board ${nextIndex}`,
      mode: "blank",
      removedEdges: [],
      addedContainers: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
    };
    setBoards((prev) => [...prev, newBoard]);
    setActiveBoardId(newBoard.id);
    setActiveDiff(null);
    setFocusTarget(null);
    setSelection(null);
    try {
      const saved = await atlasApi.saveDraft(newBoard);
      setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
      showToast(`Created blank board: ${saved.name} — double-click or use left palette`);
    } catch (err) {
      showToast(`Created locally (save failed: ${(err as Error).message})`);
    }
  };

  const handleDuplicateLive = async () => {
    const nextIndex = boards.length + 1;
    const newBoard: DraftOverlay = {
      id: `board-${Date.now()}`,
      name: `Board ${nextIndex}`,
      removedEdges: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
    };
    setBoards((prev) => [...prev, newBoard]);
    setActiveBoardId(newBoard.id);
    try {
      const saved = await atlasApi.saveDraft(newBoard);
      setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
      showToast(`Created editable duplicate: ${saved.name}`);
    } catch (err) {
      showToast(`Created locally (save failed: ${(err as Error).message})`);
    }
  };

  const handleDeleteBoard = async (boardId: string) => {
    setBoards((prev) => prev.filter((b) => b.id !== boardId));
    if (activeBoardId === boardId) {
      setActiveBoardId(null);
    }
    try {
      await atlasApi.deleteDraft(boardId);
      showToast("Board deleted");
    } catch {
      // ignore if board was never persisted
    }
  };

  const handleMoveNode = useCallback(
    (id: string, pos: NodePosition) => {
      updateActiveBoard(
        (b) => ({
          ...b,
          positions: { ...(b.positions ?? {}), [id]: pos },
        }),
        false
      );
    },
    [updateActiveBoard]
  );

  const handleRenameBoard = (boardId: string, nextName: string) => {
    if (boardId !== activeBoardId) return;
    updateActiveBoard((b) => ({ ...b, name: nextName }));
    showToast(`Renamed board to "${nextName}"`);
  };

  const handleResetBoardPositions = () => {
    updateActiveBoard((b) => ({ ...b, positions: {} }));
    showToast("Reset node positions on this board");
  };

  const refreshDerived = useCallback(async () => {
    const [heuristics, codeBindings] = await Promise.all([
      atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
      atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
    ]);
    setFindings(heuristics);
    setBindings(codeBindings);
  }, []);

  const handleSeedDemo = async () => {
    if (
      (topology.services.length > 0 || topology.containers.length > 0) &&
      !window.confirm(
        "Load Demo Architecture? This will replace all existing services and edges in the current workspace."
      )
    ) {
      return;
    }
    setIsBusy(true);
    try {
      const topo = await atlasApi.seedDemo();
      setTopology(topo);
      await refreshDerived();
      setSelection(null);
      setFocusTarget(null);
      setActiveBoardId(null);
      showToast("Loaded demo architecture (Service A, Service B, Redis, Kafka, PostgreSQL)");
    } catch (err) {
      showToast(`Error: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleResetWorkspace = async () => {
    if (
      !window.confirm(
        "Reset workspace? This will permanently clear all services, containers, edges, and live telemetry in the current workspace."
      )
    ) {
      return;
    }
    setIsBusy(true);
    try {
      await atlasApi.resetTopology();
      setTopology(EMPTY_TOPOLOGY);
      setSelection(null);
      setFocusTarget(null);
      setActiveBoardId(null);
      setTelemetrySummary(null);
      setHighlightedTraceId(null);
      setHighlightedTraceNodes([]);
      await refreshDerived();
      showToast("Workspace cleared");
    } catch (err) {
      showToast(`Reset failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUploadCompose = async (yamlContent: string) => {
    setIsBusy(true);
    try {
      const topo = await atlasApi.ingestCompose(yamlContent);
      setTopology(topo);
      await refreshDerived();
      setSelection(null);
      setFocusTarget(null);
      setActiveBoardId(null);
      showToast("Imported docker-compose.yml topology");
    } catch (err) {
      showToast(`Import failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUploadKubernetes = async (yamlContent: string) => {
    setIsBusy(true);
    try {
      const topo = await atlasApi.ingestKubernetes(yamlContent);
      setTopology(topo);
      await refreshDerived();
      setSelection(null);
      setFocusTarget(null);
      setActiveBoardId(null);
      showToast("Imported Kubernetes YAML topology");
    } catch (err) {
      showToast(`Kubernetes import failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUploadCodeowners = async (content: string) => {
    setIsBusy(true);
    try {
      const res = await atlasApi.ingestCodeowners(content);
      setTopology(res.topology);
      setSelection((prev) => {
        if (prev?.type !== "service") return prev;
        const fresh = res.topology.services.find((s) => s.id === prev.service.id);
        return fresh ? { type: "service", service: fresh } : prev;
      });
      await refreshDerived();
      if (res.updated === 0 && res.skippedLocked > 0) {
        showToast(
          `All ${res.skippedLocked} matched service${res.skippedLocked === 1 ? " has a" : "s have"} locked owner${res.skippedLocked === 1 ? "" : "s"}`
        );
      } else if (res.updated > 0) {
        const suffix = res.skippedLocked > 0 ? `, ${res.skippedLocked} locked skipped` : "";
        showToast(
          `Updated owners for ${res.updated} service${res.updated === 1 ? "" : "s"} from CODEOWNERS${suffix}`
        );
      } else {
        showToast("No services matched CODEOWNERS rules");
      }
    } catch (err) {
      showToast(`CODEOWNERS import failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUploadCatalog = async (yamlContent: string) => {
    setIsBusy(true);
    try {
      const res = await atlasApi.ingestCatalog(yamlContent);
      setTopology(res.topology);
      setSelection((prev) => {
        if (prev?.type !== "service") return prev;
        const fresh = res.topology.services.find((s) => s.id === prev.service.id);
        return fresh ? { type: "service", service: fresh } : prev;
      });
      await refreshDerived();
      showToast(
        res.imported > 0
          ? `Imported ${res.imported} Backstage component${res.imported === 1 ? "" : "s"}`
          : "No Backstage Component entities found"
      );
    } catch (err) {
      showToast(`Catalog import failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUpdateServiceOwner = async (serviceId: string, owner: string) => {
    try {
      const updated = await atlasApi.updateServiceOwner(serviceId, owner);
      setTopology((prev) => ({
        ...prev,
        services: prev.services.map((s) => (s.id === updated.id ? updated : s)),
      }));
      setSelection((prev) =>
        prev && prev.type === "service" && prev.service.id === updated.id
          ? { type: "service", service: updated }
          : prev
      );
      showToast(updated.owner ? "Owner updated" : "Owner cleared and unlocked");
    } catch (err) {
      showToast(`Owner update failed: ${(err as Error).message}`);
      throw err;
    }
  };

  const handleSelectWorkspace = async (workspaceId: string) => {
    setApiWorkspace(workspaceId);
    activeWorkspaceIdRef.current = workspaceId;
    setActiveWorkspaceId(workspaceId);
    setActiveBoardId(null);
    setActiveDiff(null);
    setFocusTarget(null);
    setSelection(null);
    setTelemetrySummary(null);
    await loadAll();
    showToast(`Switched workspace: ${workspaceId}`);
  };

  const handleCreateWorkspace = async (name: string) => {
    setIsBusy(true);
    try {
      const created = await atlasApi.createWorkspace(name);
      setWorkspaces((prev) => [...prev, created]);
      setApiWorkspace(created.id);
      activeWorkspaceIdRef.current = created.id;
      setActiveWorkspaceId(created.id);
      setActiveBoardId(null);
      setActiveDiff(null);
      setFocusTarget(null);
      setSelection(null);
      setTelemetrySummary(null);
      await loadAll();
      showToast(`Created workspace: ${created.name}`);
    } catch (err) {
      showToast(`Workspace creation failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleShareBoard = async () => {
    if (!activeBoard) return;
    setSavingBoard(true);
    try {
      const { shareToken: _st, isShared: _is, ...cleanBoard } = activeBoard;
      await atlasApi.saveDraft(cleanBoard);
      const res = await atlasApi.shareDraft(activeBoard.id);
      const boardWithOneTimeToken: DraftOverlay = {
        ...res.draft,
        isShared: true,
        shareToken: res.shareToken,
      };
      setBoards((prev) => prev.map((b) => (b.id === boardWithOneTimeToken.id ? boardWithOneTimeToken : b)));
      const fullUrl = `${window.location.origin}${res.shareUrl}`;
      void navigator.clipboard?.writeText(fullUrl).catch(() => {});
      showToast("Read-only share link created & copied");
    } catch (err) {
      showToast(`Share failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  };

  const handleRevokeShareBoard = async () => {
    if (!activeBoard) return;
    setSavingBoard(true);
    try {
      const res = await atlasApi.revokeDraftShare(activeBoard.id);
      setBoards((prev) => prev.map((b) => (b.id === res.draft.id ? res.draft : b)));
      showToast("Share link revoked");
    } catch (err) {
      showToast(`Revoke failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  };

  const handleExitSharedView = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("share");
    window.history.replaceState({}, "", url.pathname + url.search);
    setSharedView(null);
    void loadAll();
  };

  const handleToggleExpandGroup = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const handleToggleRemoveEdge = (edgeId: string) => {
    updateActiveBoard((prev) => {
      const exists = prev.removedEdges.includes(edgeId);
      return {
        ...prev,
        removedEdges: exists
          ? prev.removedEdges.filter((id) => id !== edgeId)
          : [...prev.removedEdges, edgeId],
      };
    });
  };

  const handleAddDraftEdge = (from: string, to: string, label: string) => {
    const id = `draft:edge:${Date.now()}`;
    updateActiveBoard((prev) => ({
      ...prev,
      addedEdges: [...prev.addedEdges, { id, from, to, label: label || undefined }],
    }));
  };

  const handleSaveBoard = async () => {
    if (!activeBoard) return;
    setSavingBoard(true);
    try {
      const { shareToken: _st, isShared: _is, ...cleanBoard } = activeBoard;
      const saved = await atlasApi.saveDraft(cleanBoard);
      setBoards((prev) => prev.map((b) => (b.id === saved.id ? saved : b)));
      setBoardDirty(false);
      showToast(`Saved board "${saved.name}"`);
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  };

  const handleAddDraftNodeAt = (
    name: string,
    kind: DraftNode["kind"],
    x: number,
    y: number,
    containerId?: string
  ) => {
    const id = `draft:node:${Date.now()}`;
    updateActiveBoard((prev) => ({
      ...prev,
      addedNodes: [...prev.addedNodes, { id, name, kind, containerId, x, y }],
    }));
  };

  const handleAddDraftContainerAt = (name: string, kind: DraftContainerKind, x: number, y: number) => {
    const id = `draft:cont:${Date.now()}`;
    updateActiveBoard((prev) => ({
      ...prev,
      addedContainers: [...(prev.addedContainers ?? []), { id, name, kind, x, y, w: 240, h: 128 }],
    }));
  };

  const handleAddDraftNoteAt = (text: string, x: number, y: number) => {
    const id = `draft:note:${Date.now()}`;
    updateActiveBoard((prev) => ({
      ...prev,
      notes: [...prev.notes, { id, text, x, y }],
    }));
  };

  const handleAutoLayoutBoard = () => {
    updateActiveBoard((prev) => autoLayoutDraftOverlay(prev));
    showToast("Auto-aligned board layout");
  };

  const handleInsertTemplate = (templateId: string) => {
    const tpl = BOARD_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const suffix = String(Date.now()).slice(-5);
    const offsetY = 80 + (currentDraft.addedNodes.length % 4) * 32;
    const built = tpl.build(80, offsetY, suffix);
    updateActiveBoard((prev) => ({
      ...prev,
      addedContainers: [...(prev.addedContainers ?? []), ...built.containers],
      addedNodes: [...prev.addedNodes, ...built.nodes],
      addedEdges: [...prev.addedEdges, ...built.edges],
    }));
    showToast(`Inserted template: ${tpl.name}`);
  };

  const handleClearBoard = () => {
    updateActiveBoard((prev) => ({
      ...prev,
      removedEdges: [],
      addedContainers: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
    }));
    showToast("Board edits cleared");
  };

  const handleRunScrapers = async () => {
    setIsBusy(true);
    try {
      const res = await atlasApi.runScrapers();
      setScrapeStatuses(res.statuses);
      setTopology(res.topology);
      const [heuristics, codeBindings] = await Promise.all([
        atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
        atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
      ]);
      setFindings(heuristics);
      setBindings(codeBindings);
      showToast(`Pull scrapers synced (${res.statuses.length} targets)`);
    } catch (err) {
      showToast(`Scrape failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenDrilldown = async (service: Service, moduleId?: string) => {
    setDrilldownService(service);
    setDrilldownModuleId(moduleId ?? null);
    setSnapshot(null);
    setSnapshotError(null);
    setSnapshotLoading(true);
    try {
      const data = await atlasApi.getSnapshot(service.id);
      setSnapshot(data);
    } catch (err) {
      setSnapshotError((err as Error).message);
    } finally {
      setSnapshotLoading(false);
    }
  };

  const bgColor = ATLAS_THEME_TOKENS[theme].canvasBg;

  const handleExportPng = async () => {
    if (!svgRef.current) return;
    await downloadPng2x(svgRef.current, bgColor);
    showToast("Downloaded 2x PNG");
  };

  const handleExportSvg = () => {
    if (!svgRef.current) return;
    downloadSvg(svgRef.current, bgColor);
    showToast("Downloaded SVG");
  };

  const handleUpdateBoardStatus = async (status: BoardStatus) => {
    if (!activeBoardId) return;
    try {
      const updated = await atlasApi.updateDraftStatus(activeBoardId, status);
      setBoards((prev) => prev.map((b) => (b.id === activeBoardId ? updated : b)));
      const vers = await atlasApi.listDraftVersions(activeBoardId).catch(() => boardVersions);
      setBoardVersions(vers);
      showToast(`Board status updated to ${status.replace("_", " ")}`);
    } catch (err) {
      showToast(`Status update failed: ${(err as Error).message}`);
    }
  };

  const handleAddBoardComment = async (targetId: string, text: string) => {
    if (!activeBoardId) return;
    try {
      const res = await atlasApi.addDraftComment(activeBoardId, targetId, text);
      setBoards((prev) => prev.map((b) => (b.id === activeBoardId ? res.draft : b)));
      showToast("Comment posted");
    } catch (err) {
      showToast(`Comment failed: ${(err as Error).message}`);
    }
  };

  const handleResolveBoardComment = async (commentId: string, resolved: boolean) => {
    if (!activeBoardId) return;
    try {
      const updated = await atlasApi.resolveDraftComment(activeBoardId, commentId, resolved);
      setBoards((prev) => prev.map((b) => (b.id === activeBoardId ? updated : b)));
    } catch (err) {
      showToast(`Update comment failed: ${(err as Error).message}`);
    }
  };

  const handleRestoreBoardVersion = async (versionId: string) => {
    if (!activeBoardId) return;
    try {
      const restored = await atlasApi.restoreDraftVersion(activeBoardId, versionId);
      setBoards((prev) => prev.map((b) => (b.id === activeBoardId ? restored : b)));
      const vers = await atlasApi.listDraftVersions(activeBoardId).catch(() => boardVersions);
      setBoardVersions(vers);
      showToast("Restored board version");
    } catch (err) {
      showToast(`Restore failed: ${(err as Error).message}`);
    }
  };

  const handleCopyEmbedSnippet = async () => {
    const base = window.location.origin;
    const iframeSrc = `${base}/?embed=1${activeWorkspaceId !== "default" ? `&workspace=${encodeURIComponent(activeWorkspaceId)}` : ""}`;
    const snippet = `<iframe src="${iframeSrc}" width="100%" height="560" frameborder="0"></iframe>\n<!-- Or Live SVG: ${base}/api/embed/svg?theme=${theme} -->`;
    try {
      await navigator.clipboard.writeText(snippet);
      showToast("Copied embed iframe + live SVG snippet");
    } catch {
      showToast(iframeSrc);
    }
  };

  const handleExportFlowMarkdown = async () => {
    if (!activeFlow) return;
    const md = exportFlowToMarkdown(activeFlow, topology);
    try {
      await navigator.clipboard.writeText(md);
      showToast("Copied User Flow Markdown + Mermaid");
    } catch {
      showToast("Flow Markdown ready");
    }
  };

  const handleExportMermaid = async () => {
    const activeDraft = !isReadOnly ? currentDraft : null;
    const text = exportToMermaid(visibleTopology, activeDraft);
    try {
      await navigator.clipboard.writeText(text);
      showToast("Mermaid diagram copied to clipboard");
    } catch {
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "aine-map.mmd";
      a.click();
      URL.revokeObjectURL(url);
      showToast("Downloaded aine-map.mmd");
    }
  };

  const handleSelect = useCallback((sel: Selection) => {
    setSelection(sel);
    if (sel) {
      setInspectorOpen(true);
    }
  }, []);

  const handleCreateReleaseSnapshot = async (label: string) => {
    setIsBusy(true);
    try {
      const meta = await atlasApi.createTopologySnapshot(label);
      setReleaseSnapshots((prev) => [meta, ...prev.filter((s) => s.id !== meta.id)]);
      showToast(`Saved release snapshot: ${meta.label}`);
    } catch (err) {
      showToast(`Failed to save snapshot: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleCompareReleaseSnapshot = async (snapshotId: string) => {
    setIsBusy(true);
    try {
      const diff = await atlasApi.getTopologyDiff(snapshotId, "live");
      setActiveDiff(diff);
      setActiveBoardId(null);
      showToast(`Comparing ${diff.from.label} → ${diff.to.label}`);
    } catch (err) {
      showToast(`Diff failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteReleaseSnapshot = async (snapshotId: string) => {
    try {
      await atlasApi.deleteTopologySnapshot(snapshotId);
      setReleaseSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
      if (activeDiff?.from.id === snapshotId) {
        setActiveDiff(null);
      }
      showToast("Release snapshot deleted");
    } catch (err) {
      showToast(`Delete failed: ${(err as Error).message}`);
    }
  };

  // Apply Iris SDK / CLI deep links (?service=...&view=architecture&module=...&focus=...) once topology loads.
  useEffect(() => {
    if (deepLinkAppliedRef.current) return;
    if (topology.services.length === 0 && topology.containers.length === 0) return;
    const link = parseDeepLink(window.location.search);
    if (!link.service && !link.focus) {
      deepLinkAppliedRef.current = true;
      return;
    }
    deepLinkAppliedRef.current = true;

    if (link.focus) {
      const focusSvc = topology.services.find(
        (s) => s.id === link.focus || s.name.toLowerCase() === link.focus!.toLowerCase()
      );
      if (focusSvc) {
        setFocusTarget({ type: "service", id: focusSvc.id, label: focusSvc.name });
      } else {
        for (const c of topology.containers) {
          const res = c.resources.find(
            (r) => r.id === link.focus || r.name.toLowerCase() === link.focus!.toLowerCase()
          );
          if (res) {
            setFocusTarget({ type: "resource", id: res.id, label: res.name });
            break;
          }
        }
      }
    }

    if (link.service) {
      const targetSvc = topology.services.find(
        (s) => s.id === link.service || s.name.toLowerCase() === link.service!.toLowerCase()
      );
      if (targetSvc) {
        if (link.view === "architecture" && targetSvc.hasSnapshot) {
          void handleOpenDrilldown(targetSvc, link.module);
        } else {
          setSelection({ type: "service", service: targetSvc });
          setInspectorOpen(true);
        }
      }
    }
  }, [topology]);

  const isEmpty =
    currentDraft.mode !== "blank" &&
    topology.services.length === 0 &&
    topology.containers.length === 0;

  const isBlankBoard = currentDraft.mode === "blank";

  const searchResults = useMemo<SearchResultItem[]>(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    const results: SearchResultItem[] = [];
    for (const s of visibleTopology.services) {
      if (
        s.name.toLowerCase().includes(q) ||
        (s.domain ?? "").toLowerCase().includes(q) ||
        (s.language ?? "").toLowerCase().includes(q)
      ) {
        results.push({ id: s.id, label: s.name, kind: "service", meta: s.domain || s.language || "service" });
      }
    }
    for (const c of visibleTopology.containers) {
      for (const r of c.resources) {
        if (r.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) {
          results.push({ id: r.id, label: r.name, kind: "resource", meta: c.name });
        }
      }
    }
    for (const d of domainSummaries) {
      if (d.name.toLowerCase().includes(q)) {
        results.push({ id: d.name, label: d.name, kind: "domain", meta: `${d.serviceCount} svc` });
      }
    }
    return results;
  }, [search, visibleTopology, domainSummaries]);

  const handleSelectSearchResult = (item: SearchResultItem) => {
    if (item.kind === "domain") {
      setActiveDomain(item.id);
      setSearch("");
      showToast(`Drilled into domain: ${item.id}`);
      return;
    }
    if (item.kind === "service") {
      const svc = visibleTopology.services.find((s) => s.id === item.id);
      if (svc) {
        handleSelect({ type: "service", service: svc });
        setCenterNodeRequest({ id: svc.id, seq: Date.now() });
      }
      return;
    }
    for (const c of visibleTopology.containers) {
      const r = c.resources.find((res) => res.id === item.id);
      if (r) {
        handleSelect({ type: "resource", resource: r, containerName: c.name });
        setCenterNodeRequest({ id: r.id, seq: Date.now() });
        return;
      }
    }
  };

  const telemetryOpenVisible = telemetryOpen && !drilldownService && !embedMode && !isEmpty;
  // Cap layout offset at ~45% viewport height so side panels & zoom dock never collapse or collide with TopBar;
  // above that threshold, the drawer acts as an overlay (z-index: 40) like VS Code / DevTools.
  const compactTelemetryHeight = Math.min(telemetryHeight, Math.max(240, Math.round(viewportHeight * 0.45)));
  const telemetryOffsetPx = telemetryOpenVisible ? `${compactTelemetryHeight + 14}px` : "0px";
  const panelBottomReservePx = telemetryOpenVisible ? `${compactTelemetryHeight + 28}px` : "78px";

  if (dropzoneMode) {
    return (
      <>
        <DropzoneView
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          onExitDropzone={exitDropzoneMode}
          disabled={dropzoneDisabled}
          onNotify={showToast}
        />
        {toast && <div className="toast">{toast}</div>}
      </>
    );
  }

  return (
    <div
      className="app-shell"
      style={
        {
          "--telemetry-offset": telemetryOffsetPx,
          "--panel-bottom-reserve": panelBottomReservePx,
          "--toast-right": inspectorOpen && !embedMode && !drilldownService ? "344px" : "20px",
        } as React.CSSProperties
      }
    >
      {!drilldownService && !embedMode && (
        <TopBar
          search={search}
          onSearchChange={setSearch}
          searchInputRef={searchInputRef}
          searchResults={searchResults}
          onSelectSearchResult={handleSelectSearchResult}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={(id) => {
            if (!confirmLeaveDirtyBoard()) return;
            void handleSelectWorkspace(id);
          }}
          onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
          authMe={authMe}
          boards={boards}
          activeBoardId={activeBoardId}
          boardDirty={boardDirty}
          onRenameBoard={handleRenameBoard}
          onSelectLive={() => {
            if (!confirmLeaveDirtyBoard()) return;
            setActiveBoardId(null);
          }}
          onSelectBoard={(id) => {
            if (id !== activeBoardId && !confirmLeaveDirtyBoard()) return;
            setActiveBoardId(id);
          }}
          onDuplicateLive={() => void handleDuplicateLive()}
          onCreateBlankBoard={() => {
            if (!confirmLeaveDirtyBoard()) return;
            void handleCreateBlankBoard();
          }}
          onDeleteBoard={(id) => void handleDeleteBoard(id)}
          isEmpty={isEmpty}
          isBlankBoard={isBlankBoard}
          liveRefresh={liveRefresh}
          onToggleLiveRefresh={() => setLiveRefresh((v) => !v)}
          heuristicsEnabled={heuristicsEnabled}
          findingsCount={findings.length}
          onToggleHeuristics={() => {
            setHeuristicsEnabled((prev) => {
              const next = !prev;
              if (next) {
                setInspectorOpen(true);
              } else {
                setActiveFindingId(null);
                if (!selection) {
                  setInspectorOpen(false);
                }
              }
              return next;
            });
          }}
          scrapeStatuses={scrapeStatuses}
          onRunScrapers={() => void handleRunScrapers()}
          releaseSnapshots={releaseSnapshots}
          activeDiffLabel={activeDiff?.from.label ?? null}
          onCreateReleaseSnapshot={(label) => void handleCreateReleaseSnapshot(label)}
          onCompareReleaseSnapshot={(id) => void handleCompareReleaseSnapshot(id)}
          onDeleteReleaseSnapshot={(id) => void handleDeleteReleaseSnapshot(id)}
          onExitDiff={() => setActiveDiff(null)}
          explorerOpen={explorerOpen}
          onToggleExplorer={() => setExplorerOpen((v) => !v)}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          onSeedDemo={handleSeedDemo}
          onResetWorkspace={() => void handleResetWorkspace()}
          onUploadCompose={handleUploadCompose}
          onUploadKubernetes={handleUploadKubernetes}
          onUploadCodeowners={handleUploadCodeowners}
          onUploadCatalog={handleUploadCatalog}
          onOpenDropzone={
            dropzoneDisabled
              ? undefined
              : () => {
                  if (!confirmLeaveDirtyBoard()) return;
                  enterDropzoneMode();
                }
          }
          onExportPng={handleExportPng}
          onExportSvg={handleExportSvg}
          onExportMermaid={handleExportMermaid}
          timeWindow={timeWindow}
          onTimeWindowChange={(w) => {
            setTimeWindow(w);
            showToast(w === "all" ? "Showing all services" : `Activity window: ${w}`);
          }}
          showEdgeFlow={showEdgeFlow}
          onToggleEdgeFlow={() => {
            setShowEdgeFlow((prev) => {
              const next = !prev;
              try {
                window.localStorage.setItem("aine.edgeFlow", next ? "1" : "0");
              } catch {
                // ignore storage errors
              }
              showToast(next ? "Live Traffic Flow enabled" : "Live Traffic Flow disabled");
              return next;
            });
          }}
          domains={domainSummaries}
          activeDomain={activeDomain}
          collapsedDomains={collapsedDomains}
          onSelectDomain={(d) => {
            setActiveDomain(d);
            if (d) showToast(`Drilled into domain: ${d}`);
            else showToast("Showing all domains");
          }}
          onToggleCollapseDomain={handleToggleCollapseDomain}
          flows={flows}
          activeFlowId={activeFlowId}
          onSelectFlow={(id) => {
            setActiveFlowId(id);
            setFlowStepIndex(0);
          }}
          onCopyEmbedSnippet={() => void handleCopyEmbedSnippet()}
          isBusy={isBusy}
        />
      )}

      {!drilldownService && (activeDomain || sharedView || activeDiff || focusTarget) && (
        <div className="status-pill-stack">
          {activeDomain && (
            <div className="floating-focus-pill">
              <span className="status-chip">
                <span className="status-chip-dot" style={{ background: "#0ea5e9" }} />
                Domain
              </span>
              <span className="focus-label">
                <strong>{activeDomain}</strong> ({visibleTopology.services.length}{" "}
                {visibleTopology.services.length === 1 ? "service" : "services"})
              </span>
              <button className="btn btn-sm" onClick={() => setActiveDomain(null)}>
                All Domains
              </button>
            </div>
          )}

          {sharedView && (
            <div className="floating-focus-pill">
              <span className="status-chip">
                <span className="status-chip-dot" style={{ background: "#6366f1" }} />
                Shared Plan
              </span>
              <span className="focus-label">
                <strong>{sharedView.draft.name}</strong> ({sharedView.workspaceName} · Read-only)
              </span>
              <button className="btn btn-sm" onClick={handleExitSharedView}>
                Exit
              </button>
            </div>
          )}

          {activeDiff && (
            <div className="floating-focus-pill">
              <span className="status-chip">
                <span className="status-chip-dot" style={{ background: "#10b981" }} />
                Diff
              </span>
              <span className="focus-label">
                <strong>
                  {activeDiff.from.label} → {activeDiff.to.label}
                </strong>{" "}
                (+{activeDiff.summary.addedServices}s / +{activeDiff.summary.addedResources}r / +{activeDiff.summary.addedEdges}e,{" "}
                −{activeDiff.summary.removedServices}s / −{activeDiff.summary.removedResources}r / −{activeDiff.summary.removedEdges}e)
              </span>
              <button className="btn btn-sm" onClick={() => setActiveDiff(null)}>
                Exit Diff (Esc)
              </button>
            </div>
          )}

          {focusTarget && (
            <div className="floating-focus-pill">
              <span className="status-chip">
                <span className="status-chip-dot" style={{ background: "var(--accent)" }} />
                Focus
              </span>
              <span className="focus-label">
                <strong>{focusTarget.label}</strong> ({visibleTopology.services.length}{" "}
                {visibleTopology.services.length === 1 ? "service" : "services"},{" "}
                {visibleTopology.containers.length}{" "}
                {visibleTopology.containers.length === 1 ? "container" : "containers"})
              </span>
              <button className="btn btn-sm" onClick={() => setFocusTarget(null)}>
                Exit (Esc)
              </button>
            </div>
          )}
        </div>
      )}

      {drilldownService ? (
        <ServiceDrilldown
          service={drilldownService}
          snapshot={snapshot}
          bindings={bindings}
          initialModuleId={drilldownModuleId}
          loading={snapshotLoading}
          error={snapshotError}
          theme={theme}
          onBack={() => {
            setDrilldownService(null);
            setDrilldownModuleId(null);
          }}
        />
      ) : (
        <main className="workspace workspace-fullbleed">
          {!isEmpty && !embedMode && (
            <ExplorerSidebar
              topology={effectiveTopology}
              selection={selection}
              focusTarget={focusTarget}
              errorCountByService={telemetrySummary?.errorCountByService}
              collapsed={!explorerOpen}
              onToggleCollapse={() => setExplorerOpen(false)}
              onSelect={(sel) => {
                handleSelect(sel);
                if (sel?.type === "service") {
                  setCenterNodeRequest({ id: sel.service.id, seq: Date.now() });
                } else if (sel?.type === "resource") {
                  setCenterNodeRequest({ id: sel.resource.id, seq: Date.now() });
                }
              }}
              onToggleFocus={(target) => {
                setFocusTarget(target);
                if (target) showToast(`Focused on: ${target.label}`);
                else showToast("Exited subsystem focus");
              }}
            />
          )}

          {isEmpty ? (
            <div className="onboarding-card">
              <h2>Welcome to All In Eye (AINE)</h2>
              <p className="muted">
                Explore your live distributed system in a clean read-only map, or start a blank architecture board from
                scratch.
              </p>
              <input
                ref={onboardingComposeRef}
                type="file"
                accept=".yml,.yaml"
                style={{ display: "none" }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) await handleUploadCompose(await f.text());
                  e.target.value = "";
                }}
              />
              <input
                ref={onboardingK8sRef}
                type="file"
                accept=".yml,.yaml"
                style={{ display: "none" }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) await handleUploadKubernetes(await f.text());
                  e.target.value = "";
                }}
              />
              <div className="onboarding-actions" style={{ flexWrap: "wrap" }}>
                <button className="btn btn-accent" onClick={handleSeedDemo} disabled={isBusy}>
                  Load Interactive Demo
                </button>
                <button
                  className="btn"
                  onClick={() => onboardingComposeRef.current?.click()}
                  disabled={isBusy}
                >
                  Import docker-compose.yml
                </button>
                <button
                  className="btn"
                  onClick={() => onboardingK8sRef.current?.click()}
                  disabled={isBusy}
                >
                  Import Kubernetes YAML
                </button>
                {!dropzoneDisabled && (
                  <button
                    className="btn"
                    onClick={() => {
                      if (!confirmLeaveDirtyBoard()) return;
                      enterDropzoneMode();
                    }}
                  >
                    Local Dropzone (Private)
                  </button>
                )}
                <button className="btn" onClick={() => void handleCreateBlankBoard()} disabled={isBusy}>
                  + Blank Board
                </button>
              </div>
              <div className="onboarding-tips">
                <div className="onboarding-otlp-row">
                  <span className="onboarding-otlp-text">
                    <strong>Live OpenTelemetry:</strong>{" "}
                    <code>OTEL_EXPORTER_OTLP_TRACES_ENDPOINT={window.location.origin}/v1/traces</code>
                  </span>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(
                        `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${window.location.origin}/v1/traces`
                      );
                      showToast("Copied OTLP endpoint env var");
                    }}
                  >
                    Copy
                  </button>
                </div>
                <div>
                  <strong>Iris Code Drill-Down:</strong> Upload <code>facts.json</code> to{" "}
                  <code>POST /api/services/&#123;id&#125;/snapshot</code>.
                </div>
              </div>
            </div>
          ) : (
            <AtlasCanvas
              svgRef={svgRef}
              layout={layout}
              layoutResetKey={`${focusTarget?.id ?? "all"}:${activeDomain ?? "all"}:${collapsedDomains.size}:${visibleTopology.services.length}:${visibleTopology.containers.length}`}
              theme={theme}
              search={search}
              selection={selection}
              readOnly={isReadOnly}
              showDraftOverlay={showDraftOverlay}
              draft={currentDraft}
              savingBoard={savingBoard}
              onAddDraftEdge={handleAddDraftEdge}
              onSaveBoard={() => void handleSaveBoard()}
              onClearBoard={handleClearBoard}
              onResetBoardPositions={handleResetBoardPositions}
              onShareBoard={() => void handleShareBoard()}
              onRevokeShareBoard={() => void handleRevokeShareBoard()}
              onBackgroundClick={() => {
                setSelection(null);
                if (!heuristicsEnabled) {
                  setInspectorOpen(false);
                }
              }}
              onSelect={handleSelect}
              onToggleExpandGroup={handleToggleExpandGroup}
              onOpenDrilldown={handleOpenDrilldown}
              onMoveNode={handleMoveNode}
              onMoveDraftNode={(id, pos) =>
                updateActiveBoard(
                  (prev) => ({
                    ...prev,
                    addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, ...pos } : n)),
                  }),
                  false
                )
              }
              onMoveDraftNote={(id, pos) =>
                updateActiveBoard(
                  (prev) => ({
                    ...prev,
                    notes: prev.notes.map((n) => (n.id === id ? { ...n, ...pos } : n)),
                  }),
                  false
                )
              }
              onMoveDraftContainer={(id, pos) =>
                updateActiveBoard(
                  (prev) => {
                    const prevCont = (prev.addedContainers ?? []).find((c) => c.id === id);
                    const dx = prevCont ? pos.x - prevCont.x : 0;
                    const dy = prevCont ? pos.y - prevCont.y : 0;
                    return {
                      ...prev,
                      addedContainers: (prev.addedContainers ?? []).map((c) =>
                        c.id === id ? { ...c, x: pos.x, y: pos.y } : c
                      ),
                      addedNodes: prev.addedNodes.map((n) =>
                        n.containerId === id ? { ...n, x: n.x + dx, y: n.y + dy } : n
                      ),
                    };
                  },
                  false
                )
              }
              onAddDraftNodeAt={handleAddDraftNodeAt}
              onAddDraftContainerAt={handleAddDraftContainerAt}
              onAddDraftNoteAt={handleAddDraftNoteAt}
              onRenameDraftNode={(id, name) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, name } : n)),
                }))
              }
              onRenameDraftContainer={(id, name) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedContainers: (prev.addedContainers ?? []).map((c) => (c.id === id ? { ...c, name } : c)),
                }))
              }
              onRenameDraftNote={(id, text) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  notes: prev.notes.map((n) => (n.id === id ? { ...n, text } : n)),
                }))
              }
              onRenameDraftEdge={(id, label) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedEdges: prev.addedEdges.map((e) => (e.id === id ? { ...e, label: label || undefined } : e)),
                }))
              }
              onRemoveDraftNode={(id) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedNodes: prev.addedNodes.filter((n) => n.id !== id),
                  addedEdges: prev.addedEdges.filter((e) => e.from !== id && e.to !== id),
                }))
              }
              onRemoveDraftContainer={(id) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedContainers: (prev.addedContainers ?? []).filter((c) => c.id !== id),
                  addedNodes: prev.addedNodes.map((n) => (n.containerId === id ? { ...n, containerId: undefined } : n)),
                }))
              }
              onRemoveDraftNote={(id) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  notes: prev.notes.filter((n) => n.id !== id),
                }))
              }
              onRemoveDraftEdge={(id) =>
                updateActiveBoard((prev) => ({
                  ...prev,
                  addedEdges: prev.addedEdges.filter((e) => e.id !== id),
                }))
              }
              onDuplicateDraftNode={(id) =>
                updateActiveBoard((prev) => {
                  const src = prev.addedNodes.find((n) => n.id === id);
                  if (!src) return prev;
                  return {
                    ...prev,
                    addedNodes: [
                      ...prev.addedNodes,
                      { ...src, id: `draft:node:${Date.now()}`, name: `${src.name} copy`, x: src.x + 24, y: src.y + 24 },
                    ],
                  };
                })
              }
              canUndo={boardPast.length > 0}
              canRedo={boardFuture.length > 0}
              onUndo={handleUndoBoard}
              onRedo={handleRedoBoard}
              onAutoLayoutBoard={handleAutoLayoutBoard}
              onInsertTemplate={handleInsertTemplate}
              errorCountByService={telemetrySummary?.errorCountByService}
              highlightedNodeIds={combinedHighlightedNodes}
              highlightedEdgeIds={combinedHighlightedEdges}
              diffNodeStatus={mergedDiffView?.nodeStatus}
              diffEdgeStatus={mergedDiffView?.edgeStatus}
              staleServiceIds={staleServiceIds}
              showEdgeFlow={showEdgeFlow}
              onDrillIntoDomain={(d) => {
                setActiveDomain(d);
                showToast(`Drilled into domain: ${d}`);
              }}
              safeInsets={(() => {
                const EXPLORER_W = 280;
                const EXPLORER_LEFT = 16;
                const PALETTE_LEFT_SHIFTED = 308;
                const PALETTE_W = 44;
                const DOCK_H = 40;
                const DOCK_GAP = 16;
                const PANEL_GAP = 16;
                return {
                  top: embedMode ? 24 : 76,
                  right: inspectorOpen && !embedMode ? 16 + 312 + PANEL_GAP : 24,
                  bottom: telemetryOpenVisible
                    ? compactTelemetryHeight + 32 + DOCK_H + DOCK_GAP
                    : 76,
                  left: embedMode
                    ? 24
                    : explorerOpen && !isReadOnly
                      ? PALETTE_LEFT_SHIFTED + PALETTE_W + PANEL_GAP
                      : explorerOpen
                        ? EXPLORER_LEFT + EXPLORER_W + PANEL_GAP
                        : !isReadOnly
                          ? 14 + PALETTE_W + PANEL_GAP
                          : 24,
                };
              })()}
              explorerOpen={explorerOpen && !embedMode}
              boardDirty={boardDirty}
              boardInfoOpen={inspectorOpen && !selection}
              onOpenBoardInfo={() => {
                setSelection(null);
                setInspectorOpen(true);
              }}
              onCommitMove={handleCommitMove}
              onClickServiceErrors={(svc) => {
                setSelection({ type: "service", service: svc });
                setInspectorOpen(true);
                setTelemetryTab("errors");
                setTelemetryOpen(true);
              }}
              centerNodeRequest={centerNodeRequest}
            />
          )}

          {inspectorOpen && !embedMode && (
            <InspectorPanel
              selection={selection}
              topology={effectiveTopology}
              findings={findings}
              heuristicsEnabled={heuristicsEnabled}
              activeFindingId={activeFindingId}
              onSelectFinding={setActiveFindingId}
              bindings={bindings}
              draftMode={!isReadOnly}
              canEdit={
                sharedView === null &&
                activeDiff === null &&
                (!authMe || authMe.role === "editor" || authMe.role === "admin")
              }
              onUpdateServiceOwner={handleUpdateServiceOwner}
              focusTarget={focusTarget}
              onToggleFocus={(target) => {
                setFocusTarget(target);
                if (target) {
                  showToast(`Focused on subsystem: ${target.label}`);
                } else {
                  showToast("Exited subsystem focus");
                }
              }}
              isEdgeRemoved={(id) => currentDraft.removedEdges.includes(id)}
              onToggleRemoveEdge={handleToggleRemoveEdge}
              onOpenDrilldown={handleOpenDrilldown}
              onSelectService={(svc) => handleSelect({ type: "service", service: svc })}
              onOpenTelemetry={(tab, svc) => {
                if (svc) {
                  setSelection({ type: "service", service: svc });
                }
                setTelemetryTab(tab);
                setTelemetryOpen(true);
              }}
              staleServiceIds={staleServiceIds}
              boardStatus={currentDraft.status}
              boardComments={currentDraft.comments}
              boardVersions={boardVersions}
              onUpdateBoardStatus={(st) => void handleUpdateBoardStatus(st)}
              onAddBoardComment={(targetId, text) => void handleAddBoardComment(targetId, text)}
              onResolveBoardComment={(cid, res) => void handleResolveBoardComment(cid, res)}
              onRestoreBoardVersion={(vid) => void handleRestoreBoardVersion(vid)}
              onClose={() => {
                setSelection(null);
                setInspectorOpen(false);
              }}
            />
          )}
        </main>
      )}

      {activeFlow && !drilldownService && (
        <FlowPlayerBar
          flow={activeFlow}
          stepIndex={flowStepIndex}
          onPrev={() => setFlowStepIndex((i) => Math.max(0, i - 1))}
          onNext={() => setFlowStepIndex((i) => Math.min(activeFlow.steps.length - 1, i + 1))}
          onExportMarkdown={() => void handleExportFlowMarkdown()}
          onClose={() => setActiveFlowId(null)}
        />
      )}

      {!drilldownService && !embedMode && !isEmpty && (
        <TelemetryDrawer
          open={telemetryOpen}
          onToggleOpen={() => setTelemetryOpen((v) => !v)}
          height={telemetryHeight}
          onHeightChange={handleTelemetryHeightChange}
          activeTab={telemetryTab}
          onSelectTab={setTelemetryTab}
          selectedService={selection?.type === "service" ? selection.service : null}
          summary={telemetrySummary}
          activeHighlightedTraceId={highlightedTraceId}
          onHighlightTraceOnMap={(traceId, nodeIds) => {
            setHighlightedTraceId(traceId);
            setHighlightedTraceNodes(nodeIds);
            if (traceId) {
              showToast(`Highlighted trace ${traceId.slice(0, 12)} on map (${nodeIds.length} nodes)`);
            }
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
