import React, { useEffect, useMemo, useRef, useState } from "react";
import { sanitizeColorToken } from "../domain/boardStorage";
import {
  computeMinContainerSize,
  findContainingDraftContainer,
  findItemsInMarquee,
  resolveReparentOnDrop,
  resolveTeamMembersInRect,
} from "../domain/boardInteractions";
import { snapToGrid } from "../domain/boardTemplates";
import { clampPinCoords, isValidPinCoords } from "../domain/collaboration";
import type { DiffStatus } from "../domain/diff";
import { domainNameFromNodeId, isCollapsedDomainNodeId } from "../domain/domains";
import { getEdgeHealthStatus } from "../domain/edgeHealth";
import { getServiceActivityStatus } from "../domain/serviceStatus";
import { TEAM_INTERACTION_META, TEAM_KIND_META } from "../domain/teamTopologies";
import type { UserObjectTemplate } from "../domain/userTemplates";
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
  SelectedDraft,
  Service,
  StressEdgeMetrics,
  StressNodeMetrics,
  StressReport,
  Team,
  TeamInteraction,
  TeamKind,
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
  onExportBoardJson?: () => void;
  onImportBoardJson?: (rawJson: string) => void;
  onShareBoard?: () => void;
  onRevokeShareBoard?: () => void;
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
  userTemplates?: UserObjectTemplate[];
  onInsertUserTemplate?: (tpl: UserObjectTemplate) => void;
  onSaveAsTemplate?: (name: string) => void;
  onDeleteUserTemplate?: (id: string) => void;
  errorCountByService?: Record<string, number>;
  highlightedNodeIds?: Set<string>;
  highlightedEdgeIds?: Set<string>;
  diffNodeStatus?: Record<string, DiffStatus>;
  diffEdgeStatus?: Record<string, DiffStatus>;
  staleServiceIds?: Set<string>;
  showEdgeFlow?: boolean;
  stressReport?: StressReport | null;
  killedNodeId?: string;
  latencySpikeNodeId?: string;
  latencySpikeMs?: number;
  onToggleKillNode?: (nodeId: string) => void;
  onToggleLatencySpike?: (nodeId: string) => void;
  teamsEnabled?: boolean;
  teams?: Team[];
  teamInteractions?: TeamInteraction[];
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
  onSelectDraft?: (draft: SelectedDraft) => void;
  externalSelectedDraft?: SelectedDraft;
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
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>;
  onSpawnAndConnect?: (
    fromId: string,
    item:
      | { type: "node"; kind: DraftNode["kind"]; name: string }
      | { type: "container"; kind: DraftContainerKind; name: string },
    x: number,
    y: number
  ) => void;
  onResizeDraftContainer?: (id: string, rect: { x: number; y: number; w: number; h: number }) => void;
  onReparentDraftNode?: (
    id: string,
    containerId: string | undefined,
    expandedContainer?: DraftContainer
  ) => void;
  onBulkMoveDraftItems?: (selectedIds: Set<string>, dx: number, dy: number) => void;
  onBulkDeleteDraftItems?: (selectedIds: Set<string>) => void;
  onSaveSelectionAsTemplate?: (
    name: string,
    selectedNodeIds: Set<string>,
    selectedContainerIds: Set<string>
  ) => void;
  teamsEditable?: boolean;
  teamsLassoActive?: boolean;
  onTeamsLassoActiveChange?: (active: boolean) => void;
  onCreateTeamFromCanvas?: (team: Team) => void;
  onUpdateTeamMembers?: (teamId: string, serviceIds: string[], resourceIds: string[]) => void;
  onAssignIdsToTeam?: (teamId: string, serviceIds: string[], resourceIds: string[]) => void;
}

function formatStressBadge(
  m: StressNodeMetrics,
  theme: "light" | "dark"
): { text: string; bg: string; fg: string; border: string } {
  const isDark = theme === "dark";
  const critBg = isDark ? "#3b1219" : "#fef2f2";
  const critFg = isDark ? "#fca5a5" : "#b91c1c";
  const warnBg = isDark ? "#36250b" : "#fffbeb";
  const warnFg = isDark ? "#fcd34d" : "#92400e";
  const okBg = isDark ? "#0c2b21" : "#ecfdf5";
  const okFg = isDark ? "#6ee7b7" : "#047857";
  if (m.status === "killed") {
    return { text: "KILLED", bg: "#991b1b", fg: "#ffffff", border: "#7f1d1d" };
  }
  if (m.queueLagRps > 0) {
    return {
      text: `LAG +${Math.round(m.queueLagRps)}/s`,
      bg: m.status === "critical" ? critBg : warnBg,
      fg: m.status === "critical" ? critFg : warnFg,
      border: m.status === "critical" ? "#ef4444" : "#f59e0b",
    };
  }
  if (m.errorRate >= 0.5) {
    return {
      text: `ERR ${m.errorRate < 1 ? m.errorRate.toFixed(1) : Math.round(m.errorRate)}%`,
      bg: m.status === "critical" ? critBg : warnBg,
      fg: m.status === "critical" ? critFg : warnFg,
      border: m.status === "critical" ? "#ef4444" : "#f59e0b",
    };
  }
  const uPct = Math.round(m.utilization * 100);
  const p95 = Math.round(m.p95LatencyMs);
  if (m.status === "critical") {
    return { text: `${uPct}% · ${p95}ms`, bg: critBg, fg: critFg, border: "#ef4444" };
  }
  if (m.status === "degraded") {
    return { text: `${uPct}% · ${p95}ms`, bg: warnBg, fg: warnFg, border: "#f59e0b" };
  }
  return { text: `${uPct}% · ${p95}ms`, bg: okBg, fg: okFg, border: "#10b981" };
}

function clipRayToRectPerimeter(cx: number, cy: number, dx: number, dy: number, rect: Rect, inset = 2): { x: number; y: number } {
  const hw = Math.max(1, rect.w / 2 + inset);
  const hh = Math.max(1, rect.h / 2 + inset);
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return { x: cx, y: cy };
  const tx = Math.abs(dx) > 1e-4 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-4 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t };
}

