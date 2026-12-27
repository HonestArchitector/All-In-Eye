import React, { useEffect, useMemo, useRef, useState } from "react";
import { snapToGrid } from "../domain/boardTemplates";
import { clampPinCoords, isValidPinCoords } from "../domain/collaboration";
import type { DiffStatus } from "../domain/diff";
import { domainNameFromNodeId, isCollapsedDomainNodeId } from "../domain/domains";
import { getEdgeHealthStatus } from "../domain/edgeHealth";
import { getServiceActivityStatus } from "../domain/serviceStatus";
import type {
  BoardComment,
  BoardEditLock,
  BoardPresenceEntry,
  DraftContainer,
  DraftContainerKind,
  DraftNode,
  DraftOverlay,
  Edge,
  NodePosition,
  Resource,
  Service,
} from "../domain/types";
import {
  formatEdgeBadge,
  formatRawEdgeBadge,
  resolveEdgeLabelPositions,
  routeAllConnectors,
  shouldShowEdgeBadge,
  type ColumnBounds,
  type ConnectorGeometry,
} from "../layout/connectors";
import type { AtlasLayoutResult, Rect } from "../layout/style2Layout";
import {
  centerPointInSafeArea,
  fitBoundsInSafeArea,
  isBoundsClippedBySafeArea,
  zoomAroundPoint,
  type SafeAreaInsets,
  type ViewportTransform,
  type WorldBounds,
} from "../layout/viewport";
import { ATLAS_THEME_TOKENS } from "../theme/tokens";
import { BoardToolPalette, type BoardEditorTool } from "./BoardToolPalette";
import { DraftToolbar } from "./DraftToolbar";
import { FitScreenIcon, MinusIcon, PlusIcon, SvgContainerGlyph, SvgResourceGlyph } from "./Icons";
import type { Selection } from "./InspectorPanel";

interface AtlasCanvasProps {
  svgRef: React.RefObject<SVGSVGElement | null>;
  layout: AtlasLayoutResult;
  layoutResetKey: string;
  theme: "light" | "dark";
  search: string;
  selection: Selection;
  readOnly: boolean;
  showDraftOverlay?: boolean;
  draft: DraftOverlay;
  savingBoard: boolean;
  onAddDraftEdge: (from: string, to: string, label: string) => void;
  onSaveBoard: () => void;
  onClearBoard: () => void;
  onResetBoardPositions: () => void;
  onShareBoard: () => void;
  onRevokeShareBoard: () => void;
  onBackgroundClick: () => void;
  onSelect: (sel: Selection) => void;
  onToggleExpandGroup: (groupId: string) => void;
  onOpenDrilldown: (service: Service) => void;
  onMoveNode: (id: string, pos: NodePosition) => void;
  onMoveDraftNode: (id: string, pos: NodePosition) => void;
  onMoveDraftNote: (id: string, pos: NodePosition) => void;
  onMoveDraftContainer?: (id: string, pos: NodePosition) => void;
  onAddDraftNodeAt?: (name: string, kind: DraftNode["kind"], x: number, y: number, containerId?: string) => void;
  onAddDraftContainerAt?: (name: string, kind: DraftContainerKind, x: number, y: number) => void;
  onAddDraftNoteAt?: (text: string, x: number, y: number) => void;
  onRenameDraftNode?: (id: string, name: string) => void;
  onRenameDraftContainer?: (id: string, name: string) => void;
  onRenameDraftNote?: (id: string, text: string) => void;
  onRenameDraftEdge?: (id: string, label: string) => void;
  onRemoveDraftNode: (id: string) => void;
  onRemoveDraftContainer?: (id: string) => void;
  onRemoveDraftNote: (id: string) => void;
  onRemoveDraftEdge?: (id: string) => void;
  onDuplicateDraftNode?: (id: string) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onAutoLayoutBoard?: () => void;
  onInsertTemplate?: (templateId: string) => void;
  errorCountByService?: Record<string, number>;
  highlightedNodeIds?: Set<string>;
  highlightedEdgeIds?: Set<string>;
  diffNodeStatus?: Record<string, DiffStatus>;
  diffEdgeStatus?: Record<string, DiffStatus>;
  staleServiceIds?: Set<string>;
  showEdgeFlow?: boolean;
  onDrillIntoDomain?: (domainName: string) => void;
  safeInsets?: SafeAreaInsets;
  explorerOpen?: boolean;
  boardDirty?: boolean;
  boardInfoOpen?: boolean;
  onOpenBoardInfo?: () => void;
  onCommitMove?: () => void;
  onClickServiceErrors?: (service: Service) => void;
  centerNodeRequest?: { id: string; seq: number } | null;
  shortcutsDisabled?: boolean;
  onDraftSelectionChange?: (hasSelection: boolean) => void;
  participants?: BoardPresenceEntry[];
  boardLock?: BoardEditLock | null;
  clientId?: string;
  canComment?: boolean;
  canResolveComments?: boolean;
  onAcquireLock?: () => void;
  onReleaseLock?: () => void;
  onTakeOverLock?: () => void;
  onForkBoard?: () => void;
  hasRevisionConflict?: boolean;
  conflictRevision?: number;
  onReloadLatestFromConflict?: () => void;
  onAddPinComment?: (text: string, x: number, y: number) => void;
  onResolveComment?: (commentId: string, resolved: boolean) => void;
}

