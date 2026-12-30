import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AtlasCanvas } from "../components/AtlasCanvas";
import { collectAvailableZones } from "../components/canvas/nodeBadges";
import { EdgeResilienceSection } from "../components/EdgeResilienceSection";
import { ScalingZoneSection, SIM_PROFILE_BOUNDS } from "../components/ScalingZoneSection";
import { StressTestPanel, type StressNodeOption, type StressRunMode } from "../components/StressTestPanel";
import { TeamTopologiesPanel } from "../components/TeamTopologiesPanel";
import {
  createDraftNodeFromPreset,
  getArchitecturePreset,
  resolveNodeArchetype,
} from "../domain/architecturePresets";
import {
  createBoardHistory,
  pushBoardHistory,
  redoBoardHistory,
  undoBoardHistory,
} from "../domain/boardHistory";
import { parseBoardFromJson, serializeBoardToJson } from "../domain/boardStorage";
import {
  applyBulkDeleteToBoard,
  applyBulkMoveToBoard,
} from "../domain/boardInteractions";
import {
  autoLayoutDraftOverlay,
  BOARD_TEMPLATES,
  findTemplateInsertOrigin,
  inferDraftEdgeMeta,
} from "../domain/boardTemplates";
import { boardToTopology } from "../domain/boardTopology";
import { evaluateArchitectureChallenge } from "../domain/challengeEvaluator";
import {
  buildMergedDiffView,
  computeHeuristicsDelta,
  computeTopologyDiff,
} from "../domain/diff";
import { cloneEdgeResiliencePolicy } from "../domain/edgeResilience";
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
} from "../domain/stressSimulator";
import {
  applyTeamTemplateToBoard,
  captureObjectTemplateFromBoard,
  captureObjectTemplateFromSelection,
  captureTeamTemplateFromBoard,
  deleteUserObjectTemplate,
  deleteUserTeamTemplate,
  instantiateObjectTemplate,
  loadUserObjectTemplates,
  loadUserTeamTemplates,
  saveUserObjectTemplate,
  saveUserTeamTemplate,
  type UserObjectTemplate,
  type UserTeamTemplate,
} from "../domain/userTemplates";
import {
  analyzeTeamTopologies,
  deriveTeamsFromServiceOwners,
} from "../domain/teamTopologies";
import type {
  ArchitectureChallenge,
  ChallengeResult,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNode,
  DraftOverlay,
  EdgeKind,
  NodePosition,
  NodeSimProfile,
  SelectedDraft,
  StressScenario,
  Topology,
} from "../domain/types";
import { computeStyle2Layout } from "../layout/style2Layout";

export type WorkbenchMode = "edit" | "diff" | "stress" | "teams";

export const LAB_EMPTY_TOPOLOGY: Topology = {
  schemaVersion: "1.0.0",
  services: [],
  containers: [],
  edges: [],
};

export interface ArchitectureWorkbenchProps {
  board?: DraftOverlay;
  initialBoard?: DraftOverlay;
  liveBase?: Topology;
  challenge?: ArchitectureChallenge;
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>;
  mode?: WorkbenchMode;
  initialMode?: WorkbenchMode;
  onModeChange?: (mode: WorkbenchMode) => void;
  compareBaseBoard?: DraftOverlay;
  theme?: "light" | "dark";
  readOnly?: boolean;
  onBoardChange?: (board: DraftOverlay) => void;
  onEvaluate?: (result: ChallengeResult) => void;
  className?: string;
  style?: React.CSSProperties;
}

function makeFreshBlankBoard(): DraftOverlay {
  return {
    id: `lab-board-${Date.now()}`,
    name: "Architecture Lab Board",
    mode: "standalone",
    removedEdges: [],
    addedContainers: [],
    addedNodes: [],
    addedEdges: [],
    notes: [],
    positions: {},
  };
}

function cloneBoard(b: DraftOverlay): DraftOverlay {
  return {
    ...b,
    removedEdges: [...(b.removedEdges ?? [])],
    addedContainers: (b.addedContainers ?? []).map((c) => ({
      ...c,
      simProfile: c.simProfile ? { ...c.simProfile } : undefined,
    })),
    addedNodes: (b.addedNodes ?? []).map((n) => ({
      ...n,
      simProfile: n.simProfile ? { ...n.simProfile } : undefined,
    })),
    addedEdges: (b.addedEdges ?? []).map((e) => {
      const clonedResilience = cloneEdgeResiliencePolicy(e.resilience);
      const { resilience: _r, ...rest } = e;
      return clonedResilience ? { ...rest, resilience: clonedResilience } : rest;
    }),
    notes: (b.notes ?? []).map((n) => ({ ...n })),
    positions: { ...(b.positions ?? {}) },
    ...(b.teams
      ? {
          teams: b.teams.map((t) => ({
            ...t,
            serviceIds: [...(t.serviceIds ?? [])],
            ...(t.resourceIds ? { resourceIds: [...t.resourceIds] } : {}),
          })),
        }
      : {}),
    ...(b.teamInteractions
      ? { teamInteractions: b.teamInteractions.map((ti) => ({ ...ti })) }
      : {}),
  };
}