function truncateText(text: string, maxChars: number): string {
  const limit = Math.max(4, maxChars);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function stressStrokeColor(status: StressNodeMetrics["status"] | undefined): string | null {
  if (!status || status === "healthy") return null;
  if (status === "killed") return "#991b1b";
  if (status === "critical") return "#ef4444";
  return "#f59e0b";
}

function stressUtilColor(utilization: number, status?: StressNodeMetrics["status"]): string {
  if (status === "killed" || status === "critical" || utilization >= 0.95) return "#ef4444";
  if (status === "degraded" || utilization >= 0.7) return "#f59e0b";
  return "#10b981";
}

function stressParticleCount(rps: number): number {
  if (rps >= 800) return 3;
  if (rps >= 150) return 2;
  return 1;
}

function stressParticleDur(rps: number): number {
  return Math.max(0.65, Math.min(2.2, 2.2 - Math.log10(Math.max(10, rps)) * 0.48));
}

function renderStressParticles(
  edgeKey: string,
  d: string,
  rps: number,
  color: string,
  enabled: boolean
): React.ReactNode {
  if (!enabled || rps <= 0 || !d) return null;
  const count = stressParticleCount(rps);
  const dur = stressParticleDur(rps);
  return (
    <g pointerEvents="none" className="stress-particles">
      {Array.from({ length: count }).map((_, idx) => {
        const begin = ((idx * dur) / count).toFixed(2);
        return (
          <g key={`${edgeKey}-p-${idx}`}>
            <circle r={5.4} fill={color} opacity={0.22}>
              <animateMotion dur={`${dur.toFixed(2)}s`} begin={`${begin}s`} repeatCount="indefinite" path={d} />
            </circle>
            <circle r={2.6} fill={color} stroke="#ffffff" strokeWidth={0.7}>
              <animateMotion dur={`${dur.toFixed(2)}s`} begin={`${begin}s`} repeatCount="indefinite" path={d} />
            </circle>
          </g>
        );
      })}
    </g>
  );
}

function renderStressNodeDecorations(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  simNode: StressNodeMetrics,
  isFirstBottleneck: boolean,
  isSpikeActive: boolean,
  spikeMs: number
): React.ReactNode {
  const pulseClass =
    simNode.status === "critical" || isFirstBottleneck
      ? "stress-node-pulse-critical"
      : simNode.status === "degraded"
        ? "stress-node-pulse-degraded"
        : null;
  const pulseColor = simNode.status === "critical" || isFirstBottleneck ? "#ef4444" : "#f59e0b";
  const utilPct = Math.max(0, Math.min(1, simNode.status === "killed" ? 1 : simNode.utilization));
  const barX = x + 6;
  const barY = y + h - 6;
  const barW = Math.max(12, w - 12);
  const fillW = Math.max(0, Math.round(barW * utilPct));
  const barColor = stressUtilColor(simNode.utilization, simNode.status);

  return (
    <g pointerEvents="none">
      {pulseClass && (
        <rect
          x={x - 2.5}
          y={y - 2.5}
          width={w + 5}
          height={h + 5}
          rx={rx + 2}
          fill="none"
          stroke={pulseColor}
          className={pulseClass}
        />
      )}
      {simNode.status === "killed" && (
        <rect
          x={x + 1}
          y={y + 1}
          width={Math.max(0, w - 2)}
          height={Math.max(0, h - 2)}
          rx={Math.max(0, rx - 1)}
          fill="url(#stress-killed-hatch)"
        />
      )}
      <rect
        x={barX}
        y={barY}
        width={barW}
        height={3.5}
        rx={1.75}
        fill="rgba(148, 163, 184, 0.25)"
      />
      {fillW > 0 && (
        <rect
          className="stress-util-fill"
          x={barX}
          y={barY}
          width={fillW}
          height={3.5}
          rx={1.75}
          fill={barColor}
        />
      )}
      {isSpikeActive && spikeMs > 0 && (
        <g key={`spike-${id}`}>
          <rect
            x={x + 6}
            y={y + h - 22}
            width={44}
            height={13}
            rx={4}
            fill="rgba(245, 158, 11, 0.18)"
            stroke="#f59e0b"
            strokeWidth={0.9}
          />
          <text
            x={x + 28}
            y={y + h - 15.5}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill="#b45309"
          >
            {`+${spikeMs}ms`}
          </text>
        </g>
      )}
    </g>
  );
}

function renderStressHoverActions(
  nodeId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  isKilled: boolean,
  hasSpike: boolean,
  theme: "light" | "dark",
  onToggleKillNode?: (id: string) => void,
  onToggleLatencySpike?: (id: string) => void
): React.ReactNode {
  if (!onToggleKillNode && !onToggleLatencySpike) return null;
  const isDark = theme === "dark";
  const warnBg = isDark ? "#2b1d0a" : "#fffbeb";
  const warnStroke = isDark ? "#f59e0b" : "#d97706";
  const warnFg = isDark ? "#fcd34d" : "#b45309";
  const pillY = y + h + 4;
  const killW = isKilled ? 32 : 34;
  const spikeW = hasSpike ? 36 : 44;
  const totalW = (onToggleKillNode ? killW : 0) + (onToggleLatencySpike ? spikeW : 0) + (onToggleKillNode && onToggleLatencySpike ? 4 : 0);
  let cursorX = x + w - totalW;
  return (
    <g
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {onToggleKillNode && (
        <g
          style={{ cursor: "pointer" }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleKillNode(nodeId);
          }}
        >
          <title>{isKilled ? "Click to restore simulated node" : "Click to simulate node outage"}</title>
          <rect
            x={cursorX}
            y={pillY}
            width={killW}
            height={17}
            rx={4}
            fill={isKilled ? "#059669" : warnBg}
            stroke={isKilled ? "#047857" : warnStroke}
            strokeWidth={1.1}
          />
          <text
            x={cursorX + killW / 2}
            y={pillY + 8.5}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8.5"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill={isKilled ? "#ffffff" : warnFg}
          >
            {isKilled ? "UP" : "KILL"}
          </text>
        </g>
      )}
      {onToggleKillNode && onToggleLatencySpike && (() => { cursorX += killW + 4; return null; })()}
      {onToggleLatencySpike && (
        <g
          style={{ cursor: "pointer" }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLatencySpike(nodeId);
          }}
        >
          <title>{hasSpike ? "Click to clear latency spike" : "Click to inject +500ms latency spike"}</title>
          <rect
            x={cursorX}
            y={pillY}
            width={spikeW}
            height={17}
            rx={4}
            fill={hasSpike ? "#d97706" : warnBg}
            stroke={warnStroke}
            strokeWidth={1.1}
          />
          <text
            x={cursorX + spikeW / 2}
            y={pillY + 8.5}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="8.5"
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill={hasSpike ? "#ffffff" : warnFg}
          >
            {hasSpike ? "0ms" : "+500ms"}
          </text>
        </g>
      )}
    </g>
  );
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w > b.x - pad &&
    a.y < b.y + b.h + pad &&
    a.y + a.h > b.y - pad
  );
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
  onExportBoardJson,
  onImportBoardJson,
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
  userTemplates,
  onInsertUserTemplate,
  onSaveAsTemplate,
  onDeleteUserTemplate,
  errorCountByService,
  highlightedNodeIds,
  highlightedEdgeIds,
  diffNodeStatus,
  diffEdgeStatus,
  staleServiceIds,
  showEdgeFlow = true,
  stressReport = null,
  killedNodeId = "",
  latencySpikeNodeId = "",
  latencySpikeMs = 0,
  onToggleKillNode,
  onToggleLatencySpike,
  teamsEnabled = false,
  teams,
  teamInteractions,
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
  onSelectDraft,
  externalSelectedDraft,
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
  allowedPalette,
  onSpawnAndConnect,
  onResizeDraftContainer,
  onReparentDraftNode,
  onBulkMoveDraftItems,
  onBulkDeleteDraftItems,
  onSaveSelectionAsTemplate,
  teamsEditable = false,
  teamsLassoActive = false,
  onTeamsLassoActiveChange,
  onCreateTeamFromCanvas,
  onUpdateTeamMembers,
  onAssignIdsToTeam,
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
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(() => new Set());
  const [marquee, setMarquee] = useState<{
    startX: number;
    startY: number;
    currX: number;
    currY: number;
    mode: "select" | "team-lasso";
  } | null>(null);
  const [reparentTargetContainerId, setReparentTargetContainerId] = useState<string | null>(null);
  const [spawnPopover, setSpawnPopover] = useState<{
    fromId: string;
    worldX: number;
    worldY: number;
    screenX: number;
    screenY: number;
  } | null>(null);
  const [teamLassoPopover, setTeamLassoPopover] = useState<{
    serviceIds: string[];
    resourceIds: string[];
    screenX: number;
    screenY: number;
    name: string;
    kind: TeamKind;
  } | null>(null);
  const [teamZoneResizePreview, setTeamZoneResizePreview] = useState<{
    teamId: string;
    rect: Rect;
  } | null>(null);
  const [bulkTemplateOpen, setBulkTemplateOpen] = useState(false);
  const [bulkTemplateName, setBulkTemplateName] = useState("");
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const lowDetail = viewport.zoom < 0.45;
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // Auto-close R/G/T subpickers & drawing tools when entering Stress or Teams mode
  const prevOverlayModesRef = useRef<{ stress: boolean; teams: boolean }>({
    stress: Boolean(stressReport),
    teams: Boolean(teamsEnabled),
  });
  useEffect(() => {
    const currStress = Boolean(stressReport);
    const currTeams = Boolean(teamsEnabled);
    const prev = prevOverlayModesRef.current;
    if ((currStress && !prev.stress) || (currTeams && !prev.teams)) {
      setActiveTool("select");
      setTemplatesOpen(false);
    }
    prevOverlayModesRef.current = { stress: currStress, teams: currTeams };
  }, [stressReport, teamsEnabled]);

  const dragRef = useRef<{
    kind:
      | "pan"
      | "node"
      | "draftNode"
      | "draftNote"
      | "draftContainer"
      | "connect"
      | "resizeContainer"
      | "marquee"
      | "bulkMove"
      | "resizeTeamZone";
    id?: string;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    origRect?: Rect;
    marqueeMode?: "select" | "team-lasso";
    lastAppliedDx?: number;
    lastAppliedDy?: number;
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
      setMultiSelectedIds(new Set());
      setMarquee(null);
      setSpawnPopover(null);
      setReparentTargetContainerId(null);
      setBulkTemplateOpen(false);
    }
  }, [readOnly, canComment]);

  // Clear open pin popovers & multi-selection when switching boards.
  useEffect(() => {
    setNewPinDraft(null);
    setOpenPinId(null);
    setOpenPinScreen(null);
    setMultiSelectedIds(new Set());
    setSpawnPopover(null);
    setTeamLassoPopover(null);
    setTeamZoneResizePreview(null);
    setBulkTemplateOpen(false);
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
    onSelectDraft?.(selectedDraft);
  }, [selectedDraft, onDraftSelectionChange, onSelectDraft]);

  useEffect(() => {
    if (externalSelectedDraft === undefined) return;
    setSelectedDraft((prev) => {
      if (prev === externalSelectedDraft) return prev;
      if (prev && externalSelectedDraft && prev.kind === externalSelectedDraft.kind && prev.id === externalSelectedDraft.id) {
        return prev;
      }
      return externalSelectedDraft;
    });
  }, [externalSelectedDraft]);

  useEffect(() => {
    if (selection) {
      setSelectedDraft(null);
    }
  }, [selection]);

  useEffect(() => {
    return () => {
      onDraftSelectionChange?.(false);
      onSelectDraft?.(null);
    };
  }, [onDraftSelectionChange, onSelectDraft]);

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
        setMultiSelectedIds(new Set());
        setMarquee(null);
        setSpawnPopover(null);
        setTeamLassoPopover(null);
        setBulkTemplateOpen(false);
        onTeamsLassoActiveChange?.(false);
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
      if ((e.key === "Delete" || e.key === "Backspace") && multiSelectedIds.size > 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onBulkDeleteDraftItems?.(multiSelectedIds);
        setMultiSelectedIds(new Set());
        setSelectedDraft(null);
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
      const allowedSet = allowedPalette ? new Set<string>(allowedPalette) : null;
      const canAddContainer =
        !allowedSet ||
        ["postgres", "kafka", "redis", "rabbitmq", "mysql", "mongodb", "http", "domain"].some((k) =>
          allowedSet.has(k)
        );
      const canAddResource =
        !allowedSet ||
        ["table", "topic", "queue", "cache", "endpoint", "database"].some((k) => allowedSet.has(k));
      switch (e.key.toLowerCase()) {
        case "v":
          setActiveTool("select");
          break;
        case "s":
          if (!allowedSet || allowedSet.has("service")) setActiveTool("service");
          break;
        case "g":
          if (canAddContainer) setActiveTool("container");
          break;
        case "r":
          if (canAddResource) setActiveTool("resource");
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
    allowedPalette,
    onDuplicateDraftNode,
    onRemoveDraftNode,
    onRemoveDraftContainer,
    onRemoveDraftEdge,
    onRemoveDraftNote,
    multiSelectedIds,
    onBulkDeleteDraftItems,
    onTeamsLassoActiveChange,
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
  const serviceFill = `var(--aine-surface, ${tokens.serviceFill})`;
  const serviceStroke = `var(--aine-border, ${tokens.serviceStroke})`;
  const tileFill = `var(--aine-surface, ${tokens.tileFill})`;
  const tileStroke = `var(--aine-border, ${tokens.tileStroke})`;
  const pillFill = `var(--aine-surface, ${tokens.pillFill})`;
  const pillStroke = `var(--aine-border, ${tokens.pillStroke})`;
  const textColor = `var(--aine-text, ${tokens.text})`;
  const mutedColor = `var(--aine-muted, ${tokens.muted})`;
  const edgeColor = tokens.edge;
  const edgeActiveColor = `var(--aine-accent, ${tokens.accent})`;
  const healthOk = `var(--aine-ok, ${tokens.edgeHealth.healthy})`;
  const healthWarn = `var(--aine-warn, ${tokens.edgeHealth.degraded})`;
  const healthDanger = `var(--aine-danger, ${tokens.edgeHealth.critical})`;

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

  // Combine live node rects with draft node & draft container rects so draft edges can connect to all.
  const allRects = useMemo(() => {
    const map = new Map<string, Rect>(layout.nodeRects);
    for (const dc of draft.addedContainers ?? []) {
      map.set(dc.id, { x: dc.x, y: dc.y, w: dc.w, h: dc.h });
    }
    for (const dn of draft.addedNodes) {
      map.set(dn.id, { x: dn.x, y: dn.y, w: 164, h: 56 });
    }
    return map;
  }, [layout.nodeRects, draft.addedContainers, draft.addedNodes]);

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
      const simEdge = stressReport?.edgeMetrics[edge.id];
      const healthInput = simEdge
        ? {
            ...edge,
            rps: simEdge.rps,
            p95LatencyMs: simEdge.p95LatencyMs,
            errorRate: simEdge.errorRate,
          }
        : edge;
      const edgeHealth = getEdgeHealthStatus(healthInput);
      const isCritical = isEdgeCritical(edge) || simEdge?.status === "critical";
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
  }, [layout.edges, routedEdges, cardObstacles, diffEdgeStatus, readOnly, removedEdges, selectedId, hoveredNodeId, lowDetail, stressReport]);

  const renderDraftLayer = showDraftOverlay ?? !readOnly;
  const isStandaloneDesignBoard = layout.services.length === 0 && layout.containers.length === 0;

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
          simEdge?: StressEdgeMetrics;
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

    const draftNodeParent = new Map<string, string>();
    for (const dn of draft.addedNodes) {
      if (dn.containerId) draftNodeParent.set(dn.id, dn.containerId);
    }
    const draftEdgeInputs = validEdges.map(({ edge: de, fromRect, toRect }) => {
      const fromParent = draftNodeParent.get(de.from);
      const toParent = draftNodeParent.get(de.to);
      return {
        id: de.id,
        fromId: de.from,
        toId: de.to,
        fromRect,
        toRect,
        fromIsResource: resourceIdSet.has(de.from),
        obstacles: [
          ...getObstaclesForEdge(de.from, de.to),
          ...(draft.addedContainers ?? [])
            .filter((dc) => dc.id !== de.from && dc.id !== de.to && dc.id !== fromParent && dc.id !== toParent)
            .map((dc) => ({ x: dc.x, y: dc.y, w: dc.w, h: dc.h })),
          ...draft.addedNodes
            .filter((dn) => dn.id !== de.from && dn.id !== de.to)
            .map((dn) => ({ x: dn.x, y: dn.y, w: 164, h: 56 })),
        ],
        isCritical: false,
      };
    });

    const routedMap = routeAllConnectors(draftEdgeInputs);

    const routedDraftEdges = validEdges
      .map(({ edge: de }) => {
        const geom = routedMap.get(de.id);
        if (!geom) return null;
        const isEdgeSel = selectedDraft?.kind === "edge" && selectedDraft.id === de.id;
        const simEdge = stressReport?.edgeMetrics[de.id];
        const baseLabel = de.label || de.protocol || de.kind || "double-click";
        const simSuffix = simEdge
          ? simEdge.timeoutBreached
            ? ` · TIMEOUT`
            : simEdge.rps > 0
              ? ` · ${Math.round(simEdge.rps)}/s ${Math.round(simEdge.p95LatencyMs)}ms`
              : ""
          : "";
        const pillLabel = `${baseLabel}${simSuffix}`;
        const showPill = Boolean(de.label || de.protocol || de.kind || isEdgeSel || simSuffix);
        const pillW = Math.max(76, Math.round(pillLabel.length * 6.4 + 16));
        return { edge: de, geom, isEdgeSel, showPill, pillLabel, pillW, simEdge };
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
    draft.addedContainers,
    draft.addedNodes,
    allRects,
    resourceIdSet,
    getObstaclesForEdge,
    selectedDraft,
    layout.edges,
    routedEdges,
    isEdgeCritical,
    stressReport,
    cardObstacles,
  ]);

  const teamsOverlay = useMemo(() => {
    if (!teamsEnabled || !teams || teams.length === 0) return null;
    const nodeBounds = new Map<string, Rect>();
    for (const [id, r] of layout.nodeRects) {
      nodeBounds.set(id, r);
    }
    for (const dc of draft.addedContainers ?? []) {
      nodeBounds.set(dc.id, { x: dc.x, y: dc.y, w: dc.w, h: dc.h });
    }
    for (const dn of draft.addedNodes ?? []) {
      nodeBounds.set(dn.id, { x: dn.x, y: dn.y, w: 164, h: 56 });
    }
    const containerById = new Map((draft.addedContainers ?? []).map((c) => [c.id, c]));
    const draftNodeById = new Map((draft.addedNodes ?? []).map((n) => [n.id, n]));

    const PAD = 24;
    const LABEL_TOP = 34;
    const zones: Array<{ team: Team; rect: Rect; color: string; bg: string; label: string }> = [];
    const zoneById = new Map<string, Rect>();

    for (const team of teams) {
      const memberIds = [...(team.serviceIds ?? []), ...(team.resourceIds ?? [])];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let found = false;
      const includeRect = (r: Rect) => {
        found = true;
        if (r.x < minX) minX = r.x;
        if (r.y < minY) minY = r.y;
        if (r.x + r.w > maxX) maxX = r.x + r.w;
        if (r.y + r.h > maxY) maxY = r.y + r.h;
      };
      for (const id of memberIds) {
        const r = nodeBounds.get(id);
        if (!r) continue;
        includeRect(r);
        const dn = draftNodeById.get(id);
        if (dn?.containerId) {
          const parent = containerById.get(dn.containerId);
          if (parent) {
            includeRect({ x: parent.x, y: parent.y, w: parent.w, h: parent.h });
          }
        }
      }
      if (!found) continue;
      const meta = TEAM_KIND_META[team.kind] ?? TEAM_KIND_META["stream-aligned"];
      const rect: Rect = {
        x: minX - PAD,
        y: minY - PAD - LABEL_TOP,
        w: maxX - minX + PAD * 2,
        h: maxY - minY + PAD * 2 + LABEL_TOP,
      };
      const color = sanitizeColorToken(team.colorToken) ?? meta.color;
      zones.push({
        team,
        rect,
        color,
        bg: meta.bg,
        label: `${team.name} · ${meta.shortLabel}`,
      });
      zoneById.set(team.id, rect);
    }

    const links: Array<{
      interaction: TeamInteraction;
      d: string;
      midX: number;
      midY: number;
      bounds: WorldBounds;
      color: string;
      textColor: string;
      dashArray?: string;
      label: string;
      markerId: string;
    }> = [];

    const pairGroups = new Map<string, TeamInteraction[]>();
    for (const ti of teamInteractions ?? []) {
      if (ti.fromTeamId === ti.toTeamId) continue;
      if (!zoneById.has(ti.fromTeamId) || !zoneById.has(ti.toTeamId)) continue;
      const pairKey = [ti.fromTeamId, ti.toTeamId].sort().join("|");
      const list = pairGroups.get(pairKey) ?? [];
      list.push(ti);
      pairGroups.set(pairKey, list);
    }

    const linkObstacles: Rect[] = [
      ...Array.from(layout.nodeRects.values()),
      ...(draft.addedNodes ?? []).map((dn) => ({ x: dn.x, y: dn.y, w: 164, h: 56 })),
      ...(draft.addedContainers ?? []).map((dc) => ({ x: dc.x, y: dc.y, w: dc.w, h: dc.h })),
    ];
    for (const pe of edgeRenderState.preparedEdges) {
      if (!pe.showBadge || !pe.badge) continue;
      const pos = edgeRenderState.resolvedBadges.get(pe.pe.edge.id) ?? {
        x: pe.geom.labelX,
        y: pe.geom.labelY,
      };
      linkObstacles.push({ x: pos.x - pe.badgeW / 2, y: pos.y - 9.5, w: pe.badgeW, h: 19 });
    }
    for (const de of draftEdgeLayout.routedDraftEdges) {
      if (!de.showPill) continue;
      const pos = draftEdgeLayout.resolvedDraftBadges.get(de.edge.id) ?? {
        x: de.geom.labelX,
        y: de.geom.labelY,
      };
      linkObstacles.push({ x: pos.x - de.pillW / 2, y: pos.y - 9, w: de.pillW, h: 18 });
    }
    const placedLinkPills: Rect[] = [];

    for (const [pairKey, group] of pairGroups.entries()) {
      const [canonA, canonB] = pairKey.split("|");
      const rectA = zoneById.get(canonA)!;
      const rectB = zoneById.get(canonB)!;
      const isOverlappingZones = rectsOverlap(rectA, rectB, 8);
      const cdx = rectB.x + rectB.w / 2 - (rectA.x + rectA.w / 2);
      const cdy = rectB.y + rectB.h / 2 - (rectA.y + rectA.h / 2);
      const cdist = Math.hypot(cdx, cdy) || 1;
      const nx = -cdy / cdist;
      const ny = cdx / cdist;

      group.forEach((ti, laneIdx) => {
        const fromRect = zoneById.get(ti.fromTeamId)!;
        const toRect = zoneById.get(ti.toTeamId)!;
        const meta = TEAM_INTERACTION_META[ti.kind];
        if (!meta) return;
        const pillW = Math.max(52, meta.shortLabel.length * 6.8 + 16);
        const markerId =
          ti.kind === "x-as-a-service"
            ? "arrow-team-xaas"
            : ti.kind === "facilitating"
              ? "arrow-team-facilitating"
              : "arrow-team-collab";

        const isPillClear = (mx: number, my: number, ignoreOtherZones = false) => {
          const pr: Rect = { x: mx - pillW / 2, y: my - 10, w: pillW, h: 20 };
          if (linkObstacles.some((o) => rectsOverlap(pr, o, 6))) return false;
          if (placedLinkPills.some((p) => rectsOverlap(pr, p, 4))) return false;
          if (!ignoreOtherZones) {
            for (const [tid, zRect] of zoneById.entries()) {
              if (tid !== ti.fromTeamId && tid !== ti.toTeamId && rectsOverlap(pr, zRect, 4)) {
                return false;
              }
            }
          }
          return true;
        };

        let start: { x: number; y: number };
        let end: { x: number; y: number };
        let cx: number;
        let cy: number;
        let midX: number;
        let midY: number;

        if (isOverlappingZones) {
          const topStart = { x: fromRect.x + fromRect.w * 0.28, y: fromRect.y };
          const topEnd = { x: toRect.x + toRect.w * 0.72, y: toRect.y };
          const topApexY = Math.min(fromRect.y, toRect.y) - 42 - laneIdx * 26;
          const topMidX = (topStart.x + topEnd.x) / 2;
          const topMidY = 0.25 * topStart.y + 0.5 * topApexY + 0.25 * topEnd.y;

          const botStart = { x: fromRect.x + fromRect.w * 0.28, y: fromRect.y + fromRect.h };
          const botEnd = { x: toRect.x + toRect.w * 0.72, y: toRect.y + toRect.h };
          const botApexY = Math.max(fromRect.y + fromRect.h, toRect.y + toRect.h) + 42 + laneIdx * 26;
          const botMidX = (botStart.x + botEnd.x) / 2;
          const botMidY = 0.25 * botStart.y + 0.5 * botApexY + 0.25 * botEnd.y;

          if (isPillClear(topMidX, topMidY, true)) {
            start = topStart;
            end = topEnd;
            cx = topMidX;
            cy = topApexY;
            midX = topMidX;
            midY = topMidY;
          } else if (isPillClear(botMidX, botMidY, true)) {
            start = botStart;
            end = botEnd;
            cx = botMidX;
            cy = botApexY;
            midX = botMidX;
            midY = botMidY;
          } else {
            start = topStart;
            end = topEnd;
            cx = topMidX;
            cy = topApexY - 26;
            midX = topMidX;
            midY = 0.25 * topStart.y + 0.5 * cy + 0.25 * topEnd.y;
          }
        } else {
          const fcx = fromRect.x + fromRect.w / 2;
          const fcy = fromRect.y + fromRect.h / 2;
          const tcx = toRect.x + toRect.w / 2;
          const tcy = toRect.y + toRect.h / 2;
          const dx = tcx - fcx;
          const dy = tcy - fcy;
          start = clipRayToRectPerimeter(fcx, fcy, dx, dy, fromRect, 0);
          end = clipRayToRectPerimeter(tcx, tcy, -dx, -dy, toRect, 0);
          const centeredOffset = (laneIdx - (group.length - 1) / 2) * 32;
          const mag = Math.max(28, Math.min(56, Math.hypot(dx, dy) * 0.16));
          const outwardSign = ny > 0.15 ? -1 : 1;
          const candidates =
            group.length === 1
              ? [
                  outwardSign * mag,
                  -outwardSign * mag,
                  outwardSign * (mag + 48),
                  -outwardSign * (mag + 48),
                  outwardSign * (mag + 96),
                  -outwardSign * (mag + 96),
                  outwardSign * (mag + 148),
                  -outwardSign * (mag + 148),
                  outwardSign * (mag + 210),
                  -outwardSign * (mag + 210),
                ]
              : [
                  centeredOffset,
                  centeredOffset + outwardSign * 36,
                  centeredOffset - outwardSign * 36,
                  centeredOffset + outwardSign * 72,
                  centeredOffset - outwardSign * 72,
                  centeredOffset + outwardSign * 124,
                  centeredOffset - outwardSign * 124,
                ];

          const scoreCurveCandidate = (ccx: number, ccy: number, cmx: number, cmy: number): number => {
            let penalty = 0;
            const pr: Rect = { x: cmx - pillW / 2, y: cmy - 10, w: pillW, h: 20 };
            for (const o of linkObstacles) {
              if (rectsOverlap(pr, o, 6)) penalty += 10;
            }
            for (const p of placedLinkPills) {
              if (rectsOverlap(pr, p, 4)) penalty += 12;
            }
            for (const [tid, zRect] of zoneById.entries()) {
              if (tid === ti.fromTeamId || tid === ti.toTeamId) continue;
              if (rectsOverlap(pr, zRect, 4)) penalty += 20;
            }
            // Check sampled points along the quadratic Bezier curve so arcs bend around intermediate zones & containers.
            for (const t of [0.2, 0.35, 0.5, 0.65, 0.8]) {
              const mt = 1 - t;
              const px = mt * mt * start.x + 2 * mt * t * ccx + t * t * end.x;
              const py = mt * mt * start.y + 2 * mt * t * ccy + t * t * end.y;
              const ptRect: Rect = { x: px - 4, y: py - 4, w: 8, h: 8 };
              for (const [tid, zRect] of zoneById.entries()) {
                if (tid === ti.fromTeamId || tid === ti.toTeamId) continue;
                if (rectsOverlap(ptRect, zRect, 2)) penalty += 6;
              }
              for (const o of linkObstacles) {
                if (rectsOverlap(ptRect, o, 2)) penalty += 3;
              }
            }
            return penalty;
          };

          let pickedCurve = candidates[0];
          let bestPenalty = Infinity;
          for (const cand of candidates) {
            const ccx = (start.x + end.x) / 2 + nx * cand;
            const ccy = (start.y + end.y) / 2 + ny * cand;
            const cmx = 0.25 * start.x + 0.5 * ccx + 0.25 * end.x;
            const cmy = 0.25 * start.y + 0.5 * ccy + 0.25 * end.y;
            const p = scoreCurveCandidate(ccx, ccy, cmx, cmy);
            if (p < bestPenalty) {
              bestPenalty = p;
              pickedCurve = cand;
            }
            if (p === 0) break;
          }
          cx = (start.x + end.x) / 2 + nx * pickedCurve;
          cy = (start.y + end.y) / 2 + ny * pickedCurve;
          midX = 0.25 * start.x + 0.5 * cx + 0.25 * end.x;
          midY = 0.25 * start.y + 0.5 * cy + 0.25 * end.y;
        }

        placedLinkPills.push({ x: midX - pillW / 2, y: midY - 10, w: pillW, h: 20 });

        links.push({
          interaction: ti,
          d: `M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`,
          midX,
          midY,
          bounds: {
            minX: Math.min(start.x, end.x, cx, midX - pillW / 2),
            minY: Math.min(start.y, end.y, cy, midY - 12),
            maxX: Math.max(start.x, end.x, cx, midX + pillW / 2),
            maxY: Math.max(start.y, end.y, cy, midY + 12),
          },
          color: meta.color,
          textColor: theme === "dark" ? meta.textColorDark : meta.textColorLight,
          dashArray: meta.dashArray,
          label: meta.shortLabel,
          markerId,
        });
      });
    }

    return { zones, links };
  }, [
    teamsEnabled,
    teams,
    teamInteractions,
    layout.nodeRects,
    draft.addedContainers,
    draft.addedNodes,
    edgeRenderState,
    draftEdgeLayout,
    theme,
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
    const stressTopPad = stressReport ? 12 : 0;
    for (const r of allRects.values()) {
      include(r.x, r.y - stressTopPad, r.x + r.w, r.y + r.h);
    }
    if (teamsOverlay) {
      for (const z of teamsOverlay.zones) {
        include(z.rect.x, z.rect.y, z.rect.x + z.rect.w, z.rect.y + z.rect.h);
      }
      for (const link of teamsOverlay.links) {
        include(link.bounds.minX, link.bounds.minY, link.bounds.maxX, link.bounds.maxY);
      }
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
    teamsOverlay,
    stressReport,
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
      const labelMap: Record<Exclude<DraftNode["kind"], "service">, string> = {
        table: "new_table",
        topic: "new.topic",
        queue: "new.queue",
        cache: "cache:key",
        endpoint: "/endpoint",
        database: "new_db",
      };
      onAddDraftNodeAt?.(labelMap[resourceKind], resourceKind, sx, sy, containerHit?.id);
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
    setSpawnPopover(null);
    setTeamLassoPopover(null);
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
    if (teamsEnabled && teamsEditable && teamsLassoActive) {
      const world = clientToWorld(e.clientX, e.clientY);
      dragRef.current = {
        kind: "marquee",
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: world.x,
        originY: world.y,
        marqueeMode: "team-lasso",
        moved: false,
      };
      setMarquee({ startX: world.x, startY: world.y, currX: world.x, currY: world.y, mode: "team-lasso" });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (e.shiftKey && (!readOnly || (teamsEnabled && teamsEditable))) {
      const world = clientToWorld(e.clientX, e.clientY);
      const mode: "select" | "team-lasso" = teamsEnabled && teamsEditable ? "team-lasso" : "select";
      dragRef.current = {
        kind: "marquee",
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: world.x,
        originY: world.y,
        marqueeMode: mode,
        moved: false,
      };
      setMarquee({ startX: world.x, startY: world.y, currX: world.x, currY: world.y, mode });
      e.currentTarget.setPointerCapture(e.pointerId);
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
    if (allowedPalette && !allowedPalette.includes("service")) return;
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
    if (e.shiftKey && kind !== "node") {
      return;
    }
    if (activeTool === "connect" && (kind === "node" || kind === "draftNode")) {
      startConnect(e, id, originX + 82, originY + 28);
      return;
    }
    if (kind !== "node" && multiSelectedIds.size > 1 && multiSelectedIds.has(id) && onBulkMoveDraftItems) {
      dragRef.current = {
        kind: "bulkMove",
        id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX,
        originY,
        lastAppliedDx: 0,
        lastAppliedDy: 0,
        moved: false,
      };
      svgRef.current?.setPointerCapture(e.pointerId);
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

  const startResizeContainer = (e: React.PointerEvent, cont: DraftContainer) => {
    if (readOnly) return;
    e.stopPropagation();
    dragRef.current = {
      kind: "resizeContainer",
      id: cont.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: cont.x,
      originY: cont.y,
      origRect: { x: cont.x, y: cont.y, w: cont.w, h: cont.h },
      moved: false,
    };
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const startResizeTeamZone = (e: React.PointerEvent, teamId: string, rect: Rect) => {
    if (!teamsEnabled || !teamsEditable) return;
    e.stopPropagation();
    dragRef.current = {
      kind: "resizeTeamZone",
      id: teamId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: rect.x,
      originY: rect.y,
      origRect: { ...rect },
      moved: false,
    };
    setTeamZoneResizePreview({ teamId, rect: { ...rect } });
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const toggleMultiSelect = (id: string) => {
    setMultiSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

    if (d.kind === "marquee") {
      const world = clientToWorld(e.clientX, e.clientY);
      setMarquee({
        startX: d.originX,
        startY: d.originY,
        currX: world.x,
        currY: world.y,
        mode: d.marqueeMode ?? "select",
      });
      return;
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

    if (d.kind === "resizeContainer" && d.id && d.origRect) {
      const cont = (draft.addedContainers ?? []).find((c) => c.id === d.id);
      if (cont) {
        const { minW, minH } = computeMinContainerSize(cont, draft.addedNodes);
        const w = Math.max(minW, snapToGrid(d.origRect.w + dx, 16));
        const h = Math.max(minH, snapToGrid(d.origRect.h + dy, 16));
        onResizeDraftContainer?.(d.id, { x: d.origRect.x, y: d.origRect.y, w, h });
      }
      return;
    }

    if (d.kind === "resizeTeamZone" && d.id && d.origRect) {
      const w = Math.max(120, Math.round(d.origRect.w + dx));
      const h = Math.max(80, Math.round(d.origRect.h + dy));
      setTeamZoneResizePreview({
        teamId: d.id,
        rect: { x: d.origRect.x, y: d.origRect.y, w, h },
      });
      return;
    }

    if (d.kind === "bulkMove") {
      const snappedDx = snapToGrid(dx, 16);
      const snappedDy = snapToGrid(dy, 16);
      const stepDx = snappedDx - (d.lastAppliedDx ?? 0);
      const stepDy = snappedDy - (d.lastAppliedDy ?? 0);
      if (stepDx !== 0 || stepDy !== 0) {
        d.lastAppliedDx = snappedDx;
        d.lastAppliedDy = snappedDy;
        onBulkMoveDraftItems?.(multiSelectedIds, stepDx, stepDy);
      }
      return;
    }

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
      const movingNode = draft.addedNodes.find((n) => n.id === d.id);
      if (movingNode && movingNode.kind !== "service") {
        const hit = findContainingDraftContainer(
          snapped.x + 82,
          snapped.y + 28,
          draft.addedContainers ?? []
        );
        setReparentTargetContainerId(hit?.id ?? null);
      } else {
        setReparentTargetContainerId(null);
      }
    } else if (d.kind === "draftContainer" && d.id) {
      const x = snapToGrid(d.originX + dx, 16);
      const y = snapToGrid(d.originY + dy, 16);
      onMoveDraftContainer?.(d.id, { x, y });
    } else if (d.kind === "draftNote" && d.id) {
      onMoveDraftNote(d.id, { x: snapToGrid(d.originX + dx, 16), y: snapToGrid(d.originY + dy, 16) });
    }
  };

  const collectTeamMemberRects = () => {
    const serviceRects = new Map<string, Rect>();
    const resourceRects = new Map<string, Rect>();
    for (const s of layout.services) {
      serviceRects.set(s.service.id, s.rect);
    }
    for (const c of layout.containers) {
      for (const item of c.items) {
        if (item.kind === "resource") resourceRects.set(item.id, item.rect);
      }
    }
    for (const dn of draft.addedNodes ?? []) {
      const r: Rect = { x: dn.x, y: dn.y, w: 164, h: 56 };
      if (dn.kind === "service") serviceRects.set(dn.id, r);
      else resourceRects.set(dn.id, r);
    }
    return { serviceRects, resourceRects };
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (d && d.kind === "connect") {
      if (connectPreview?.hoverTargetId) {
        onAddDraftEdge(connectPreview.fromId, connectPreview.hoverTargetId, "");
        if (activeTool === "connect") setActiveTool("select");
      } else if (
        connectPreview &&
        onSpawnAndConnect &&
        !readOnly &&
        Math.hypot(connectPreview.currX - connectPreview.fromX, connectPreview.currY - connectPreview.fromY) >= 28
      ) {
        const pos = clampPopoverPos(e.clientX, e.clientY, 248, 224);
        setSpawnPopover({
          fromId: connectPreview.fromId,
          worldX: snapToGrid(connectPreview.currX - 82, 16),
          worldY: snapToGrid(connectPreview.currY - 28, 16),
          screenX: pos.x,
          screenY: pos.y,
        });
      }
    } else if (d && d.kind === "marquee" && marquee) {
      const box = {
        x: marquee.startX,
        y: marquee.startY,
        w: marquee.currX - marquee.startX,
        h: marquee.currY - marquee.startY,
      };
      if (Math.abs(box.w) >= 12 || Math.abs(box.h) >= 12) {
        if (marquee.mode === "team-lasso") {
          const { serviceRects, resourceRects } = collectTeamMemberRects();
          const members = resolveTeamMembersInRect(box, serviceRects, resourceRects);
          if (members.serviceIds.length > 0 || members.resourceIds.length > 0) {
            const pos = clampPopoverPos(e.clientX, e.clientY, 260, 210);
            setTeamLassoPopover({
              serviceIds: members.serviceIds,
              resourceIds: members.resourceIds,
              screenX: pos.x,
              screenY: pos.y,
              name: "",
              kind: "stream-aligned",
            });
          }
          onTeamsLassoActiveChange?.(false);
        } else {
          const selectable: Array<{ id: string; rect: Rect }> = [
            ...(draft.addedContainers ?? []).map((c) => ({
              id: c.id,
              rect: { x: c.x, y: c.y, w: c.w, h: c.h },
            })),
            ...draft.addedNodes.map((n) => ({
              id: n.id,
              rect: { x: n.x, y: n.y, w: 164, h: 56 },
            })),
            ...draft.notes.map((n) => {
              const { width, height } = measureStickyNote(n.text);
              return { id: n.id, rect: { x: n.x, y: n.y, w: width, h: height } };
            }),
          ];
          const ids = findItemsInMarquee(box, selectable);
          setMultiSelectedIds(new Set(ids));
          if (ids.length === 1) {
            const id = ids[0];
            if ((draft.addedContainers ?? []).some((c) => c.id === id)) {
              setSelectedDraft({ kind: "container", id });
            } else if (draft.addedNodes.some((n) => n.id === id)) {
              setSelectedDraft({ kind: "node", id });
            } else if (draft.notes.some((n) => n.id === id)) {
              setSelectedDraft({ kind: "note", id });
            }
          }
        }
      }
      setMarquee(null);
    } else if (d && d.kind === "resizeTeamZone" && teamZoneResizePreview) {
      const { serviceRects, resourceRects } = collectTeamMemberRects();
      const members = resolveTeamMembersInRect(teamZoneResizePreview.rect, serviceRects, resourceRects);
      if (members.serviceIds.length > 0 || members.resourceIds.length > 0) {
        onUpdateTeamMembers?.(teamZoneResizePreview.teamId, members.serviceIds, members.resourceIds);
      }
      setTeamZoneResizePreview(null);
    } else if (d && d.kind === "pan" && !d.moved) {
      setSelectedDraft(null);
      setMultiSelectedIds(new Set());
      setBulkTemplateOpen(false);
      setInlineEdit(null);
      onBackgroundClick();
    } else if (
      d &&
      d.moved &&
      (d.kind === "node" ||
        d.kind === "draftNode" ||
        d.kind === "draftContainer" ||
        d.kind === "draftNote" ||
        d.kind === "resizeContainer" ||
        d.kind === "bulkMove")
    ) {
      if (d.kind === "draftNode" && d.id && onReparentDraftNode) {
        const node = draft.addedNodes.find((n) => n.id === d.id);
        if (node && node.kind !== "service") {
          const res = resolveReparentOnDrop(node, draft.addedContainers ?? []);
          if (res.containerId !== node.containerId || res.expandedContainer) {
            onReparentDraftNode(node.id, res.containerId, res.expandedContainer);
          }
        }
      }
      onCommitMove?.();
    }
    setConnectPreview(null);
    setReparentTargetContainerId(null);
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
                onExportBoardJson={onExportBoardJson}
                onImportBoardJson={onImportBoardJson}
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
          userTemplates={userTemplates}
          onInsertUserTemplate={onInsertUserTemplate}
          onSaveAsTemplate={onSaveAsTemplate}
          onDeleteUserTemplate={onDeleteUserTemplate}
          canSaveTemplate={(draft.addedNodes.length > 0 || (draft.addedContainers?.length ?? 0) > 0)}
          templatesOpen={templatesOpen}
          onToggleTemplates={() => setTemplatesOpen((v) => !v)}
          canComment={canComment}
          commentOnly={readOnly && canComment}
          shifted={explorerOpen}
          allowedPalette={allowedPalette}
        />
      )}

      {!readOnly &&
        layout.services.length === 0 &&
        layout.containers.length === 0 &&
        draft.addedNodes.length === 0 &&
        (draft.addedContainers?.length ?? 0) === 0 && (
          <div className="board-empty-onboarding" role="region" aria-label="Empty board quick start">
            <h3>Empty Architecture Board</h3>
            <p>Double-click the canvas or pick a quick action to start designing:</p>
            <div className="board-empty-actions">
              {(!allowedPalette || allowedPalette.includes("service")) && (
                <button
                  type="button"
                  className="btn btn-sm btn-accent"
                  onClick={() => onAddDraftNodeAt?.("New Service", "service", 320, 220)}
                >
                  + Add Service
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setTemplatesOpen(true)}
              >
                Pattern Templates (T)
              </button>
              {onImportBoardJson && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = ".json,application/json";
                    input.onchange = async () => {
                      const f = input.files?.[0];
                      if (f && f.size <= 2 * 1024 * 1024) {
                        const txt = await f.text();
                        onImportBoardJson(txt);
                      }
                    };
                    input.click();
                  }}
                >
                  Import Board (.json)
                </button>
              )}
            </div>
          </div>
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
          <pattern id="stress-killed-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(220, 38, 38, 0.22)" strokeWidth="2.4" />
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
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={healthOk} />
          </marker>
          <marker id="arrow-healthy-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={healthOk} />
          </marker>
          <marker id="arrow-degraded-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={healthWarn} />
          </marker>
          <marker id="arrow-degraded-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={healthWarn} />
          </marker>
          <marker id="arrow-critical-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={healthDanger} />
          </marker>
          <marker id="arrow-critical-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 9 1.5 L 0 5 L 9 8.5 z" fill={healthDanger} />
          </marker>
          <marker id="arrow-team-collab" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={TEAM_INTERACTION_META.collaboration.color} />
          </marker>
          <marker id="arrow-team-xaas" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={TEAM_INTERACTION_META["x-as-a-service"].color} />
          </marker>
          <marker id="arrow-team-facilitating" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={TEAM_INTERACTION_META.facilitating.color} />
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
          {/* 0.5. Team Topologies Zones Overlay (below containers & edges) */}
          {teamsOverlay &&
            teamsOverlay.zones.map(({ team, rect, color, bg, label }) => {
              const displayRect =
                teamZoneResizePreview?.teamId === team.id ? teamZoneResizePreview.rect : rect;
              return (
                <g key={`team-zone-${team.id}`}>
                  <g pointerEvents="none">
                    <title>{label}</title>
                    <rect
                      x={displayRect.x}
                      y={displayRect.y}
                      width={displayRect.w}
                      height={displayRect.h}
                      rx={14}
                      fill={bg}
                      stroke={color}
                      strokeWidth={teamZoneResizePreview?.teamId === team.id ? 2.4 : 1.8}
                      strokeDasharray={teamZoneResizePreview?.teamId === team.id ? "4 3" : "6 4"}
                      opacity={0.92}
                    />
                  </g>
                  {teamsEnabled && teamsEditable && (
                    <g
                      className="canvas-resize-handle"
                      style={{ cursor: "nwse-resize" }}
                      onPointerDown={(e) => startResizeTeamZone(e, team.id, displayRect)}
                    >
                      <title>Drag to resize team boundary and reassign enclosed nodes</title>
                      <rect
                        x={displayRect.x + displayRect.w - 14}
                        y={displayRect.y + displayRect.h - 14}
                        width={16}
                        height={16}
                        rx={4}
                        fill={serviceFill}
                        stroke={color}
                        strokeWidth={1.4}
                      />
                      <path
                        d={`M ${displayRect.x + displayRect.w - 9} ${displayRect.y + displayRect.h - 3} L ${displayRect.x + displayRect.w - 3} ${displayRect.y + displayRect.h - 9}`}
                        stroke={color}
                        strokeWidth={1.4}
                        strokeLinecap="round"
                      />
                    </g>
                  )}
                </g>
              );
            })}

          {/* 1. Infrastructure Container Zones */}
          {layout.containers.map(({ container, rect, items }) => {
            const cStyle = palette[container.kind] ?? palette.other;
            const dimmed = query.length > 0 && !matchesSearch(container.name) && !items.some((i) => matchesSearch(i.label));
            const hasFolded = items.some((i) => i.kind === "folded");
            const isEmptyContainer = items.length === 0;
            const showCount = !isEmptyContainer && (container.resources.length >= 4 || hasFolded);
            const simCont = stressReport?.nodeMetrics[container.id];
            const simContStroke = stressStrokeColor(simCont?.status);
            const cDiffStatus = diffNodeStatus?.[container.id];
            const cIsDiffAdded = cDiffStatus === "added";
            const cIsDiffRemoved = cDiffStatus === "removed";
            const cStroke = simContStroke
              ? simContStroke
              : cIsDiffAdded
                ? "#10b981"
                : cIsDiffRemoved
                  ? "#ef4444"
                  : cStyle.stroke;

            return (
              <g key={container.id} opacity={dimmed ? 0.25 : cDiffStatus === "unchanged" ? 0.48 : 1}>
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx={tokens.radii.container}
                  className={simCont ? "stress-card-rect" : undefined}
                  fill={cStyle.fill}
                  stroke={cStroke}
                  strokeWidth={simContStroke || cIsDiffAdded || cIsDiffRemoved ? 2.2 : isEmptyContainer ? 1.2 : 1.4}
                  strokeDasharray={cIsDiffRemoved || simCont?.status === "killed" ? "6 3" : undefined}
                  filter={isEmptyContainer ? "url(#card-shadow)" : undefined}
                  style={{ cursor: readOnly ? "default" : "grab" }}
                  onPointerDown={(e) => startDrag(e, "node", container.id, rect.x, rect.y)}
                />
                {simCont &&
                  renderStressNodeDecorations(
                    container.id,
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    tokens.radii.container,
                    simCont,
                    stressReport?.firstBottleneck?.nodeId === container.id,
                    latencySpikeNodeId === container.id,
                    latencySpikeMs
                  )}
                {simCont &&
                  (() => {
                    const b = formatStressBadge(simCont, theme);
                    const bw = Math.max(54, Math.round(b.text.length * 5.8 + 12));
                    const rightOffset = cIsDiffAdded || cIsDiffRemoved ? 28 : 10;
                    return (
                      <g pointerEvents="none">
                        <rect
                          x={rect.x + rect.w - bw - rightOffset}
                          y={rect.y - 9}
                          width={bw}
                          height={17}
                          rx={5}
                          fill={b.bg}
                          stroke={b.border}
                          strokeWidth={1}
                        />
                        <text
                          x={rect.x + rect.w - bw / 2 - rightOffset}
                          y={rect.y - 0.5}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize="9"
                          fontWeight="700"
                          fontFamily="var(--font-mono)"
                          fill={b.fg}
                        >
                          {b.text}
                        </text>
                      </g>
                    );
                  })()}
                {(cIsDiffAdded || cIsDiffRemoved) && (
                  <g pointerEvents="none">
                    <circle
                      cx={rect.x + rect.w - 11}
                      cy={rect.y + 11}
                      r={8}
                      fill={cIsDiffAdded ? "#10b981" : "#ef4444"}
                    />
                    <text
                      x={rect.x + rect.w - 11}
                      y={rect.y + 11}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="11"
                      fontWeight="700"
                      fill="#ffffff"
                    >
                      {cIsDiffAdded ? "+" : "−"}
                    </text>
                  </g>
                )}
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

          {/* 1.5. Board Added Containers (rendered below edges & live service cards) */}
          {renderDraftLayer &&
            (draft.addedContainers ?? []).map((dc: DraftContainer) => {
              const isContSelected = selectedDraft?.kind === "container" && selectedDraft.id === dc.id;
              const isContHovered = hoveredNodeId === dc.id;
              const isConnectHover = connectPreview?.hoverTargetId === dc.id;
              const simCont = stressReport?.nodeMetrics[dc.id];
              const simContStroke = stressStrokeColor(simCont?.status);
              const style =
                dc.kind === "domain"
                  ? { fill: theme === "light" ? "rgba(37,99,235,0.05)" : "rgba(59,130,246,0.08)", stroke: tokens.accent, title: tokens.accent }
                  : palette[dc.kind] ?? palette.other ?? palette.postgres;
              const maxContChars = Math.max(8, Math.floor((dc.w - 36) / 7.5));
              return (
                <g
                  key={dc.id}
                  style={{ cursor: readOnly ? "default" : activeTool === "connect" ? "crosshair" : "grab" }}
                  onMouseEnter={() => setHoveredNodeId(dc.id)}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  onPointerDown={readOnly ? undefined : (e) => startDrag(e, "draftContainer", dc.id, dc.x, dc.y)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      if (e.shiftKey) {
                        toggleMultiSelect(dc.id);
                      } else {
                        setMultiSelectedIds(new Set());
                        setSelectedDraft({ kind: "container", id: dc.id });
                      }
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({ kind: "container", id: dc.id, value: dc.name, x: dc.x + 12, y: dc.y + 8, w: 150 });
                    }
                  }}
                >
                  <title>{dc.name}</title>
                  <rect
                    x={dc.x}
                    y={dc.y}
                    width={dc.w}
                    height={dc.h}
                    rx={14}
                    className={simCont ? "stress-card-rect" : undefined}
                    fill={style.fill}
                    stroke={
                      isContSelected || isConnectHover || reparentTargetContainerId === dc.id || multiSelectedIds.has(dc.id)
                        ? tokens.accent
                        : simContStroke ?? style.stroke
                    }
                    strokeWidth={
                      isContSelected || isConnectHover || reparentTargetContainerId === dc.id || multiSelectedIds.has(dc.id) || simContStroke
                        ? 2.2
                        : 1.5
                    }
                    strokeDasharray={
                      reparentTargetContainerId === dc.id
                        ? "5 3"
                        : isStandaloneDesignBoard
                          ? dc.kind === "domain"
                            ? "6 4"
                            : undefined
                          : "6 3"
                    }
                  />
                  {multiSelectedIds.has(dc.id) && (
                    <rect
                      x={dc.x - 4}
                      y={dc.y - 4}
                      width={dc.w + 8}
                      height={dc.h + 8}
                      rx={17}
                      fill="none"
                      stroke={tokens.accent}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      pointerEvents="none"
                    />
                  )}
                  {simCont &&
                    renderStressNodeDecorations(
                      dc.id,
                      dc.x,
                      dc.y,
                      dc.w,
                      dc.h,
                      14,
                      simCont,
                      stressReport?.firstBottleneck?.nodeId === dc.id,
                      latencySpikeNodeId === dc.id,
                      latencySpikeMs
                    )}
                  {simCont &&
                    isContHovered &&
                    renderStressHoverActions(
                      dc.id,
                      dc.x,
                      dc.y,
                      dc.w,
                      dc.h,
                      killedNodeId === dc.id,
                      latencySpikeNodeId === dc.id,
                      theme,
                      onToggleKillNode,
                      onToggleLatencySpike
                    )}
                  {simCont &&
                    (() => {
                      const b = formatStressBadge(simCont, theme);
                      const bw = Math.max(54, Math.round(b.text.length * 5.8 + 12));
                      return (
                        <g pointerEvents="none">
                          <rect
                            x={dc.x + dc.w - bw - 26}
                            y={dc.y - 9}
                            width={bw}
                            height={17}
                            rx={5}
                            fill={b.bg}
                            stroke={b.border}
                            strokeWidth={1}
                          />
                          <text
                            x={dc.x + dc.w - bw / 2 - 26}
                            y={dc.y - 0.5}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="9"
                            fontWeight="700"
                            fontFamily="var(--font-mono)"
                            fill={b.fg}
                          >
                            {b.text}
                          </text>
                        </g>
                      );
                    })()}
                  <text
                    x={dc.x + 14}
                    y={dc.y + 24}
                    fontSize="12.5"
                    fontWeight="700"
                    fill={style.title}
                    pointerEvents="none"
                  >
                    {truncateText(dc.name, maxContChars)}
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
                        setSelectedDraft(null);
                      }}
                    >
                      ×
                    </text>
                  )}
                  {!readOnly && (isContHovered || isContSelected) && onResizeDraftContainer && (
                    <g
                      className="canvas-resize-handle"
                      style={{ cursor: "nwse-resize" }}
                      onPointerDown={(e) => startResizeContainer(e, dc)}
                    >
                      <title>Drag to resize container</title>
                      <rect
                        x={dc.x + dc.w - 13}
                        y={dc.y + dc.h - 13}
                        width={12}
                        height={12}
                        rx={3}
                        fill={serviceFill}
                        stroke={tokens.accent}
                        strokeWidth={1.3}
                      />
                      <path
                        d={`M ${dc.x + dc.w - 9} ${dc.y + dc.h - 4} L ${dc.x + dc.w - 4} ${dc.y + dc.h - 9}`}
                        stroke={tokens.accent}
                        strokeWidth={1.3}
                        strokeLinecap="round"
                      />
                    </g>
                  )}
                  {!readOnly && (isContHovered || isContSelected || isConnectHover || activeTool === "connect") && (
                    <g>
                      {[
                        { px: dc.x + dc.w / 2, py: dc.y },
                        { px: dc.x + dc.w / 2, py: dc.y + dc.h },
                        { px: dc.x, py: dc.y + dc.h / 2 },
                        { px: dc.x + dc.w, py: dc.y + dc.h / 2 },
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
                          onPointerDown={(e) => startConnect(e, dc.id, p.px, p.py)}
                        />
                      ))}
                    </g>
                  )}
                </g>
              );
            })}

          {/* 2. Live Topology Edges (badges rendered in overlay layer after custom services) */}
          {edgeRenderState.preparedEdges.map(({ pe, geom, isDiffAdded, removed, selected, isHovered, highlighted, dimmed, rawBadge, badge, edgeHealth }) => {
            const { edge } = pe;
            const simEdge = stressReport?.edgeMetrics[edge.id];
            const isFindingHighlighted = highlightedEdgeIds?.has(edge.id) ?? false;
            const findingColor = theme === "light" ? "#d97706" : "#fbbf24";
            const liveFlowActive =
              (readOnly || Boolean(stressReport)) &&
              showEdgeFlow &&
              edgeHealth.isLive &&
              !removed &&
              !isDiffAdded &&
              !isFindingHighlighted;
            const stressEdgeHoverDim =
              Boolean(stressReport) && hoveredNodeId !== null && !isHovered && !selected;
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
                  opacity={removed ? 0.45 : dimmed || stressEdgeHoverDim ? 0.2 : 0.88}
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
                  opacity={removed ? 0.75 : dimmed || stressEdgeHoverDim ? 0.28 : 0.92}
                  markerEnd={markerEnd}
                  markerStart={markerStart}
                />
                {renderStressParticles(
                  edge.id,
                  geom.d,
                  simEdge?.rps ?? 0,
                  simEdge?.status === "critical"
                    ? tokens.edgeHealth.critical
                    : simEdge?.status === "degraded"
                      ? tokens.edgeHealth.degraded
                      : tokens.edgeHealth.healthy,
                  Boolean(simEdge && showEdgeFlow && !lowDetail && !prefersReducedMotion && !removed)
                )}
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
                  const simNode = stressReport?.nodeMetrics[item.id];
                  const simStroke = stressStrokeColor(simNode?.status);
                  const resStroke = selected || isHovered
                    ? edgeActiveColor
                    : simStroke
                      ? simStroke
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
                        className={simNode ? "stress-card-rect" : undefined}
                        fill={tileFill}
                        stroke={resStroke}
                        strokeWidth={selected || isDiffAdded || isDiffRemoved || simStroke ? 2.2 : isHovered || isFindingHit ? 2 : 1.2}
                        strokeDasharray={item.kind === "folded" || isDiffRemoved || simNode?.status === "killed" ? "5 3" : isFindingHit ? "6 3" : undefined}
                      />
                      {simNode &&
                        renderStressNodeDecorations(
                          item.id,
                          item.rect.x,
                          item.rect.y,
                          item.rect.w,
                          item.rect.h,
                          rx,
                          simNode,
                          stressReport?.firstBottleneck?.nodeId === item.id,
                          latencySpikeNodeId === item.id,
                          latencySpikeMs
                        )}
                      {simNode &&
                        isHovered &&
                        item.kind !== "folded" &&
                        renderStressHoverActions(
                          item.id,
                          item.rect.x,
                          item.rect.y,
                          item.rect.w,
                          item.rect.h,
                          killedNodeId === item.id,
                          latencySpikeNodeId === item.id,
                          theme,
                          onToggleKillNode,
                          onToggleLatencySpike
                        )}
                      {simNode && (
                        (() => {
                          const b = formatStressBadge(simNode, theme);
                          const bw = Math.max(46, Math.round(b.text.length * 5.6 + 10));
                          const diffOffset = isDiffAdded || isDiffRemoved ? 22 : 4;
                          return (
                            <g pointerEvents="none">
                              <rect
                                x={item.rect.x + item.rect.w - bw - diffOffset}
                                y={item.rect.y - 8}
                                width={bw}
                                height={15}
                                rx={4}
                                fill={b.bg}
                                stroke={b.border}
                                strokeWidth={1}
                              />
                              <text
                                x={item.rect.x + item.rect.w - bw / 2 - diffOffset}
                                y={item.rect.y - 0.5}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize="8.5"
                                fontWeight="700"
                                fontFamily="var(--font-mono)"
                                fill={b.fg}
                              >
                                {b.text}
                              </text>
                            </g>
                          );
                        })()
                      )}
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
            const simNode = stressReport?.nodeMetrics[service.id];
            const simStroke = stressStrokeColor(simNode?.status);
            const svcStroke = selected || isHovered
              ? edgeActiveColor
              : simStroke
                ? simStroke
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
                  className={simNode ? "stress-card-rect" : undefined}
                  fill={serviceFill}
                  stroke={svcStroke}
                  strokeWidth={selected || isDiffAdded || isDiffRemoved || simStroke ? 2.2 : isHovered || isFindingHit ? 2 : 1.2}
                  strokeDasharray={
                    isDiffRemoved || isFindingHit || simNode?.status === "killed" ? "6 3" : isStaleGhost || isDomainGroup ? "4 3" : undefined
                  }
                />
                {simNode &&
                  renderStressNodeDecorations(
                    service.id,
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    tokens.radii.service,
                    simNode,
                    stressReport?.firstBottleneck?.nodeId === service.id,
                    latencySpikeNodeId === service.id,
                    latencySpikeMs
                  )}
                {simNode &&
                  isHovered &&
                  renderStressHoverActions(
                    service.id,
                    rect.x,
                    rect.y,
                    rect.w,
                    rect.h,
                    killedNodeId === service.id,
                    latencySpikeNodeId === service.id,
                    theme,
                    onToggleKillNode,
                    onToggleLatencySpike
                  )}
                {simNode && (
                  (() => {
                    const b = formatStressBadge(simNode, theme);
                    const bw = Math.max(54, Math.round(b.text.length * 5.8 + 12));
                    const rightOffset = isDiffAdded || isDiffRemoved ? 26 : 8;
                    return (
                      <g pointerEvents="none">
                        <rect
                          x={rect.x + rect.w - bw - rightOffset}
                          y={rect.y - 9}
                          width={bw}
                          height={17}
                          rx={5}
                          fill={b.bg}
                          stroke={b.border}
                          strokeWidth={1}
                        />
                        <text
                          x={rect.x + rect.w - bw / 2 - rightOffset}
                          y={rect.y - 0.5}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize="9"
                          fontWeight="700"
                          fontFamily="var(--font-mono)"
                          fill={b.fg}
                        >
                          {b.text}
                        </text>
                      </g>
                    );
                  })()
                )}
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

          {/* 4.8. Board Added Edge Paths (below draft nodes so strokes never cover card text) */}
          {renderDraftLayer &&
            draftEdgeLayout.routedDraftEdges.map(({ edge: de, geom, isEdgeSel, simEdge }) => {
              const badgePos = draftEdgeLayout.resolvedDraftBadges.get(de.id) ?? {
                x: geom.labelX,
                y: geom.labelY,
              };
              const simEdgeColor = simEdge
                ? simEdge.status === "critical"
                  ? tokens.edgeHealth.critical
                  : simEdge.status === "degraded"
                    ? tokens.edgeHealth.degraded
                    : tokens.edgeHealth.healthy
                : isStandaloneDesignBoard
                  ? edgeColor
                  : "#10b981";
              const edgeStrokeWidth = isEdgeSel ? 2.8 : simEdge?.status === "critical" ? 2.3 : isStandaloneDesignBoard ? 1.7 : 2;
              const isDraftEdgeConnectedHover =
                Boolean(stressReport) &&
                hoveredNodeId !== null &&
                (de.from === hoveredNodeId || de.to === hoveredNodeId);
              const draftStressDim =
                Boolean(stressReport) && hoveredNodeId !== null && !isDraftEdgeConnectedHover && !isEdgeSel;
              const simFlowClass =
                simEdge && showEdgeFlow && !lowDetail && (simEdge.rps > 0 || simEdge.status !== "healthy")
                  ? `edge-flow-${simEdge.status}`
                  : undefined;
              const marker =
                simEdge?.status === "critical"
                  ? "url(#arrow-critical-end)"
                  : simEdge?.status === "degraded"
                    ? "url(#arrow-degraded-end)"
                    : simEdge?.status === "healthy"
                      ? "url(#arrow-healthy-end)"
                      : isEdgeSel
                        ? "url(#arrow-active-end)"
                        : isStandaloneDesignBoard
                          ? "url(#arrow-end)"
                          : "url(#arrow-added)";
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
                  {/* Canvas background halo separates crossing edges cleanly */}
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={tokens.canvasBg}
                    strokeWidth={edgeStrokeWidth + 3.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={0.88}
                    pointerEvents="none"
                  />
                  <path
                    d={geom.d}
                    className={simFlowClass}
                    fill="none"
                    stroke={isEdgeSel ? tokens.accent : simEdgeColor}
                    strokeWidth={isDraftEdgeConnectedHover ? edgeStrokeWidth + 0.6 : edgeStrokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={draftStressDim ? 0.34 : 0.96}
                    strokeDasharray={
                      simEdge && showEdgeFlow && (simEdge.rps > 0 || simEdge.status !== "healthy")
                        ? de.sync === false
                          ? "4 5"
                          : "6 5"
                        : isStandaloneDesignBoard
                          ? de.sync === false
                            ? "5 4"
                            : undefined
                          : de.sync === false
                            ? "3 5"
                            : "6 4"
                    }
                    markerEnd={marker}
                  />
                  {renderStressParticles(
                    de.id,
                    geom.d,
                    simEdge?.rps ?? 0,
                    simEdge?.status === "critical"
                      ? tokens.edgeHealth.critical
                      : simEdge?.status === "degraded"
                        ? tokens.edgeHealth.degraded
                        : tokens.edgeHealth.healthy,
                    Boolean(simEdge && showEdgeFlow && !lowDetail && !prefersReducedMotion)
                  )}
                </g>
              );
            })}

          {/* 5. Board Added Nodes */}
          {renderDraftLayer &&
            draft.addedNodes.map((dn) => {
              const isNodeSelected = selectedDraft?.kind === "node" && selectedDraft.id === dn.id;
              const isConnectHover = connectPreview?.hoverTargetId === dn.id;
              const isNodeHovered = hoveredNodeId === dn.id;
              const simNode = stressReport?.nodeMetrics[dn.id];
              const simStroke = stressStrokeColor(simNode?.status);
              const parentCont = dn.containerId
                ? (draft.addedContainers ?? []).find((c) => c.id === dn.containerId)
                : undefined;
              const parentPalette = parentCont
                ? parentCont.kind === "domain"
                  ? undefined
                  : palette[parentCont.kind] ?? palette.other
                : undefined;
              const nodeStyle = (() => {
                if (dn.kind === "service") {
                  return { fill: serviceFill, stroke: serviceStroke, eyebrow: mutedColor, rx: tokens.radii.service };
                }
                const kindPalette =
                  parentPalette ??
                  (dn.kind === "table" || dn.kind === "database"
                    ? palette.postgres
                    : dn.kind === "cache"
                      ? palette.redis
                      : dn.kind === "topic" || dn.kind === "queue"
                        ? palette.kafka
                        : palette.http ?? palette.other);
                return {
                  fill: tileFill,
                  stroke: kindPalette.stroke,
                  eyebrow: kindPalette.title,
                  rx: dn.kind === "topic" ? tokens.radii.topic : tokens.radii.resource,
                };
              })();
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
                    if (!readOnly) {
                      if (e.shiftKey) {
                        toggleMultiSelect(dn.id);
                      } else {
                        setMultiSelectedIds(new Set());
                        setSelectedDraft({ kind: "node", id: dn.id });
                      }
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!readOnly) {
                      setInlineEdit({ kind: "node", id: dn.id, value: dn.name, x: dn.x + 10, y: dn.y + 18, w: 144 });
                    }
                  }}
                >
                  <title>{dn.name}</title>
                  <rect
                    x={dn.x}
                    y={dn.y}
                    width={164}
                    height={56}
                    rx={nodeStyle.rx}
                    className={simNode ? "stress-card-rect" : undefined}
                    fill={
                      simNode?.status === "killed"
                        ? theme === "light"
                          ? "#fef2f2"
                          : "#2f1111"
                        : nodeStyle.fill
                    }
                    stroke={
                      isConnectHover || isNodeSelected || multiSelectedIds.has(dn.id)
                        ? tokens.accent
                        : simStroke
                          ? simStroke
                          : isStandaloneDesignBoard
                            ? nodeStyle.stroke
                            : "#10b981"
                    }
                    strokeWidth={isNodeSelected || isConnectHover || multiSelectedIds.has(dn.id) || simStroke ? 2.2 : isStandaloneDesignBoard ? 1.3 : 1.7}
                    strokeDasharray={simNode?.status === "killed" ? "4 3" : isStandaloneDesignBoard ? undefined : "5 3"}
                  />
                  {multiSelectedIds.has(dn.id) && (
                    <rect
                      x={dn.x - 4}
                      y={dn.y - 4}
                      width={172}
                      height={64}
                      rx={nodeStyle.rx + 3}
                      fill="none"
                      stroke={tokens.accent}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      pointerEvents="none"
                    />
                  )}
                  {simNode &&
                    renderStressNodeDecorations(
                      dn.id,
                      dn.x,
                      dn.y,
                      164,
                      56,
                      nodeStyle.rx,
                      simNode,
                      stressReport?.firstBottleneck?.nodeId === dn.id,
                      latencySpikeNodeId === dn.id,
                      latencySpikeMs
                    )}
                  {simNode &&
                    isNodeHovered &&
                    renderStressHoverActions(
                      dn.id,
                      dn.x,
                      dn.y,
                      164,
                      56,
                      killedNodeId === dn.id,
                      latencySpikeNodeId === dn.id,
                      theme,
                      onToggleKillNode,
                      onToggleLatencySpike
                    )}
                  {!isStandaloneDesignBoard && (
                    <g pointerEvents="none">
                      <circle cx={dn.x + 4} cy={dn.y + 4} r={7} fill="#10b981" />
                      <text
                        x={dn.x + 4}
                        y={dn.y + 7.5}
                        textAnchor="middle"
                        fontSize="11"
                        fontWeight="700"
                        fill="#ffffff"
                      >
                        +
                      </text>
                    </g>
                  )}
                  {simNode &&
                    (() => {
                      const b = formatStressBadge(simNode, theme);
                      const bw = Math.max(52, Math.round(b.text.length * 5.8 + 10));
                      return (
                        <g pointerEvents="none">
                          <rect
                            x={dn.x + 6}
                            y={dn.y - 10}
                            width={bw}
                            height={16}
                            rx={5}
                            fill={b.bg}
                            stroke={b.border}
                            strokeWidth={1}
                          />
                          <text
                            x={dn.x + 6 + bw / 2}
                            y={dn.y - 2}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="8.8"
                            fontWeight="700"
                            fontFamily="var(--font-mono)"
                            fill={b.fg}
                          >
                            {b.text}
                          </text>
                        </g>
                      );
                    })()}
                  <text
                    x={dn.x + 82}
                    y={dn.y + 21}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill={nodeStyle.eyebrow}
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
                    {truncateText(dn.name, 18)}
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
                        setSelectedDraft(null);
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
            draftEdgeLayout.routedDraftEdges.map(({ edge: de, geom, isEdgeSel, showPill, pillLabel, pillW, simEdge }) => {
              if (!showPill) return null;
              const badgePos = draftEdgeLayout.resolvedDraftBadges.get(de.id) ?? {
                x: geom.labelX,
                y: geom.labelY,
              };
              const pillStrokeCol = isEdgeSel
                ? tokens.accent
                : simEdge?.status === "critical"
                  ? "#ef4444"
                  : simEdge?.status === "degraded"
                    ? "#f59e0b"
                    : simEdge?.status === "healthy"
                      ? "#10b981"
                      : isStandaloneDesignBoard
                        ? pillStroke
                        : "#10b981";
              const pillTextCol = isEdgeSel
                ? tokens.accent
                : simEdge?.status === "critical"
                  ? "#ef4444"
                  : simEdge?.status === "degraded"
                    ? "#d97706"
                    : simEdge?.status === "healthy"
                      ? theme === "light"
                        ? "#047857"
                        : "#10b981"
                      : isStandaloneDesignBoard
                        ? mutedColor
                        : theme === "light"
                          ? "#047857"
                          : "#10b981";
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
                      stroke={pillStrokeCol}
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
                      fill={pillTextCol}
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

          {/* 6.35. Team Topologies Zone Header Pills (above nodes, positioned to avoid node labels & edge pills) */}
          {teamsOverlay &&
            (() => {
              const obstacles: Rect[] = [
                ...Array.from(layout.nodeRects.values()),
                ...(draft.addedNodes ?? []).map((dn) => ({ x: dn.x, y: dn.y, w: 164, h: 56 })),
                ...(draft.addedContainers ?? []).map((dc) => ({ x: dc.x, y: dc.y, w: dc.w, h: dc.h })),
              ];
              for (const pe of edgeRenderState.preparedEdges) {
                if (!pe.showBadge || !pe.badge) continue;
                const pos = edgeRenderState.resolvedBadges.get(pe.pe.edge.id) ?? {
                  x: pe.geom.labelX,
                  y: pe.geom.labelY,
                };
                obstacles.push({ x: pos.x - pe.badgeW / 2, y: pos.y - 9.5, w: pe.badgeW, h: 19 });
              }
              for (const de of draftEdgeLayout.routedDraftEdges) {
                if (!de.showPill) continue;
                const pos = draftEdgeLayout.resolvedDraftBadges.get(de.edge.id) ?? {
                  x: de.geom.labelX,
                  y: de.geom.labelY,
                };
                obstacles.push({ x: pos.x - de.pillW / 2, y: pos.y - 9, w: de.pillW, h: 18 });
              }
              const placedPills: Rect[] = [];
              const hitsObstacle = (x: number, y: number, w: number, h: number) =>
                obstacles.some(
                  (o) => x < o.x + o.w + 4 && x + w > o.x - 4 && y < o.y + o.h + 4 && y + h > o.y - 4
                ) ||
                placedPills.some(
                  (p) => x < p.x + p.w + 4 && x + w > p.x - 4 && y < p.y + p.h + 4 && y + h > p.y - 4
                );
              return teamsOverlay.zones.map(({ team, rect, color, label }) => {
                const rawPillW = Math.max(84, label.length * 6.8 + 18);
                const pillW = Math.min(rawPillW, Math.max(60, rect.w - 20));
                const maxLabelChars = Math.max(6, Math.floor((pillW - 14) / 6.5));
                const clippedLabel = truncateText(label, maxLabelChars);
                const candidates: Array<{ x: number; y: number }> = [
                  { x: rect.x + 10, y: rect.y + 8 },
                  { x: rect.x + rect.w - pillW - 10, y: rect.y + 8 },
                  { x: rect.x + (rect.w - pillW) / 2, y: rect.y + 8 },
                  { x: rect.x + 10, y: rect.y - 12 },
                  { x: rect.x + rect.w - pillW - 10, y: rect.y - 12 },
                  { x: rect.x + (rect.w - pillW) / 2, y: rect.y - 12 },
                  { x: rect.x + 10, y: rect.y + rect.h - 26 },
                  { x: rect.x + rect.w - pillW - 10, y: rect.y + rect.h - 26 },
                ];
                const chosen =
                  candidates.find((c) => !hitsObstacle(c.x, c.y, pillW, 20)) ?? candidates[0];
                placedPills.push({ x: chosen.x, y: chosen.y, w: pillW, h: 20 });
                return (
                  <g key={`team-zone-pill-${team.id}`} pointerEvents="none">
                    <rect
                      x={chosen.x}
                      y={chosen.y}
                      width={pillW}
                      height={20}
                      rx={10}
                      fill={color}
                    />
                    <text
                      x={chosen.x + pillW / 2}
                      y={chosen.y + 10}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="10.5"
                      fontWeight="700"
                      fill="#ffffff"
                    >
                      {clippedLabel}
                    </text>
                  </g>
                );
              });
            })()}

          {/* 6.4. Team Topologies Interaction Connectors */}
          {teamsOverlay &&
            teamsOverlay.links.map(({ interaction, d, midX, midY, color, textColor: linkTextColor, dashArray, label, markerId }) => {
              const pillW = Math.max(52, label.length * 6.8 + 16);
              return (
                <g key={`team-link-${interaction.id}`} pointerEvents="none">
                  <path
                    d={d}
                    fill="none"
                    stroke={tokens.canvasBg}
                    strokeWidth={5.2}
                    strokeLinecap="round"
                    opacity={0.85}
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={2.2}
                    strokeDasharray={dashArray}
                    opacity={0.92}
                    markerEnd={`url(#${markerId})`}
                  />
                  <rect
                    x={midX - pillW / 2}
                    y={midY - 10}
                    width={pillW}
                    height={20}
                    rx={10}
                    fill={theme === "dark" ? "#0f172a" : "#ffffff"}
                    stroke={color}
                    strokeWidth={1.4}
                  />
                  <text
                    x={midX}
                    y={midY}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="10"
                    fontWeight="700"
                    fill={linkTextColor}
                  >
                    {label}
                  </text>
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
          {marquee && (
            <rect
              x={Math.min(marquee.startX, marquee.currX)}
              y={Math.min(marquee.startY, marquee.currY)}
              width={Math.abs(marquee.currX - marquee.startX)}
              height={Math.abs(marquee.currY - marquee.startY)}
              rx={6}
              fill={
                marquee.mode === "team-lasso"
                  ? "rgba(16, 185, 129, 0.12)"
                  : "rgba(37, 99, 235, 0.10)"
              }
              stroke={marquee.mode === "team-lasso" ? "#10b981" : tokens.accent}
              strokeWidth={1.6}
              strokeDasharray="6 4"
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
                    if (!readOnly) {
                      if (e.shiftKey) {
                        toggleMultiSelect(note.id);
                      } else {
                        setMultiSelectedIds(new Set());
                        setSelectedDraft({ kind: "note", id: note.id });
                      }
                    }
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
                    stroke={multiSelectedIds.has(note.id) ? tokens.accent : "#eab308"}
                    strokeWidth={multiSelectedIds.has(note.id) ? 2.2 : 1.3}
                  />
                  {multiSelectedIds.has(note.id) && (
                    <rect
                      x={note.x - 4}
                      y={note.y - 4}
                      width={noteW + 8}
                      height={noteH + 8}
                      rx={13}
                      fill="none"
                      stroke={tokens.accent}
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      pointerEvents="none"
                    />
                  )}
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
                        setSelectedDraft(null);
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
                id="aie-canvas-inline-edit"
                name="canvasInlineEdit"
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

      {/* Miro-style quick-spawn popover after dragging a port to empty canvas */}
      {spawnPopover && onSpawnAndConnect && !readOnly && (
        <div
          className="quick-spawn-popover"
          role="dialog"
          aria-label="Spawn and connect new object"
          style={{ left: spawnPopover.screenX, top: spawnPopover.screenY }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="pin-popover-header">
            <span>Spawn &amp; Connect</span>
            <button
              type="button"
              className="pin-popover-close"
              onClick={() => setSpawnPopover(null)}
              aria-label="Close quick spawn"
            >
              ×
            </button>
          </div>
          <div className="quick-spawn-grid">
            {([
              { type: "node" as const, kind: "service" as const, name: "New Service", label: "Service" },
              { type: "node" as const, kind: "table" as const, name: "new_table", label: "Table" },
              { type: "node" as const, kind: "topic" as const, name: "new.topic", label: "Topic" },
              { type: "node" as const, kind: "queue" as const, name: "new.queue", label: "Queue" },
              { type: "node" as const, kind: "cache" as const, name: "cache:key", label: "Cache" },
              { type: "container" as const, kind: "postgres" as const, name: "PostgreSQL", label: "PostgreSQL" },
              { type: "container" as const, kind: "redis" as const, name: "Redis", label: "Redis" },
              { type: "container" as const, kind: "kafka" as const, name: "Kafka", label: "Kafka" },
            ])
              .filter((item) => !allowedPalette || allowedPalette.includes(item.kind))
              .map((item) => (
                <button
                  key={`${item.type}-${item.kind}`}
                  type="button"
                  className="quick-spawn-btn"
                  onClick={() => {
                    onSpawnAndConnect(
                      spawnPopover.fromId,
                      item.type === "node"
                        ? { type: "node", kind: item.kind, name: item.name }
                        : { type: "container", kind: item.kind, name: item.name },
                      spawnPopover.worldX,
                      spawnPopover.worldY
                    );
                    setSpawnPopover(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
          </div>
        </div>
      )}

      {/* Team Topologies lasso popover */}
      {teamLassoPopover && teamsEnabled && teamsEditable && onCreateTeamFromCanvas && (
        <div
          className="team-lasso-popover"
          role="dialog"
          aria-label="Create team from canvas selection"
          style={{ left: teamLassoPopover.screenX, top: teamLassoPopover.screenY }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="pin-popover-header">
            <span>New Team ({teamLassoPopover.serviceIds.length}s / {teamLassoPopover.resourceIds.length}r)</span>
            <button
              type="button"
              className="pin-popover-close"
              onClick={() => setTeamLassoPopover(null)}
              aria-label="Close new team dialog"
            >
              ×
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = teamLassoPopover.name.trim();
              if (!trimmed) return;
              onCreateTeamFromCanvas({
                id: `team:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                name: trimmed,
                kind: teamLassoPopover.kind,
                serviceIds: teamLassoPopover.serviceIds,
                resourceIds:
                  teamLassoPopover.resourceIds.length > 0
                    ? teamLassoPopover.resourceIds
                    : undefined,
              });
              setTeamLassoPopover(null);
            }}
            style={{ display: "flex", flexDirection: "column", gap: 8 }}
          >
            <input
              id="aie-lasso-team-name"
              name="lassoTeamName"
              autoFocus
              type="text"
              className="stress-input"
              placeholder="Team name (e.g. Orders Squad)"
              value={teamLassoPopover.name}
              onChange={(e) => setTeamLassoPopover({ ...teamLassoPopover, name: e.target.value })}
            />
            <select
              id="aie-lasso-team-kind"
              name="lassoTeamKind"
              className="stress-input"
              value={teamLassoPopover.kind}
              onChange={(e) =>
                setTeamLassoPopover({ ...teamLassoPopover, kind: e.target.value as TeamKind })
              }
            >
              <option value="stream-aligned">Stream-aligned</option>
              <option value="platform">Platform</option>
              <option value="enabling">Enabling</option>
              <option value="complicated-subsystem">Complicated Subsystem</option>
            </select>
            <div className="pin-popover-footer">
              <button type="button" className="btn btn-sm" onClick={() => setTeamLassoPopover(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-accent"
                disabled={!teamLassoPopover.name.trim()}
              >
                Create Team
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Multi-select floating bulk action bar */}
      {!readOnly && multiSelectedIds.size > 1 && (
        <div
          className="bulk-action-bar"
          role="toolbar"
          aria-label="Bulk selection actions"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="bulk-count">{multiSelectedIds.size} selected</span>
          {onSaveSelectionAsTemplate && !bulkTemplateOpen && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setBulkTemplateOpen(true)}
            >
              Save Template
            </button>
          )}
          {onSaveSelectionAsTemplate && bulkTemplateOpen && (
            <form
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = bulkTemplateName.trim();
                if (!trimmed) return;
                const nodeIds = new Set(
                  draft.addedNodes.filter((n) => multiSelectedIds.has(n.id)).map((n) => n.id)
                );
                const contIds = new Set(
                  (draft.addedContainers ?? [])
                    .filter((c) => multiSelectedIds.has(c.id))
                    .map((c) => c.id)
                );
                onSaveSelectionAsTemplate(trimmed, nodeIds, contIds);
                setBulkTemplateName("");
                setBulkTemplateOpen(false);
              }}
            >
              <input
                id="aie-bulk-template-name"
                name="bulkTemplateName"
                autoFocus
                type="text"
                className="stress-input"
                placeholder="Template name..."
                style={{ width: 132, height: 24, fontSize: 11.5 }}
                value={bulkTemplateName}
                onChange={(e) => setBulkTemplateName(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-sm btn-accent"
                disabled={!bulkTemplateName.trim()}
              >
                Save
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setBulkTemplateOpen(false);
                  setBulkTemplateName("");
                }}
              >
                ×
              </button>
            </form>
          )}
          {teams && teams.length > 0 && onAssignIdsToTeam && (
            <select
              id="aie-bulk-assign-team"
              name="bulkAssignTeam"
              className="stress-input"
              style={{ height: 24, fontSize: 11.5, width: "auto" }}
              defaultValue=""
              onChange={(e) => {
                const tid = e.target.value;
                if (!tid) return;
                const sIds = draft.addedNodes
                  .filter((n) => multiSelectedIds.has(n.id) && n.kind === "service")
                  .map((n) => n.id);
                const rIds = draft.addedNodes
                  .filter((n) => multiSelectedIds.has(n.id) && n.kind !== "service")
                  .map((n) => n.id);
                onAssignIdsToTeam(tid, sIds, rIds);
                e.target.value = "";
              }}
            >
              <option value="" disabled>
                Assign to Team…
              </option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          {onBulkDeleteDraftItems && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => {
                onBulkDeleteDraftItems(multiSelectedIds);
                setMultiSelectedIds(new Set());
                setSelectedDraft(null);
              }}
            >
              Delete
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setMultiSelectedIds(new Set());
              setBulkTemplateOpen(false);
            }}
          >
            Clear
          </button>
        </div>
      )}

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
              id="aie-new-pin-comment"
              name="newPinComment"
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
