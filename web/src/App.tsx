import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, atlasApi, setApiWorkspace } from "./api/client";
import { isStaticPlaygroundMode } from "./api/staticPlayground";
import { AtlasCanvas } from "./components/AtlasCanvas";
import { collectAvailableZones } from "./components/canvas/nodeBadges";
import { ExplorerSidebar } from "./components/ExplorerSidebar";
import { FlowPlayerBar } from "./components/FlowPlayerBar";
import { InspectorPanel, type Selection } from "./components/InspectorPanel";
import { PlaygroundBar } from "./components/PlaygroundBar";
import type { StressNodeOption, StressRunMode } from "./components/StressTestPanel";
import { TopBar } from "./components/TopBar";

const AuthGateModal = React.lazy(() =>
  import("./components/AuthGateModal").then((m) => ({ default: m.AuthGateModal }))
);
const CommandPalette = React.lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const ConnectModal = React.lazy(() =>
  import("./components/ConnectModal").then((m) => ({ default: m.ConnectModal }))
);
const DigestPreviewModal = React.lazy(() =>
  import("./components/DigestPreviewModal").then((m) => ({ default: m.DigestPreviewModal }))
);
const DropzoneView = React.lazy(() =>
  import("./components/DropzoneView").then((m) => ({ default: m.DropzoneView }))
);
const ServiceDrilldown = React.lazy(() =>
  import("./components/ServiceDrilldown").then((m) => ({ default: m.ServiceDrilldown }))
);
const StressTestPanel = React.lazy(() =>
  import("./components/StressTestPanel").then((m) => ({ default: m.StressTestPanel }))
);
const TeamSettingsModal = React.lazy(() =>
  import("./components/TeamSettingsModal").then((m) => ({ default: m.TeamSettingsModal }))
);
const TeamTopologiesPanel = React.lazy(() =>
  import("./components/TeamTopologiesPanel").then((m) => ({ default: m.TeamTopologiesPanel }))
);
const TelemetryDrawer = React.lazy(() =>
  import("./components/TelemetryDrawer").then((m) => ({ default: m.TelemetryDrawer }))
);
import {
  ARCHITECTURE_LAYER_LABELS,
  ARCHITECTURE_PRESETS,
  getArchitecturePreset,
} from "./domain/architecturePresets";
import type { CommandPaletteItem } from "./domain/commandPalette";
import { loadLocalBoards, normalizeTeamInteractions, normalizeTeams } from "./domain/boardStorage";
import { BOARD_TEMPLATES, getFeaturedStarterTemplates } from "./domain/boardTemplates";
import { boardToTopology, isBlankBoardMode } from "./domain/boardTopology";
import { analyzeClientHeuristics } from "./domain/clientHeuristics";
import { buildDeepLink, parseDeepLink } from "./domain/deeplink";
import { buildMergedDiffView, computeHeuristicsDelta, computeTopologyDiff } from "./domain/diff";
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
import {
  computeBreakingPointRps,
  createPinnedBaseline,
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
  findStressBreakingPoint,
  generateStressScenarios,
  runStressRampUp,
  runStressTest,
  type PinnedStressBaseline,
} from "./domain/stressSimulator";
import {
  applyTeamTemplateToBoard,
  captureObjectTemplateFromBoard,
  captureObjectTemplateFromSelection,
  captureTeamTemplateFromBoard,
  deleteUserObjectTemplate,
  deleteUserTeamTemplate,
  loadUserObjectTemplates,
  loadUserTeamTemplates,
  saveUserObjectTemplate,
  saveUserTeamTemplate,
  type UserObjectTemplate,
  type UserTeamTemplate,
} from "./domain/userTemplates";
import {
  analyzeTeamTopologies,
  deriveTeamsFromServiceOwners,
} from "./domain/teamTopologies";
import {
  PLAYGROUND_DEFAULT_WORKSPACE,
  shouldRedirectToPlaygroundDefault,
} from "./domain/playground";
import type {
  AuthMe,
  ChangeFeedEntry,
  DraftOverlay,
  HeuristicFinding,
  LocalUser,
  ResourceBinding,
  ScrapeTargetStatus,
  SelectedDraft,
  Service,
  ServiceSnapshotResponse,
  SharedDraftView,
  StressScenario,
  Team,
  TeamInteraction,
  TelemetrySummary,
  Topology,
  TopologyDiff,
  TopologySnapshotMeta,
  UserFlow,
  Workspace,
} from "./domain/types";
import { isDropzoneDisabled } from "./dropzone/runDropzoneWorker";
import { downloadPng2x, downloadSvg } from "./export/canvasExport";
import { useBoardState } from "./hooks/useBoardState";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useTelemetryState } from "./hooks/useTelemetryState";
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