function formatMiniTelemetry(service: Service): string | null {
  const parts: string[] = [];
  if (service.avgLatencyMs && service.avgLatencyMs > 0) {
    const ms = service.avgLatencyMs < 10 ? service.avgLatencyMs.toFixed(1) : Math.round(service.avgLatencyMs);
    parts.push(`${ms} ms`);
  }
  if (service.throughput) {
    parts.push(service.throughput);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function measureStickyNote(text: string): { lines: string[]; width: number; height: number } {
  const maxChars = 34;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let currentLine = "";
  for (const word of words) {
    if (!currentLine) {
      currentLine = word;
    } else if (currentLine.length + 1 + word.length <= maxChars) {
      currentLine += " " + word;
    } else {
      lines.push(currentLine);
      currentLine = word;
    }
  }
  if (currentLine) lines.push(currentLine);
  if (lines.length === 0) lines.push("");
  const width = lines.length > 1 ? 260 : 210;
  const height = 30 + lines.length * 16 + 12;
  return { lines, width, height };
}

export const AtlasCanvas: React.FC<AtlasCanvasProps> = ({
  svgRef,
  layout,
  layoutResetKey,
  theme,
  search,
  selection,
  readOnly,
  showDraftOverlay,
  draft,
  savingBoard,
  onAddDraftEdge,
  onSaveBoard,
  onClearBoard,
  onResetBoardPositions,
  onShareBoard,
  onRevokeShareBoard,
  onBackgroundClick,
  onSelect,
  onToggleExpandGroup,
  onOpenDrilldown,
  onMoveNode,
  onMoveDraftNode,
  onMoveDraftNote,
  onMoveDraftContainer,
  onAddDraftNodeAt,
  onAddDraftContainerAt,
  onAddDraftNoteAt,
  onRenameDraftNode,
  onRenameDraftContainer,
  onRenameDraftNote,
  onRenameDraftEdge,
  onRemoveDraftNode,
  onRemoveDraftContainer,
  onRemoveDraftNote,
  onRemoveDraftEdge,
  onDuplicateDraftNode,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onAutoLayoutBoard,
  onInsertTemplate,
  errorCountByService,
  highlightedNodeIds,
  highlightedEdgeIds,
  diffNodeStatus,
  diffEdgeStatus,
  staleServiceIds,
  showEdgeFlow = true,
  onDrillIntoDomain,
  safeInsets = { top: 76, right: 24, bottom: 76, left: 24 },
  explorerOpen = false,
  boardDirty = false,
  boardInfoOpen = false,
  onOpenBoardInfo,
  onCommitMove,
  onClickServiceErrors,
  centerNodeRequest,
  shortcutsDisabled = false,
  onDraftSelectionChange,
  participants = [],
  boardLock = null,
  clientId = "",
  canComment = false,
  canResolveComments = false,
  onAcquireLock,
  onReleaseLock,
  onTakeOverLock,
  onForkBoard,
  hasRevisionConflict = false,
  conflictRevision = 0,
  onReloadLatestFromConflict,
  onAddPinComment,
  onResolveComment,
}) => {
  const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, zoom: 1 });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<BoardEditorTool>("select");
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [containerKind, setContainerKind] = useState<DraftContainerKind>("postgres");
  const [resourceKind, setResourceKind] = useState<Exclude<DraftNode["kind"], "service">>("table");
  const [hideResolvedPins, setHideResolvedPins] = useState(false);
  const [newPinDraft, setNewPinDraft] = useState<{
    worldX: number;
    worldY: number;
    screenX: number;
    screenY: number;
    text: string;
  } | null>(null);
  const [openPinId, setOpenPinId] = useState<string | null>(null);
  const [openPinScreen, setOpenPinScreen] = useState<{ x: number; y: number } | null>(null);
  const [lockNowMs, setLockNowMs] = useState<number>(() => Date.now());
  const [selectedDraft, setSelectedDraft] = useState<{
    kind: "node" | "container" | "edge" | "note";
    id: string;
  } | null>(null);
  const [inlineEdit, setInlineEdit] = useState<{
    kind: "node" | "container" | "edge" | "note";
    id: string;
    value: string;
    x: number;
    y: number;
    w: number;
  } | null>(null);
  const [connectPreview, setConnectPreview] = useState<{
    fromId: string;
    fromX: number;
    fromY: number;
    currX: number;
    currY: number;
    hoverTargetId: string | null;
  } | null>(null);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const lowDetail = viewport.zoom < 0.45;

  const dragRef = useRef<{
    kind: "pan" | "node" | "draftNode" | "draftNote" | "draftContainer" | "connect";
    id?: string;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  // Reset tool when switching to Read-Only mode
  useEffect(() => {
    if (readOnly) {
      if (!canComment) setActiveTool("select");
      setSelectedDraft(null);
      setInlineEdit(null);
      setConnectPreview(null);
      setGuides({});
    }
  }, [readOnly, canComment]);

  // Clear open pin popovers when switching boards.
  useEffect(() => {
    setNewPinDraft(null);
    setOpenPinId(null);
    setOpenPinScreen(null);
  }, [draft.id]);

  // Live countdown ticker for soft edit lock held by another user/tab.
  const lockedByOther = Boolean(boardLock && clientId && boardLock.clientId !== clientId);
  useEffect(() => {
    if (!lockedByOther || !boardLock?.expiresAt) return;
    setLockNowMs(Date.now());
    const id = window.setInterval(() => setLockNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lockedByOther, boardLock?.expiresAt]);

  const lockExpiresInSec = useMemo(() => {
    if (!lockedByOther || !boardLock?.expiresAt) return 0;
    const ms = Date.parse(boardLock.expiresAt) - lockNowMs;
    return Math.max(0, Math.ceil(ms / 1000));
  }, [lockedByOther, boardLock?.expiresAt, lockNowMs]);

  useEffect(() => {
    onDraftSelectionChange?.(Boolean(selectedDraft));
  }, [selectedDraft, onDraftSelectionChange]);

  useEffect(() => {
    return () => {
      onDraftSelectionChange?.(false);
    };
  }, [onDraftSelectionChange]);

  // Keyboard shortcuts for Board Editor 2.0 (undo/redo owned by useKeyboardShortcuts)
  useEffect(() => {
    if ((readOnly && !canComment) || shortcutsDisabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        if (e.key === "Escape" && newPinDraft) {
          setNewPinDraft(null);
        }
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        setActiveTool("select");
        setTemplatesOpen(false);
        setSelectedDraft(null);
        setInlineEdit(null);
        setConnectPreview(null);
        setNewPinDraft(null);
        setOpenPinId(null);
        return;
      }
      if (!mod && canComment && e.key.toLowerCase() === "m") {
        setActiveTool((t) => (t === "comment" ? "select" : "comment"));
        return;
      }
      if (readOnly) {
        if (!mod && e.key.toLowerCase() === "v") setActiveTool("select");
        return;
      }
      if (mod && e.key.toLowerCase() === "d" && selectedDraft?.kind === "node") {
        e.preventDefault();
        onDuplicateDraftNode?.(selectedDraft.id);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedDraft && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (selectedDraft.kind === "node") onRemoveDraftNode(selectedDraft.id);
        else if (selectedDraft.kind === "container") onRemoveDraftContainer?.(selectedDraft.id);
        else if (selectedDraft.kind === "edge") onRemoveDraftEdge?.(selectedDraft.id);
        else if (selectedDraft.kind === "note") onRemoveDraftNote(selectedDraft.id);
        setSelectedDraft(null);
        return;
      }
      if (mod) return;
      switch (e.key.toLowerCase()) {
        case "v":
          setActiveTool("select");
          break;
        case "s":
          setActiveTool("service");
          break;
        case "g":
          setActiveTool("container");
          break;
        case "r":
          setActiveTool("resource");
          break;
        case "c":
          setActiveTool("connect");
          break;
        case "n":
          setActiveTool("note");
          break;
        case "t":
          setTemplatesOpen((v) => !v);
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    readOnly,
    canComment,
    shortcutsDisabled,
    selectedDraft,
    newPinDraft,
    onDuplicateDraftNode,
    onRemoveDraftNode,
    onRemoveDraftContainer,
    onRemoveDraftEdge,
    onRemoveDraftNote,
  ]);

  const removedEdges = useMemo(() => new Set(draft.removedEdges), [draft.removedEdges]);
  const query = search.trim().toLowerCase();
  const matchesSearch = (text: string) => !query || text.toLowerCase().includes(query);

  const selectedId =
    selection?.type === "service"
      ? selection.service.id
      : selection?.type === "resource"
        ? selection.resource.id
        : selection?.type === "edge"
          ? selection.edge.id
          : null;

  const tokens = ATLAS_THEME_TOKENS[theme];
  const palette = tokens.containers;
  const serviceFill = tokens.serviceFill;
  const serviceStroke = tokens.serviceStroke;
  const tileFill = tokens.tileFill;
  const tileStroke = tokens.tileStroke;
  const pillFill = tokens.pillFill;
  const pillStroke = tokens.pillStroke;
  const textColor = tokens.text;
  const mutedColor = tokens.muted;
  const edgeColor = tokens.edge;
  const edgeActiveColor = tokens.accent;

  // Map each resource/folded item to its parent container id, so obstacle avoidance ignores
  // the endpoint's own enclosing container while avoiding all sibling tiles and other containers.
  const { resourceIdSet, parentContainerByItem } = useMemo(() => {
    const ids = new Set<string>();
    const parents = new Map<string, string>();
    for (const c of layout.containers) {
      for (const item of c.items) {
        ids.add(item.id);
        parents.set(item.id, c.container.id);
      }
    }
    return { resourceIdSet: ids, parentContainerByItem: parents };
  }, [layout.containers]);

  const getObstaclesForEdge = useMemo(
    () => (fromId: string, toId: string): Rect[] => {
      const fromParent = parentContainerByItem.get(fromId);
      const toParent = parentContainerByItem.get(toId);
      const obstacles: Rect[] = [];

      for (const s of layout.services) {
        if (s.service.id !== fromId && s.service.id !== toId) {
          obstacles.push(s.rect);
        }
      }
      for (const c of layout.containers) {
        const cid = c.container.id;
        if (cid !== fromId && cid !== toId && cid !== fromParent && cid !== toParent) {
          obstacles.push(c.rect);
        }
        for (const item of c.items) {
          if (item.id !== fromId && item.id !== toId) {
            obstacles.push(item.rect);
          }
        }
      }
      return obstacles;
    },
    [layout.services, layout.containers, parentContainerByItem]
  );

  // Combine live node rects with draft node rects so draft edges can connect to both.
  const allRects = useMemo(() => {
    const map = new Map<string, Rect>(layout.nodeRects);
    for (const dn of draft.addedNodes) {
      map.set(dn.id, { x: dn.x, y: dn.y, w: 164, h: 56 });
    }
    return map;
  }, [layout.nodeRects, draft.addedNodes]);

  const isEdgeCritical = useMemo(
    () => (edge: Edge): boolean =>
      getEdgeHealthStatus(edge).status === "critical" ||
      (!readOnly && removedEdges.has(edge.id)) ||
      diffEdgeStatus?.[edge.id] === "removed",
    [readOnly, removedEdges, diffEdgeStatus]
  );

  const routedEdges = useMemo(() => {
    let colBounds: ColumnBounds | undefined;
    if (layout.services.length > 0) {
      const minX = Math.min(...layout.services.map((s) => s.rect.x));
      const maxX = Math.max(...layout.services.map((s) => s.rect.x));
      if (maxX - minX > 200) {
        const leftCol = layout.services.filter((s) => s.rect.x <= minX + 24);
        const rightCol = layout.services.filter((s) => s.rect.x >= maxX - 24);
        colBounds = {
          leftColMaxX: Math.max(...leftCol.map((s) => s.rect.x + s.rect.w)),
          rightColMinX: Math.min(...rightCol.map((s) => s.rect.x)),
        };
      }
    }
    const inputs = layout.edges.map(({ edge, fromId, toId, fromRect, toRect }) => ({
      id: edge.id,
      fromId,
      toId,
      fromRect,
      toRect,
      fromIsResource: resourceIdSet.has(fromId),
      obstacles: getObstaclesForEdge(fromId, toId),
      isCritical: isEdgeCritical(edge),
    }));
    return routeAllConnectors(inputs, colBounds);
  }, [layout.edges, layout.services, resourceIdSet, getObstaclesForEdge, isEdgeCritical]);

  const cardObstacles = useMemo(
    () => [...layout.services.map((s) => s.rect), ...layout.containers.map((c) => c.rect)],
    [layout.services, layout.containers]
  );

  // Default badge placement (independent of hover/lowDetail) powers stable safe-fit bounds.
  const defaultBadgePositions = useMemo(() => {
    const allSegs = layout.edges.map(({ edge }) => {
      const geom = routedEdges.get(edge.id);
      return {
        id: edge.id,
        points: geom?.points ?? [],
        isCritical: isEdgeCritical(edge),
      };
    });
    const badgeInputs = layout.edges
      .map(({ edge }) => {
        const geom = routedEdges.get(edge.id);
        const badge = formatEdgeBadge(edge);
        if (!geom || !badge || !shouldShowEdgeBadge(layout.edges.length, false, false)) {
          return null;
        }
        const isCritical = isEdgeCritical(edge);
        const badgeW = Math.max(40, Math.round(badge.length * 6.5 + 14));
        return {
          id: edge.id,
          points: geom.points,
          x: geom.labelX,
          y: geom.labelY,
          w: badgeW,
          h: 19,
          isCritical,
          priority: isCritical ? 10 : 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const resolved = resolveEdgeLabelPositions(badgeInputs, cardObstacles, allSegs);
    return badgeInputs.map((b) => {
      const pos = resolved.get(b.id) ?? { x: b.x, y: b.y };
      return { id: b.id, x: pos.x, y: pos.y, w: b.w };
    });
  }, [layout.edges, routedEdges, cardObstacles, isEdgeCritical]);

  const containerLinkCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pe of layout.edges) {
      counts.set(pe.fromId, (counts.get(pe.fromId) ?? 0) + 1);
      if (pe.toId !== pe.fromId) {
        counts.set(pe.toId, (counts.get(pe.toId) ?? 0) + 1);
      }
    }
    return counts;
  }, [layout.edges]);

  const edgeRenderState = useMemo(() => {
    const preparedEdges = layout.edges.map((pe) => {
      const { edge, fromId, toId } = pe;
      const geom = routedEdges.get(edge.id)!;
      const diffStatus = diffEdgeStatus?.[edge.id];
      const isDiffAdded = diffStatus === "added";
      const isDiffRemoved = diffStatus === "removed";
      const isDiffUnchanged = Boolean(diffEdgeStatus) && diffStatus === "unchanged";
      const removed = (!readOnly && removedEdges.has(edge.id)) || isDiffRemoved;
      const selected = selectedId === edge.id;
      const isHovered = hoveredNodeId !== null && (fromId === hoveredNodeId || toId === hoveredNodeId);
      const highlighted = selected || isHovered;
      const dimmed = (hoveredNodeId !== null && !isHovered && !selected) || (isDiffUnchanged && !highlighted);
      const rawBadge = formatRawEdgeBadge(edge);
      const badge = formatEdgeBadge(edge);
      const showBadge =
        !lowDetail &&
        badge !== null &&
        shouldShowEdgeBadge(layout.edges.length, highlighted, dimmed);
      const badgeW = badge ? Math.max(40, Math.round(badge.length * 6.5 + 14)) : 0;
      const edgeHealth = getEdgeHealthStatus(edge);
      const isCritical = isEdgeCritical(edge);
      return {
        pe,
        geom,
        diffStatus,
        isDiffAdded,
        isDiffRemoved,
        removed,
        selected,
        isHovered,
        highlighted,
        dimmed,
        rawBadge,
        badge,
        showBadge,
        badgeW,
        edgeHealth,
        isCritical,
      };
    });

    const allSegs = preparedEdges.map((e) => ({
      id: e.pe.edge.id,
      points: e.geom.points,
      isCritical: e.isCritical,
    }));

    const resolvedBadges = resolveEdgeLabelPositions(
      preparedEdges
        .filter((e) => e.showBadge && e.badge)
        .map((e) => ({
          id: e.pe.edge.id,
          points: e.geom.points,
          x: e.geom.labelX,
          y: e.geom.labelY,
          w: e.badgeW,
          h: 19,
          isCritical: e.isCritical,
          priority: e.isCritical ? 10 : 0,
        })),
      cardObstacles,
      allSegs
    );

    return { preparedEdges, resolvedBadges };
  }, [layout.edges, routedEdges, cardObstacles, diffEdgeStatus, readOnly, removedEdges, selectedId, hoveredNodeId, lowDetail]);

  const renderDraftLayer = showDraftOverlay ?? !readOnly;

  const draftEdgeLayout = useMemo(() => {
    if (!renderDraftLayer || draft.addedEdges.length === 0) {
      return {
        routedDraftEdges: [] as Array<{
          edge: DraftOverlay["addedEdges"][number];
          geom: ConnectorGeometry;
          isEdgeSel: boolean;
          showPill: boolean;
          pillLabel: string;
          pillW: number;
        }>,
        resolvedDraftBadges: new Map<string, { x: number; y: number }>(),
      };
    }

    const draftNodeRects: Rect[] = draft.addedNodes.map((dn) => ({ x: dn.x, y: dn.y, w: 164, h: 56 }));
    const validEdges: Array<{
      edge: DraftOverlay["addedEdges"][number];
      fromRect: Rect;
      toRect: Rect;
    }> = [];
    for (const de of draft.addedEdges) {
      const fromRect = allRects.get(de.from);
      const toRect = allRects.get(de.to);
      if (fromRect && toRect) {
        validEdges.push({ edge: de, fromRect, toRect });
      }
    }

    const draftEdgeInputs = validEdges.map(({ edge: de, fromRect, toRect }) => ({
      id: de.id,
      fromId: de.from,
      toId: de.to,
      fromRect,
      toRect,
      fromIsResource: resourceIdSet.has(de.from),
      obstacles: [
        ...getObstaclesForEdge(de.from, de.to),
        ...draft.addedNodes
          .filter((dn) => dn.id !== de.from && dn.id !== de.to)
          .map((dn) => ({ x: dn.x, y: dn.y, w: 164, h: 56 })),
      ],
      isCritical: false,
    }));

    const routedMap = routeAllConnectors(draftEdgeInputs);

    const routedDraftEdges = validEdges
      .map(({ edge: de }) => {
        const geom = routedMap.get(de.id);
        if (!geom) return null;
        const isEdgeSel = selectedDraft?.kind === "edge" && selectedDraft.id === de.id;
        const showPill = Boolean(de.label || isEdgeSel);
        const pillLabel = de.label || "double-click";
        const pillW = Math.max(76, Math.round(pillLabel.length * 6.4 + 16));
        return { edge: de, geom, isEdgeSel, showPill, pillLabel, pillW };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const liveSegs = layout.edges.map(({ edge }) => ({
      id: edge.id,
      points: routedEdges.get(edge.id)?.points ?? [],
      isCritical: isEdgeCritical(edge),
    }));
    const draftSegs = routedDraftEdges.map(({ edge, geom }) => ({
      id: edge.id,
      points: geom.points,
      isCritical: false,
    }));
    const allSegs = [...liveSegs, ...draftSegs];

    const draftBadgeInputs = routedDraftEdges
      .filter((e) => e.showPill)
      .map((e) => ({
        id: e.edge.id,
        points: e.geom.points,
        x: e.geom.labelX,
        y: e.geom.labelY,
        w: e.pillW,
        h: 18,
        isCritical: false,
        priority: e.isEdgeSel ? 5 : 0,
      }));

    const resolvedDraftBadges = resolveEdgeLabelPositions(
      draftBadgeInputs,
      [...cardObstacles, ...draftNodeRects],
      allSegs
    );

    return { routedDraftEdges, resolvedDraftBadges };
  }, [
    renderDraftLayer,
    draft.addedEdges,
    draft.addedNodes,
    allRects,
    resourceIdSet,
    getObstaclesForEdge,
    selectedDraft,
    layout.edges,
    routedEdges,
    isEdgeCritical,
    cardObstacles,
  ]);

  const contentBounds = useMemo<WorldBounds | null>(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x0: number, y0: number, x1: number, y1: number) => {
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
    };
    for (const r of allRects.values()) {
      include(r.x, r.y, r.x + r.w, r.y + r.h);
    }
    for (const geom of routedEdges.values()) {
      include(geom.bounds.minX, geom.bounds.minY, geom.bounds.maxX, geom.bounds.maxY);
    }
    for (const b of defaultBadgePositions) {
      include(b.x - b.w / 2, b.y - 9.5, b.x + b.w / 2, b.y + 9.5);
    }
    if (renderDraftLayer) {
      for (const dc of draft.addedContainers ?? []) {
        include(dc.x, dc.y, dc.x + dc.w, dc.y + dc.h);
      }
      for (const note of draft.notes) {
        const { width, height } = measureStickyNote(note.text);
        include(note.x, note.y, note.x + width, note.y + height);
      }
      for (const { edge, geom, showPill, pillW } of draftEdgeLayout.routedDraftEdges) {
        include(geom.bounds.minX, geom.bounds.minY, geom.bounds.maxX, geom.bounds.maxY);
        if (showPill) {
          const badgePos = draftEdgeLayout.resolvedDraftBadges.get(edge.id) ?? {
            x: geom.labelX,
            y: geom.labelY,
          };
          include(badgePos.x - pillW / 2, badgePos.y - 9, badgePos.x + pillW / 2, badgePos.y + 9);
        }
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }, [
    allRects,
    routedEdges,
    defaultBadgePositions,
    renderDraftLayer,
    draft.addedContainers,
    draft.notes,
    draftEdgeLayout,
  ]);

  const hasUserPannedRef = useRef(false);
  const contentBoundsRef = useRef<WorldBounds | null>(contentBounds);
  const safeInsetsRef = useRef<SafeAreaInsets>(safeInsets);
  const viewportRef = useRef<ViewportTransform>(viewport);
  const canvasSizeRef = useRef({ w: layout.canvasWidth, h: layout.canvasHeight });

  contentBoundsRef.current = contentBounds;
  safeInsetsRef.current = safeInsets;
  viewportRef.current = viewport;
  canvasSizeRef.current = { w: layout.canvasWidth, h: layout.canvasHeight };

  const applyViewportIfChanged = (next: ViewportTransform) => {
    setViewport((prev) => {
      if (
        Math.abs(prev.x - next.x) < 0.5 &&
        Math.abs(prev.y - next.y) < 0.5 &&
        Math.abs(prev.zoom - next.zoom) < 0.001
      ) {
        return prev;
      }
      return next;
    });
  };

  const computeSafeFit = (): ViewportTransform => {
    const bounds = contentBoundsRef.current;
    if (!bounds) {
      return { x: 0, y: 0, zoom: 1 };
    }
    const svgBox = svgRef.current?.getBoundingClientRect();
    const screenW = svgBox?.width || window.innerWidth;
    const screenH = svgBox?.height || window.innerHeight;
    return fitBoundsInSafeArea(
      bounds,
      canvasSizeRef.current.w,
      canvasSizeRef.current.h,
      screenW,
      screenH,
      safeInsetsRef.current
    );
  };

  // Auto-fit when focus target or topology structure changes.
  useEffect(() => {
    hasUserPannedRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      applyViewportIfChanged(computeSafeFit());
    });
    return () => window.cancelAnimationFrame(raf);
  }, [layoutResetKey]);

  // Re-fit when safe area or mode changes if the user hasn't manually panned/zoomed or content is clipped.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const bounds = contentBoundsRef.current;
      if (!bounds) return;
      const svgBox = svgRef.current?.getBoundingClientRect();
      const screenW = svgBox?.width || window.innerWidth;
      const screenH = svgBox?.height || window.innerHeight;
      const clipped = isBoundsClippedBySafeArea(
        bounds,
        canvasSizeRef.current.w,
        canvasSizeRef.current.h,
        screenW,
        screenH,
        safeInsetsRef.current,
        viewportRef.current
      );
      if (!hasUserPannedRef.current || clipped) {
        applyViewportIfChanged(computeSafeFit());
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [safeInsets.top, safeInsets.right, safeInsets.bottom, safeInsets.left, readOnly, contentBounds, layout.canvasWidth, layout.canvasHeight]);

  // Observe SVG viewport resizes (rAF-coalesced) so layout stays inside safe area.
  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const bounds = contentBoundsRef.current;
        if (!bounds) return;
        const svgBox = el.getBoundingClientRect();
        const screenW = svgBox.width || window.innerWidth;
        const screenH = svgBox.height || window.innerHeight;
        const clipped = isBoundsClippedBySafeArea(
          bounds,
          canvasSizeRef.current.w,
          canvasSizeRef.current.h,
          screenW,
          screenH,
          safeInsetsRef.current,
          viewportRef.current
        );
        if (!hasUserPannedRef.current || clipped) {
          applyViewportIfChanged(computeSafeFit());
        }
      });
    });
    observer.observe(el);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [svgRef]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      let focalX = layout.canvasWidth / 2;
      let focalY = layout.canvasHeight / 2;
      const ctm = el.getScreenCTM();
      if (ctm) {
        const pt = el.createSVGPoint();
        pt.x = e.clientX;
        pt.y = e.clientY;
        const svgPt = pt.matrixTransform(ctm.inverse());
        focalX = svgPt.x;
        focalY = svgPt.y;
      }
      hasUserPannedRef.current = true;
      setViewport((prev) => zoomAroundPoint(prev, prev.zoom * factor, focalX, focalY, 0.4, 2.2));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [svgRef, layout.canvasWidth, layout.canvasHeight]);

  const clientToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = svgRef.current;
    if (!el) return { x: 120, y: 120 };
    const ctm = el.getScreenCTM();
    if (!ctm) return { x: 120, y: 120 };
    const pt = el.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const svgPt = pt.matrixTransform(ctm.inverse());
    return {
      x: (svgPt.x - viewport.x) / viewport.zoom,
      y: (svgPt.y - viewport.y) / viewport.zoom,
    };
  };

  const findSnapWithGuides = (
    movingId: string,
    rawX: number,
    rawY: number
  ): { x: number; y: number; guideX?: number; guideY?: number } => {
    let x = snapToGrid(rawX, 16);
    let y = snapToGrid(rawY, 16);
    let guideX: number | undefined;
    let guideY: number | undefined;
    const threshold = 7;

    for (const [id, r] of allRects.entries()) {
      if (id === movingId) continue;
      if (guideX === undefined && Math.abs(rawX - r.x) <= threshold) {
        x = r.x;
        guideX = r.x;
      }
      if (guideY === undefined && Math.abs(rawY - r.y) <= threshold) {
        y = r.y;
        guideY = r.y;
      }
    }
    return { x, y, guideX, guideY };
  };

  const placeItemAtWorld = (worldX: number, worldY: number, toolOverride?: BoardEditorTool) => {
    const tool = toolOverride ?? activeTool;
    const sx = snapToGrid(worldX - 82, 16);
    const sy = snapToGrid(worldY - 28, 16);
    if (tool === "service") {
      onAddDraftNodeAt?.("New Service", "service", sx, sy);
      setActiveTool("select");
    } else if (tool === "resource") {
      const containerHit = (draft.addedContainers ?? []).find(
        (c) => worldX >= c.x && worldX <= c.x + c.w && worldY >= c.y && worldY <= c.y + c.h
      );
      const label = resourceKind === "topic" ? "new.topic" : resourceKind === "cache" ? "cache:key" : "new_table";
      onAddDraftNodeAt?.(label, resourceKind, sx, sy, containerHit?.id);
      setActiveTool("select");
    } else if (tool === "container") {
      const names: Record<DraftContainerKind, string> = {
        postgres: "PostgreSQL",
        kafka: "Kafka",
        redis: "Redis",
        rabbitmq: "RabbitMQ",
        mysql: "MySQL",
        mongodb: "MongoDB",
        http: "HTTP Gateway",
        other: "Group",
        domain: "Domain",
      };
      onAddDraftContainerAt?.(names[containerKind], containerKind, snapToGrid(worldX - 112, 16), snapToGrid(worldY - 56, 16));
      setActiveTool("select");
    } else if (tool === "note") {
      onAddDraftNoteAt?.("Architectural note...", sx, sy);
      setActiveTool("select");
    }
  };

  const pinnedComments = useMemo<BoardComment[]>(() => {
    if (!renderDraftLayer) return [];
    return (draft.comments ?? []).filter((c) => isValidPinCoords(c.x, c.y));
  }, [renderDraftLayer, draft.comments]);

  const resolvedPinsCount = useMemo(
    () => pinnedComments.filter((c) => c.resolved).length,
    [pinnedComments]
  );

  const visiblePinnedComments = useMemo(
    () => (hideResolvedPins ? pinnedComments.filter((c) => !c.resolved) : pinnedComments),
    [pinnedComments, hideResolvedPins]
  );

  const activePinComment = useMemo(
    () => (openPinId ? pinnedComments.find((c) => c.id === openPinId) ?? null : null),
    [openPinId, pinnedComments]
  );

  const clampPopoverPos = (clientX: number, clientY: number, popW = 264, popH = 170) => {
    const pad = 16;
    const x = Math.max(pad, Math.min(window.innerWidth - popW - pad, clientX + 12));
    const y = Math.max(64, Math.min(window.innerHeight - popH - pad, clientY + 12));
    return { x, y };
  };

  const handlePointerDownBg = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.target !== e.currentTarget) return;
    if (canComment && activeTool === "comment") {
      const world = clientToWorld(e.clientX, e.clientY);
      const clamped = clampPinCoords(world.x, world.y);
      const pos = clampPopoverPos(e.clientX, e.clientY);
      setOpenPinId(null);
      setNewPinDraft({
        worldX: clamped.x,
        worldY: clamped.y,
        screenX: pos.x,
        screenY: pos.y,
        text: "",
      });
      setActiveTool("select");
      return;
    }
    if (!readOnly && activeTool !== "select" && activeTool !== "connect") {
      const world = clientToWorld(e.clientX, e.clientY);
      placeItemAtWorld(world.x, world.y);
      return;
    }
    setOpenPinId(null);
    dragRef.current = {
      kind: "pan",
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDoubleClickBg = (e: React.MouseEvent<SVGSVGElement>) => {
    if (readOnly || e.target !== e.currentTarget) return;
    const world = clientToWorld(e.clientX, e.clientY);
    placeItemAtWorld(world.x, world.y, "service");
  };

  const startDrag = (
    e: React.PointerEvent,
    kind: "node" | "draftNode" | "draftNote" | "draftContainer",
    id: string,
    originX: number,
    originY: number
  ) => {
    if (readOnly) return;
    e.stopPropagation();
    if (activeTool === "connect" && (kind === "node" || kind === "draftNode")) {
      startConnect(e, id, originX + 82, originY + 28);
      return;
    }
    dragRef.current = {
      kind,
      id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX,
      originY,
      moved: false,
    };
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const startConnect = (e: React.PointerEvent, fromId: string, fromX: number, fromY: number) => {
    if (readOnly) return;
    e.stopPropagation();
    dragRef.current = {
      kind: "connect",
      id: fromId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: fromX,
      originY: fromY,
      moved: true,
    };
    setConnectPreview({ fromId, fromX, fromY, currX: fromX, currY: fromY, hoverTargetId: null });
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const rawDx = e.clientX - d.startClientX;
    const rawDy = e.clientY - d.startClientY;
    if (Math.abs(rawDx) > 3 || Math.abs(rawDy) > 3) {
      d.moved = true;
    }

    if (d.kind === "connect" && d.id) {
      const world = clientToWorld(e.clientX, e.clientY);
      let hoverTargetId: string | null = null;
      for (const [id, r] of allRects.entries()) {
        if (id === d.id) continue;
        if (world.x >= r.x - 8 && world.x <= r.x + r.w + 8 && world.y >= r.y - 8 && world.y <= r.y + r.h + 8) {
          hoverTargetId = id;
          break;
        }
      }
      setConnectPreview({
        fromId: d.id,
        fromX: d.originX,
        fromY: d.originY,
        currX: world.x,
        currY: world.y,
        hoverTargetId,
      });
      return;
    }

    const ctm = svgRef.current?.getScreenCTM();
    const svgScaleX = ctm && ctm.a ? ctm.a : 1;
    const svgScaleY = ctm && ctm.d ? ctm.d : 1;
    const svgDx = rawDx / svgScaleX;
    const svgDy = rawDy / svgScaleY;
    const dx = svgDx / viewport.zoom;
    const dy = svgDy / viewport.zoom;

    if (d.kind === "pan") {
      if (d.moved) {
        hasUserPannedRef.current = true;
      }
      setViewport((prev) => ({ ...prev, x: d.originX + svgDx, y: d.originY + svgDy }));
    } else if (d.kind === "node" && d.id) {
      const snapped = findSnapWithGuides(d.id, d.originX + dx, d.originY + dy);
      setGuides({ x: snapped.guideX, y: snapped.guideY });
      onMoveNode(d.id, { x: snapped.x, y: snapped.y });
    } else if (d.kind === "draftNode" && d.id) {
      const snapped = findSnapWithGuides(d.id, d.originX + dx, d.originY + dy);
      setGuides({ x: snapped.guideX, y: snapped.guideY });
      onMoveDraftNode(d.id, { x: snapped.x, y: snapped.y });
    } else if (d.kind === "draftContainer" && d.id) {
      const x = snapToGrid(d.originX + dx, 16);
      const y = snapToGrid(d.originY + dy, 16);
      onMoveDraftContainer?.(d.id, { x, y });
    } else if (d.kind === "draftNote" && d.id) {
      onMoveDraftNote(d.id, { x: snapToGrid(d.originX + dx, 16), y: snapToGrid(d.originY + dy, 16) });
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    if (d && d.kind === "connect" && connectPreview?.hoverTargetId) {
      onAddDraftEdge(connectPreview.fromId, connectPreview.hoverTargetId, "");
      if (activeTool === "connect") setActiveTool("select");
    } else if (d && d.kind === "pan" && !d.moved) {
      setSelectedDraft(null);
      setInlineEdit(null);
      onBackgroundClick();
    } else if (
      d &&
      d.moved &&
      (d.kind === "node" || d.kind === "draftNode" || d.kind === "draftContainer" || d.kind === "draftNote")
    ) {
      onCommitMove?.();
    }
    setConnectPreview(null);
    setGuides({});
    dragRef.current = null;
  };

  const isSelected = (id: string) => {
    if (!selection) return false;
    if (selection.type === "service") return selection.service.id === id;
    if (selection.type === "resource") return selection.resource.id === id;
    if (selection.type === "edge") return selection.edge.id === id;
    return false;
  };

  const handleEdgeClick = (edge: Edge) => {
    onSelect({ type: "edge", edge });
  };

  const handleFitView = () => {
    hasUserPannedRef.current = false;
    setViewport(computeSafeFit());
  };

  const handleResetZoom100 = () => {
    hasUserPannedRef.current = true;
    setViewport((prev) =>
      zoomAroundPoint(prev, 1, layout.canvasWidth / 2, layout.canvasHeight / 2, 0.4, 2.2)
    );
  };

  useEffect(() => {
    if (!centerNodeRequest) return;
    const r = allRects.get(centerNodeRequest.id);
    if (!r) return;
    hasUserPannedRef.current = true;
    const svgBox = svgRef.current?.getBoundingClientRect();
    const screenW = svgBox?.width || window.innerWidth;
    const screenH = svgBox?.height || window.innerHeight;
    setViewport((prev) =>
      centerPointInSafeArea(
        r.x + r.w / 2,
        r.y + r.h / 2,
        Math.max(prev.zoom, 0.95),
        layout.canvasWidth,
        layout.canvasHeight,
        screenW,
        screenH,
        safeInsets
      )
    );
  }, [centerNodeRequest]);

  const handleStepZoom = (delta: number) => {
    hasUserPannedRef.current = true;
    setViewport((prev) =>
      zoomAroundPoint(prev, prev.zoom + delta, layout.canvasWidth / 2, layout.canvasHeight / 2, 0.4, 2.2)
    );
  };

  return (
    <div className="canvas-wrap">
      {/* Collaboration banners: Soft Edit Lock & Revision Conflict */}
      {(hasRevisionConflict || lockedByOther) && (
        <div className="collab-banner-stack">
          {hasRevisionConflict && (
            <div className="collab-banner collab-banner-conflict" role="alert">
              <div className="collab-banner-text">
                <strong>Revision conflict</strong> — another user saved a newer version
                {conflictRevision > 0 ? ` (rev ${conflictRevision})` : ""}. Your local edits are safe.
              </div>
              <div className="collab-banner-actions">
                {onReloadLatestFromConflict && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onReloadLatestFromConflict}
                  >
                    Reload Latest
                  </button>
                )}
                {onForkBoard && (
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    onClick={onForkBoard}
                  >
                    Fork as New Board
                  </button>
                )}
              </div>
            </div>
          )}

          {lockedByOther && boardLock && (
            <div className="collab-banner collab-banner-lock" role="status">
              <div className="collab-banner-text">
                <strong>Locked by {boardLock.displayName || boardLock.subject}</strong>
                {lockExpiresInSec > 0 ? ` (expires in ${lockExpiresInSec}s)` : " (expiring soon)"}
              </div>
              <div className="collab-banner-actions">
                {onForkBoard && (
                  <button type="button" className="btn btn-sm" onClick={onForkBoard}>
                    Fork Board
                  </button>
                )}
                {!readOnly && onTakeOverLock && (
                  <button type="button" className="btn btn-sm collab-btn-warn" onClick={onTakeOverLock}>
                    Take Over
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Clean floating bottom-center dock: navigation + contextual board lifecycle controls */}
      <div className="dock-wrap">
        <div className="canvas-dock">
          <div className="dock-zoom-group">
            <button
              className="btn-icon-mini"
              onClick={() => handleStepZoom(-0.15)}
              title="Zoom out"
              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            >
              <MinusIcon size={13} />
            </button>
            <button
              className="dock-zoom-label"
              onClick={handleResetZoom100}
              title="Reset zoom to 100%"
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              className="btn-icon-mini"
              onClick={() => handleStepZoom(0.15)}
              title="Zoom in"
              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            >
              <PlusIcon size={13} />
            </button>
          </div>

          <button
            className="btn-icon-mini"
            onClick={handleFitView}
            title="Fit architecture inside unobstructed canvas"
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
          >
            <FitScreenIcon size={14} />
          </button>

          {!readOnly && (
            <>
              <div className="island-divider" />
              <DraftToolbar
                draft={draft}
                isDirty={boardDirty}
                onSaveDraft={onSaveBoard}
                onClearDraft={onClearBoard}
                onResetPositions={onResetBoardPositions}
                onShareDraft={onShareBoard}
                onRevokeShare={onRevokeShareBoard}
                onOpenBoardInfo={onOpenBoardInfo}
                boardInfoOpen={boardInfoOpen}
                saving={savingBoard}
                participants={participants}
                boardLock={boardLock}
                clientId={clientId}
                canEdit={!readOnly}
                onAcquireLock={onAcquireLock}
                onReleaseLock={onReleaseLock}
                resolvedPinsCount={resolvedPinsCount}
                hideResolvedPins={hideResolvedPins}
                onToggleHideResolvedPins={() => setHideResolvedPins((v) => !v)}
              />
            </>
          )}
        </div>
      </div>

      {(!readOnly || canComment) && (
        <BoardToolPalette
          activeTool={activeTool}
          onSelectTool={setActiveTool}
          containerKind={containerKind}
          onContainerKindChange={setContainerKind}
          resourceKind={resourceKind}
          onResourceKindChange={setResourceKind}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={() => onUndo?.()}
          onRedo={() => onRedo?.()}
          onAutoLayout={() => onAutoLayoutBoard?.()}
          onInsertTemplate={(tplId) => onInsertTemplate?.(tplId)}
          templatesOpen={templatesOpen}
          onToggleTemplates={() => setTemplatesOpen((v) => !v)}
          canComment={canComment}
          commentOnly={readOnly && canComment}
          shifted={explorerOpen}
        />
      )}

      <svg
        ref={svgRef}
        className="atlas-svg"
        style={{
          cursor:
            activeTool === "comment" || (!readOnly && activeTool !== "select")
              ? "crosshair"
              : connectPreview
                ? "crosshair"
                : undefined,
        }}
        viewBox={`0 0 ${layout.canvasWidth} ${layout.canvasHeight}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={handlePointerDownBg}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClickBg}
      >
        <defs>
          <pattern id="atlas-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle
              cx="1"
              cy="1"
              r="1"
              fill={theme === "light" ? "rgba(100, 116, 139, 0.24)" : "rgba(148, 163, 184, 0.14)"}
            />
          </pattern>
          <filter id="card-shadow" x="-12%" y="-12%" width="130%" height="140%">
            <feDropShadow
              dx="0"
              dy="3"
              stdDeviation="5"
              floodColor={tokens.shadowColor}
              floodOpacity={String(tokens.shadowOpacity)}
            />
          </filter>
          <filter id="pill-shadow" x="-16%" y="-25%" width="132%" height="160%">
            <feDropShadow
              dx="0"
              dy="1"
              stdDeviation="1.5"
              floodColor={tokens.shadowColor}
              floodOpacity={theme === "light" ? "0.08" : "0.28"}
            />
          </filter>

          <marker id="arrow-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={edgeColor} />
          </marker>
          <marker id="arrow-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={edgeColor} />
          </marker>
          <marker id="arrow-active-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={edgeActiveColor} />
          </marker>
          <marker id="arrow-active-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={edgeActiveColor} />
          </marker>
          <marker id="arrow-removed" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444" />
          </marker>
          <marker id="arrow-added" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981" />
          </marker>
          <marker id="arrow-healthy-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={tokens.edgeHealth.healthy} />
          </marker>
          <marker id="arrow-healthy-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={tokens.edgeHealth.healthy} />
          </marker>
          <marker id="arrow-degraded-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={tokens.edgeHealth.degraded} />
          </marker>
          <marker id="arrow-degraded-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={tokens.edgeHealth.degraded} />
          </marker>
          <marker id="arrow-critical-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={tokens.edgeHealth.critical} />
          </marker>
          <marker id="arrow-critical-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={tokens.edgeHealth.critical} />
          </marker>
        </defs>

        <g data-atlas-viewport transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
          <rect
            x={-4000}
            y={-4000}
            width={12000}
            height={12000}
            fill="url(#atlas-dot-grid)"
            pointerEvents="none"
          />
          {/* 1. Infrastructure Container Zones */}
          {layout.containers.map(({ container, rect, items }) => {
            const cStyle = palette[container.kind] ?? palette.other;
            const dimmed = query.length > 0 && !matchesSearch(container.name) && !items.some((i) => matchesSearch(i.label));
            const hasFolded = items.some((i) => i.kind === "folded");
            const isEmptyContainer = items.length === 0;
            const showCount = !isEmptyContainer && (container.resources.length >= 4 || hasFolded);

            return (
              <g key={container.id} opacity={dimmed ? 0.25 : 1}>
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx={tokens.radii.container}
                  fill={cStyle.fill}
                  stroke={cStyle.stroke}
                  strokeWidth={isEmptyContainer ? 1.2 : 1.4}
                  filter={isEmptyContainer ? "url(#card-shadow)" : undefined}
                  style={{ cursor: readOnly ? "default" : "grab" }}
                  onPointerDown={(e) => startDrag(e, "node", container.id, rect.x, rect.y)}
                />
                {/* Container icon + title (+ count when dense/folded or empty) */}
                <SvgContainerGlyph
                  kind={container.kind}
                  x={rect.x + 16}
                  y={rect.y + (isEmptyContainer ? 17.5 : 15.5)}
                  color={cStyle.accent}
                />
                <text
                  x={rect.x + 39}
                  y={isEmptyContainer ? rect.y + 26 : rect.y + 27.5}
                  dominantBaseline={isEmptyContainer ? "central" : undefined}
                  fontSize="13.5"
                  fontWeight="600"
                  fill={cStyle.title}
                  pointerEvents="none"
                >
                  {(() => {
                    const maxContChars = Math.max(
                      10,
                      Math.floor((rect.w - (isEmptyContainer ? 110 : showCount ? 130 : 54)) / 7.6)
                    );
                    return container.name.length > maxContChars
                      ? `${container.name.slice(0, maxContChars - 1)}…`
                      : container.name;
                  })()}
                </text>
                {isEmptyContainer && (
                  <text
                    x={rect.x + rect.w - 14}
                    y={rect.y + 26}
                    textAnchor="end"
                    dominantBaseline="central"
                    fontSize="10.5"
                    fontWeight="500"
                    fill={mutedColor}
                    pointerEvents="none"
                  >
                    {(() => {
                      const linkCount = containerLinkCounts.get(container.id) ?? 0;
                      return linkCount > 0
                        ? `${linkCount} ${linkCount === 1 ? "link" : "links"}`
                        : "0 items";
                    })()}
                  </text>
                )}
                {showCount && (
                  <text
                    x={rect.x + rect.w - 18}
                    y={rect.y + 27.5}
                    textAnchor="end"
                    fontSize="11"
                    fontWeight="500"
                    fill={mutedColor}
                    pointerEvents="none"
                  >
                    {container.resources.length} resources
                  </text>
                )}
              </g>
            );
          })}

          {/* 2. Live Topology Edges (badges rendered in overlay layer after custom services) */}
          {edgeRenderState.preparedEdges.map(({ pe, geom, isDiffAdded, removed, highlighted, dimmed, rawBadge, badge, edgeHealth }) => {
            const { edge } = pe;
            const isFindingHighlighted = highlightedEdgeIds?.has(edge.id) ?? false;
            const findingColor = theme === "light" ? "#d97706" : "#fbbf24";
            const liveFlowActive =
              readOnly &&
              showEdgeFlow &&
              edgeHealth.isLive &&
              !removed &&
              !isDiffAdded &&
              !isFindingHighlighted;
            const liveStatusColor =
              edgeHealth.status === "critical"
                ? tokens.edgeHealth.critical
                : edgeHealth.status === "degraded"
                  ? tokens.edgeHealth.degraded
                  : tokens.edgeHealth.healthy;

            const stroke = removed
              ? "#ef4444"
              : isDiffAdded
                ? "#10b981"
                : isFindingHighlighted
                  ? findingColor
                  : liveFlowActive
                    ? highlighted && edgeHealth.status === "healthy"
                      ? edgeActiveColor
                      : liveStatusColor
                    : highlighted
                      ? edgeActiveColor
                      : edgeColor;
            const markerEnd = removed
              ? "url(#arrow-removed)"
              : isDiffAdded
                ? "url(#arrow-added)"
                : liveFlowActive
                  ? highlighted && edgeHealth.status === "healthy"
                    ? "url(#arrow-active-end)"
                    : `url(#arrow-${edgeHealth.status}-end)`
                  : highlighted
                    ? "url(#arrow-active-end)"
                    : "url(#arrow-end)";
            const markerStart =
              edge.direction === "both" && !removed
                ? liveFlowActive
                  ? highlighted && edgeHealth.status === "healthy"
                    ? "url(#arrow-active-start)"
                    : `url(#arrow-${edgeHealth.status}-start)`
                  : highlighted
                    ? "url(#arrow-active-start)"
                    : "url(#arrow-start)"
                : undefined;

            const flowClassName =
              liveFlowActive && !lowDetail ? `edge-flow-${edgeHealth.status}` : undefined;
            const edgeStrokeWidth = highlighted || isFindingHighlighted
              ? 2.4
              : liveFlowActive && edgeHealth.status === "critical"
                ? 2.1
                : liveFlowActive
                  ? 1.75
                  : 1.6;
            const edgeDashArray = removed
              ? "6 4"
              : isFindingHighlighted
                ? "7 4"
                : liveFlowActive
                  ? "6 5"
                  : undefined;

            return (
              <g
                key={edge.id}
                style={{ cursor: "pointer" }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleEdgeClick(edge);
                }}
              >
                <title>
                  {rawBadge && badge && rawBadge !== badge
                    ? `${rawBadge} — ${edgeHealth.reason}`
                    : edgeHealth.reason}
                </title>
                <path d={geom.d} fill="none" stroke="transparent" strokeWidth={14} />
                <path
                  d={geom.d}
                  fill="none"
                  stroke={tokens.canvasBg}
                  strokeWidth={edgeStrokeWidth + 3.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={removed ? 0.45 : dimmed ? 0.2 : 0.88}
                  pointerEvents="none"
                />
                <path
                  d={geom.d}
                  className={flowClassName}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={edgeStrokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={edgeDashArray}
                  opacity={removed ? 0.75 : dimmed ? 0.25 : 0.92}
                  markerEnd={markerEnd}
                  markerStart={markerStart}
                />
              </g>
            );
          })}

          {/* 3. Resource Tiles inside Infrastructure Containers */}
          {layout.containers.map(({ container, items }) => {
            const cStyle = palette[container.kind] ?? palette.other;
            return (
              <g key={`${container.id}-items`}>
                {items.map((item) => {
                  const selected = isSelected(item.id);
                  const isTopic = item.resource?.kind === "topic";
                  const rx = item.kind === "folded" ? 20 : isTopic ? tokens.radii.topic : tokens.radii.resource;
                  const itemDimmed = query.length > 0 && !matchesSearch(item.label) && !matchesSearch(container.name);
                  const isHovered = hoveredNodeId === item.id;
                  const isFindingHit = highlightedNodeIds?.has(item.id) ?? false;
                  const findingColor = theme === "light" ? "#d97706" : "#fbbf24";
                  const itemDiff = diffNodeStatus?.[item.id];
                  const isDiffAdded = itemDiff === "added";
                  const isDiffRemoved = itemDiff === "removed";
                  const isDiffMuted = Boolean(diffNodeStatus) && itemDiff === "unchanged";
                  const resStroke = selected || isHovered
                    ? edgeActiveColor
                    : isDiffAdded
                      ? "#10b981"
                      : isDiffRemoved
                        ? "#ef4444"
                        : isFindingHit
                          ? findingColor
                          : tileStroke;
                  return (
                    <g
                      key={item.id}
                      opacity={itemDimmed ? 0.3 : isDiffMuted && !isHovered && !selected ? 0.48 : 1}
                      style={{ cursor: "pointer" }}
                      filter="url(#card-shadow)"
                      onMouseEnter={() => setHoveredNodeId(item.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (item.kind === "folded" && item.foldedGroup) {
                          onToggleExpandGroup(item.foldedGroup.id);
                        } else if (item.resource) {
                          onSelect({
                            type: "resource",
                            resource: item.resource as Resource,
                            containerName: container.name,
                          });
                        }
                      }}
                    >
                      <rect
                        x={item.rect.x}
                        y={item.rect.y}
                        width={item.rect.w}
                        height={item.rect.h}
                        rx={rx}
                        fill={tileFill}
                        stroke={resStroke}
                        strokeWidth={selected || isDiffAdded || isDiffRemoved ? 2.2 : isHovered || isFindingHit ? 2 : 1.2}
                        strokeDasharray={item.kind === "folded" || isDiffRemoved ? "5 3" : isFindingHit ? "6 3" : undefined}
                      />
                      {(isDiffAdded || isDiffRemoved) && (
                        <g pointerEvents="none">
                          <circle
                            cx={item.rect.x + item.rect.w - 11}
                            cy={item.rect.y + 11}
                            r={7.5}
                            fill={isDiffAdded ? "#10b981" : "#ef4444"}
                          />
                          <text
                            x={item.rect.x + item.rect.w - 11}
                            y={item.rect.y + 14.5}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="700"
                            fill="#ffffff"
                          >
                            {isDiffAdded ? "+" : "−"}
                          </text>
                        </g>
                      )}
                      <title>{item.label}</title>
                      <SvgResourceGlyph
                        kind={item.resource?.kind}
                        x={item.rect.x + 12}
                        y={item.rect.y + item.rect.h / 2 - 7}
                        color={cStyle.accent}
                      />
                      <text
                        x={item.rect.x + 31}
                        y={item.rect.y + item.rect.h / 2 + 4.5}
                        fontSize="12.5"
                        fontWeight="500"
                        fill={textColor}
                        pointerEvents="none"
                      >
                        {(() => {
                          const maxResChars = Math.max(
                            10,
                            Math.floor((item.rect.w - (isDiffAdded || isDiffRemoved ? 56 : 43)) / 7.2)
                          );
                          return item.label.length > maxResChars
                            ? `${item.label.slice(0, maxResChars - 1)}…`
                            : item.label;
                        })()}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}

          {/* 4. Custom Services */}
          {layout.services.map(({ service, rect }) => {
            const selected = isSelected(service.id);
            const isHovered = hoveredNodeId === service.id;
            const dimmed = query.length > 0 && !matchesSearch(service.name);
            const activity = getServiceActivityStatus(service);
            const statusColor = activity.isActive ? tokens.activeStatus : tokens.staleStatus;
            const isFindingHit = highlightedNodeIds?.has(service.id) ?? false;
            const findingColor = theme === "light" ? "#d97706" : "#fbbf24";
            const telemetryLine = formatMiniTelemetry(service);
            const svcDiff = diffNodeStatus?.[service.id];
            const isDiffAdded = svcDiff === "added";
            const isDiffRemoved = svcDiff === "removed";
            const isDiffMuted = Boolean(diffNodeStatus) && svcDiff === "unchanged";
            const isStaleGhost = staleServiceIds?.has(service.id) ?? false;
            const isDomainGroup = isCollapsedDomainNodeId(service.id);
            const svcStroke = selected || isHovered
              ? edgeActiveColor
              : isDiffAdded
                ? "#10b981"
                : isDiffRemoved
                  ? "#ef4444"
                  : isFindingHit
                    ? findingColor
                    : serviceStroke;

            return (
              <g
                key={service.id}
                opacity={
                  dimmed
                    ? 0.25
                    : isStaleGhost && !isHovered && !selected
                      ? 0.42
                      : isDiffMuted && !isHovered && !selected
                        ? 0.48
                        : 1
                }
                style={{ cursor: readOnly ? "pointer" : "grab" }}
                filter="url(#card-shadow)"
                onMouseEnter={() => setHoveredNodeId(service.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
                onPointerDown={(e) => startDrag(e, "node", service.id, rect.x, rect.y)}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect({ type: "service", service });
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (isDomainGroup && onDrillIntoDomain) {
                    onDrillIntoDomain(domainNameFromNodeId(service.id));
                    return;
                  }
                  if (service.hasSnapshot) {
                    onOpenDrilldown(service);
                  }
                }}
              >
                <title>
                  {isDomainGroup
                    ? `${service.name} — Double-click to drill into domain`
                    : service.hasSnapshot
                      ? `${service.name} — Double-click to open internal architecture`
                      : service.name}
                </title>
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx={tokens.radii.service}
                  fill={serviceFill}
                  stroke={svcStroke}
                  strokeWidth={selected || isDiffAdded || isDiffRemoved ? 2.2 : isHovered || isFindingHit ? 2 : 1.2}
                  strokeDasharray={
                    isDiffRemoved || isFindingHit ? "6 3" : isStaleGhost || isDomainGroup ? "4 3" : undefined
                  }
                />
                {(isDiffAdded || isDiffRemoved) && (
                  <g pointerEvents="none">
                    <circle
                      cx={rect.x + 4}
                      cy={rect.y + 4}
                      r={8}
                      fill={isDiffAdded ? "#10b981" : "#ef4444"}
                    />
                    <text
                      x={rect.x + 4}
                      y={rect.y + 8}
                      textAnchor="middle"
                      fontSize="12"
                      fontWeight="700"
                      fill="#ffffff"
                    >
                      {isDiffAdded ? "+" : "−"}
                    </text>
                  </g>
                )}
                {(() => {
                  const errCount = errorCountByService?.[service.id] ?? 0;
                  const hasErr = errCount > 0;
                  const errText = errCount > 99 ? "99+ err" : `${errCount} err`;
                  const errW = hasErr ? Math.max(38, Math.round(errText.length * 5.8 + 10)) : 0;
                  const hasSnap = Boolean(service.hasSnapshot && !isDomainGroup);
                  const snapW = hasSnap ? 24 : 0;
                  const rightReserve = 14 + (hasErr ? errW + 6 : 0) + (hasSnap ? snapW + 6 : 0);
                  const maxNameChars = Math.max(8, Math.floor((rect.w - 16 - rightReserve) / 8.2));
                  const rawName = isDomainGroup
                    ? service.domain || domainNameFromNodeId(service.id)
                    : service.name;
                  const displayName =
                    rawName.length > maxNameChars
                      ? `${rawName.slice(0, maxNameChars - 1)}…`
                      : rawName;

                  const maxSubChars = Math.max(12, Math.floor((rect.w - 30) / 6.2));
                  const rawSubtitle = isDomainGroup
                    ? (() => {
                        const groupOwner = service.owner || "group";
                        const fullSub = `${groupOwner} · Double-click to open`;
                        return fullSub.length > maxSubChars
                          ? `${groupOwner} · Double-click`
                          : fullSub;
                      })()
                    : [service.domain, service.language, service.snapshotVersion].filter(Boolean).join(" · ") || "service";
                  const displaySub =
                    rawSubtitle.length > maxSubChars
                      ? `${rawSubtitle.slice(0, maxSubChars - 1)}…`
                      : rawSubtitle;

                  const statusLabel = isStaleGhost ? "Stale" : activity.label;
                  const statusW = statusLabel.length * 6.0 + 2;
                  const dotCx = rect.x + rect.w - 14 - statusW - 6;
                  const maxTelChars = Math.max(8, Math.floor((dotCx - 10 - (rect.x + 16)) / 6.3));
                  const displayTel =
                    telemetryLine && telemetryLine.length > maxTelChars
                      ? `${telemetryLine.slice(0, maxTelChars - 1)}…`
                      : telemetryLine;

                  return (
                    <>
                      <text
                        x={rect.x + 16}
                        y={rect.y + 28}
                        fontSize="14.5"
                        fontWeight="600"
                        fill={textColor}
                        pointerEvents="none"
                      >
                        {displayName}
                      </text>
                      {!lowDetail && (
                        <g pointerEvents="none">
                          {hasSnap && (
                            <g
                              pointerEvents="auto"
                              opacity={isHovered || selected ? 1 : 0.5}
                              style={{ cursor: "pointer", transition: "opacity 0.14s ease" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDrilldown(service);
                              }}
                            >
                              <title>Open Internal Code Architecture (Iris facts.json)</title>
                              <rect
                                x={rect.x + rect.w - 12 - (hasErr ? errW + 5 : 0) - snapW}
                                y={rect.y + 13}
                                width={snapW}
                                height={16}
                                rx={4}
                                fill="transparent"
                                stroke={isHovered || selected ? tokens.accent : tileStroke}
                                strokeWidth={0.9}
                              />
                              <text
                                x={rect.x + rect.w - 12 - (hasErr ? errW + 5 : 0) - snapW / 2}
                                y={rect.y + 21}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize="8.5"
                                fontWeight="600"
                                fontFamily="var(--font-mono)"
                                fill={isHovered || selected ? tokens.accent : mutedColor}
                              >
                                {"</>"}
                              </text>
                            </g>
                          )}
                          {hasErr && (
                            <g
                              pointerEvents="auto"
                              style={{ cursor: "pointer" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (onClickServiceErrors) {
                                  onClickServiceErrors(service);
                                } else {
                                  onSelect({ type: "service", service });
                                }
                              }}
                            >
                              <title>View recent errors in Observability Hub</title>
                              <rect
                                x={rect.x + rect.w - 12 - errW}
                                y={rect.y + 13}
                                width={errW}
                                height={16}
                                rx={4}
                                fill={theme === "light" ? "rgba(239, 68, 68, 0.12)" : "rgba(239, 68, 68, 0.18)"}
                                stroke="rgba(239, 68, 68, 0.42)"
                                strokeWidth={0.9}
                              />
                              <text
                                x={rect.x + rect.w - 12 - errW / 2}
                                y={rect.y + 21}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize="9.5"
                                fontWeight="700"
                                fill={theme === "light" ? "#dc2626" : "#f87171"}
                              >
                                {errText}
                              </text>
                            </g>
                          )}
                          <text x={rect.x + 16} y={rect.y + 49} fontSize="11.5" fontWeight="500" fill={mutedColor}>
                            {displaySub}
                          </text>
                          {displayTel && (
                            <text
                              x={rect.x + 16}
                              y={rect.y + 70}
                              fontSize="10.5"
                              fontWeight="500"
                              fontFamily="var(--font-mono)"
                              style={{ fontVariantNumeric: "tabular-nums" }}
                              fill={mutedColor}
                              opacity={0.9}
                            >
                              {displayTel}
                            </text>
                          )}
                          {/* Active / Stale status indicator with dynamic 5px dot-to-text gap */}
                          <circle
                            cx={dotCx}
                            cy={rect.y + 66.5}
                            r={3}
                            fill={isStaleGhost ? tokens.staleStatus : statusColor}
                          />
                          <text
                            x={rect.x + rect.w - 14}
                            y={rect.y + 70}
                            textAnchor="end"
                            fontSize="11"
                            fontWeight="600"
                            fill={isStaleGhost ? tokens.staleStatus : statusColor}
                          >
                            {statusLabel}
                          </text>
                        </g>
                      )}
                    </>
                  );
                })()}
                {/* 4 Drag-to-Connect ports on hover in Board Edit mode */}
                {!readOnly && (isHovered || connectPreview?.hoverTargetId === service.id || activeTool === "connect") && (
                  <g>
                    {[
                      { px: rect.x + rect.w / 2, py: rect.y },
                      { px: rect.x + rect.w / 2, py: rect.y + rect.h },
                      { px: rect.x, py: rect.y + rect.h / 2 },
                      { px: rect.x + rect.w, py: rect.y + rect.h / 2 },
                    ].map((p, idx) => (
                      <circle
                        key={idx}
                        cx={p.px}
                        cy={p.py}
                        r={5}
                        fill={connectPreview?.hoverTargetId === service.id ? "#10b981" : tokens.accent}
                        stroke={serviceFill}
                        strokeWidth={2}
                        style={{ cursor: "crosshair" }}
                        onPointerDown={(e) => startConnect(e, service.id, p.px, p.py)}
                      />
                    ))}
                  </g>
                )}
              </g>
            );
          })}

          {/* 4.2. Edge Operation Badges Overlay (always above service cards & connector strokes) */}
          <g className="edge-badges-layer" pointerEvents="none">
            {edgeRenderState.preparedEdges.map(({ pe, geom, removed, highlighted, dimmed, badge, showBadge, badgeW, isCritical }) => {
              if (!showBadge || !badge) return null;
              const { edge } = pe;
              const labelPos = edgeRenderState.resolvedBadges.get(edge.id) ?? { x: geom.labelX, y: geom.labelY };
              const isCriticalPill = (isCritical && !dimmed) || removed;
              const pillStrokeColor = highlighted
                ? edgeActiveColor
                : isCriticalPill
                  ? theme === "light"
                    ? "rgba(185,28,28,0.35)"
                    : "rgba(252,165,165,0.38)"
                  : pillStroke;
              const pillTextColor = highlighted
                ? edgeActiveColor
                : isCriticalPill
                  ? theme === "light"
                    ? "#b91c1c"
                    : "#fca5a5"
                  : mutedColor;
              return (
                <g key={`badge-${edge.id}`} opacity={removed ? 0.65 : 1}>
                  <rect
                    x={labelPos.x - badgeW / 2}
                    y={labelPos.y - 9.5}
                    width={badgeW}
                    height={19}
                    rx={9.5}
                    fill={pillFill}
                    stroke={pillStrokeColor}
                    strokeWidth={1}
                    filter="url(#pill-shadow)"
                  />
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-mono)"
                    style={{ fontVariantNumeric: "tabular-nums" }}
                    fill={pillTextColor}
                  >
                    {badge}
                  </text>
                </g>
              );
            })}
          </g>

          {/* 4.5. Board Added Containers (PostgreSQL / Kafka / Redis / RabbitMQ / Domain) */}
          {renderDraftLayer &&
            (draft.addedContainers ?? []).map((dc: DraftContainer) => {
              const isContSelected = selectedDraft?.kind === "container" && selectedDraft.id === dc.id;
              const style =
                dc.kind === "domain"
                  ? { fill: theme === "light" ? "rgba(37,99,235,0.05)" : "rgba(59,130,246,0.08)", stroke: tokens.accent, title: tokens.accent }
                  : palette[dc.kind] ?? palette.postgres;
              return (
                <g
                  key={dc.id}
                  style={{ cursor: readOnly ? "default" : "grab" }}
                  onPointerDown={readOnly ? undefined : (e) => startDrag(e, "draftContainer", dc.id, dc.x, dc.y)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) setSelectedDraft({ kind: "container", id: dc.id });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({ kind: "container", id: dc.id, value: dc.name, x: dc.x + 12, y: dc.y + 8, w: 150 });
                    }
                  }}
                >
                  <rect
                    x={dc.x}
                    y={dc.y}
                    width={dc.w}
                    height={dc.h}
                    rx={14}
                    fill={style.fill}
                    stroke={isContSelected ? tokens.accent : style.stroke}
                    strokeWidth={isContSelected ? 2.2 : 1.5}
                    strokeDasharray="6 3"
                  />
                  <text
                    x={dc.x + 14}
                    y={dc.y + 24}
                    fontSize="12.5"
                    fontWeight="700"
                    fill={style.title}
                    pointerEvents="none"
                  >
                    {dc.name}
                  </text>
                  {!readOnly && (
                    <text
                      x={dc.x + dc.w - 14}
                      y={dc.y + 20}
                      fontSize="14"
                      fill="#ef4444"
                      style={{ cursor: "pointer" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDraftContainer?.(dc.id);
                      }}
                    >
                      ×
                    </text>
                  )}
                </g>
              );
            })}

          {/* 4.8. Board Added Edge Paths (below draft nodes so strokes never cover card text) */}
          {renderDraftLayer &&
            draftEdgeLayout.routedDraftEdges.map(({ edge: de, geom, isEdgeSel }) => {
              const badgePos = draftEdgeLayout.resolvedDraftBadges.get(de.id) ?? {
                x: geom.labelX,
                y: geom.labelY,
              };
              return (
                <g
                  key={de.id}
                  style={{ cursor: readOnly ? "default" : "pointer" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) setSelectedDraft({ kind: "edge", id: de.id });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({
                        kind: "edge",
                        id: de.id,
                        value: de.label ?? "",
                        x: badgePos.x - 55,
                        y: badgePos.y - 22,
                        w: 110,
                      });
                    }
                  }}
                >
                  {/* Wide transparent hit area for easy edge clicking */}
                  <path d={geom.d} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={isEdgeSel ? tokens.accent : "#10b981"}
                    strokeWidth={isEdgeSel ? 2.8 : 2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="6 4"
                    markerEnd="url(#arrow-added)"
                  />
                </g>
              );
            })}

          {/* 5. Board Added Nodes */}
          {renderDraftLayer &&
            draft.addedNodes.map((dn) => {
              const isNodeSelected = selectedDraft?.kind === "node" && selectedDraft.id === dn.id;
              const isConnectHover = connectPreview?.hoverTargetId === dn.id;
              const isNodeHovered = hoveredNodeId === dn.id;
              return (
                <g
                  key={dn.id}
                  style={{ cursor: readOnly ? "default" : activeTool === "connect" ? "crosshair" : "grab" }}
                  filter="url(#card-shadow)"
                  onMouseEnter={() => setHoveredNodeId(dn.id)}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  onPointerDown={readOnly ? undefined : (e) => startDrag(e, "draftNode", dn.id, dn.x, dn.y)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) setSelectedDraft({ kind: "node", id: dn.id });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({ kind: "node", id: dn.id, value: dn.name, x: dn.x + 10, y: dn.y + 18, w: 144 });
                    }
                  }}
                >
                  <rect
                    x={dn.x}
                    y={dn.y}
                    width={164}
                    height={56}
                    rx={10}
                    fill={theme === "light" ? "#ecfdf5" : "#0f2e24"}
                    stroke={isConnectHover ? tokens.accent : isNodeSelected ? tokens.accent : "#10b981"}
                    strokeWidth={isNodeSelected || isConnectHover ? 2.4 : 1.8}
                    strokeDasharray={dn.kind === "service" ? undefined : "6 3"}
                  />
                  <text
                    x={dn.x + 82}
                    y={dn.y + 21}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#10b981"
                    pointerEvents="none"
                  >
                    {dn.kind.toUpperCase()}
                  </text>
                  <text
                    x={dn.x + 82}
                    y={dn.y + 41}
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="600"
                    fill={textColor}
                    pointerEvents="none"
                  >
                    {dn.name}
                  </text>
                  {!readOnly && (
                    <text
                      x={dn.x + 150}
                      y={dn.y + 16}
                      fontSize="13"
                      fill="#ef4444"
                      style={{ cursor: "pointer" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDraftNode(dn.id);
                      }}
                    >
                      ×
                    </text>
                  )}
                  {!readOnly && (isNodeHovered || isNodeSelected || isConnectHover || activeTool === "connect") && (
                    <g>
                      {[
                        { px: dn.x + 82, py: dn.y },
                        { px: dn.x + 82, py: dn.y + 56 },
                        { px: dn.x, py: dn.y + 28 },
                        { px: dn.x + 164, py: dn.y + 28 },
                      ].map((p, idx) => (
                        <circle
                          key={idx}
                          cx={p.px}
                          cy={p.py}
                          r={5}
                          fill={isConnectHover ? "#10b981" : tokens.accent}
                          stroke={serviceFill}
                          strokeWidth={2}
                          style={{ cursor: "crosshair" }}
                          onPointerDown={(e) => startConnect(e, dn.id, p.px, p.py)}
                        />
                      ))}
                    </g>
                  )}
                </g>
              );
            })}

          {/* 6. Board Added Edge Labels */}
          {renderDraftLayer &&
            draftEdgeLayout.routedDraftEdges.map(({ edge: de, geom, isEdgeSel, showPill, pillLabel, pillW }) => {
              if (!showPill) return null;
              const badgePos = draftEdgeLayout.resolvedDraftBadges.get(de.id) ?? {
                x: geom.labelX,
                y: geom.labelY,
              };
              return (
                <g
                  key={`draft-badge-${de.id}`}
                  style={{ cursor: readOnly ? "default" : "pointer" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) setSelectedDraft({ kind: "edge", id: de.id });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({
                        kind: "edge",
                        id: de.id,
                        value: de.label ?? "",
                        x: badgePos.x - 55,
                        y: badgePos.y - 22,
                        w: 110,
                      });
                    }
                  }}
                >
                  <g>
                    <rect
                      x={badgePos.x - pillW / 2}
                      y={badgePos.y - 9}
                      width={pillW}
                      height={18}
                      rx={6}
                      fill={pillFill}
                      stroke={isEdgeSel ? tokens.accent : "#10b981"}
                      strokeWidth={1}
                      filter="url(#pill-shadow)"
                    />
                    <text
                      x={badgePos.x}
                      y={badgePos.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="10.5"
                      fontWeight="600"
                      fill={isEdgeSel ? tokens.accent : theme === "light" ? "#047857" : "#10b981"}
                    >
                      {pillLabel}
                    </text>
                  </g>
                  {!readOnly && isEdgeSel && (
                    <g
                      style={{ cursor: "pointer" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDraftEdge?.(de.id);
                        setSelectedDraft(null);
                      }}
                    >
                      <circle cx={badgePos.x + pillW / 2 + 10} cy={badgePos.y} r={8} fill="#ef4444" />
                      <text
                        x={badgePos.x + pillW / 2 + 10}
                        y={badgePos.y}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize="11"
                        fontWeight="700"
                        fill="#fff"
                      >
                        ×
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

          {/* 6.5. Smart Alignment Guides & Live Drag-to-Connect Preview */}
          {guides.x !== undefined && (
            <line
              x1={guides.x}
              y1={-2000}
              x2={guides.x}
              y2={4000}
              stroke={tokens.accent}
              strokeWidth={1}
              strokeDasharray="4 4"
              opacity={0.65}
              pointerEvents="none"
            />
          )}
          {guides.y !== undefined && (
            <line
              x1={-2000}
              y1={guides.y}
              x2={4000}
              y2={guides.y}
              stroke={tokens.accent}
              strokeWidth={1}
              strokeDasharray="4 4"
              opacity={0.65}
              pointerEvents="none"
            />
          )}
          {connectPreview && (
            <line
              x1={connectPreview.fromX}
              y1={connectPreview.fromY}
              x2={connectPreview.currX}
              y2={connectPreview.currY}
              stroke={connectPreview.hoverTargetId ? "#10b981" : tokens.accent}
              strokeWidth={2.2}
              strokeDasharray="5 4"
              markerEnd="url(#arrow-added)"
              pointerEvents="none"
            />
          )}

          {/* 7. Board Sticky Notes */}
          {renderDraftLayer &&
            draft.notes.map((note) => {
              const { lines, width: noteW, height: noteH } = measureStickyNote(note.text);
              return (
                <g
                  key={note.id}
                  style={{ cursor: readOnly ? "default" : "grab" }}
                  filter="url(#card-shadow)"
                  onPointerDown={readOnly ? undefined : (e) => startDrag(e, "draftNote", note.id, note.x, note.y)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) setSelectedDraft({ kind: "note", id: note.id });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({ kind: "note", id: note.id, value: note.text, x: note.x + 8, y: note.y + 22, w: noteW - 16 });
                    }
                  }}
                >
                  <rect
                    x={note.x}
                    y={note.y}
                    width={noteW}
                    height={noteH}
                    rx={10}
                    fill={theme === "light" ? "#fef9c3" : "#3a3212"}
                    stroke="#eab308"
                    strokeWidth={1.3}
                  />
                  <text
                    x={note.x + 12}
                    y={note.y + 20}
                    fontSize="10.5"
                    fontWeight="700"
                    fill="#ca8a04"
                    pointerEvents="none"
                  >
                    NOTE
                  </text>
                  <text
                    x={note.x + 12}
                    y={note.y + 39}
                    fontSize="12"
                    fill={textColor}
                    pointerEvents="none"
                  >
                    {lines.map((line, idx) => (
                      <tspan key={idx} x={note.x + 12} dy={idx === 0 ? 0 : 16}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                  {!readOnly && (
                    <text
                      x={note.x + noteW - 14}
                      y={note.y + 16}
                      fontSize="13"
                      fill="#ef4444"
                      style={{ cursor: "pointer" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDraftNote(note.id);
                      }}
                    >
                      ×
                    </text>
                  )}
                </g>
              );
            })}

          {/* 7.5. Canvas Comment Pins */}
          {renderDraftLayer &&
            visiblePinnedComments.map((pin, idx) => {
              const px = pin.x!;
              const py = pin.y!;
              const isOpen = openPinId === pin.id;
              const fill = pin.resolved
                ? theme === "light"
                  ? "#cbd5e1"
                  : "#334155"
                : theme === "light"
                  ? "#1d4ed8"
                  : "#2563eb";
              const stroke = isOpen
                ? tokens.text
                : pin.resolved
                  ? theme === "light"
                    ? "#64748b"
                    : "#64748b"
                  : theme === "light"
                    ? "#ffffff"
                    : "#0f172a";
              const ink = pin.resolved
                ? theme === "light"
                  ? "#334155"
                  : "#e2e8f0"
                : "#ffffff";
              return (
                <g
                  key={pin.id}
                  transform={`translate(${px}, ${py})`}
                  style={{ cursor: "pointer" }}
                  filter="url(#pill-shadow)"
                  opacity={pin.resolved && !isOpen ? 0.82 : 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    const pos = clampPopoverPos(e.clientX, e.clientY, 272, 176);
                    setNewPinDraft(null);
                    setOpenPinId(isOpen ? null : pin.id);
                    setOpenPinScreen(pos);
                  }}
                >
                  <title>{`${pin.author}: ${pin.text}${pin.resolved ? " (resolved)" : ""}`}</title>
                  <circle
                    cx={0}
                    cy={0}
                    r={isOpen ? 13 : 11.5}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={isOpen ? 2.2 : 1.8}
                  />
                  <path
                    d="M -4 10 L 0 15.5 L 4 10 Z"
                    fill={fill}
                  />
                  <text
                    x={0}
                    y={0.5}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={pin.resolved ? "11" : "10"}
                    fontWeight="700"
                    fill={ink}
                    pointerEvents="none"
                  >
                    {pin.resolved ? "✓" : String(idx + 1)}
                  </text>
                </g>
              );
            })}

          {/* 8. Inline text editor for nodes, containers, edges & notes */}
          {inlineEdit && !readOnly && (
            <foreignObject x={inlineEdit.x} y={inlineEdit.y} width={inlineEdit.w} height={32}>
              <input
                autoFocus
                className="canvas-inline-input"
                value={inlineEdit.value}
                onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
                onBlur={() => {
                  const val = inlineEdit.value.trim();
                  if (inlineEdit.kind === "node" && val) onRenameDraftNode?.(inlineEdit.id, val);
                  else if (inlineEdit.kind === "container" && val) onRenameDraftContainer?.(inlineEdit.id, val);
                  else if (inlineEdit.kind === "note" && val) onRenameDraftNote?.(inlineEdit.id, val);
                  else if (inlineEdit.kind === "edge") onRenameDraftEdge?.(inlineEdit.id, val);
                  setInlineEdit(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    (e.currentTarget as HTMLInputElement).blur();
                  } else if (e.key === "Escape") {
                    setInlineEdit(null);
                  }
                }}
              />
            </foreignObject>
          )}
        </g>
      </svg>

      {/* New comment pin composer popover */}
      {newPinDraft && canComment && (
        <div
          className="pin-popover"
          role="dialog"
          aria-label="Add comment pin"
          style={{ left: newPinDraft.screenX, top: newPinDraft.screenY }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="pin-popover-header">
            <span>New Comment Pin</span>
            <button
              type="button"
              className="pin-popover-close"
              onClick={() => setNewPinDraft(null)}
              aria-label="Cancel comment pin"
            >
              ×
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const text = newPinDraft.text.trim();
              if (!text) return;
              onAddPinComment?.(text, newPinDraft.worldX, newPinDraft.worldY);
              setNewPinDraft(null);
            }}
          >
            <textarea
              autoFocus
              className="pin-popover-textarea"
              rows={3}
              maxLength={4096}
              placeholder="Leave feedback at this spot on the board..."
              value={newPinDraft.text}
              onChange={(e) => setNewPinDraft({ ...newPinDraft, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setNewPinDraft(null);
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  const text = newPinDraft.text.trim();
                  if (text) {
                    onAddPinComment?.(text, newPinDraft.worldX, newPinDraft.worldY);
                    setNewPinDraft(null);
                  }
                }
              }}
            />
            <div className="pin-popover-footer">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setNewPinDraft(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-accent"
                disabled={!newPinDraft.text.trim()}
              >
                Post Pin
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Existing comment pin viewer popover */}
      {activePinComment && openPinScreen && (
        <div
          className="pin-popover"
          role="dialog"
          aria-label="Comment pin details"
          style={{ left: openPinScreen.x, top: openPinScreen.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="pin-popover-header">
            <span className="pin-popover-author">{activePinComment.author}</span>
            <button
              type="button"
              className="pin-popover-close"
              onClick={() => setOpenPinId(null)}
              aria-label="Close comment pin"
            >
              ×
            </button>
          </div>
          <div className="pin-popover-meta">
            {new Date(activePinComment.createdAt).toLocaleString()}
            {activePinComment.resolved ? " · Resolved" : ""}
          </div>
          <div className="pin-popover-body">{activePinComment.text}</div>
          {canResolveComments && onResolveComment && (
            <div className="pin-popover-footer">
              <button
                type="button"
                className={`btn btn-sm ${activePinComment.resolved ? "" : "btn-accent"}`}
                onClick={() => {
                  onResolveComment(activePinComment.id, !activePinComment.resolved);
                  if (!activePinComment.resolved && hideResolvedPins) {
                    setOpenPinId(null);
                  }
                }}
              >
                {activePinComment.resolved ? "Reopen" : "Resolve"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