function nextId(prefix: string): string {
  return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export const ArchitectureWorkbench: React.FC<ArchitectureWorkbenchProps> = ({
  board: controlledBoard,
  initialBoard,
  liveBase = LAB_EMPTY_TOPOLOGY,
  challenge,
  allowedPalette,
  mode: controlledMode,
  initialMode = "edit",
  onModeChange,
  compareBaseBoard,
  theme = "light",
  readOnly = false,
  onBoardChange,
  onEvaluate,
  className,
  style,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const seedKey = `${challenge?.id ?? ""}|${initialBoard?.id ?? ""}`;
  const prevSeedKeyRef = useRef(seedKey);
  const seedBoard = useMemo(
    () => cloneBoard(initialBoard ?? challenge?.initialBoard ?? makeFreshBlankBoard()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seedKey]
  );

  const [history, setHistory] = useState(() => createBoardHistory(seedBoard));
  const [localMode, setLocalMode] = useState<WorkbenchMode>(initialMode);
  const [selectedDraft, setSelectedDraft] = useState<SelectedDraft>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [evalResult, setEvalResult] = useState<ChallengeResult | null>(null);
  const [userObjectTemplates, setUserObjectTemplates] = useState<UserObjectTemplate[]>(() =>
    loadUserObjectTemplates()
  );
  const [userTeamTemplates, setUserTeamTemplates] = useState<UserTeamTemplate[]>(() =>
    loadUserTeamTemplates()
  );
  const [showChecks, setShowChecks] = useState(false);
  const [centerNodeRequest, setCenterNodeRequest] = useState<{ id: string; seq: number } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const dragStartBoardRef = useRef<DraftOverlay | null>(null);

  const showNotice = useCallback((text: string, kind: "info" | "error" = "info") => {
    setNotice({ kind, text });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (!confirmReset) return;
    const t = window.setTimeout(() => setConfirmReset(false), 3200);
    return () => window.clearTimeout(t);
  }, [confirmReset]);

  useEffect(() => {
    if (prevSeedKeyRef.current === seedKey) return;
    prevSeedKeyRef.current = seedKey;
    if (controlledBoard === undefined) {
      setHistory(createBoardHistory(cloneBoard(seedBoard)));
    }
    dragStartBoardRef.current = null;
    setEvalResult(null);
    setShowChecks(false);
    setSelectedDraft(null);
    setConfirmReset(false);
    setSelectedScenarioId("");
    setKilledNodeId("");
    setStressKilledZone("");
    setPinnedStressBaseline(null);
    setTeamsLassoActive(false);
  }, [seedKey, seedBoard, controlledBoard]);

  const activeBoard = controlledBoard ?? history.present;
  const activeMode = controlledMode ?? localMode;
  const baseBoardForCompare = compareBaseBoard ?? challenge?.initialBoard ?? seedBoard;
  const effectiveAllowedPalette = allowedPalette ?? challenge?.allowedPalette;

  const setMode = useCallback(
    (next: WorkbenchMode) => {
      if (controlledMode === undefined) setLocalMode(next);
      onModeChange?.(next);
    },
    [controlledMode, onModeChange]
  );

  const commitBoard = useCallback(
    (updater: (prev: DraftOverlay) => DraftOverlay, recordHistory = true) => {
      const next = updater(activeBoard);
      if (controlledBoard === undefined) {
        setHistory((h) => (recordHistory ? pushBoardHistory(h, next) : { ...h, present: next }));
      }
      onBoardChange?.(next);
    },
    [activeBoard, controlledBoard, onBoardChange]
  );

  const handleUndo = useCallback(() => {
    if (controlledBoard !== undefined) return;
    setHistory((h) => {
      const next = undoBoardHistory(h);
      if (next.present !== h.present) onBoardChange?.(next.present);
      return next;
    });
  }, [controlledBoard, onBoardChange]);

  const handleRedo = useCallback(() => {
    if (controlledBoard !== undefined) return;
    setHistory((h) => {
      const next = redoBoardHistory(h);
      if (next.present !== h.present) onBoardChange?.(next.present);
      return next;
    });
  }, [controlledBoard, onBoardChange]);

  // Topologies for layout, diff, and stress simulation
  const currentTopo = useMemo(
    () => boardToTopology(activeBoard, liveBase),
    [activeBoard, liveBase]
  );
  const baseTopo = useMemo(
    () => boardToTopology(baseBoardForCompare, liveBase),
    [baseBoardForCompare, liveBase]
  );

  const diffComputation = useMemo(() => {
    if (activeMode !== "diff") return null;
    const diff = computeTopologyDiff(
      { id: baseBoardForCompare.id, label: baseBoardForCompare.name || "Before" },
      { id: activeBoard.id, label: activeBoard.name || "After" },
      baseTopo,
      currentTopo
    );
    const merged = buildMergedDiffView(diff);
    const heuristics = computeHeuristicsDelta(baseTopo, currentTopo, baseBoardForCompare, activeBoard);
    const beforeBp = computeBreakingPointRps(baseTopo, baseBoardForCompare);
    const afterBp = computeBreakingPointRps(currentTopo, activeBoard);
    return { diff, merged, heuristics, beforeBp, afterBp };
  }, [activeMode, baseBoardForCompare, activeBoard, baseTopo, currentTopo]);

  const layoutTopo = diffComputation ? diffComputation.merged.topology : liveBase;
  const layout = useMemo(
    () => computeStyle2Layout(layoutTopo, activeBoard.positions ?? {}, expandedGroups),
    [layoutTopo, activeBoard.positions, expandedGroups]
  );

  // Stress-Test state
  const scenarios = useMemo<StressScenario[]>(() => {
    const custom = challenge?.stressScenarios ?? [];
    const generated = generateStressScenarios(currentTopo, activeBoard);
    return [...custom, ...generated];
  }, [challenge?.stressScenarios, currentTopo, activeBoard]);

  const [stressRunMode, setStressRunMode] = useState<StressRunMode>("instant");
  const [pinnedStressBaseline, setPinnedStressBaseline] = useState<PinnedStressBaseline | null>(null);
  const [teamsLassoActive, setTeamsLassoActive] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState("");
  const [targetRps, setTargetRps] = useState(400);
  const [readWriteRatio, setReadWriteRatio] = useState(0.8);
  const [coldStart, setColdStart] = useState(false);
  const [retryStormEnabled, setRetryStormEnabled] = useState(true);
  const [killedNodeId, setKilledNodeId] = useState("");
  const [stressKilledZone, setStressKilledZone] = useState("");
  const [latencySpikeNodeId, setLatencySpikeNodeId] = useState("");
  const [latencySpikeMs, setLatencySpikeMs] = useState(200);
  const [rampUpPlaying, setRampUpPlaying] = useState(false);
  const [rampUpFrameIndex, setRampUpFrameIndex] = useState(0);
  const [rampUpSpeed, setRampUpSpeed] = useState(1);
  const bottomPanelWrapRef = useRef<HTMLDivElement | null>(null);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(0);

  const selectedScenario = useMemo(() => {
    return scenarios.find((s) => s.id === selectedScenarioId) ?? scenarios[0] ?? null;
  }, [scenarios, selectedScenarioId]);

  const availableZones = useMemo(() => collectAvailableZones(activeBoard), [activeBoard]);

  useEffect(() => {
    if (stressKilledZone && !availableZones.includes(stressKilledZone.trim().toUpperCase())) {
      setStressKilledZone("");
    }
  }, [availableZones, stressKilledZone]);

  useEffect(() => {
    if (selectedScenario && !selectedScenarioId) {
      setSelectedScenarioId(selectedScenario.id);
      setTargetRps(selectedScenario.targetRps);
      setReadWriteRatio(selectedScenario.readWriteRatio);
      setColdStart(selectedScenario.coldStart);
      setRetryStormEnabled(selectedScenario.retryStormEnabled);
      setKilledNodeId(selectedScenario.chaos.killedNodeIds[0] ?? "");
      setStressKilledZone(selectedScenario.chaos.killedZones?.[0]?.trim().toUpperCase() ?? "");
    }
  }, [selectedScenario, selectedScenarioId]);

  const handleSelectScenario = useCallback(
    (id: string) => {
      setSelectedScenarioId(id);
      const found = scenarios.find((s) => s.id === id);
      if (found) {
        setTargetRps(found.targetRps);
        setReadWriteRatio(found.readWriteRatio);
        setColdStart(found.coldStart);
        setRetryStormEnabled(found.retryStormEnabled);
        setKilledNodeId(found.chaos.killedNodeIds[0] ?? "");
        setStressKilledZone(found.chaos.killedZones?.[0]?.trim().toUpperCase() ?? "");
        const firstSpike = Object.entries(found.chaos.latencySpikeNodeIds)[0];
        setLatencySpikeNodeId(firstSpike?.[0] ?? "");
        setLatencySpikeMs(firstSpike?.[1] ?? 200);
      }
      setRampUpFrameIndex(0);
      setRampUpPlaying(false);
    },
    [scenarios]
  );

  const effectiveScenario = useMemo<StressScenario>(() => {
    const base: StressScenario = selectedScenario ?? {
      id: "lab-custom",
      name: "Custom Load",
      description: "",
      kind: "custom",
      entryNodeIds: [],
      targetRps,
      readWriteRatio,
      coldStart,
      retryStormEnabled,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    };
    const spikeMap: Record<string, number> = {};
    if (latencySpikeNodeId && latencySpikeMs > 0) {
      spikeMap[latencySpikeNodeId] = latencySpikeMs;
    }
    return {
      ...base,
      targetRps,
      readWriteRatio,
      coldStart,
      retryStormEnabled,
      chaos: {
        killedNodeIds: killedNodeId ? [killedNodeId] : [],
        killedZones: stressKilledZone ? [stressKilledZone] : undefined,
        latencySpikeNodeIds: spikeMap,
      },
      profileOverrides: {
        ...extractBoardSimProfiles(activeBoard),
        ...(base.profileOverrides ?? {}),
      },
      edgeMetaOverrides: {
        ...extractBoardEdgeMeta(activeBoard),
        ...(base.edgeMetaOverrides ?? {}),
      },
      nodeMetaOverrides: {
        ...extractBoardNodeMeta(activeBoard),
        ...(base.nodeMetaOverrides ?? {}),
      },
    };
  }, [
    selectedScenario,
    targetRps,
    readWriteRatio,
    coldStart,
    retryStormEnabled,
    killedNodeId,
    stressKilledZone,
    latencySpikeNodeId,
    latencySpikeMs,
    activeBoard,
  ]);

  const stressInstantReport = useMemo(() => {
    if (activeMode !== "stress") return null;
    return runStressTest(currentTopo, effectiveScenario);
  }, [activeMode, currentTopo, effectiveScenario]);

  const stressRampUpResult = useMemo(() => {
    if (activeMode !== "stress" || stressRunMode !== "rampup") return null;
    return runStressRampUp(currentTopo, effectiveScenario, { frames: 12 });
  }, [activeMode, stressRunMode, currentTopo, effectiveScenario]);

  const stressBreakingPoint = useMemo(() => {
    if (activeMode !== "stress") return null;
    return findStressBreakingPoint(currentTopo, effectiveScenario);
  }, [activeMode, currentTopo, effectiveScenario]);

  useEffect(() => {
    if (!rampUpPlaying || !stressRampUpResult) return;
    const totalFrames = stressRampUpResult.frames.length;
    if (totalFrames <= 1) {
      setRampUpPlaying(false);
      return;
    }
    const baseIntervalMs = Math.min(1100, Math.floor(14000 / totalFrames));
    const intervalMs = Math.max(120, Math.round(baseIntervalMs / Math.max(0.5, rampUpSpeed)));
    const timer = window.setInterval(() => {
      setRampUpFrameIndex((prev) => {
        if (prev >= totalFrames - 1) {
          setRampUpPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [rampUpPlaying, rampUpSpeed, stressRampUpResult]);

  const teamFindings = useMemo(
    () =>
      activeMode === "teams"
        ? analyzeTeamTopologies(
            currentTopo,
            activeBoard.teams ?? [],
            activeBoard.teamInteractions ?? [],
            activeBoard
          )
        : null,
    [activeMode, currentTopo, activeBoard]
  );

  const teamServiceOptions = useMemo(
    () =>
      currentTopo.services.map((s) => ({
        id: s.id,
        name: s.name,
        owner: s.owner,
      })),
    [currentTopo.services]
  );

  const teamResourceOptions = useMemo(
    () =>
      currentTopo.containers.flatMap((c) =>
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
    [currentTopo.containers]
  );

  const activeStressReport =
    activeMode !== "stress"
      ? null
      : stressRunMode === "rampup" && stressRampUpResult
        ? (stressRampUpResult.frames[
            Math.min(rampUpFrameIndex, Math.max(0, stressRampUpResult.frames.length - 1))
          ]?.report ?? stressInstantReport)
        : stressInstantReport;

  const stressNodeOptions = useMemo<StressNodeOption[]>(() => {
    const opts: StressNodeOption[] = [];
    for (const s of currentTopo.services) {
      opts.push({ id: s.id, label: s.name, kind: "service" });
    }
    for (const c of currentTopo.containers) {
      if (c.resources.length === 0) {
        opts.push({ id: c.id, label: c.name, kind: c.kind });
      }
      for (const r of c.resources) {
        opts.push({ id: r.id, label: `${c.name}/${r.name}`, kind: r.kind });
      }
    }
    return opts;
  }, [currentTopo]);

  // CRUD handlers passed to AtlasCanvas
  const handleAddDraftNodeAt = useCallback(
    (name: string, kind: DraftNode["kind"], x: number, y: number, containerId?: string) => {
      commitBoard((prev) => ({
        ...prev,
        addedNodes: [
          ...prev.addedNodes,
          { id: nextId(kind === "service" ? "svc" : "res"), name, kind, x, y, containerId },
        ],
      }));
    },
    [commitBoard]
  );

  const handleAddDraftPresetAt = useCallback(
    (presetId: string, x: number, y: number, containerId?: string) => {
      const id = nextId("preset");
      const node = createDraftNodeFromPreset(presetId, { id, x, y, containerId });
      if (!node) return;
      commitBoard((prev) => ({
        ...prev,
        addedNodes: [...prev.addedNodes, node],
      }));
    },
    [commitBoard]
  );

  const handleAddDraftContainerAt = useCallback(
    (name: string, kind: DraftContainerKind, x: number, y: number) => {
      commitBoard((prev) => ({
        ...prev,
        addedContainers: [
          ...(prev.addedContainers ?? []),
          { id: nextId("cont"), name, kind, x, y, w: 220, h: 140 },
        ],
      }));
    },
    [commitBoard]
  );

  const handleAddDraftNoteAt = useCallback(
    (text: string, x: number, y: number) => {
      commitBoard((prev) => ({
        ...prev,
        notes: [...prev.notes, { id: nextId("note"), text, x, y }],
      }));
    },
    [commitBoard]
  );

  const handleAddDraftEdge = useCallback(
    (from: string, to: string, label: string) => {
      commitBoard((prev) => {
        const inferred = inferDraftEdgeMeta(from, to, prev, baseTopo);
        const trimmed = label.trim();
        return {
          ...prev,
          addedEdges: [
            ...prev.addedEdges,
            {
              id: nextId("edge"),
              from,
              to,
              label: trimmed || inferred.label,
              protocol: inferred.protocol,
              direction: "out",
              sync: inferred.sync,
            },
          ],
        };
      });
    },
    [baseTopo, commitBoard]
  );

  const handleMoveDraftNode = useCallback(
    (id: string, pos: NodePosition) => {
      if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
      commitBoard(
        (prev) => ({
          ...prev,
          addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, x: pos.x, y: pos.y } : n)),
        }),
        false
      );
    },
    [activeBoard, commitBoard]
  );

  const handleMoveDraftContainer = useCallback(
    (id: string, pos: NodePosition) => {
      if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
      commitBoard((prev) => {
        const current = (prev.addedContainers ?? []).find((c) => c.id === id);
        if (!current) return prev;
        const dx = pos.x - current.x;
        const dy = pos.y - current.y;
        return {
          ...prev,
          addedContainers: (prev.addedContainers ?? []).map((c) =>
            c.id === id ? { ...c, x: pos.x, y: pos.y } : c
          ),
          addedNodes: prev.addedNodes.map((n) =>
            n.containerId === id ? { ...n, x: n.x + dx, y: n.y + dy } : n
          ),
        };
      }, false);
    },
    [activeBoard, commitBoard]
  );

  const handleMoveDraftNote = useCallback(
    (id: string, pos: NodePosition) => {
      if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
      commitBoard(
        (prev) => ({
          ...prev,
          notes: prev.notes.map((n) => (n.id === id ? { ...n, x: pos.x, y: pos.y } : n)),
        }),
        false
      );
    },
    [activeBoard, commitBoard]
  );

  const handleMoveNode = useCallback(
    (id: string, pos: NodePosition) => {
      if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
      commitBoard(
        (prev) => ({ ...prev, positions: { ...(prev.positions ?? {}), [id]: pos } }),
        false
      );
    },
    [activeBoard, commitBoard]
  );

  const handleCommitMove = useCallback(() => {
    const start = dragStartBoardRef.current;
    dragStartBoardRef.current = null;
    if (!start || controlledBoard !== undefined) return;
    setHistory((h) => ({
      past: [...h.past.slice(-49), start],
      present: h.present,
      future: [],
    }));
  }, [controlledBoard]);

  const handleRemoveDraftNode = useCallback(
    (id: string) => {
      commitBoard((prev) => ({
        ...prev,
        addedNodes: prev.addedNodes.filter((n) => n.id !== id),
        addedEdges: prev.addedEdges.filter((e) => e.from !== id && e.to !== id),
      }));
      setSelectedDraft((s) => (s?.kind === "node" && s.id === id ? null : s));
    },
    [commitBoard]
  );

  const handleRemoveDraftContainer = useCallback(
    (id: string) => {
      commitBoard((prev) => ({
        ...prev,
        addedContainers: (prev.addedContainers ?? []).filter((c) => c.id !== id),
        addedNodes: prev.addedNodes.map((n) =>
          n.containerId === id ? { ...n, containerId: undefined } : n
        ),
        addedEdges: prev.addedEdges.filter((e) => e.from !== id && e.to !== id),
      }));
      setSelectedDraft((s) => (s?.kind === "container" && s.id === id ? null : s));
    },
    [commitBoard]
  );

  const handleRemoveDraftEdge = useCallback(
    (id: string) => {
      commitBoard((prev) => ({
        ...prev,
        addedEdges: prev.addedEdges.filter((e) => e.id !== id),
      }));
      setSelectedDraft((s) => (s?.kind === "edge" && s.id === id ? null : s));
    },
    [commitBoard]
  );

  const handleRemoveDraftNote = useCallback(
    (id: string) => {
      commitBoard((prev) => ({
        ...prev,
        notes: prev.notes.filter((n) => n.id !== id),
      }));
      setSelectedDraft((s) => (s?.kind === "note" && s.id === id ? null : s));
    },
    [commitBoard]
  );

  const handleInsertTemplate = useCallback(
    (templateId: string) => {
      const tpl = BOARD_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) return;
      const origin = findTemplateInsertOrigin(activeBoard);
      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const frag = tpl.build(origin.x, origin.y, suffix);
      commitBoard((prev) => ({
        ...prev,
        addedContainers: [...(prev.addedContainers ?? []), ...(frag.containers ?? [])],
        addedNodes: [...prev.addedNodes, ...(frag.nodes ?? [])],
        addedEdges: [...prev.addedEdges, ...(frag.edges ?? [])],
      }));
    },
    [activeBoard, commitBoard]
  );

  const handleExportJson = useCallback(() => {
    const json = serializeBoardToJson(activeBoard);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeBoard.id || "board"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [activeBoard]);

  const handleImportJson = useCallback(
    (raw: string) => {
      if (readOnly) return;
      try {
        const parsed = parseBoardFromJson(raw);
        commitBoard(() => parsed);
        showNotice(`Imported "${parsed.name}"`);
      } catch (err) {
        showNotice(`Import failed: ${(err as Error).message}`, "error");
      }
    },
    [commitBoard, readOnly, showNotice]
  );

  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (e.key === "Escape") {
        setSelectedDraft(null);
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (lower === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((lower === "z" && e.shiftKey) || lower === "y") {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [readOnly, handleUndo, handleRedo]);

  useEffect(() => {
    if (activeMode !== "stress" && activeMode !== "teams") {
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
  }, [activeMode, Boolean(activeStressReport), Boolean(teamFindings)]);

  const handleCheckSolution = useCallback(() => {
    if (!challenge) return;
    const result = evaluateArchitectureChallenge(activeBoard, challenge, liveBase);
    setEvalResult(result);
    setShowChecks(true);
    onEvaluate?.(result);
  }, [activeBoard, challenge, liveBase, onEvaluate]);

  const selectedNode: DraftNode | undefined =
    selectedDraft?.kind === "node"
      ? activeBoard.addedNodes.find((n) => n.id === selectedDraft.id)
      : undefined;
  const selectedContainer: DraftContainer | undefined =
    selectedDraft?.kind === "container"
      ? (activeBoard.addedContainers ?? []).find((c) => c.id === selectedDraft.id)
      : undefined;
  const selectedEdge: DraftEdge | undefined =
    selectedDraft?.kind === "edge"
      ? activeBoard.addedEdges.find((e) => e.id === selectedDraft.id)
      : undefined;

  const zoneSuggestions = useMemo(() => {
    const out: string[] = [];
    for (const c of activeBoard.addedContainers ?? []) {
      if (c.zone?.trim()) out.push(c.zone.trim());
    }
    for (const n of activeBoard.addedNodes) {
      if (n.zone?.trim()) out.push(n.zone.trim());
    }
    return out;
  }, [activeBoard.addedContainers, activeBoard.addedNodes]);

  const updateSimProfile = (
    targetKind: "node" | "container",
    id: string,
    patch: Partial<NodeSimProfile>
  ) => {
    const clamped: Partial<NodeSimProfile> = { ...patch };
    if (clamped.capacityRps !== undefined && Number.isFinite(clamped.capacityRps)) {
      const [min, max] = SIM_PROFILE_BOUNDS.capacityRps;
      clamped.capacityRps = Math.max(min, Math.min(max, clamped.capacityRps));
    }
    if (clamped.baseLatencyMs !== undefined && Number.isFinite(clamped.baseLatencyMs)) {
      const [min, max] = SIM_PROFILE_BOUNDS.baseLatencyMs;
      clamped.baseLatencyMs = Math.max(min, Math.min(max, clamped.baseLatencyMs));
    }
    if (clamped.replicas !== undefined && Number.isFinite(clamped.replicas)) {
      const [min, max] = SIM_PROFILE_BOUNDS.replicas;
      clamped.replicas = Math.max(min, Math.min(max, Math.round(clamped.replicas)));
    }
    if (clamped.cacheHitRate !== undefined && Number.isFinite(clamped.cacheHitRate)) {
      const [min, max] = SIM_PROFILE_BOUNDS.cacheHitRate;
      clamped.cacheHitRate = Math.max(min, Math.min(max, clamped.cacheHitRate));
    }
    if (clamped.shards !== undefined && Number.isFinite(clamped.shards)) {
      const [min, max] = SIM_PROFILE_BOUNDS.shards;
      clamped.shards = Math.max(min, Math.min(max, Math.round(clamped.shards)));
    }
    if (clamped.hotShardSkew !== undefined && Number.isFinite(clamped.hotShardSkew)) {
      const [min, max] = SIM_PROFILE_BOUNDS.hotShardSkew;
      clamped.hotShardSkew = Math.max(min, Math.min(max, clamped.hotShardSkew));
    }
    const applyPatch = (current?: NodeSimProfile): NodeSimProfile | undefined => {
      const next: NodeSimProfile = { ...(current ?? {}) };
      for (const [k, v] of Object.entries(clamped) as Array<[keyof NodeSimProfile, unknown]>) {
        if (v === undefined || (typeof v === "number" && !Number.isFinite(v))) {
          delete next[k];
        } else {
          (next as Record<string, unknown>)[k] = v;
        }
      }
      return Object.keys(next).length > 0 ? next : undefined;
    };
    commitBoard((prev) => {
      if (targetKind === "node") {
        return {
          ...prev,
          addedNodes: prev.addedNodes.map((n) =>
            n.id === id ? { ...n, simProfile: applyPatch(n.simProfile) } : n
          ),
        };
      }
      return {
        ...prev,
        addedContainers: (prev.addedContainers ?? []).map((c) =>
          c.id === id ? { ...c, simProfile: applyPatch(c.simProfile) } : c
        ),
      };
    });
  };

  return (
    <div
      className={className ? `aine-lab-root ${className}` : "aine-lab-root"}
      data-theme={theme}
      style={style}
    >
      <div className="aine-lab-header">
        <div className="aine-lab-header-group">
          <span className="aine-lab-title">
            {challenge?.title ?? activeBoard.name}
          </span>
          <div className="aine-lab-mode-tabs" role="tablist" aria-label="Workbench mode">
            {(["edit", "diff", "stress", "teams"] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={activeMode === m}
                className={`aine-lab-mode-btn ${activeMode === m ? "is-active" : ""}`}
                onClick={() => setMode(m)}
              >
                {m === "edit" ? "Edit" : m === "diff" ? "Diff" : m === "stress" ? "Stress" : "Teams"}
              </button>
            ))}
          </div>
        </div>

        <div className="aine-lab-header-group">
          {!readOnly && (activeMode === "edit" || activeMode === "teams") && (
            <>
              <button
                className="btn btn-sm"
                onClick={handleUndo}
                disabled={history.past.length === 0}
                title="Undo (Ctrl+Z)"
              >
                Undo
              </button>
              <button
                className="btn btn-sm"
                onClick={handleRedo}
                disabled={history.future.length === 0}
                title="Redo (Ctrl+Shift+Z)"
              >
                Redo
              </button>
              <button
                className="btn btn-sm btn-subtle"
                style={confirmReset ? { color: "var(--aine-danger-text)", fontWeight: 700 } : undefined}
                onClick={() => {
                  if (!confirmReset) {
                    setConfirmReset(true);
                    return;
                  }
                  setConfirmReset(false);
                  commitBoard(() => cloneBoard(baseBoardForCompare));
                  showNotice("Board reset to initial state");
                }}
                onBlur={() => setConfirmReset(false)}
                title="Reset board to initial state"
              >
                {confirmReset ? "Confirm Reset?" : "Reset"}
              </button>
            </>
          )}
          {challenge && (
            <button className="btn btn-sm btn-accent" onClick={handleCheckSolution}>
              Check Solution
            </button>
          )}
        </div>
      </div>

      <div className="aine-lab-canvas-wrap">
        {notice && (
          <div
            role="status"
            className={notice.kind === "error" ? "error-banner" : "aine-lab-diff-bar"}
            style={{
              position: "absolute",
              top: 12,
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 40,
            }}
          >
            {notice.text}
          </div>
        )}
        <AtlasCanvas
          svgRef={svgRef}
          layout={layout}
          layoutResetKey={activeBoard.id}
          theme={theme}
          search=""
          selection={null}
          readOnly={readOnly || activeMode !== "edit"}
          allowSelection={!readOnly && (activeMode === "edit" || activeMode === "stress")}
          showDraftOverlay={activeMode !== "diff"}
          draft={activeBoard}
          savingBoard={false}
          onAddDraftEdge={handleAddDraftEdge}
          onSaveBoard={() => {
            onBoardChange?.(activeBoard);
            showNotice("Board saved");
          }}
          onClearBoard={() =>
            commitBoard((prev) => ({
              ...prev,
              addedContainers: [],
              addedNodes: [],
              addedEdges: [],
              notes: [],
              teams: [],
              teamInteractions: [],
            }))
          }
          onResetBoardPositions={() =>
            commitBoard((prev) => ({ ...prev, positions: {} }))
          }
          onExportBoardJson={handleExportJson}
          onImportBoardJson={handleImportJson}
          onBackgroundClick={() => setSelectedDraft(null)}
          onSelect={() => undefined}
          onToggleExpandGroup={(gid) =>
            setExpandedGroups((prev) => {
              const next = new Set(prev);
              if (next.has(gid)) next.delete(gid);
              else next.add(gid);
              return next;
            })
          }
          onOpenDrilldown={() => undefined}
          onMoveNode={handleMoveNode}
          onMoveDraftNode={handleMoveDraftNode}
          onMoveDraftContainer={handleMoveDraftContainer}
          onMoveDraftNote={handleMoveDraftNote}
          onCommitMove={handleCommitMove}
          onAddDraftNodeAt={handleAddDraftNodeAt}
          onAddDraftPresetAt={handleAddDraftPresetAt}
          onAddDraftContainerAt={handleAddDraftContainerAt}
          onAddDraftNoteAt={handleAddDraftNoteAt}
          onRenameDraftNode={(id, name) =>
            commitBoard((prev) => ({
              ...prev,
              addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, name } : n)),
            }))
          }
          onRenameDraftContainer={(id, name) =>
            commitBoard((prev) => ({
              ...prev,
              addedContainers: (prev.addedContainers ?? []).map((c) =>
                c.id === id ? { ...c, name } : c
              ),
            }))
          }
          onRenameDraftNote={(id, text) =>
            commitBoard((prev) => ({
              ...prev,
              notes: prev.notes.map((n) => (n.id === id ? { ...n, text } : n)),
            }))
          }
          onRenameDraftEdge={(id, label) =>
            commitBoard((prev) => ({
              ...prev,
              addedEdges: prev.addedEdges.map((e) => (e.id === id ? { ...e, label } : e)),
            }))
          }
          onRemoveDraftNode={handleRemoveDraftNode}
          onRemoveDraftContainer={handleRemoveDraftContainer}
          onRemoveDraftNote={handleRemoveDraftNote}
          onRemoveDraftEdge={handleRemoveDraftEdge}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onAutoLayoutBoard={() => commitBoard((prev) => autoLayoutDraftOverlay(prev))}
          onInsertTemplate={handleInsertTemplate}
          userTemplates={userObjectTemplates}
          onInsertUserTemplate={(tpl) => {
            const origin = findTemplateInsertOrigin(activeBoard);
            const suffix = String(Date.now()).slice(-5);
            const built = instantiateObjectTemplate(tpl, origin.x, origin.y, suffix);
            commitBoard((prev) => ({
              ...prev,
              addedContainers: [...(prev.addedContainers ?? []), ...built.containers],
              addedNodes: [...prev.addedNodes, ...built.nodes],
              addedEdges: [...prev.addedEdges, ...built.edges],
            }));
            showNotice(`Inserted template: ${tpl.name}`);
          }}
          onSaveAsTemplate={(name) => {
            const tpl = captureObjectTemplateFromBoard(activeBoard, name);
            if (!tpl) {
              showNotice("Add at least one object before saving a template", "error");
              return;
            }
            setUserObjectTemplates(saveUserObjectTemplate(tpl));
            showNotice(`Saved template "${tpl.name}"`);
          }}
          onDeleteUserTemplate={(id) => {
            setUserObjectTemplates(deleteUserObjectTemplate(id));
            showNotice("Deleted template");
          }}
          onSpawnAndConnect={(fromId, item, x, y) => {
            const ts = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
            const targetId = item.type === "container" ? `draft:cont:${ts}` : `draft:node:${ts}`;
            const edgeId = `draft:edge:${ts}`;
            commitBoard((prev) => {
              const nextContainers =
                item.type === "container"
                  ? [
                      ...(prev.addedContainers ?? []),
                      { id: targetId, name: item.name, kind: item.kind, x, y, w: 240, h: 128 },
                    ]
                  : prev.addedContainers;
              const nextNodes =
                item.type === "node"
                  ? [...prev.addedNodes, { id: targetId, name: item.name, kind: item.kind, x, y }]
                  : prev.addedNodes;
              const tempBoard: DraftOverlay = {
                ...prev,
                addedContainers: nextContainers,
                addedNodes: nextNodes,
              };
              const inferred = inferDraftEdgeMeta(fromId, targetId, tempBoard);
              return {
                ...tempBoard,
                addedEdges: [
                  ...prev.addedEdges,
                  {
                    id: edgeId,
                    from: fromId,
                    to: targetId,
                    label: inferred.label,
                    protocol: inferred.protocol,
                    sync: inferred.sync,
                  },
                ],
              };
            });
          }}
          onResizeDraftContainer={(id, rect) => {
            if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
            commitBoard(
              (prev) => ({
                ...prev,
                addedContainers: (prev.addedContainers ?? []).map((c) =>
                  c.id === id ? { ...c, ...rect } : c
                ),
              }),
              false
            );
          }}
          onReparentDraftNode={(id, containerId, expandedContainer) => {
            commitBoard((prev) => ({
              ...prev,
              addedContainers: expandedContainer
                ? (prev.addedContainers ?? []).map((c) =>
                    c.id === expandedContainer.id ? expandedContainer : c
                  )
                : prev.addedContainers,
              addedNodes: prev.addedNodes.map((n) =>
                n.id === id ? { ...n, containerId } : n
              ),
            }));
          }}
          onBulkMoveDraftItems={(selectedIds, dx, dy) => {
            if (!dragStartBoardRef.current) dragStartBoardRef.current = activeBoard;
            commitBoard((prev) => applyBulkMoveToBoard(prev, selectedIds, dx, dy), false);
          }}
          onBulkDeleteDraftItems={(selectedIds) => {
            commitBoard((prev) => applyBulkDeleteToBoard(prev, selectedIds), true);
          }}
          onSaveSelectionAsTemplate={(name, selectedNodeIds, selectedContainerIds) => {
            const tpl = captureObjectTemplateFromSelection(
              activeBoard,
              selectedNodeIds,
              selectedContainerIds,
              name
            );
            if (!tpl) {
              showNotice("Select at least one service, resource, or container", "error");
              return;
            }
            setUserObjectTemplates(saveUserObjectTemplate(tpl));
            showNotice(`Saved selection template "${tpl.name}"`);
          }}
          diffNodeStatus={diffComputation?.merged.nodeStatus}
          diffEdgeStatus={diffComputation?.merged.edgeStatus}
          showEdgeFlow={activeMode === "stress"}
          stressReport={activeStressReport}
          killedNodeId={killedNodeId}
          killedZones={activeMode === "stress" && stressKilledZone ? [stressKilledZone] : undefined}
          latencySpikeNodeId={latencySpikeNodeId}
          latencySpikeMs={latencySpikeMs}
          onToggleKillNode={(nodeId) => setKilledNodeId((prev) => (prev === nodeId ? "" : nodeId))}
          onToggleLatencySpike={(nodeId) => {
            setLatencySpikeNodeId((prev) => {
              const next = prev === nodeId ? "" : nodeId;
              setLatencySpikeMs(next ? 500 : 0);
              return next;
            });
          }}
          teamsEnabled={activeMode === "teams"}
          teamsEditable={!readOnly && activeMode === "teams"}
          teamsLassoActive={teamsLassoActive}
          onTeamsLassoActiveChange={setTeamsLassoActive}
          onCreateTeamFromCanvas={(team) => {
            commitBoard((prev) => ({
              ...prev,
              teams: [...(prev.teams ?? []), team],
            }));
            showNotice(`Created team "${team.name}"`);
          }}
          onUpdateTeamMembers={(teamId, serviceIds, resourceIds) => {
            commitBoard((prev) => ({
              ...prev,
              teams: (prev.teams ?? []).map((t) =>
                t.id === teamId
                  ? {
                      ...t,
                      serviceIds,
                      resourceIds: resourceIds.length > 0 ? resourceIds : undefined,
                    }
                  : t
              ),
            }));
          }}
          onAssignIdsToTeam={(teamId, serviceIds, resourceIds) => {
            commitBoard((prev) => ({
              ...prev,
              teams: (prev.teams ?? []).map((t) => {
                if (t.id !== teamId) return t;
                const mergedSvc = Array.from(new Set([...(t.serviceIds ?? []), ...serviceIds]));
                const mergedRes = Array.from(new Set([...(t.resourceIds ?? []), ...resourceIds]));
                return {
                  ...t,
                  serviceIds: mergedSvc,
                  resourceIds: mergedRes.length > 0 ? mergedRes : undefined,
                };
              }),
            }));
            showNotice("Assigned selection to team");
          }}
          teams={activeBoard.teams}
          teamInteractions={activeBoard.teamInteractions}
          onSelectDraft={setSelectedDraft}
          externalSelectedDraft={selectedDraft}
          centerNodeRequest={centerNodeRequest}
          allowedPalette={effectiveAllowedPalette}
          safeInsets={{
            top: activeMode === "diff" ? 76 : 24,
            right: !readOnly && (activeMode === "edit" || activeMode === "stress") && (selectedNode || selectedContainer || selectedEdge) ? 280 : 24,
            bottom:
              activeMode === "stress" || activeMode === "teams"
                ? bottomPanelHeight > 0
                  ? bottomPanelHeight + 58 + 16
                  : 250
                : 72,
            left: readOnly || activeMode !== "edit" ? 24 : 74,
          }}
        />

        {activeMode === "diff" && diffComputation && (
          <div className="aine-lab-diff-bar" role="status">
            <strong>Diff:</strong>
            <span>
              +{diffComputation.diff.summary.addedServices + diffComputation.diff.summary.addedResources} / −
              {diffComputation.diff.summary.removedServices + diffComputation.diff.summary.removedResources} nodes
            </span>
            <span>
              Shared DB: {diffComputation.heuristics.sharedDbTables.before} →{" "}
              {diffComputation.heuristics.sharedDbTables.after}
            </span>
            <span>
              Cycles: {diffComputation.heuristics.distributedCycles.before} →{" "}
              {diffComputation.heuristics.distributedCycles.after}
            </span>
            <span>
              Orphans: {diffComputation.heuristics.orphanResources.before} →{" "}
              {diffComputation.heuristics.orphanResources.after}
            </span>
            {diffComputation.heuristics.singlePointsOfFailure &&
              (diffComputation.heuristics.singlePointsOfFailure.before > 0 ||
                diffComputation.heuristics.singlePointsOfFailure.after > 0) && (
                <span>
                  SPOF: {diffComputation.heuristics.singlePointsOfFailure.before} →{" "}
                  {diffComputation.heuristics.singlePointsOfFailure.after}
                </span>
              )}
            {diffComputation.heuristics.hotShardRisks &&
              (diffComputation.heuristics.hotShardRisks.before > 0 ||
                diffComputation.heuristics.hotShardRisks.after > 0) && (
                <span>
                  Hot Shard: {diffComputation.heuristics.hotShardRisks.before} →{" "}
                  {diffComputation.heuristics.hotShardRisks.after}
                </span>
              )}
            {diffComputation.heuristics.singleAzExposure &&
              (diffComputation.heuristics.singleAzExposure.before > 0 ||
                diffComputation.heuristics.singleAzExposure.after > 0) && (
                <span>
                  Single-AZ: {diffComputation.heuristics.singleAzExposure.before} →{" "}
                  {diffComputation.heuristics.singleAzExposure.after}
                </span>
              )}
            {diffComputation.heuristics.retryStormRisks &&
              (diffComputation.heuristics.retryStormRisks.before > 0 ||
                diffComputation.heuristics.retryStormRisks.after > 0) && (
                <span>
                  Retry: {diffComputation.heuristics.retryStormRisks.before} →{" "}
                  {diffComputation.heuristics.retryStormRisks.after}
                </span>
              )}
            {diffComputation.heuristics.timeoutCascades &&
              (diffComputation.heuristics.timeoutCascades.before > 0 ||
                diffComputation.heuristics.timeoutCascades.after > 0) && (
                <span>
                  Timeout: {diffComputation.heuristics.timeoutCascades.before} →{" "}
                  {diffComputation.heuristics.timeoutCascades.after}
                </span>
              )}
            {diffComputation.heuristics.dualWriteHazards &&
              (diffComputation.heuristics.dualWriteHazards.before > 0 ||
                diffComputation.heuristics.dualWriteHazards.after > 0) && (
                <span>
                  Dual-Write: {diffComputation.heuristics.dualWriteHazards.before} →{" "}
                  {diffComputation.heuristics.dualWriteHazards.after}
                </span>
              )}
            <span>
              BP RPS (est.): {diffComputation.beforeBp ?? "—"} → {diffComputation.afterBp ?? "—"}
            </span>
          </div>
        )}

        <div ref={bottomPanelWrapRef}>
        {activeMode === "stress" && activeStressReport && (
          <StressTestPanel
            mode={stressRunMode}
            onModeChange={(m) => {
              setStressRunMode(m);
              setRampUpPlaying(false);
            }}
            scenarios={scenarios}
            selectedScenarioId={effectiveScenario.id}
            onSelectScenario={handleSelectScenario}
            targetRps={targetRps}
            onTargetRpsChange={setTargetRps}
            readWriteRatio={readWriteRatio}
            onReadWriteRatioChange={setReadWriteRatio}
            coldStart={coldStart}
            onColdStartChange={setColdStart}
            retryStormEnabled={retryStormEnabled}
            onRetryStormChange={setRetryStormEnabled}
            killedNodeId={killedNodeId}
            onKilledNodeChange={setKilledNodeId}
            availableZones={availableZones}
            killedZone={stressKilledZone}
            onKilledZoneChange={(z) => {
              setStressKilledZone(z);
              setSelectedScenarioId("custom");
            }}
            latencySpikeNodeId={latencySpikeNodeId}
            onLatencySpikeNodeChange={setLatencySpikeNodeId}
            latencySpikeMs={latencySpikeMs}
            onLatencySpikeMsChange={setLatencySpikeMs}
            nodeOptions={stressNodeOptions}
            report={activeStressReport}
            rampUpResult={stressRampUpResult}
            rampUpPlaying={rampUpPlaying}
            onToggleRampUpPlay={() => {
              if (!rampUpPlaying && stressRampUpResult && rampUpFrameIndex >= stressRampUpResult.frames.length - 1) {
                setRampUpFrameIndex(0);
              }
              setRampUpPlaying((p) => !p);
            }}
            rampUpFrameIndex={rampUpFrameIndex}
            onRampUpFrameChange={setRampUpFrameIndex}
            rampUpSpeed={rampUpSpeed}
            onRampUpSpeedChange={setRampUpSpeed}
            onFocusNode={(nodeId) => setCenterNodeRequest({ id: nodeId, seq: Date.now() })}
            breakingPoint={stressBreakingPoint}
            pinnedBaseline={pinnedStressBaseline}
            onPinBaseline={() => {
              const label = effectiveScenario.name || `Baseline @ ${targetRps} RPS`;
              setPinnedStressBaseline(
                createPinnedBaseline(
                  label,
                  activeStressReport,
                  stressBreakingPoint?.breakingRps ?? null
                )
              );
              showNotice(`Pinned stress baseline: ${label}`);
            }}
            onClearBaseline={() => setPinnedStressBaseline(null)}
            onClose={() => setMode("edit")}
          />
        )}

        {activeMode === "teams" && teamFindings && (
          <TeamTopologiesPanel
            teams={activeBoard.teams ?? []}
            interactions={activeBoard.teamInteractions ?? []}
            findings={teamFindings}
            serviceOptions={teamServiceOptions}
            resourceOptions={teamResourceOptions}
            theme={theme}
            readOnly={readOnly}
            onUpsertTeam={(team) =>
              commitBoard((prev) => {
                const existing = prev.teams ?? [];
                const found = existing.some((t) => t.id === team.id);
                return {
                  ...prev,
                  teams: found
                    ? existing.map((t) => (t.id === team.id ? team : t))
                    : [...existing, team],
                };
              })
            }
            onDeleteTeam={(teamId) =>
              commitBoard((prev) => ({
                ...prev,
                teams: (prev.teams ?? []).filter((t) => t.id !== teamId),
                teamInteractions: (prev.teamInteractions ?? []).filter(
                  (ti) => ti.fromTeamId !== teamId && ti.toTeamId !== teamId
                ),
              }))
            }
            onAddInteraction={(interaction) =>
              commitBoard((prev) => {
                const existing = prev.teamInteractions ?? [];
                const dup = existing.some(
                  (ti) =>
                    ti.fromTeamId === interaction.fromTeamId &&
                    ti.toTeamId === interaction.toTeamId &&
                    ti.kind === interaction.kind
                );
                if (dup) return prev;
                return {
                  ...prev,
                  teamInteractions: [...existing, interaction],
                };
              })
            }
            onDeleteInteraction={(interactionId) =>
              commitBoard((prev) => ({
                ...prev,
                teamInteractions: (prev.teamInteractions ?? []).filter(
                  (ti) => ti.id !== interactionId
                ),
              }))
            }
            onSyncFromOwners={() =>
              commitBoard((prev) => ({
                ...prev,
                teams: deriveTeamsFromServiceOwners(currentTopo, prev.teams ?? []),
              }))
            }
            onFocusNode={(nodeId) => setCenterNodeRequest({ id: nodeId, seq: Date.now() })}
            teamTemplates={userTeamTemplates}
            onSaveTeamTemplate={(name) => {
              const tpl = captureTeamTemplateFromBoard(
                activeBoard.teams ?? [],
                activeBoard.teamInteractions ?? [],
                currentTopo,
                name
              );
              if (!tpl) {
                showNotice("Create at least one team before saving a preset", "error");
                return;
              }
              setUserTeamTemplates(saveUserTeamTemplate(tpl));
              showNotice(`Saved team preset "${tpl.name}"`);
            }}
            onApplyTeamTemplate={(tpl) => {
              const res = applyTeamTemplateToBoard(
                tpl,
                activeBoard.teams ?? [],
                activeBoard.teamInteractions ?? [],
                currentTopo
              );
              commitBoard((prev) => ({
                ...prev,
                teams: res.teams,
                teamInteractions: res.interactions,
              }));
              showNotice(
                `Applied "${tpl.name}": +${res.addedTeams} teams, ${res.matchedMembers} matched nodes`
              );
            }}
            onDeleteTeamTemplate={(id) => {
              setUserTeamTemplates(deleteUserTeamTemplate(id));
              showNotice("Deleted team preset");
            }}
            lassoActive={teamsLassoActive}
            onToggleLasso={() => setTeamsLassoActive((v) => !v)}
            onClose={() => {
              setTeamsLassoActive(false);
              setMode("edit");
            }}
          />
        )}
        </div>

        {showChecks && evalResult && (
          <div className="aine-lab-checks" role="dialog" aria-label="Challenge Evaluation Results">
            <div className="aine-lab-inspector-title">
              <span className={evalResult.passed ? "aine-lab-badge-pass" : "aine-lab-badge-fail"}>
                {evalResult.passed ? "Challenge Passed" : "Checks Failed"}
              </span>
              <button
                className="btn-icon"
                onClick={() => setShowChecks(false)}
                title="Close"
                aria-label="Close challenge evaluation results"
              >
                ×
              </button>
            </div>
            {evalResult.checks.map((c) => (
              <div
                key={c.id}
                className={`aine-lab-check-row ${c.passed ? "is-pass" : "is-fail"}`}
              >
                <span>{c.label}</span>
                <span className={c.passed ? "aine-lab-badge-pass" : "aine-lab-badge-fail"}>
                  {String(c.actual)} ({String(c.expected)})
                </span>
              </div>
            ))}
            {!evalResult.passed && challenge?.hints && challenge.hints.length > 0 && (
              <div className="muted" style={{ fontSize: 11.5 }}>
                Hint: {challenge.hints[0]}
              </div>
            )}
          </div>
        )}

        {!readOnly && (activeMode === "edit" || activeMode === "stress") && (selectedNode || selectedContainer || selectedEdge) && (
          <aside className="aine-lab-inspector" aria-label="Selected element inspector">
            <div className="aine-lab-inspector-title">
              <span>
                {selectedNode
                  ? (() => {
                      const preset = getArchitecturePreset(selectedNode.presetId);
                      return `Node (${preset ? preset.shortLabel : selectedNode.kind})`;
                    })()
                  : selectedContainer
                    ? `Container (${selectedContainer.kind})`
                    : "Edge"}
              </span>
              <button
                className="btn-icon"
                onClick={() => setSelectedDraft(null)}
                title="Close"
                aria-label="Close inspector"
              >
                ×
              </button>
            </div>

            {selectedNode && (
              <>
                <label className="aine-lab-field">
                  <span>Name</span>
                <input
                  id="aie-lab-node-name"
                  name="labNodeName"
                  className="aine-lab-input"
                  value={selectedNode.name}
                    onChange={(e) =>
                      commitBoard((prev) => ({
                        ...prev,
                        addedNodes: prev.addedNodes.map((n) =>
                          n.id === selectedNode.id ? { ...n, name: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Capacity RPS</span>
                <input
                  id="aie-lab-node-capacity"
                  name="labNodeCapacityRps"
                  type="number"
                  min={SIM_PROFILE_BOUNDS.capacityRps[0]}
                  max={SIM_PROFILE_BOUNDS.capacityRps[1]}
                  className="aine-lab-input"
                  value={selectedNode.simProfile?.capacityRps ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("node", selectedNode.id, {
                        capacityRps: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Base Latency (ms)</span>
                <input
                  id="aie-lab-node-latency"
                  name="labNodeBaseLatencyMs"
                  type="number"
                  min={SIM_PROFILE_BOUNDS.baseLatencyMs[0]}
                  max={SIM_PROFILE_BOUNDS.baseLatencyMs[1]}
                  className="aine-lab-input"
                  value={selectedNode.simProfile?.baseLatencyMs ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("node", selectedNode.id, {
                        baseLatencyMs: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Replicas</span>
                <input
                  id="aie-lab-node-replicas"
                  name="labNodeReplicas"
                  type="number"
                  min={SIM_PROFILE_BOUNDS.replicas[0]}
                  max={SIM_PROFILE_BOUNDS.replicas[1]}
                  step={1}
                  className="aine-lab-input"
                  value={selectedNode.simProfile?.replicas ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("node", selectedNode.id, {
                        replicas: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                {selectedNode.kind === "cache" && (
                  <label className="aine-lab-field">
                    <span>Cache Hit Rate (0..0.99)</span>
                  <input
                    id="aie-lab-node-cache-hit"
                    name="labNodeCacheHitRate"
                    type="number"
                    min={SIM_PROFILE_BOUNDS.cacheHitRate[0]}
                    max={SIM_PROFILE_BOUNDS.cacheHitRate[1]}
                    step={0.05}
                    className="aine-lab-input"
                    value={selectedNode.simProfile?.cacheHitRate ?? ""}
                      placeholder="0.8"
                      onChange={(e) =>
                        updateSimProfile("node", selectedNode.id, {
                          cacheHitRate: e.target.value ? Number(e.target.value) : undefined,
                        })
                      }
                    />
                  </label>
                )}
                {(() => {
                  const parentContainer = selectedNode.containerId
                    ? (activeBoard.addedContainers ?? []).find(
                        (c) => c.id === selectedNode.containerId
                      )
                    : undefined;
                  const parentKind =
                    parentContainer && parentContainer.kind !== "domain"
                      ? parentContainer.kind
                      : undefined;
                  const isDatastore =
                    resolveNodeArchetype(
                      selectedNode.kind,
                      parentKind,
                      selectedNode.presetId
                    ) === "datastore";
                  return (
                    <ScalingZoneSection
                      selectionKey={`node:${selectedNode.id}`}
                      idPrefix="lab-node"
                      zone={selectedNode.zone}
                      simProfile={selectedNode.simProfile}
                      isDatastore={isDatastore}
                      zoneSuggestions={zoneSuggestions}
                      inputClassName="aine-lab-input"
                      labelClassName="aine-lab-field"
                      onZoneChange={(zone) =>
                        commitBoard((prev) => ({
                          ...prev,
                          addedNodes: prev.addedNodes.map((n) =>
                            n.id === selectedNode.id ? { ...n, zone } : n
                          ),
                        }))
                      }
                      onSimProfileChange={(simProfile) =>
                        commitBoard((prev) => ({
                          ...prev,
                          addedNodes: prev.addedNodes.map((n) =>
                            n.id === selectedNode.id ? { ...n, simProfile } : n
                          ),
                        }))
                      }
                    />
                  );
                })()}
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => handleRemoveDraftNode(selectedNode.id)}
                >
                  Delete Node
                </button>
              </>
            )}

            {selectedContainer && (
              <>
                <label className="aine-lab-field">
                  <span>Name</span>
                  <input
                    id="aie-lab-cont-name"
                    name="labContainerName"
                    className="aine-lab-input"
                    value={selectedContainer.name}
                    onChange={(e) =>
                      commitBoard((prev) => ({
                        ...prev,
                        addedContainers: (prev.addedContainers ?? []).map((c) =>
                          c.id === selectedContainer.id ? { ...c, name: e.target.value } : c
                        ),
                      }))
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Capacity RPS</span>
                  <input
                    id="aie-lab-cont-capacity"
                    name="labContainerCapacityRps"
                    type="number"
                    min={SIM_PROFILE_BOUNDS.capacityRps[0]}
                    max={SIM_PROFILE_BOUNDS.capacityRps[1]}
                    className="aine-lab-input"
                    value={selectedContainer.simProfile?.capacityRps ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("container", selectedContainer.id, {
                        capacityRps: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Base Latency (ms)</span>
                  <input
                    id="aie-lab-cont-latency"
                    name="labContainerBaseLatencyMs"
                    type="number"
                    min={SIM_PROFILE_BOUNDS.baseLatencyMs[0]}
                    max={SIM_PROFILE_BOUNDS.baseLatencyMs[1]}
                    className="aine-lab-input"
                    value={selectedContainer.simProfile?.baseLatencyMs ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("container", selectedContainer.id, {
                        baseLatencyMs: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Replicas</span>
                  <input
                    id="aie-lab-cont-replicas"
                    name="labContainerReplicas"
                    type="number"
                    min={SIM_PROFILE_BOUNDS.replicas[0]}
                    max={SIM_PROFILE_BOUNDS.replicas[1]}
                    step={1}
                    className="aine-lab-input"
                    value={selectedContainer.simProfile?.replicas ?? ""}
                    placeholder="default"
                    onChange={(e) =>
                      updateSimProfile("container", selectedContainer.id, {
                        replicas: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                  />
                </label>
                {selectedContainer.kind === "redis" && (
                  <label className="aine-lab-field">
                    <span>Cache Hit Rate (0..0.99)</span>
                    <input
                      id="aie-lab-cont-cache-hit"
                      name="labContainerCacheHitRate"
                      type="number"
                      min={SIM_PROFILE_BOUNDS.cacheHitRate[0]}
                      max={SIM_PROFILE_BOUNDS.cacheHitRate[1]}
                      step={0.05}
                      className="aine-lab-input"
                      value={selectedContainer.simProfile?.cacheHitRate ?? ""}
                      placeholder="0.8"
                      onChange={(e) =>
                        updateSimProfile("container", selectedContainer.id, {
                          cacheHitRate: e.target.value ? Number(e.target.value) : undefined,
                        })
                      }
                    />
                  </label>
                )}
                {(() => {
                  const contKind =
                    selectedContainer.kind !== "domain"
                      ? selectedContainer.kind
                      : undefined;
                  const isDatastore =
                    resolveNodeArchetype(
                      selectedContainer.kind,
                      contKind,
                      selectedContainer.presetId
                    ) === "datastore";
                  return (
                    <ScalingZoneSection
                      selectionKey={`container:${selectedContainer.id}`}
                      idPrefix="lab-cont"
                      zone={selectedContainer.zone}
                      simProfile={selectedContainer.simProfile}
                      isDatastore={isDatastore}
                      zoneSuggestions={zoneSuggestions}
                      inputClassName="aine-lab-input"
                      labelClassName="aine-lab-field"
                      onZoneChange={(zone) =>
                        commitBoard((prev) => ({
                          ...prev,
                          addedContainers: (prev.addedContainers ?? []).map((c) =>
                            c.id === selectedContainer.id ? { ...c, zone } : c
                          ),
                        }))
                      }
                      onSimProfileChange={(simProfile) =>
                        commitBoard((prev) => ({
                          ...prev,
                          addedContainers: (prev.addedContainers ?? []).map((c) =>
                            c.id === selectedContainer.id ? { ...c, simProfile } : c
                          ),
                        }))
                      }
                    />
                  );
                })()}
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => handleRemoveDraftContainer(selectedContainer.id)}
                >
                  Delete Container
                </button>
              </>
            )}

            {selectedEdge && (() => {
              const effectiveKind: EdgeKind = selectedEdge.kind ?? "http";
              const effectiveSync =
                selectedEdge.sync ??
                (effectiveKind !== "queue" && effectiveKind !== "replication");
              return (
              <>
                <label className="aine-lab-field">
                  <span>Label / Operation</span>
                  <input
                    id="aie-lab-edge-label"
                    name="labEdgeLabel"
                    className="aine-lab-input"
                    value={selectedEdge.label ?? ""}
                    onChange={(e) =>
                      commitBoard((prev) => ({
                        ...prev,
                        addedEdges: prev.addedEdges.map((ed) =>
                          ed.id === selectedEdge.id ? { ...ed, label: e.target.value } : ed
                        ),
                      }))
                    }
                  />
                </label>
                <label className="aine-lab-field">
                  <span>Kind</span>
                  <select
                    id="aie-lab-edge-kind"
                    name="labEdgeKind"
                    className="aine-lab-input"
                    value={effectiveKind}
                    onChange={(e) => {
                      const nextKind = e.target.value as EdgeKind;
                      const syncPatch: Partial<DraftEdge> =
                        nextKind === "replication" || nextKind === "queue"
                          ? { sync: false }
                          : effectiveKind === "replication" || effectiveKind === "queue"
                            ? { sync: true }
                            : {};
                      commitBoard((prev) => ({
                        ...prev,
                        addedEdges: prev.addedEdges.map((ed) =>
                          ed.id === selectedEdge.id
                            ? { ...ed, kind: nextKind, ...syncPatch }
                            : ed
                        ),
                      }));
                    }}
                  >
                    <option value="http">HTTP</option>
                    <option value="db">DB</option>
                    <option value="cache">Cache</option>
                    <option value="queue">Queue</option>
                    <option value="replication">Replication</option>
                    <option value="depends_on">Depends On</option>
                  </select>
                </label>
                <label className="aine-lab-field" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <input
                    id="aie-lab-edge-sync"
                    name="labEdgeSync"
                    type="checkbox"
                    checked={effectiveSync}
                    onChange={(e) =>
                      commitBoard((prev) => ({
                        ...prev,
                        addedEdges: prev.addedEdges.map((ed) =>
                          ed.id === selectedEdge.id ? { ...ed, sync: e.target.checked } : ed
                        ),
                      }))
                    }
                  />
                  <span>Synchronous call</span>
                </label>
                {effectiveKind === "replication" && (
                  <span className="inspector-inline-hint">
                    Async by default; enable for sync quorum replication.
                  </span>
                )}
                <label className="aine-lab-field">
                  <span>Timeout (ms)</span>
                  <input
                    id="aie-lab-edge-timeout"
                    name="labEdgeTimeoutMs"
                    type="number"
                    min={1}
                    max={300000}
                    step={1}
                    className="aine-lab-input"
                    value={selectedEdge.timeoutMs ?? ""}
                    placeholder="none"
                    onChange={(e) => {
                      const raw = e.target.value;
                      const num = raw.trim() === "" ? undefined : Number(raw);
                      const parsed =
                        num !== undefined && Number.isFinite(num) && num > 0
                          ? Math.min(300_000, num)
                          : undefined;
                      commitBoard((prev) => ({
                        ...prev,
                        addedEdges: prev.addedEdges.map((ed) => {
                          if (ed.id !== selectedEdge.id) return ed;
                          if (parsed === undefined) {
                            const { timeoutMs: _removed, ...rest } = ed;
                            return rest;
                          }
                          return { ...ed, timeoutMs: parsed };
                        }),
                      }));
                    }}
                  />
                </label>
                <EdgeResilienceSection
                  selectionKey={`lab-edge:${selectedEdge.id}`}
                  idPrefix="lab-edge"
                  resilience={selectedEdge.resilience}
                  inputClassName="aine-lab-input"
                  labelClassName="aine-lab-field"
                  onResilienceChange={(resilience) =>
                    commitBoard((prev) => ({
                      ...prev,
                      addedEdges: prev.addedEdges.map((ed) => {
                        if (ed.id !== selectedEdge.id) return ed;
                        if (resilience === undefined) {
                          const { resilience: _removed, ...rest } = ed;
                          return rest;
                        }
                        return { ...ed, resilience };
                      }),
                    }))
                  }
                />
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => handleRemoveDraftEdge(selectedEdge.id)}
                >
                  Delete Edge
                </button>
              </>
              );
            })()}
          </aside>
        )}
      </div>
    </div>
  );
};