function createTabClientId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `tab-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

function readAndStripInviteToken(): string | null {
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("invite")?.trim() || null;
    if (token) {
      url.searchParams.delete("invite");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return token;
  } catch {
    return null;
  }
}

export const App: React.FC = () => {
  const [topology, setTopology] = useState<Topology>(EMPTY_TOPOLOGY);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [selection, setSelection] = useState<Selection>(null);
  const [selectedDraft, setSelectedDraft] = useState<SelectedDraft>(null);

  const [search, setSearch] = useState("");
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(() => readAndStripInviteToken());
  const [authGate, setAuthGate] = useState<{
    required: boolean;
    setupRequired: boolean;
    localAuthEnabled: boolean;
    sessionExpired: boolean;
  }>({
    required: false,
    setupRequired: false,
    localAuthEnabled: false,
    sessionExpired: false,
  });
  const tabClientId = useMemo(() => createTabClientId(), []);
  const [hasSelectedDraft, setHasSelectedDraft] = useState(false);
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
  const [changeFeed, setChangeFeed] = useState<ChangeFeedEntry[]>([]);
  const [explorerTab, setExplorerTab] = useState<"topology" | "changes">("topology");
  const [digestModalOpen, setDigestModalOpen] = useState(false);
  const [initialLoadSettled, setInitialLoadSettled] = useState(false);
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
  const [stressEnabled, setStressEnabled] = useState(false);
  const [stressMode, setStressMode] = useState<StressRunMode>("instant");
  const [stressScenarioId, setStressScenarioId] = useState<string>("auto:entry-spike");
  const [stressTargetRps, setStressTargetRps] = useState<number>(800);
  const [stressReadWriteRatio, setStressReadWriteRatio] = useState<number>(0.8);
  const [stressColdStart, setStressColdStart] = useState<boolean>(false);
  const [stressRetryStorm, setStressRetryStorm] = useState<boolean>(true);
  const [stressKilledNodeId, setStressKilledNodeId] = useState<string>("");
  const [stressKilledZone, setStressKilledZone] = useState<string>("");
  const [stressLatencySpikeNodeId, setStressLatencySpikeNodeId] = useState<string>("");
  const [stressLatencySpikeMs, setStressLatencySpikeMs] = useState<number>(0);
  const [rampUpPlaying, setRampUpPlaying] = useState<boolean>(false);
  const [rampUpFrameIndex, setRampUpFrameIndex] = useState<number>(0);
  const [rampUpSpeed, setRampUpSpeed] = useState<number>(1);
  const [pinnedStressBaseline, setPinnedStressBaseline] = useState<PinnedStressBaseline | null>(null);
  const [teamsLassoActive, setTeamsLassoActive] = useState<boolean>(false);
  const [userObjectTemplates, setUserObjectTemplates] = useState<UserObjectTemplate[]>(() =>
    loadUserObjectTemplates()
  );
  const [userTeamTemplates, setUserTeamTemplates] = useState<UserTeamTemplate[]>(() =>
    loadUserTeamTemplates()
  );
  const [teamsEnabled, setTeamsEnabled] = useState<boolean>(false);
  const [liveTeamsState, setLiveTeamsState] = useState<{
    teams: Team[];
    teamInteractions: TeamInteraction[];
  }>({ teams: [], teamInteractions: [] });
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
  const [showAllOnboardingTemplates, setShowAllOnboardingTemplates] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [centerNodeRequest, setCenterNodeRequest] = useState<{ id: string; seq: number } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const bottomPanelWrapRef = useRef<HTMLDivElement | null>(null);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(0);
  const onboardingComposeRef = useRef<HTMLInputElement | null>(null);
  const onboardingK8sRef = useRef<HTMLInputElement | null>(null);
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

  const handleExitDiff = useCallback(() => {
    setActiveDiff(null);
    try {
      const current = parseDeepLink(window.location.search);
      if (!current.diffFrom && !current.diffTo) return;
      const nextSearch = buildDeepLink({ ...current, diffFrom: undefined, diffTo: undefined });
      window.history.replaceState(
        null,
        "",
        window.location.pathname + nextSearch + window.location.hash
      );
    } catch {
      // ignore history errors
    }
  }, []);
  const clearFocus = useCallback(() => setFocusTarget(null), []);
  const clearSelection = useCallback(() => setSelection(null), []);

  const playgroundMode = Boolean(authMe?.playground);
  const localAuthActive = Boolean(authMe?.authEnabled && authMe?.localAuthEnabled && !playgroundMode);
  const handleAuthExpired = useCallback(() => {
    setAuthGate({
      required: true,
      setupRequired: false,
      localAuthEnabled: true,
      sessionExpired: true,
    });
  }, []);
  const collaborationEnabled =
    !dropzoneMode && !playgroundMode && sharedView === null && !embedMode && activeDiff === null;
  const telemetry = useTelemetryState();
  const board = useBoardState({
    dropzoneMode,
    readOnly: playgroundMode || (authMe?.role === "viewer"),
    collaborationEnabled,
    clientId: tabClientId,
    displayName: authMe?.user?.displayName || authMe?.email || authMe?.subject,
    localAuthEnabled: localAuthActive,
    onAuthExpired: handleAuthExpired,
    showToast,
    onClearDiff: handleExitDiff,
    onClearFocus: clearFocus,
    onClearSelection: clearSelection,
  });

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
        board.setBoards([]);
        board.setActiveBoardId(null);
        telemetry.setTelemetrySummary(null);
        return;
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        showToast(`Shared plan unavailable: ${(err as Error).message}`);
      }
    }
    if (gen !== loadGenRef.current) return;
    setSharedView(null);

    try {
      let me: AuthMe | null = null;
      const status = await atlasApi.getAuthStatus().catch(() => null);
      if (gen !== loadGenRef.current) return;

      if (inviteToken) {
        if (status && status.localAuthEnabled && !status.playground) {
          setAuthGate({
            required: true,
            setupRequired: Boolean(status.setupRequired),
            localAuthEnabled: true,
            sessionExpired: false,
          });
          return;
        }
        setInviteToken(null);
      }

      if (
        status &&
        status.authEnabled &&
        status.localAuthEnabled &&
        !status.playground &&
        status.setupRequired
      ) {
        setAuthGate({
          required: true,
          setupRequired: true,
          localAuthEnabled: true,
          sessionExpired: false,
        });
        return;
      }

      try {
        me = await atlasApi.getAuthMe();
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          const data = err.data ?? {};
          const localEnabled = Boolean(data.localAuthEnabled);
          const isPg = Boolean(data.playground);
          const needsSetup = Boolean(data.needsSetup);
          if (localEnabled && !isPg) {
            setAuthGate({
              required: true,
              setupRequired: needsSetup,
              localAuthEnabled: true,
              sessionExpired: false,
            });
            return;
          }
        }
        me = null;
      }
      if (gen !== loadGenRef.current) return;
      if (me) {
        setAuthGate({
          required: false,
          setupRequired: Boolean(me.needsSetup),
          localAuthEnabled: Boolean(me.localAuthEnabled),
          sessionExpired: false,
        });
      }
      const isPlayground = Boolean(me?.playground);
      const [topo, drafts, heuristics, codeBindings, scrapers, relSnaps, wsList, flowList, teleSummary, feedRes] =
        await Promise.all([
          atlasApi.getTopology(),
          atlasApi.listDrafts(),
          atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
          atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
          isPlayground
            ? Promise.resolve([] as ScrapeTargetStatus[])
            : atlasApi.getScrapeStatus().catch(() => [] as ScrapeTargetStatus[]),
          atlasApi.listTopologySnapshots().catch(() => [] as TopologySnapshotMeta[]),
          atlasApi.listWorkspaces().catch(() => [] as Workspace[]),
          atlasApi.listFlows().catch(() => [] as UserFlow[]),
          atlasApi.getTelemetrySummary().catch(() => null as TelemetrySummary | null),
          embedMode
            ? Promise.resolve({ workspaceId: activeWorkspaceIdRef.current, entries: [] as ChangeFeedEntry[] })
            : atlasApi
                .getChangeFeed(20)
                .catch(() => ({ workspaceId: activeWorkspaceIdRef.current, entries: [] as ChangeFeedEntry[] })),
        ]);
      if (gen !== loadGenRef.current) return;
      if (!initialDemoRedirectRef.current) {
        initialDemoRedirectRef.current = true;
        const wsIds = wsList.map((w) => w.id);
        if (
          shouldRedirectToPlaygroundDefault(
            Boolean(me?.playground),
            link.workspace,
            activeWorkspaceIdRef.current,
            wsIds
          )
        ) {
          setApiWorkspace(PLAYGROUND_DEFAULT_WORKSPACE);
          activeWorkspaceIdRef.current = PLAYGROUND_DEFAULT_WORKSPACE;
          setActiveWorkspaceId(PLAYGROUND_DEFAULT_WORKSPACE);
          void loadAll();
          return;
        }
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
      const localBoards = loadLocalBoards();
      const serverIds = new Set(drafts.map((d) => d.id));
      const mergedBoards = [
        ...drafts,
        ...localBoards.filter((lb) => !serverIds.has(lb.id)),
      ];
      board.setBoards(mergedBoards);
      setFindings(heuristics);
      setBindings(codeBindings);
      setScrapeStatuses(scrapers);
      setReleaseSnapshots(relSnaps);
      setWorkspaces(wsList);
      setAuthMe(me);
      setFlows(flowList);
      telemetry.setTelemetrySummary(teleSummary);
      setChangeFeed(feedRes.entries ?? []);
      setInitialLoadSettled(true);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      showToast(`Failed to load topology: ${(err as Error).message}`);
    }
  }, [dropzoneMode, embedMode, inviteToken, showToast, board.setActiveBoardId, board.setBoards, telemetry.setTelemetrySummary]);

  const enterDropzoneMode = useCallback(() => {
    if (isDropzoneDisabled(window.location.search)) {
      showToast("Local Dropzone is disabled by configuration (?dropzone=0).");
      return;
    }
    board.setActiveBoardId(null);
    setLiveRefresh(false);
    setCommandPaletteOpen(false);
    setDropzoneMode(true);
    const url = new URL(window.location.href);
    url.searchParams.set("dropzone", "1");
    url.searchParams.delete("mode");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [board.setActiveBoardId, showToast]);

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
    let cancelled = false;
    const id = window.setInterval(() => {
      const gen = loadGenRef.current;
      void Promise.all([
        atlasApi.getTopology(),
        atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
        atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
        atlasApi.getTelemetrySummary().catch(() => null as TelemetrySummary | null),
      ])
        .then(([topo, heuristics, codeBindings, teleSummary]) => {
          if (cancelled || gen !== loadGenRef.current) return;
          setTopology(topo);
          setFindings(heuristics);
          setBindings(codeBindings);
          if (teleSummary) telemetry.setTelemetrySummary(teleSummary);
        })
        .catch(() => {});
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [dropzoneMode, liveRefresh, telemetry.setTelemetrySummary]);

  const isReadOnly =
    board.activeBoard === null ||
    activeDiff !== null ||
    sharedView !== null ||
    embedMode ||
    playgroundMode ||
    authMe?.role === "viewer";
  const currentDraft = sharedView ? sharedView.draft : (board.activeBoard ?? EMPTY_BOARD);
  const showDraftOverlay =
    (board.activeBoard !== null && activeDiff === null && !embedMode) || sharedView !== null;

  const canEdit = !playgroundMode && (!authMe || authMe.role === "editor" || authMe.role === "admin");
  const canStartBoard = canEdit && !sharedView && !embedMode;
  const isAdmin = !playgroundMode && (!authMe || authMe.role === "admin");
  const canCommentPins =
    board.activeBoard !== null &&
    sharedView === null &&
    activeDiff === null &&
    !embedMode &&
    !playgroundMode &&
    !dropzoneMode;
  const showPlaygroundBar = playgroundMode && !drilldownService && !embedMode && !dropzoneMode;
  const showAuthGate =
    authGate.required &&
    authGate.localAuthEnabled &&
    !dropzoneMode &&
    !playgroundMode &&
    sharedView === null &&
    !embedMode;

  useKeyboardShortcuts({
    disabled: dropzoneMode || connectModalOpen || teamModalOpen || digestModalOpen || showAuthGate,
    isDrilldown: Boolean(drilldownService),
    embedMode,
    commandPaletteOpen,
    onToggleCommandPalette: () => setCommandPaletteOpen((v) => !v),
    onOpenCommandPalette: () => setCommandPaletteOpen(true),
    onCloseCommandPalette: () => setCommandPaletteOpen(false),
    onEscape: () => {
      if (activeFlowId) {
        setActiveFlowId(null);
        return;
      }
      if (activeDiff) {
        handleExitDiff();
        return;
      }
      if (stressEnabled) {
        setRampUpPlaying(false);
        setStressEnabled(false);
        return;
      }
      if (teamsEnabled) {
        setTeamsEnabled(false);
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
        return;
      }
      if (selectedDraft) {
        setSelectedDraft(null);
      }
    },
    canEditBoard: !isReadOnly,
    onUndo: board.handleUndoBoard,
    onRedo: board.handleRedoBoard,
    canDeleteSelectedEdge: !isReadOnly && !hasSelectedDraft && selection?.type === "edge",
    onDeleteSelectedEdge: () => {
      if (selection?.type === "edge") {
        board.handleToggleRemoveEdge(selection.edge.id);
      }
    },
  });

  const mergedDiffView = useMemo(
    () => (activeDiff ? buildMergedDiffView(activeDiff) : null),
    [activeDiff]
  );

  const findBoardForRef = useCallback(
    (refId: string): DraftOverlay | null => {
      if (!refId.startsWith("board:")) return null;
      const bid = refId.slice("board:".length);
      return board.boards.find((b) => b.id === bid) ?? null;
    },
    [board.boards]
  );

  const diffHeuristicsDelta = useMemo(() => {
    if (!activeDiff) return null;
    const baseBoard = findBoardForRef(activeDiff.from.id);
    const targetBoard = findBoardForRef(activeDiff.to.id);
    return computeHeuristicsDelta(activeDiff.base, activeDiff.target, baseBoard, targetBoard);
  }, [activeDiff, findBoardForRef]);

  const diffBreakingPointDelta = useMemo(() => {
    if (!activeDiff) return null;
    const baseBoard = findBoardForRef(activeDiff.from.id);
    const targetBoard = findBoardForRef(activeDiff.to.id);
    const before = computeBreakingPointRps(activeDiff.base, baseBoard);
    const after = computeBreakingPointRps(activeDiff.target, targetBoard);
    if (before === null && after === null) return null;
    return { before, after };
  }, [activeDiff, findBoardForRef]);

  const effectiveTopology = mergedDiffView
    ? mergedDiffView.topology
    : isBlankBoardMode(currentDraft)
      ? EMPTY_TOPOLOGY
      : topology;

  const stressTopology = useMemo(
    () => (board.activeBoard && !activeDiff ? boardToTopology(board.activeBoard, topology) : effectiveTopology),
    [activeDiff, board.activeBoard, effectiveTopology, topology]
  );

  const overviewTopology = board.activeBoard && !activeDiff ? stressTopology : effectiveTopology;

  const generatedStressScenarios = useMemo(
    () => generateStressScenarios(stressTopology, activeDiff ? null : board.activeBoard),
    [activeDiff, board.activeBoard, stressTopology]
  );

  const stressNodeOptions = useMemo<StressNodeOption[]>(() => {
    const opts: StressNodeOption[] = [];
    for (const s of stressTopology.services) {
      opts.push({ id: s.id, label: s.name, kind: "service" });
    }
    for (const c of stressTopology.containers) {
      if (c.resources.length === 0) {
        opts.push({ id: c.id, label: c.name, kind: c.kind });
      }
      for (const r of c.resources) {
        opts.push({ id: r.id, label: r.name, kind: r.kind });
      }
    }
    return opts;
  }, [stressTopology]);

  const availableZones = useMemo(() => collectAvailableZones(board.activeBoard), [board.activeBoard]);

  useEffect(() => {
    if (stressKilledZone && !availableZones.includes(stressKilledZone.trim().toUpperCase())) {
      setStressKilledZone("");
    }
  }, [availableZones, stressKilledZone]);

  const applyStressScenarioPreset = useCallback((sc: StressScenario) => {
    setStressScenarioId(sc.id);
    setStressTargetRps(sc.targetRps);
    setStressReadWriteRatio(sc.readWriteRatio);
    setStressColdStart(sc.coldStart);
    setStressRetryStorm(sc.retryStormEnabled);
    setStressKilledNodeId(sc.chaos.killedNodeIds[0] ?? "");
    setStressKilledZone(sc.chaos.killedZones?.[0]?.trim().toUpperCase() ?? "");
    const firstSpike = Object.entries(sc.chaos.latencySpikeNodeIds).find(([, ms]) => ms > 0);
    setStressLatencySpikeNodeId(firstSpike?.[0] ?? "");
    setStressLatencySpikeMs(firstSpike?.[1] ?? 0);
    setRampUpFrameIndex(0);
    setRampUpPlaying(false);
  }, []);

  const activeStressScenario = useMemo<StressScenario>(() => {
    const basePreset = generatedStressScenarios.find((s) => s.id === stressScenarioId);
    const spikes: Record<string, number> = {};
    if (stressLatencySpikeNodeId && stressLatencySpikeMs > 0) {
      spikes[stressLatencySpikeNodeId] = stressLatencySpikeMs;
    }
    return {
      id: basePreset?.id ?? "custom",
      name: basePreset?.name ?? "Custom Stress Scenario",
      description: basePreset?.description ?? "Custom load scenario",
      kind: basePreset?.kind ?? "custom",
      entryNodeIds: basePreset?.entryNodeIds ?? [],
      targetRps: stressTargetRps,
      readWriteRatio: stressReadWriteRatio,
      coldStart: stressColdStart,
      retryStormEnabled: stressRetryStorm,
      chaos: {
        killedNodeIds: stressKilledNodeId ? [stressKilledNodeId] : [],
        killedZones: stressKilledZone ? [stressKilledZone] : undefined,
        latencySpikeNodeIds: spikes,
      },
      profileOverrides: extractBoardSimProfiles(activeDiff ? null : board.activeBoard),
      edgeMetaOverrides: extractBoardEdgeMeta(activeDiff ? null : board.activeBoard),
      nodeMetaOverrides: extractBoardNodeMeta(activeDiff ? null : board.activeBoard),
    };
  }, [
    activeDiff,
    board.activeBoard,
    generatedStressScenarios,
    stressColdStart,
    stressKilledNodeId,
    stressKilledZone,
    stressLatencySpikeMs,
    stressLatencySpikeNodeId,
    stressReadWriteRatio,
    stressRetryStorm,
    stressScenarioId,
    stressTargetRps,
  ]);

  const activeRampUpResult = useMemo(() => {
    if (!stressEnabled || stressMode !== "rampup") return null;
    return runStressRampUp(stressTopology, activeStressScenario, { frames: 12 });
  }, [activeStressScenario, stressEnabled, stressMode, stressTopology]);

  const activeStressReport = useMemo(() => {
    if (!stressEnabled) return null;
    if (stressMode === "rampup" && activeRampUpResult && activeRampUpResult.frames.length > 0) {
      const idx = Math.min(rampUpFrameIndex, activeRampUpResult.frames.length - 1);
      return activeRampUpResult.frames[idx].report;
    }
    return runStressTest(stressTopology, activeStressScenario);
  }, [activeRampUpResult, activeStressScenario, rampUpFrameIndex, stressEnabled, stressMode, stressTopology]);

  const activeStressBreakingPoint = useMemo(() => {
    if (!stressEnabled) return null;
    return findStressBreakingPoint(stressTopology, activeStressScenario);
  }, [activeStressScenario, stressEnabled, stressTopology]);

  useEffect(() => {
    setPinnedStressBaseline(null);
    setStressKilledZone("");
  }, [board.activeBoardId]);

  // Accelerated Ramp-Up playback guaranteed <= 14s real time
  useEffect(() => {
    if (!stressEnabled || stressMode !== "rampup" || !rampUpPlaying || !activeRampUpResult) return;
    const totalFrames = activeRampUpResult.frames.length;
    if (totalFrames <= 1) {
      setRampUpPlaying(false);
      return;
    }
    const baseStepMs = Math.min(1000, Math.max(250, Math.floor(14000 / totalFrames)));
    const stepMs = Math.max(120, Math.round(baseStepMs / Math.max(0.5, rampUpSpeed)));
    const timer = window.setInterval(() => {
      setRampUpFrameIndex((prev) => {
        if (prev + 1 >= totalFrames) {
          setRampUpPlaying(false);
          return totalFrames - 1;
        }
        return prev + 1;
      });
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [activeRampUpResult, rampUpPlaying, rampUpSpeed, stressEnabled, stressMode]);

  const handleToggleStress = useCallback(() => {
    setStressEnabled((prev) => {
      const next = !prev;
      if (next) {
        const first = generatedStressScenarios[0];
        if (first) applyStressScenarioPreset(first);
        setActiveFlowId(null);
        setActiveDiff(null);
        setTeamsEnabled(false);
      } else {
        setRampUpPlaying(false);
      }
      return next;
    });
  }, [applyStressScenarioPreset, generatedStressScenarios]);

  useEffect(() => {
    const key = `aine.liveTeams.v1:${activeWorkspaceId}`;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as { teams?: unknown; teamInteractions?: unknown };
        setLiveTeamsState({
          teams: normalizeTeams(parsed.teams),
          teamInteractions: normalizeTeamInteractions(parsed.teamInteractions),
        });
        return;
      }
    } catch {
      // ignore storage errors
    }
    setLiveTeamsState({ teams: [], teamInteractions: [] });
  }, [activeWorkspaceId]);

  const persistLiveTeams = useCallback(
    (next: { teams: Team[]; teamInteractions: TeamInteraction[] }) => {
      setLiveTeamsState(next);
      try {
        window.localStorage.setItem(
          `aine.liveTeams.v1:${activeWorkspaceId}`,
          JSON.stringify(next)
        );
      } catch {
        // ignore storage errors
      }
    },
    [activeWorkspaceId]
  );

  const activeTeams = board.activeBoard ? (board.activeBoard.teams ?? []) : liveTeamsState.teams;
  const activeTeamInteractions = board.activeBoard
    ? (board.activeBoard.teamInteractions ?? [])
    : liveTeamsState.teamInteractions;

  const setActiveTeamsAndInteractions = useCallback(
    (nextTeams: Team[], nextInteractions: TeamInteraction[]) => {
      if (board.activeBoard) {
        board.updateBoardTeams(nextTeams, nextInteractions);
      } else {
        persistLiveTeams({ teams: nextTeams, teamInteractions: nextInteractions });
      }
    },
    [board, persistLiveTeams]
  );

  const teamTopologiesFindings = useMemo(
    () =>
      teamsEnabled
        ? analyzeTeamTopologies(
            stressTopology,
            activeTeams,
            activeTeamInteractions,
            board.activeBoard ?? undefined
          )
        : null,
    [activeTeamInteractions, activeTeams, board.activeBoard, stressTopology, teamsEnabled]
  );

  const teamServiceOptions = useMemo(
    () =>
      stressTopology.services.map((s) => ({
        id: s.id,
        name: s.name,
        owner: s.owner,
      })),
    [stressTopology.services]
  );

  const teamResourceOptions = useMemo(
    () =>
      stressTopology.containers.flatMap((c) =>
        c.resources.length > 0
          ? c.resources.map((r) => ({
              id: r.id,
              name: r.name,
              containerName: c.name,
            }))
          : [
              {
                id: c.id,
                name: c.name,
                containerName: c.kind,
              },
            ]
      ),
    [stressTopology.containers]
  );

  const handleToggleTeams = useCallback(() => {
    setTeamsEnabled((prev) => {
      const next = !prev;
      if (next) {
        setRampUpPlaying(false);
        setStressEnabled(false);
        setActiveDiff(null);
        setActiveFlowId(null);
      }
      return next;
    });
  }, []);

  const activeFindings = useMemo(() => {
    if (board.activeBoard && !activeDiff) {
      return analyzeClientHeuristics(
        boardToTopology(board.activeBoard, topology),
        board.activeBoard
      );
    }
    if (activeDiff) {
      const targetBoard = findBoardForRef(activeDiff.to.id);
      return analyzeClientHeuristics(activeDiff.target, targetBoard);
    }
    return findings;
  }, [activeDiff, board.activeBoard, findBoardForRef, findings, topology]);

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

  const activePositions = useMemo(
    () =>
      sharedView?.draft.positions
        ? sharedView.draft.positions
        : board.activeBoard?.positions
          ? board.activeBoard.positions
          : {},
    [board.activeBoard, sharedView]
  );

  const layout = useMemo(
    () => computeStyle2Layout(visibleTopology, activePositions, expandedGroups),
    [visibleTopology, activePositions, expandedGroups]
  );

  const activeFlow = useMemo(
    () => flows.find((f) => f.id === activeFlowId) ?? null,
    [flows, activeFlowId]
  );

  const findingHighlights = useMemo(
    () => getFindingHighlightSets(activeFindings, heuristicsEnabled, activeFindingId),
    [activeFindings, heuristicsEnabled, activeFindingId]
  );

  const flowHighlights = useMemo(
    () => getFlowHighlightSets(activeFlow, flowStepIndex),
    [activeFlow, flowStepIndex]
  );

  const combinedHighlightedNodes = useMemo(() => {
    const out = new Set<string>(findingHighlights.nodeIds);
    for (const id of flowHighlights.nodeIds) out.add(id);
    for (const id of telemetry.highlightedTraceNodes) out.add(id);
    return out;
  }, [findingHighlights.nodeIds, flowHighlights.nodeIds, telemetry.highlightedTraceNodes]);

  const combinedHighlightedEdges = useMemo(() => {
    const out = new Set<string>(findingHighlights.edgeIds);
    for (const id of flowHighlights.edgeIds) out.add(id);
    return out;
  }, [findingHighlights.edgeIds, flowHighlights.edgeIds]);

  const refreshChangeFeed = useCallback(async () => {
    if (dropzoneMode || sharedView !== null || embedMode) return;
    const gen = loadGenRef.current;
    const wsId = activeWorkspaceIdRef.current;
    try {
      const res = await atlasApi.getChangeFeed(20);
      if (gen !== loadGenRef.current || wsId !== activeWorkspaceIdRef.current) return;
      setChangeFeed(res.entries ?? []);
    } catch {
      // keep existing feed entries on transient refresh errors
    }
  }, [dropzoneMode, embedMode, sharedView]);

  const refreshDerived = useCallback(async () => {
    const [heuristics, codeBindings] = await Promise.all([
      atlasApi.getHeuristics().catch(() => [] as HeuristicFinding[]),
      atlasApi.getBindings().catch(() => [] as ResourceBinding[]),
    ]);
    setFindings(heuristics);
    setBindings(codeBindings);
  }, []);

  const handleSeedDemo = useCallback(async () => {
    if (isStaticPlaygroundMode()) {
      showToast("Demo seed requires a live backend or built playground bundle. Try + Blank Board or Local Dropzone.");
      return;
    }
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
      void refreshChangeFeed();
      setSelection(null);
      setFocusTarget(null);
      board.setActiveBoardId(null);
      showToast("Loaded demo architecture (Service A, Service B, Redis, Kafka, PostgreSQL)");
    } catch (err) {
      showToast(`Error: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  }, [board.setActiveBoardId, refreshChangeFeed, refreshDerived, showToast, topology.containers.length, topology.services.length]);

  const handleResetWorkspace = useCallback(async () => {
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
      board.setActiveBoardId(null);
      telemetry.setTelemetrySummary(null);
      telemetry.clearTraceHighlight();
      await refreshDerived();
      void refreshChangeFeed();
      showToast("Workspace cleared");
    } catch (err) {
      showToast(`Reset failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  }, [board.setActiveBoardId, refreshChangeFeed, refreshDerived, showToast, telemetry.clearTraceHighlight, telemetry.setTelemetrySummary]);

  const handleUploadCompose = async (yamlContent: string) => {
    setIsBusy(true);
    try {
      const topo = await atlasApi.ingestCompose(yamlContent);
      setTopology(topo);
      await refreshDerived();
      void refreshChangeFeed();
      setSelection(null);
      setFocusTarget(null);
      board.setActiveBoardId(null);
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
      void refreshChangeFeed();
      setSelection(null);
      setFocusTarget(null);
      board.setActiveBoardId(null);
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
      void refreshChangeFeed();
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
      void refreshChangeFeed();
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
    board.setActiveBoardId(null);
    handleExitDiff();
    setChangeFeed([]);
    setExplorerTab("topology");
    setDigestModalOpen(false);
    setFocusTarget(null);
    setSelection(null);
    setSelectedDraft(null);
    setStressEnabled(false);
    setRampUpPlaying(false);
    setStressKilledNodeId("");
    setStressKilledZone("");
    setStressLatencySpikeNodeId("");
    setStressLatencySpikeMs(0);
    setTeamsEnabled(false);
    telemetry.setTelemetrySummary(null);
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
      board.setActiveBoardId(null);
      handleExitDiff();
      setChangeFeed([]);
      setExplorerTab("topology");
      setDigestModalOpen(false);
      setFocusTarget(null);
      setSelection(null);
      telemetry.setTelemetrySummary(null);
      await loadAll();
      showToast(`Created workspace: ${created.name}`);
    } catch (err) {
      showToast(`Workspace creation failed: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleExitSharedView = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("share");
    window.history.replaceState({}, "", url.pathname + url.search);
    setSharedView(null);
    void loadAll();
  };

  const handleSignOut = async () => {
    try {
      await atlasApi.logout();
    } catch {
      // clear client state regardless
    }
    loadGenRef.current += 1;
    setTeamModalOpen(false);
    setConnectModalOpen(false);
    setDigestModalOpen(false);
    setCommandPaletteOpen(false);
    setInspectorOpen(false);
    setExplorerOpen(false);
    setExplorerTab("topology");
    setChangeFeed([]);
    setLiveRefresh(false);
    setTopology(EMPTY_TOPOLOGY);
    setExpandedGroups(new Set());
    setSelection(null);
    setSearch("");
    setActiveDomain(null);
    setCollapsedDomains(new Set());
    setFocusTarget(null);
    setFindings([]);
    setActiveFindingId(null);
    setBindings([]);
    setScrapeStatuses([]);
    setReleaseSnapshots([]);
    setActiveDiff(null);
    setWorkspaces([]);
    setFlows([]);
    setActiveFlowId(null);
    setSharedView(null);
    setDrilldownService(null);
    setDrilldownModuleId(null);
    setSnapshot(null);
    setSnapshotError(null);
    board.setBoards([]);
    board.setActiveBoardId(null);
    telemetry.setTelemetrySummary(null);
    telemetry.clearTraceHighlight();
    telemetry.setTelemetryOpen(false);
    setAuthMe(null);
    setAuthGate({
      required: true,
      setupRequired: false,
      localAuthEnabled: true,
      sessionExpired: false,
    });
    showToast("Signed out");
  };

  const handleAuthenticated = (user: LocalUser) => {
    const wasExpired = authGate.sessionExpired;
    const prevUserId = authMe?.user?.id;
    const sameUser = Boolean(prevUserId && user?.id && prevUserId === user.id);
    setAuthGate({
      required: false,
      setupRequired: false,
      localAuthEnabled: true,
      sessionExpired: false,
    });
    if (wasExpired && board.boardDirty) {
      if (sameUser) {
        void atlasApi.getAuthMe().then((me) => setAuthMe(me)).catch(() => {});
        showToast("Signed back in — unsaved changes preserved");
        return;
      }
      board.setBoards([]);
      board.setActiveBoardId(null);
      setSelection(null);
      handleExitDiff();
      setChangeFeed([]);
      setExplorerTab("topology");
      setDigestModalOpen(false);
      setFocusTarget(null);
      setTopology(EMPTY_TOPOLOGY);
      telemetry.setTelemetrySummary(null);
      telemetry.clearTraceHighlight();
      showToast("Signed in as a different user — previous unsaved edits discarded");
    }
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

  const handleRunScrapers = async () => {
    setIsBusy(true);
    try {
      const res = await atlasApi.runScrapers();
      setScrapeStatuses(res.statuses);
      setTopology(res.topology);
      await refreshDerived();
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

  const handleExportPng = useCallback(async () => {
    if (!svgRef.current) return;
    await downloadPng2x(svgRef.current, bgColor);
    showToast("Downloaded 2x PNG");
  }, [bgColor, showToast]);

  const handleExportSvg = useCallback(() => {
    if (!svgRef.current) return;
    downloadSvg(svgRef.current, bgColor);
    showToast("Downloaded SVG");
  }, [bgColor, showToast]);

  const handleCopyEmbedSnippet = async () => {
    const baseDir =
      window.location.origin +
      window.location.pathname.replace(/index\.html$/, "").replace(/\/?$/, "/");
    const iframeSrc = `${baseDir}?embed=1${activeWorkspaceId !== "default" ? `&workspace=${encodeURIComponent(activeWorkspaceId)}` : ""}`;
    const svgUrl = isStaticPlaygroundMode()
      ? `${baseDir}playground-data/embed/${encodeURIComponent(activeWorkspaceId)}-${theme}.svg`
      : `${window.location.origin}/api/embed/svg?theme=${theme}`;
    const snippet = `<iframe src="${iframeSrc}" width="100%" height="560" frameborder="0"></iframe>\n<!-- Or Live SVG: ${svgUrl} -->`;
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

  const handleExportMermaid = useCallback(async () => {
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
  }, [currentDraft, isReadOnly, showToast, visibleTopology]);

  const handleSelect = useCallback((sel: Selection) => {
    setSelection(sel);
    if (sel) {
      setSelectedDraft(null);
      setInspectorOpen(true);
    }
  }, []);

  const handleSelectDraft = useCallback((draftSel: SelectedDraft) => {
    setSelectedDraft(draftSel);
    if (draftSel) {
      setSelection(null);
      setInspectorOpen(true);
    }
  }, []);

  const handleToggleHeuristics = useCallback(() => {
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
  }, [selection]);

  const handleSelectMapLens = useCallback(() => {
    setHeuristicsEnabled(false);
    setActiveFindingId(null);
    setActiveFlowId(null);
    setRampUpPlaying(false);
    setStressEnabled(false);
    setTeamsEnabled(false);
    handleExitDiff();
    if (!selection) {
      setInspectorOpen(false);
    }
  }, [handleExitDiff, selection]);

  const handleToggleEdgeFlow = useCallback(() => {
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
  }, [showToast]);

  const handleClearFilters = useCallback(() => {
    setSearch("");
    setActiveDomain(null);
    setCollapsedDomains(new Set());
    setFocusTarget(null);
    setTimeWindow("all");
    setActiveFlowId(null);
    handleExitDiff();
    telemetry.clearTraceHighlight();
    showToast("Cleared active filters");
  }, [handleExitDiff, showToast, telemetry.clearTraceHighlight]);

  const handleOpenChangeFeed = useCallback(() => {
    setExplorerOpen(true);
    setExplorerTab("changes");
    void refreshChangeFeed();
  }, [refreshChangeFeed]);

  const handleCloseDigestModal = useCallback(() => {
    setDigestModalOpen(false);
  }, []);

  const handleCreateReleaseSnapshot = async (label: string) => {
    setIsBusy(true);
    try {
      const meta = await atlasApi.createTopologySnapshot(label);
      setReleaseSnapshots((prev) => [meta, ...prev.filter((s) => s.id !== meta.id)]);
      void refreshChangeFeed();
      showToast(`Saved release snapshot: ${meta.label}`);
    } catch (err) {
      showToast(`Failed to save snapshot: ${(err as Error).message}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleCompareReleaseSnapshot = useCallback(
    async (fromId: string, toId = "live") => {
      if (board.activeBoardId !== null && !board.confirmLeaveDirtyBoard()) return;
      const gen = loadGenRef.current;
      const wsId = activeWorkspaceIdRef.current;
      setIsBusy(true);
      try {
        const diff = await atlasApi.getTopologyDiff(fromId, toId);
        if (gen !== loadGenRef.current || wsId !== activeWorkspaceIdRef.current) return;
        setActiveDiff(diff);
        setStressEnabled(false);
        setRampUpPlaying(false);
        setTeamsEnabled(false);
        board.setActiveBoardId(null);
        setSelection(null);
        setSelectedDraft(null);
        setInspectorOpen(true);
        showToast(`Comparing ${diff.from.label} → ${diff.to.label}`);
      } catch (err) {
        if (gen !== loadGenRef.current || wsId !== activeWorkspaceIdRef.current) return;
        showToast(`Diff failed: ${(err as Error).message}`);
      } finally {
        setIsBusy(false);
      }
    },
    [board, showToast]
  );

  const handleComparePair = useCallback(
    (fromKey: string, toKey: string) => {
      if (fromKey === toKey) return;
      if (board.activeBoardId !== null && !board.confirmLeaveDirtyBoard()) return;

      const resolveSource = (key: string): { id: string; label: string; topo: Topology } | null => {
        if (key === "live") {
          return { id: "live", label: "Live", topo: topology };
        }
        if (key.startsWith("board:")) {
          const id = key.slice("board:".length);
          const b = board.boards.find((x) => x.id === id);
          if (!b) return null;
          return { id: key, label: b.name, topo: boardToTopology(b, topology) };
        }
        return null;
      };

      const from = resolveSource(fromKey);
      const to = resolveSource(toKey);
      if (!from || !to) {
        showToast("Selected comparison source is unavailable");
        return;
      }

      const diff = computeTopologyDiff(
        { id: from.id, label: from.label },
        { id: to.id, label: to.label },
        from.topo,
        to.topo
      );
      setActiveDiff(diff);
      setStressEnabled(false);
      setRampUpPlaying(false);
      setTeamsEnabled(false);
      board.setActiveBoardId(null);
      setSelection(null);
      setSelectedDraft(null);
      setInspectorOpen(true);
      showToast(`Comparing ${from.label} → ${to.label}`);
    },
    [board, showToast, topology]
  );

  const handleDeleteReleaseSnapshot = async (snapshotId: string) => {
    try {
      await atlasApi.deleteTopologySnapshot(snapshotId);
      setReleaseSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
      if (activeDiff?.from.id === snapshotId || activeDiff?.to.id === snapshotId) {
        handleExitDiff();
      }
      void refreshChangeFeed();
      showToast("Release snapshot deleted");
    } catch (err) {
      showToast(`Delete failed: ${(err as Error).message}`);
    }
  };

  // Apply deep links (?service=...&view=architecture&module=...&focus=...&diffFrom=...&diffTo=...) once initial load settles.
  useEffect(() => {
    if (deepLinkAppliedRef.current) return;
    if (dropzoneMode || sharedView !== null || authGate.required) return;
    if (!initialLoadSettled) return;
    const link = parseDeepLink(window.location.search);
    if (!link.service && !link.focus && !link.diffFrom) {
      deepLinkAppliedRef.current = true;
      return;
    }
    if ((link.service || link.focus) && topology.services.length === 0 && topology.containers.length === 0 && !link.diffFrom) {
      return;
    }
    deepLinkAppliedRef.current = true;

    if (link.diffFrom) {
      const gen = loadGenRef.current;
      const wsId = activeWorkspaceIdRef.current;
      void atlasApi
        .getTopologyDiff(link.diffFrom, link.diffTo || "live")
        .then((diff) => {
          if (gen !== loadGenRef.current || wsId !== activeWorkspaceIdRef.current) return;
          setActiveDiff(diff);
          board.setActiveBoardId(null);
          showToast("Diff loaded");
        })
        .catch(() => {
          if (gen !== loadGenRef.current || wsId !== activeWorkspaceIdRef.current) return;
          handleExitDiff();
          showToast("Requested snapshot is no longer available");
        });
    }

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
  }, [
    authGate.required,
    board.setActiveBoardId,
    dropzoneMode,
    handleExitDiff,
    initialLoadSettled,
    sharedView,
    showToast,
    topology,
  ]);

  const isLiveEmpty = topology.services.length === 0 && topology.containers.length === 0;
  const isBlankBoard = isBlankBoardMode(currentDraft);
  const showStressOverlay = Boolean(
    stressEnabled && activeStressReport && !drilldownService && !embedMode && !dropzoneMode
  );
  const showTeamsOverlay = Boolean(
    teamsEnabled && teamTopologiesFindings && !drilldownService && !embedMode && !dropzoneMode
  );

  useEffect(() => {
    if (!showStressOverlay && !showTeamsOverlay) {
      setBottomPanelHeight(0);
      return;
    }
    const target = bottomPanelWrapRef.current?.firstElementChild as HTMLElement | null;
    if (!target) {
      setBottomPanelHeight(0);
      return;
    }
    const measure = () => {
      const h = Math.round(target.getBoundingClientRect().height);
      setBottomPanelHeight((prev) => (Math.abs(prev - h) > 2 ? h : prev));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(target);
    return () => ro.disconnect();
  }, [showStressOverlay, showTeamsOverlay]);

  const isEmpty = !isBlankBoard && !activeDiff && isLiveEmpty;

  const commandPaletteItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [];
    const presetItems: CommandPaletteItem[] = [];

    if (!isReadOnly && board.activeBoard && !sharedView) {
      for (const p of ARCHITECTURE_PRESETS) {
        const cap = p.defaultSimProfile.capacityRps;
        const formatCap =
          cap !== undefined
            ? cap >= 1000
              ? cap % 1000 === 0
                ? `${cap / 1000}k rps`
                : `${(cap / 1000).toFixed(1)}k rps`
              : `${cap} rps`
            : "";
        const replicas = p.defaultSimProfile.replicas ?? 1;
        const shards = p.defaultSimProfile.shards ?? 1;
        const metaParts = [ARCHITECTURE_LAYER_LABELS[p.layer]];
        if (formatCap) metaParts.push(formatCap);
        metaParts.push(`×${replicas}`);
        if (shards > 1) metaParts.push(`${shards}sh`);
        presetItems.push({
          id: `preset:${p.id}`,
          group: "preset",
          label: `Add ${p.name}`,
          subtitle: metaParts.join(" · "),
          badge: p.shortLabel,
          keywords: [p.shortLabel, p.layer, ...p.keywords],
        });
      }
    }

    const isEmptyStandaloneBoard =
      isBlankBoard &&
      (board.activeBoard?.addedNodes.length ?? 0) === 0 &&
      (board.activeBoard?.addedContainers?.length ?? 0) === 0;

    if (isEmptyStandaloneBoard && presetItems.length > 0) {
      items.push(...presetItems);
    }

    for (const svc of effectiveTopology.services) {
      const subtitle = [svc.domain, svc.owner].filter(Boolean).join(" · ") || svc.language || undefined;
      items.push({
        id: `service:${svc.id}`,
        group: "service",
        label: svc.name,
        subtitle,
        badge: svc.language,
        keywords: [svc.id, svc.domain ?? "", svc.owner ?? "", svc.language ?? ""].filter(Boolean),
      });
    }

    for (const c of effectiveTopology.containers) {
      for (const r of c.resources) {
        items.push({
          id: `resource:${r.id}`,
          group: "resource",
          label: r.name,
          subtitle: c.name,
          badge: r.kind,
          keywords: [r.id, c.name, r.kind],
        });
      }
    }

    for (const d of domainSummaries) {
      items.push({
        id: `domain:${d.name}`,
        group: "domain",
        label: d.name,
        subtitle: `${d.serviceCount} ${d.serviceCount === 1 ? "service" : "services"}`,
        keywords: ["domain", "namespace"],
      });
    }

    if (!isEmptyStandaloneBoard && presetItems.length > 0) {
      items.push(...presetItems);
    }

    if (!isEmpty) {
      items.push(
        {
          id: "action:toggle-explorer",
          group: "action",
          label: explorerOpen ? "Hide Explorer Sidebar" : "Show Explorer Sidebar",
          keywords: ["sidebar", "panel", "explorer", "tree"],
        },
        {
          id: "action:toggle-inspector",
          group: "action",
          label: inspectorOpen ? "Hide Inspector Panel" : "Show Inspector Panel",
          keywords: ["panel", "details", "inspector", "blast radius"],
        },
        ...(!isBlankBoard
          ? [
              {
                id: "action:toggle-findings",
                group: "action" as const,
                label: heuristicsEnabled ? "Disable Findings Lens" : "Enable Findings Lens",
                badge: findings.length > 0 ? String(findings.length) : undefined,
                keywords: ["heuristics", "findings", "issues", "audit"],
              },
            ]
          : []),
        {
          id: "action:toggle-telemetry",
          group: "action",
          label: telemetry.telemetryOpen ? "Close Telemetry Drawer" : "Open Telemetry Drawer",
          keywords: ["traces", "logs", "errors", "metrics", "telemetry"],
        }
      );
    }

    if (!isEmpty && !sharedView && !dropzoneMode) {
      items.push(
        {
          id: "action:open-change-feed",
          group: "action",
          label: "Open Change Feed",
          subtitle: "Inspect observed architecture drift and snapshots",
          keywords: ["drift", "changes", "feed", "diff", "history", "snapshots"],
        },
        {
          id: "action:preview-digest",
          group: "action",
          label: "Preview Architecture Digest",
          subtitle: "Review Markdown summary of changes since baseline",
          keywords: ["digest", "weekly", "summary", "markdown", "webhook", "drift"],
        }
      );
    }

    items.push({
      id: "action:toggle-theme",
      group: "action",
      label: theme === "light" ? "Switch Theme to Dark" : "Switch Theme to Light",
      keywords: ["theme", "dark", "light", "appearance"],
    });

    if (canEdit && !sharedView && !isEmpty) {
      items.push({
        id: "action:fork-live",
        group: "action",
        label: "Fork Live Board",
        subtitle: "Create editable copy of live architecture",
        keywords: ["fork", "board", "draft", "duplicate"],
      });
    }

    if (canEdit && !sharedView) {
      items.push({
        id: "action:new-blank-board",
        group: "action",
        label: "New Blank Board",
        subtitle: "Start an architecture board from scratch",
        keywords: ["blank", "board", "create", "new"],
      });
    }

    if (!isEmpty && !isBlankBoard) {
      items.push(
        {
          id: "action:toggle-edge-flow",
          group: "action",
          label: showEdgeFlow ? "Pause Edge Flow Animation" : "Enable Edge Flow Animation",
          keywords: ["animation", "flow", "edges", "traffic"],
        },
        {
          id: "action:clear-filters",
          group: "action",
          label: "Clear Filters",
          subtitle: "Reset search, domain, focus, window, and overlays",
          keywords: ["reset", "clear", "filters"],
        }
      );
    }

    if (!dropzoneDisabled) {
      items.push({
        id: "action:open-dropzone",
        group: "action",
        label: "Open Browser Dropzone",
        subtitle: "Inspect YAML locally (0 bytes uploaded)",
        keywords: ["dropzone", "local", "yaml", "privacy"],
      });
    }

    if (!isEmpty) {
      items.push(
        {
          id: "action:export-png",
          group: "action",
          label: "Export PNG (2x Retina)",
          keywords: ["export", "download", "image", "png"],
        },
        {
          id: "action:export-svg",
          group: "action",
          label: "Export Vector SVG",
          keywords: ["export", "download", "vector", "svg"],
        },
        {
          id: "action:export-mermaid",
          group: "action",
          label: "Export Mermaid Diagram",
          keywords: ["export", "copy", "mermaid", "mmd"],
        }
      );
    }

    if (isAdmin && !sharedView && !isBlankBoard) {
      items.push({
        id: "action:open-connect",
        group: "action",
        label: "Connect Infrastructure",
        subtitle: "Attach Postgres, Kafka, RabbitMQ, or Redis",
        keywords: ["connect", "postgres", "kafka", "rabbitmq", "redis", "attach", "wizard", "source"],
      });
      items.push({
        id: "action:load-demo",
        group: "action",
        label: "Load Demo Architecture",
        keywords: ["demo", "seed", "sample"],
      });
      if (!isEmpty) {
        items.push({
          id: "action:reset-workspace",
          group: "action",
          label: "Reset Workspace",
          subtitle: "Clear topology and telemetry in current workspace",
          keywords: ["reset", "clear", "delete"],
        });
      }
    }

    return items;
  }, [
    effectiveTopology,
    domainSummaries,
    isReadOnly,
    board.activeBoard,
    isEmpty,
    isBlankBoard,
    explorerOpen,
    inspectorOpen,
    heuristicsEnabled,
    findings.length,
    telemetry.telemetryOpen,
    theme,
    canEdit,
    isAdmin,
    sharedView,
    showEdgeFlow,
    dropzoneDisabled,
    dropzoneMode,
  ]);

  const handleExecuteCommand = useCallback(
    (item: CommandPaletteItem) => {
      if (item.group === "service") {
        const svcId = item.id.slice("service:".length);
        const svc = effectiveTopology.services.find((s) => s.id === svcId);
        if (svc) {
          const isVisibleNow = visibleTopology.services.some((s) => s.id === svcId);
          if (!isVisibleNow) {
            if (activeDomain) setActiveDomain(null);
            if (focusTarget) setFocusTarget(null);
          }
          handleSelect({ type: "service", service: svc });
          setCenterNodeRequest({ id: svc.id, seq: Date.now() });
        }
        return;
      }

      if (item.group === "resource") {
        const resId = item.id.slice("resource:".length);
        for (const c of effectiveTopology.containers) {
          const r = c.resources.find((res) => res.id === resId);
          if (r) {
            const isVisibleNow = visibleTopology.containers.some((vc) =>
              vc.resources.some((vr) => vr.id === resId)
            );
            if (!isVisibleNow) {
              if (activeDomain) setActiveDomain(null);
              if (focusTarget) setFocusTarget(null);
            }
            handleSelect({ type: "resource", resource: r, containerName: c.name });
            setCenterNodeRequest({ id: r.id, seq: Date.now() });
            return;
          }
        }
        return;
      }

      if (item.group === "domain") {
        const domainName = item.id.slice("domain:".length);
        setActiveDomain(domainName);
        setSearch("");
        showToast(`Drilled into domain: ${domainName}`);
        return;
      }

      if (item.group === "preset") {
        const presetId = item.id.slice("preset:".length);
        const preset = getArchitecturePreset(presetId);
        const id = board.handleQuickAddPreset(presetId);
        if (id && preset) {
          setSelection(null);
          setSelectedDraft({ kind: "node", id });
          setInspectorOpen(true);
          setCenterNodeRequest({ id, seq: Date.now() });
          showToast(`Added ${preset.name}`);
        }
        return;
      }

      switch (item.id) {
        case "action:toggle-explorer":
          setExplorerOpen((v) => !v);
          break;
        case "action:toggle-inspector":
          setInspectorOpen((v) => !v);
          break;
        case "action:toggle-findings":
          handleToggleHeuristics();
          break;
        case "action:toggle-telemetry":
          telemetry.setTelemetryOpen((v) => !v);
          break;
        case "action:open-change-feed":
          handleOpenChangeFeed();
          break;
        case "action:preview-digest":
          setDigestModalOpen(true);
          break;
        case "action:toggle-theme":
          setTheme((t) => (t === "light" ? "dark" : "light"));
          break;
        case "action:fork-live":
          if (!board.confirmLeaveDirtyBoard()) return;
          void board.handleDuplicateLive();
          break;
        case "action:new-blank-board":
          if (!board.confirmLeaveDirtyBoard()) return;
          void board.handleCreateBlankBoard();
          break;
        case "action:toggle-edge-flow":
          handleToggleEdgeFlow();
          break;
        case "action:clear-filters":
          handleClearFilters();
          break;
        case "action:open-dropzone":
          if (!board.confirmLeaveDirtyBoard()) return;
          enterDropzoneMode();
          break;
        case "action:export-png":
          void handleExportPng();
          break;
        case "action:export-svg":
          handleExportSvg();
          break;
        case "action:export-mermaid":
          void handleExportMermaid();
          break;
        case "action:open-connect":
          setConnectModalOpen(true);
          break;
        case "action:load-demo":
          void handleSeedDemo();
          break;
        case "action:reset-workspace":
          void handleResetWorkspace();
          break;
        default:
          break;
      }
    },
    [
      effectiveTopology,
      visibleTopology,
      activeDomain,
      focusTarget,
      handleSelect,
      showToast,
      handleToggleHeuristics,
      handleOpenChangeFeed,
      telemetry.setTelemetryOpen,
      board,
      handleToggleEdgeFlow,
      handleClearFilters,
      enterDropzoneMode,
      handleExportPng,
      handleExportSvg,
      handleExportMermaid,
      handleSeedDemo,
      handleResetWorkspace,
    ]
  );

  const hasLiveDrift = useMemo(
    () => changeFeed.some((entry) => entry.kind === "live_drift" && entry.hasChanges),
    [changeFeed]
  );

  const telemetryOpenVisible = telemetry.telemetryOpen && !drilldownService && !embedMode && !isEmpty;
  // Cap layout offset at ~45% viewport height so side panels & zoom dock never collapse or collide with TopBar.
  const compactTelemetryHeight = Math.min(
    telemetry.telemetryHeight,
    Math.max(240, Math.round(telemetry.viewportHeight * 0.45))
  );
  const telemetryOffsetPx = telemetryOpenVisible ? `${compactTelemetryHeight}px` : "0px";
  const telemetryDockOffsetPx = telemetryOpenVisible ? `${compactTelemetryHeight + 12}px` : "72px";
  const panelBottomReservePx = telemetryOpenVisible ? `${compactTelemetryHeight + 12}px` : "72px";

  if (dropzoneMode) {
    return (
      <>
        <Suspense fallback={null}>
          <DropzoneView
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            onExitDropzone={exitDropzoneMode}
            disabled={dropzoneDisabled}
            onNotify={showToast}
          />
        </Suspense>
        {toast && <div className="toast">{toast}</div>}
      </>
    );
  }

  return (
    <div
      className={`app-shell ${showPlaygroundBar ? "app-shell-playground" : ""}`}
      style={
        {
          "--telemetry-offset": telemetryOffsetPx,
          "--telemetry-dock-offset": telemetryDockOffsetPx,
          "--panel-bottom-reserve": panelBottomReservePx,
          "--playground-offset": showPlaygroundBar ? "36px" : "0px",
          "--toast-right": inspectorOpen && !embedMode && !drilldownService ? "344px" : "20px",
          "--stress-left": embedMode
            ? "16px"
            : explorerOpen && !isReadOnly
              ? "368px"
              : explorerOpen
                ? "308px"
                : !isReadOnly
                  ? "74px"
                  : "16px",
          "--stress-right": inspectorOpen && !embedMode && !drilldownService ? "340px" : "16px",
        } as React.CSSProperties
      }
    >
      {!drilldownService && !embedMode && (
        <TopBar
          search={search}
          onSearchChange={setSearch}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onSelectMapLens={handleSelectMapLens}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={(id) => {
            if (!board.confirmLeaveDirtyBoard()) return;
            void handleSelectWorkspace(id);
          }}
          onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
          authMe={authMe}
          playgroundMode={playgroundMode}
          boards={board.boards}
          activeBoardId={board.activeBoardId}
          boardDirty={board.boardDirty}
          onRenameBoard={board.handleRenameBoard}
          onSelectLive={() => {
            if (!board.confirmLeaveDirtyBoard()) return;
            board.setActiveBoardId(null);
          }}
          onSelectBoard={(id) => {
            if (id !== board.activeBoardId && !board.confirmLeaveDirtyBoard()) return;
            board.setActiveBoardId(id);
          }}
          onDuplicateLive={() => {
            if (!board.confirmLeaveDirtyBoard()) return;
            void board.handleDuplicateLive();
          }}
          onCreateBlankBoard={() => {
            if (!board.confirmLeaveDirtyBoard()) return;
            void board.handleCreateBlankBoard();
          }}
          onImportBoardJson={(raw) => {
            if (!board.confirmLeaveDirtyBoard()) return;
            void board.handleImportBoardJson(raw);
          }}
          onDeleteBoard={(id) => void board.handleDeleteBoard(id)}
          isEmpty={isEmpty}
          isLiveEmpty={isLiveEmpty}
          isBlankBoard={isBlankBoard}
          liveRefresh={liveRefresh}
          onToggleLiveRefresh={() => setLiveRefresh((v) => !v)}
          heuristicsEnabled={heuristicsEnabled}
          findingsCount={activeFindings.length}
          onToggleHeuristics={handleToggleHeuristics}
          stressEnabled={stressEnabled}
          onToggleStress={handleToggleStress}
          teamsEnabled={teamsEnabled}
          teamsCount={activeTeams.length}
          onToggleTeams={handleToggleTeams}
          scrapeStatuses={scrapeStatuses}
          onRunScrapers={() => void handleRunScrapers()}
          releaseSnapshots={releaseSnapshots}
          activeDiffLabel={activeDiff ? `${activeDiff.from.label} → ${activeDiff.to.label}` : null}
          hasLiveDrift={hasLiveDrift}
          onCreateReleaseSnapshot={(label) => void handleCreateReleaseSnapshot(label)}
          onCompareReleaseSnapshot={(id) => void handleCompareReleaseSnapshot(id)}
          onComparePair={handleComparePair}
          onDeleteReleaseSnapshot={(id) => void handleDeleteReleaseSnapshot(id)}
          onExitDiff={handleExitDiff}
          onOpenChangeFeed={!sharedView && !dropzoneMode && !embedMode ? handleOpenChangeFeed : undefined}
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
          onOpenConnect={isAdmin && !sharedView ? () => setConnectModalOpen(true) : undefined}
          onOpenDropzone={
            dropzoneDisabled
              ? undefined
              : () => {
                  if (!board.confirmLeaveDirtyBoard()) return;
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
          onToggleEdgeFlow={handleToggleEdgeFlow}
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
          onOpenTeamSettings={
            isAdmin && localAuthActive ? () => setTeamModalOpen(true) : undefined
          }
          onSignOut={localAuthActive ? () => void handleSignOut() : undefined}
          isBusy={isBusy}
        />
      )}

      {showPlaygroundBar && (
        <PlaygroundBar
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={(id) => {
            if (id === activeWorkspaceId) return;
            if (!board.confirmLeaveDirtyBoard()) return;
            void handleSelectWorkspace(id);
          }}
          onOpenDropzone={
            dropzoneDisabled
              ? undefined
              : () => {
                  if (!board.confirmLeaveDirtyBoard()) return;
                  enterDropzoneMode();
                }
          }
          onNotify={showToast}
        />
      )}

      {!drilldownService && (activeDomain || sharedView || activeDiff || focusTarget) && (
        <div
          className="status-pill-stack"
          style={
            inspectorOpen && !embedMode
              ? {
                  left: explorerOpen ? 304 : 16,
                  right: 336,
                  transform: "none",
                }
              : explorerOpen && !embedMode
                ? {
                    left: 304,
                    right: 16,
                    transform: "none",
                  }
                : undefined
          }
        >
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
                {diffHeuristicsDelta && (
                  <>
                    {diffHeuristicsDelta.sharedDbTables.delta !== 0 &&
                      ` · Shared DB ${diffHeuristicsDelta.sharedDbTables.before}→${diffHeuristicsDelta.sharedDbTables.after}`}
                    {diffHeuristicsDelta.distributedCycles.delta !== 0 &&
                      ` · Cycles ${diffHeuristicsDelta.distributedCycles.before}→${diffHeuristicsDelta.distributedCycles.after}`}
                    {diffHeuristicsDelta.orphanResources.delta !== 0 &&
                      ` · Orphans ${diffHeuristicsDelta.orphanResources.before}→${diffHeuristicsDelta.orphanResources.after}`}
                    {diffHeuristicsDelta.maxBlastRadius.delta !== 0 &&
                      ` · Blast ${diffHeuristicsDelta.maxBlastRadius.before}→${diffHeuristicsDelta.maxBlastRadius.after}`}
                  </>
                )}
                {diffBreakingPointDelta &&
                  ` · BP ${diffBreakingPointDelta.before ?? "∞"}→${diffBreakingPointDelta.after ?? "∞"} RPS`}
              </span>
              <button className="btn btn-sm" onClick={handleExitDiff}>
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
        <Suspense fallback={null}>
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
        </Suspense>
      ) : (
        <main className={isEmpty ? "workspace workspace-fullbleed workspace-onboarding" : "workspace workspace-fullbleed"}>
          {!isEmpty && !embedMode && (
            <ExplorerSidebar
              topology={overviewTopology}
              selection={selection}
              focusTarget={focusTarget}
              errorCountByService={telemetry.telemetrySummary?.errorCountByService}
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
              activeTab={explorerTab}
              onTabChange={(tab) => {
                setExplorerTab(tab);
                if (tab === "changes") void refreshChangeFeed();
              }}
              changeFeed={changeFeed}
              showChangesTab={!sharedView && !dropzoneMode && !embedMode}
              activeDiffFromId={activeDiff?.from.id ?? null}
              activeDiffToId={activeDiff?.to.id ?? null}
              onSelectChangeEntry={(entry) => {
                void handleCompareReleaseSnapshot(entry.from.id, entry.to.id);
              }}
              onOpenDigestPreview={() => setDigestModalOpen(true)}
            />
          )}

          {isEmpty ? (
            <div className="onboarding-card">
              <h2>Welcome to All In Eye (AINE)</h2>
              <p className="muted">
                Start immediately from a proven architecture template, connect your live system, or open a blank canvas.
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
              {canStartBoard && (
                <section className="onboarding-templates-section" aria-label="Starter architecture templates">
                  <div className="onboarding-section-head">
                    <span className="onboarding-section-label">Start from a Template</span>
                    <button
                      type="button"
                      className="btn-link onboarding-toggle-templates"
                      aria-expanded={showAllOnboardingTemplates}
                      onClick={() => setShowAllOnboardingTemplates((v) => !v)}
                    >
                      {showAllOnboardingTemplates
                        ? "Show fewer templates"
                        : `Show all ${BOARD_TEMPLATES.length} templates`}
                    </button>
                  </div>
                  <div className="onboarding-template-grid">
                    {(showAllOnboardingTemplates ? BOARD_TEMPLATES : getFeaturedStarterTemplates()).map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="onboarding-template-card"
                        disabled={isBusy}
                        onClick={() => void board.handleCreateBoardFromTemplate(tpl.id)}
                      >
                        <span className="onboarding-template-title">{tpl.name}</span>
                        <span className="onboarding-template-desc">{tpl.description}</span>
                        {tpl.tags && tpl.tags.length > 0 && (
                          <span className="onboarding-template-tags">
                            {tpl.tags.map((tag) => (
                              <span key={tag} className="onboarding-template-tag">
                                {tag}
                              </span>
                            ))}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {canStartBoard && (
                <div className="onboarding-secondary-label">
                  Or connect a live system / start blank
                </div>
              )}
              <div className="onboarding-actions">
                <button
                  className={canStartBoard ? "btn" : "btn btn-accent"}
                  onClick={handleSeedDemo}
                  disabled={isBusy}
                >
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
                      if (!board.confirmLeaveDirtyBoard()) return;
                      enterDropzoneMode();
                    }}
                  >
                    Local Dropzone (Private)
                  </button>
                )}
                {canStartBoard && (
                  <button
                    className="btn"
                    onClick={() => void board.handleCreateBlankBoard()}
                    disabled={isBusy}
                  >
                    + Blank Board
                  </button>
                )}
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
              layoutResetKey={`${board.activeBoard?.id ?? "live"}:${focusTarget?.id ?? "all"}:${activeDomain ?? "all"}:${collapsedDomains.size}:${visibleTopology.services.length}:${visibleTopology.containers.length}`}
              theme={theme}
              search={search}
              selection={selection}
              readOnly={isReadOnly}
              showDraftOverlay={showDraftOverlay}
              draft={currentDraft}
              savingBoard={board.savingBoard}
              onAddDraftEdge={board.handleAddDraftEdge}
              onSaveBoard={() => void board.handleSaveBoard()}
              onClearBoard={board.handleClearBoard}
              onResetBoardPositions={board.handleResetBoardPositions}
              onExportBoardJson={board.handleExportBoardJson}
              onImportBoardJson={(raw) => void board.handleImportBoardJson(raw)}
              onShareBoard={() => void board.handleShareBoard()}
              onRevokeShareBoard={() => void board.handleRevokeShareBoard()}
              onBackgroundClick={() => {
                setSelection(null);
                if (!heuristicsEnabled) {
                  setInspectorOpen(false);
                }
              }}
              onSelect={handleSelect}
              onToggleExpandGroup={handleToggleExpandGroup}
              onOpenDrilldown={handleOpenDrilldown}
              onMoveNode={board.handleMoveNode}
              onMoveDraftNode={(id, pos) =>
                board.updateActiveBoard(
                  (prev) => ({
                    ...prev,
                    addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, ...pos } : n)),
                  }),
                  false
                )
              }
              onMoveDraftNote={(id, pos) =>
                board.updateActiveBoard(
                  (prev) => ({
                    ...prev,
                    notes: prev.notes.map((n) => (n.id === id ? { ...n, ...pos } : n)),
                  }),
                  false
                )
              }
              onMoveDraftContainer={(id, pos) =>
                board.updateActiveBoard(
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
              onAddDraftNodeAt={board.handleAddDraftNodeAt}
              onAddDraftPresetAt={board.handleAddPresetNodeAt}
              onAddDraftContainerAt={board.handleAddDraftContainerAt}
              onAddDraftNoteAt={board.handleAddDraftNoteAt}
              onRenameDraftNode={(id, name) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, name } : n)),
                }))
              }
              onRenameDraftContainer={(id, name) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedContainers: (prev.addedContainers ?? []).map((c) => (c.id === id ? { ...c, name } : c)),
                }))
              }
              onRenameDraftNote={(id, text) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  notes: prev.notes.map((n) => (n.id === id ? { ...n, text } : n)),
                }))
              }
              onRenameDraftEdge={(id, label) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedEdges: prev.addedEdges.map((e) => (e.id === id ? { ...e, label: label || undefined } : e)),
                }))
              }
              onRemoveDraftNode={(id) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedNodes: prev.addedNodes.filter((n) => n.id !== id),
                  addedEdges: prev.addedEdges.filter((e) => e.from !== id && e.to !== id),
                }))
              }
              onRemoveDraftContainer={(id) => {
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedContainers: (prev.addedContainers ?? []).filter((c) => c.id !== id),
                  addedNodes: prev.addedNodes.map((n) => (n.containerId === id ? { ...n, containerId: undefined } : n)),
                  addedEdges: prev.addedEdges.filter((e) => e.from !== id && e.to !== id),
                }));
                setSelectedDraft((s) => (s?.kind === "container" && s.id === id ? null : s));
              }}
              onRemoveDraftNote={(id) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  notes: prev.notes.filter((n) => n.id !== id),
                }))
              }
              onRemoveDraftEdge={(id) =>
                board.updateActiveBoard((prev) => ({
                  ...prev,
                  addedEdges: prev.addedEdges.filter((e) => e.id !== id),
                }))
              }
              onDuplicateDraftNode={(id) =>
                board.updateActiveBoard((prev) => {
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
              canUndo={board.boardPast.length > 0}
              canRedo={board.boardFuture.length > 0}
              onUndo={board.handleUndoBoard}
              onRedo={board.handleRedoBoard}
              onAutoLayoutBoard={board.handleAutoLayoutBoard}
              onInsertTemplate={board.handleInsertTemplate}
              userTemplates={userObjectTemplates}
              onInsertUserTemplate={board.handleInsertUserTemplate}
              onSaveAsTemplate={(name) => {
                if (!board.activeBoard) return;
                const tpl = captureObjectTemplateFromBoard(board.activeBoard, name);
                if (!tpl) {
                  showToast("Add at least one object before saving a template");
                  return;
                }
                setUserObjectTemplates(saveUserObjectTemplate(tpl));
                showToast(`Saved template "${tpl.name}"`);
              }}
              onDeleteUserTemplate={(id) => {
                setUserObjectTemplates(deleteUserObjectTemplate(id));
                showToast("Deleted template");
              }}
              errorCountByService={telemetry.telemetrySummary?.errorCountByService}
              highlightedNodeIds={combinedHighlightedNodes}
              highlightedEdgeIds={combinedHighlightedEdges}
              diffNodeStatus={mergedDiffView?.nodeStatus}
              diffEdgeStatus={mergedDiffView?.edgeStatus}
              staleServiceIds={staleServiceIds}
              showEdgeFlow={showEdgeFlow}
              stressReport={stressEnabled ? activeStressReport : null}
              killedNodeId={stressKilledNodeId}
              killedZones={stressEnabled && !activeDiff && stressKilledZone ? [stressKilledZone] : undefined}
              latencySpikeNodeId={stressLatencySpikeNodeId}
              latencySpikeMs={stressLatencySpikeMs}
              onToggleKillNode={(nodeId) => {
                setStressKilledNodeId((prev) => (prev === nodeId ? "" : nodeId));
                setStressScenarioId("custom");
              }}
              onToggleLatencySpike={(nodeId) => {
                setStressLatencySpikeNodeId((prev) => {
                  const next = prev === nodeId ? "" : nodeId;
                  setStressLatencySpikeMs(next ? 500 : 0);
                  return next;
                });
                setStressScenarioId("custom");
              }}
              teamsEnabled={teamsEnabled}
              teams={activeTeams}
              teamInteractions={activeTeamInteractions}
              onDrillIntoDomain={(d) => {
                setActiveDomain(d);
                showToast(`Drilled into domain: ${d}`);
              }}
              safeInsets={(() => {
                const EXPLORER_W = 280;
                const EXPLORER_LEFT = 12;
                const PALETTE_LEFT_SHIFTED = 308;
                const PALETTE_W = 44;
                const DOCK_H = 40;
                const DOCK_BOTTOM_GAP = 14;
                const PANEL_GAP = 16;
                const hasRevisionConflict = Boolean(
                  board.revisionConflict && board.revisionConflict.boardId === board.activeBoardId
                );
                const lockedByOther = Boolean(
                  collaborationEnabled &&
                    board.boardLock &&
                    tabClientId &&
                    board.boardLock.clientId !== tabClientId
                );
                const collabBannerExtraTop =
                  hasRevisionConflict && lockedByOther
                    ? 88
                    : hasRevisionConflict || lockedByOther
                      ? 46
                      : 0;
                return {
                  top: (embedMode ? 24 : showPlaygroundBar ? 20 : 68) + (embedMode ? 0 : collabBannerExtraTop),
                  right: inspectorOpen && !embedMode ? 12 + 312 + PANEL_GAP : 24,
                  bottom: telemetryOpenVisible
                    ? compactTelemetryHeight + DOCK_BOTTOM_GAP + DOCK_H + 44
                    : (showStressOverlay || showTeamsOverlay)
                      ? bottomPanelHeight > 0
                        ? bottomPanelHeight + 62 + 16
                        : 250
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
              boardDirty={board.boardDirty}
              boardInfoOpen={inspectorOpen && !selection}
              onOpenBoardInfo={() => {
                setSelection(null);
                setSelectedDraft(null);
                setInspectorOpen(true);
              }}
              onCommitMove={board.handleCommitMove}
              onClickServiceErrors={(svc) => {
                setSelection({ type: "service", service: svc });
                setInspectorOpen(true);
                telemetry.setTelemetryTab("errors");
                telemetry.setTelemetryOpen(true);
              }}
              centerNodeRequest={centerNodeRequest}
              shortcutsDisabled={commandPaletteOpen || teamModalOpen || digestModalOpen || showAuthGate}
              onDraftSelectionChange={setHasSelectedDraft}
              onSelectDraft={handleSelectDraft}
              externalSelectedDraft={selectedDraft}
              participants={collaborationEnabled ? board.participants : []}
              boardLock={collaborationEnabled ? board.boardLock : null}
              clientId={tabClientId}
              canComment={canCommentPins}
              canResolveComments={canCommentPins && canEdit}
              onAcquireLock={
                collaborationEnabled && canEdit ? () => void board.handleAcquireLock() : undefined
              }
              onReleaseLock={
                collaborationEnabled && canEdit ? () => void board.handleReleaseLock() : undefined
              }
              onTakeOverLock={
                collaborationEnabled && canEdit ? () => void board.handleTakeOverLock() : undefined
              }
              onForkBoard={
                collaborationEnabled && canEdit ? () => void board.handleForkBoard() : undefined
              }
              hasRevisionConflict={
                Boolean(board.revisionConflict && board.revisionConflict.boardId === board.activeBoardId)
              }
              conflictRevision={board.revisionConflict?.currentRevision ?? 0}
              onReloadLatestFromConflict={board.handleReloadLatestFromConflict}
              onAddPinComment={
                canCommentPins
                  ? (text, x, y) => void board.handleAddBoardComment("board", text, { x, y })
                  : undefined
              }
              onResolveComment={
                canCommentPins && canEdit
                  ? (commentId, resolved) => void board.handleResolveBoardComment(commentId, resolved)
                  : undefined
              }
              onSpawnAndConnect={board.handleSpawnAndConnect}
              onResizeDraftContainer={board.handleResizeDraftContainer}
              onReparentDraftNode={board.handleReparentDraftNode}
              onBulkMoveDraftItems={board.handleBulkMoveDraftItems}
              onBulkDeleteDraftItems={board.handleBulkDeleteDraftItems}
              onSaveSelectionAsTemplate={(name, selectedNodeIds, selectedContainerIds) => {
                if (!board.activeBoard) return;
                const tpl = captureObjectTemplateFromSelection(
                  board.activeBoard,
                  selectedNodeIds,
                  selectedContainerIds,
                  name
                );
                if (!tpl) {
                  showToast("Select at least one service, resource, or container");
                  return;
                }
                setUserObjectTemplates(saveUserObjectTemplate(tpl));
                showToast(`Saved selection template "${tpl.name}"`);
              }}
              teamsEditable={!board.activeBoard || !isReadOnly}
              teamsLassoActive={teamsLassoActive}
              onTeamsLassoActiveChange={setTeamsLassoActive}
              onCreateTeamFromCanvas={(team) => {
                setActiveTeamsAndInteractions([...activeTeams, team], activeTeamInteractions);
                showToast(`Created team "${team.name}"`);
              }}
              onUpdateTeamMembers={(teamId, serviceIds, resourceIds) => {
                const next = activeTeams.map((t) =>
                  t.id === teamId
                    ? {
                        ...t,
                        serviceIds,
                        resourceIds: resourceIds.length > 0 ? resourceIds : undefined,
                      }
                    : t
                );
                setActiveTeamsAndInteractions(next, activeTeamInteractions);
              }}
              onAssignIdsToTeam={(teamId, serviceIds, resourceIds) => {
                const next = activeTeams.map((t) => {
                  if (t.id !== teamId) return t;
                  const mergedSvc = Array.from(new Set([...(t.serviceIds ?? []), ...serviceIds]));
                  const mergedRes = Array.from(new Set([...(t.resourceIds ?? []), ...resourceIds]));
                  return {
                    ...t,
                    serviceIds: mergedSvc,
                    resourceIds: mergedRes.length > 0 ? mergedRes : undefined,
                  };
                });
                setActiveTeamsAndInteractions(next, activeTeamInteractions);
                showToast("Assigned selection to team");
              }}
            />
          )}

          {inspectorOpen && !embedMode && (
            <InspectorPanel
              selection={selection}
              topology={overviewTopology}
              findings={activeFindings}
              heuristicsEnabled={heuristicsEnabled}
              activeFindingId={activeFindingId}
              onSelectFinding={setActiveFindingId}
              bindings={bindings}
              draftMode={!isReadOnly}
              playgroundMode={playgroundMode}
              canEdit={sharedView === null && activeDiff === null && canEdit}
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
              onToggleRemoveEdge={board.handleToggleRemoveEdge}
              onOpenDrilldown={handleOpenDrilldown}
              onSelectService={(svc) => handleSelect({ type: "service", service: svc })}
              onOpenTelemetry={(tab, svc) => {
                if (svc) {
                  setSelection({ type: "service", service: svc });
                }
                telemetry.setTelemetryTab(tab);
                telemetry.setTelemetryOpen(true);
              }}
              staleServiceIds={staleServiceIds}
              boardStatus={currentDraft.status}
              boardComments={currentDraft.comments}
              boardVersions={board.boardVersions}
              onUpdateBoardStatus={(st) => void board.handleUpdateBoardStatus(st)}
              onAddBoardComment={(targetId, text) => void board.handleAddBoardComment(targetId, text)}
              onResolveBoardComment={(cid, res) => void board.handleResolveBoardComment(cid, res)}
              onRestoreBoardVersion={(vid) => void board.handleRestoreBoardVersion(vid)}
              selectedDraft={selectedDraft}
              activeBoard={board.activeBoard}
              onUpdateDraftNode={board.handleUpdateDraftNode}
              onUpdateDraftContainer={board.handleUpdateDraftContainer}
              onUpdateDraftEdge={board.handleUpdateDraftEdge}
              onUpdateDraftNote={board.handleUpdateDraftNote}
              onDuplicateDraftNode={(id) =>
                board.updateActiveBoard((prev) => {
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
              onDeleteDraftItem={(item) => {
                if (item.kind === "node") {
                  board.updateActiveBoard((prev) => ({
                    ...prev,
                    addedNodes: prev.addedNodes.filter((n) => n.id !== item.id),
                    addedEdges: prev.addedEdges.filter((e) => e.from !== item.id && e.to !== item.id),
                  }));
                } else if (item.kind === "container") {
                  board.updateActiveBoard((prev) => ({
                    ...prev,
                    addedContainers: (prev.addedContainers ?? []).filter((c) => c.id !== item.id),
                    addedNodes: prev.addedNodes.map((n) =>
                      n.containerId === item.id ? { ...n, containerId: undefined } : n
                    ),
                  }));
                } else if (item.kind === "edge") {
                  board.updateActiveBoard((prev) => ({
                    ...prev,
                    addedEdges: prev.addedEdges.filter((e) => e.id !== item.id),
                  }));
                } else if (item.kind === "note") {
                  board.updateActiveBoard((prev) => ({
                    ...prev,
                    notes: prev.notes.filter((n) => n.id !== item.id),
                  }));
                }
                setSelectedDraft(null);
              }}
              activeDiff={activeDiff}
              diffHeuristicsDelta={diffHeuristicsDelta}
              diffBreakingPointDelta={diffBreakingPointDelta}
              stressEnabled={stressEnabled}
              killedNodeId={stressKilledNodeId}
              onToggleKillNode={(nodeId) => {
                setStressKilledNodeId((prev) => (prev === nodeId ? "" : nodeId));
              }}
              latencySpikeNodeId={stressLatencySpikeNodeId}
              onToggleLatencySpike={(nodeId) => {
                if (stressLatencySpikeNodeId === nodeId) {
                  setStressLatencySpikeNodeId("");
                } else {
                  setStressLatencySpikeNodeId(nodeId);
                  setStressLatencySpikeMs(500);
                }
              }}
              onFocusNode={(nodeId) => setCenterNodeRequest({ id: nodeId, seq: Date.now() })}
              onClose={() => {
                setSelection(null);
                setSelectedDraft(null);
                setInspectorOpen(false);
              }}
            />
          )}
        </main>
      )}

      <div ref={bottomPanelWrapRef}>
      {showStressOverlay && activeStressReport && (
        <Suspense fallback={null}>
          <StressTestPanel
          mode={stressMode}
          onModeChange={(nextMode) => {
            setStressMode(nextMode);
            setRampUpPlaying(false);
            setRampUpFrameIndex(0);
          }}
          scenarios={generatedStressScenarios}
          selectedScenarioId={stressScenarioId}
          onSelectScenario={(id) => {
            const preset = generatedStressScenarios.find((s) => s.id === id);
            if (preset) applyStressScenarioPreset(preset);
            else setStressScenarioId("custom");
          }}
          targetRps={stressTargetRps}
          onTargetRpsChange={(rps) => {
            setStressTargetRps(rps);
            setStressScenarioId("custom");
          }}
          readWriteRatio={stressReadWriteRatio}
          onReadWriteRatioChange={(ratio) => {
            setStressReadWriteRatio(ratio);
            setStressScenarioId("custom");
            setRampUpFrameIndex(0);
          }}
          coldStart={stressColdStart}
          onColdStartChange={(v) => {
            setStressColdStart(v);
            setStressScenarioId("custom");
          }}
          retryStormEnabled={stressRetryStorm}
          onRetryStormChange={(v) => {
            setStressRetryStorm(v);
            setStressScenarioId("custom");
          }}
          killedNodeId={stressKilledNodeId}
          onKilledNodeChange={(id) => {
            setStressKilledNodeId(id);
            setStressScenarioId("custom");
          }}
          availableZones={availableZones}
          killedZone={stressKilledZone}
          onKilledZoneChange={(z) => {
            setStressKilledZone(z);
            setStressScenarioId("custom");
          }}
          latencySpikeNodeId={stressLatencySpikeNodeId}
          onLatencySpikeNodeChange={(nid) => {
            setStressLatencySpikeNodeId(nid);
            setStressScenarioId("custom");
            if (nid && stressLatencySpikeMs === 0) setStressLatencySpikeMs(500);
            if (!nid) setStressLatencySpikeMs(0);
          }}
          latencySpikeMs={stressLatencySpikeMs}
          onLatencySpikeMsChange={(ms) => {
            setStressLatencySpikeMs(ms);
            setStressScenarioId("custom");
          }}
          nodeOptions={stressNodeOptions}
          report={activeStressReport}
          rampUpResult={activeRampUpResult}
          rampUpPlaying={rampUpPlaying}
          onToggleRampUpPlay={() => {
            if (!activeRampUpResult) return;
            if (!rampUpPlaying && rampUpFrameIndex >= activeRampUpResult.frames.length - 1) {
              setRampUpFrameIndex(0);
            }
            setRampUpPlaying((p) => !p);
          }}
          rampUpFrameIndex={rampUpFrameIndex}
          onRampUpFrameChange={(idx) => {
            setRampUpPlaying(false);
            setRampUpFrameIndex(idx);
          }}
          rampUpSpeed={rampUpSpeed}
          onRampUpSpeedChange={setRampUpSpeed}
          onFocusNode={(nodeId) => setCenterNodeRequest({ id: nodeId, seq: Date.now() })}
          breakingPoint={activeStressBreakingPoint}
          pinnedBaseline={pinnedStressBaseline}
          onPinBaseline={() => {
            const label =
              stressScenarioId === "custom"
                ? `Custom @ ${stressTargetRps} RPS`
                : generatedStressScenarios.find((s) => s.id === stressScenarioId)?.name ??
                  `Baseline @ ${stressTargetRps} RPS`;
            setPinnedStressBaseline(
              createPinnedBaseline(
                label,
                activeStressReport,
                activeStressBreakingPoint?.breakingRps ?? null
              )
            );
            showToast(`Pinned stress baseline: ${label}`);
          }}
          onClearBaseline={() => setPinnedStressBaseline(null)}
          onClose={() => {
            setRampUpPlaying(false);
            setStressEnabled(false);
          }}
        />
        </Suspense>
      )}

      {showTeamsOverlay && teamTopologiesFindings && (
        <Suspense fallback={null}>
          <TeamTopologiesPanel
          teams={activeTeams}
          interactions={activeTeamInteractions}
          findings={teamTopologiesFindings}
          serviceOptions={teamServiceOptions}
          resourceOptions={teamResourceOptions}
          theme={theme}
          readOnly={Boolean(board.activeBoard) && isReadOnly}
          isLocalOnly={!board.activeBoard}
          onUpsertTeam={(team) => {
            const exists = activeTeams.some((t) => t.id === team.id);
            const next = exists
              ? activeTeams.map((t) => (t.id === team.id ? team : t))
              : [...activeTeams, team];
            setActiveTeamsAndInteractions(next, activeTeamInteractions);
          }}
          onDeleteTeam={(teamId) => {
            const nextTeams = activeTeams.filter((t) => t.id !== teamId);
            const nextInteractions = activeTeamInteractions.filter(
              (ti) => ti.fromTeamId !== teamId && ti.toTeamId !== teamId
            );
            setActiveTeamsAndInteractions(nextTeams, nextInteractions);
          }}
          onAddInteraction={(ti) => {
            const dup = activeTeamInteractions.some(
              (x) =>
                x.fromTeamId === ti.fromTeamId &&
                x.toTeamId === ti.toTeamId &&
                x.kind === ti.kind
            );
            if (dup) {
              showToast("This team interaction already exists");
              return;
            }
            setActiveTeamsAndInteractions(activeTeams, [...activeTeamInteractions, ti]);
          }}
          onDeleteInteraction={(tiId) => {
            setActiveTeamsAndInteractions(
              activeTeams,
              activeTeamInteractions.filter((ti) => ti.id !== tiId)
            );
          }}
          onSyncFromOwners={() => {
            const merged = deriveTeamsFromServiceOwners(stressTopology, activeTeams);
            const added = merged.length - activeTeams.length;
            if (added > 0) {
              setActiveTeamsAndInteractions(merged, activeTeamInteractions);
              showToast(`Created ${added} ${added === 1 ? "team" : "teams"} from Service.owner`);
            } else {
              showToast("No new teams found in Service.owner");
            }
          }}
          onFocusNode={(nodeId) => setCenterNodeRequest({ id: nodeId, seq: Date.now() })}
          teamTemplates={userTeamTemplates}
          onSaveTeamTemplate={(name) => {
            const tpl = captureTeamTemplateFromBoard(
              activeTeams,
              activeTeamInteractions,
              stressTopology,
              name
            );
            if (!tpl) {
              showToast("Create at least one team before saving a preset");
              return;
            }
            setUserTeamTemplates(saveUserTeamTemplate(tpl));
            showToast(`Saved team preset "${tpl.name}"`);
          }}
          onApplyTeamTemplate={(tpl) => {
            const res = applyTeamTemplateToBoard(
              tpl,
              activeTeams,
              activeTeamInteractions,
              stressTopology
            );
            setActiveTeamsAndInteractions(res.teams, res.interactions);
            showToast(
              `Applied "${tpl.name}": +${res.addedTeams} teams, ${res.matchedMembers} matched nodes`
            );
          }}
          onDeleteTeamTemplate={(id) => {
            setUserTeamTemplates(deleteUserTeamTemplate(id));
            showToast("Deleted team preset");
          }}
          lassoActive={teamsLassoActive}
          onToggleLasso={() => setTeamsLassoActive((v) => !v)}
          onClose={() => {
            setTeamsLassoActive(false);
            setTeamsEnabled(false);
          }}
        />
        </Suspense>
      )}
      </div>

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
        <Suspense fallback={null}>
          <TelemetryDrawer
            workspaceId={activeWorkspaceId}
            open={telemetry.telemetryOpen}
            onToggleOpen={() => telemetry.setTelemetryOpen((v) => !v)}
            height={telemetry.telemetryHeight}
            onHeightChange={telemetry.handleTelemetryHeightChange}
            activeTab={telemetry.telemetryTab}
            onSelectTab={telemetry.setTelemetryTab}
            selectedService={selection?.type === "service" ? selection.service : null}
            summary={telemetry.telemetrySummary}
            activeHighlightedTraceId={telemetry.highlightedTraceId}
            onHighlightTraceOnMap={(traceId, nodeIds) => {
              telemetry.setTraceHighlight(traceId, nodeIds);
              if (traceId) {
                showToast(`Highlighted trace ${traceId.slice(0, 12)} on map (${nodeIds.length} nodes)`);
              }
            }}
          />
        </Suspense>
      )}

      {!drilldownService && !embedMode && commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandPaletteOpen}
            items={commandPaletteItems}
            onClose={() => setCommandPaletteOpen(false)}
            onExecute={handleExecuteCommand}
          />
        </Suspense>
      )}

      {!drilldownService && !embedMode && !sharedView && !playgroundMode && connectModalOpen && (
        <Suspense fallback={null}>
          <ConnectModal
            open={connectModalOpen}
            onClose={() => setConnectModalOpen(false)}
            onTopologyUpdated={(nextTopo, msg) => {
              setTopology(nextTopo);
              showToast(msg);
              if (!playgroundMode) {
                void atlasApi.getScrapeStatus().then(setScrapeStatuses).catch(() => {});
              }
            }}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {!drilldownService && !embedMode && !sharedView && !playgroundMode && isAdmin && localAuthActive && teamModalOpen && (
        <Suspense fallback={null}>
          <TeamSettingsModal
            open={teamModalOpen}
            currentUserId={authMe?.user?.id}
            onClose={() => setTeamModalOpen(false)}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {!drilldownService && !embedMode && !sharedView && !dropzoneMode && digestModalOpen && (
        <Suspense fallback={null}>
          <DigestPreviewModal
            open={digestModalOpen}
            isAdmin={isAdmin}
            playgroundMode={playgroundMode}
            onClose={handleCloseDigestModal}
            onOpenDiff={(fromId, toId) => {
              void handleCompareReleaseSnapshot(fromId, toId);
            }}
            onDigestSent={() => {
              void refreshChangeFeed();
            }}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {showAuthGate && (
        <Suspense fallback={null}>
          <AuthGateModal
            setupRequired={authGate.setupRequired}
            inviteToken={inviteToken}
            sessionExpired={authGate.sessionExpired}
            onAuthenticated={handleAuthenticated}
            onClearInvite={() => {
              setInviteToken(null);
              void atlasApi.getAuthStatus().then((st) => {
                setAuthGate((prev) => ({ ...prev, setupRequired: Boolean(st.setupRequired) }));
              }).catch(() => {});
            }}
          />
        </Suspense>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
