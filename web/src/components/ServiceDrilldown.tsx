import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  FactModule,
  ResourceBinding,
  Service,
  ServiceSnapshotResponse,
} from "../domain/types";
import { safeExternalUrl } from "../domain/url";
import { downloadPng2x, downloadSvg } from "../export/canvasExport";
import {
  computeDrilldownLayout,
  type DrilldownLayerName,
  type PlacedDrilldownEdge,
} from "../layout/drilldownLayout";
import type { Rect } from "../layout/style2Layout";
import { zoomAroundPoint, type ViewportTransform } from "../layout/viewport";
import { ATLAS_THEME_TOKENS } from "../theme/tokens";
import { FitScreenIcon, MinusIcon, PlusIcon } from "./Icons";

interface ServiceDrilldownProps {
  service: Service;
  snapshot: ServiceSnapshotResponse | null;
  bindings?: ResourceBinding[];
  initialModuleId?: string | null;
  loading: boolean;
  error: string | null;
  theme: "light" | "dark";
  onBack?: () => void;
}

const LAYER_STYLES: Record<
  "light" | "dark",
  Record<DrilldownLayerName, { fill: string; stroke: string; title: string }>
> = {
  light: {
    Presentation: { fill: "rgba(99, 102, 241, 0.09)", stroke: "#6366f1", title: "#4338ca" },
    Application: { fill: "rgba(14, 165, 233, 0.09)", stroke: "#0ea5e9", title: "#0369a1" },
    Domain: { fill: "rgba(16, 185, 129, 0.11)", stroke: "#10b981", title: "#047857" },
    Infrastructure: { fill: "rgba(245, 158, 11, 0.09)", stroke: "#f59e0b", title: "#b45309" },
    Other: { fill: "rgba(148, 163, 184, 0.10)", stroke: "#94a3b8", title: "#475569" },
  },
  dark: {
    Presentation: { fill: "rgba(99, 102, 241, 0.16)", stroke: "#818cf8", title: "#c7d2fe" },
    Application: { fill: "rgba(14, 165, 233, 0.16)", stroke: "#38bdf8", title: "#bae6fd" },
    Domain: { fill: "rgba(16, 185, 129, 0.17)", stroke: "#34d399", title: "#a7f3d0" },
    Infrastructure: { fill: "rgba(245, 158, 11, 0.16)", stroke: "#fbbf24", title: "#fde68a" },
    Other: { fill: "rgba(148, 163, 184, 0.15)", stroke: "#94a3b8", title: "#cbd5e1" },
  },
};

function computeDrilldownEdgePath(
  from: Rect,
  to: Rect,
  edgeKind: "module" | "type",
  edgeIndex: number,
  corridorLeftX: number,
  corridorRightX: number
): string {
  const fromCx = Math.round(from.x + from.w / 2);
  const fromCy = Math.round(from.y + from.h / 2);
  const toCx = Math.round(to.x + to.w / 2);
  const toCy = Math.round(to.y + to.h / 2);

  // Type-level edges: route cleanly via left or right side corridor so arrows NEVER cut through
  // sibling type rows or module headers.
  if (edgeKind === "type") {
    if (Math.abs(fromCy - toCy) < 16) {
      const x1 = fromCx <= toCx ? from.x + from.w : from.x;
      const x2 = fromCx <= toCx ? to.x : to.x + to.w;
      return `M ${x1} ${fromCy} L ${x2} ${toCy}`;
    }

    const useRight = edgeIndex % 2 === 0;
    const lane = Math.floor(edgeIndex / 2);
    const laneStep = 14;
    const x1 = useRight ? from.x + from.w : from.x;
    const x2 = useRight ? to.x + to.w : to.x;
    const corridorX = useRight
      ? Math.max(x1, x2, corridorRightX) + 18 + lane * laneStep
      : Math.min(x1, x2, corridorLeftX) - 18 - lane * laneStep;

    const r = 10;
    const dirY = toCy > fromCy ? 1 : -1;
    const dirOut = useRight ? 1 : -1;
    const dirIn = useRight ? -1 : 1;

    if (Math.abs(toCy - fromCy) < r * 2) {
      return `M ${x1} ${fromCy} L ${corridorX} ${fromCy} L ${corridorX} ${toCy} L ${x2} ${toCy}`;
    }

    return (
      `M ${x1} ${fromCy} ` +
      `L ${corridorX - dirOut * r} ${fromCy} ` +
      `Q ${corridorX} ${fromCy} ${corridorX} ${fromCy + dirY * r} ` +
      `L ${corridorX} ${toCy - dirY * r} ` +
      `Q ${corridorX} ${toCy} ${corridorX + dirIn * r} ${toCy} ` +
      `L ${x2} ${toCy}`
    );
  }

  const goingDown = fromCy < toCy;
  const y1 = goingDown ? from.y + from.h : from.y;
  const y2 = goingDown ? to.y : to.y + to.h;

  // Vertically aligned -> perfectly straight vertical line
  if (Math.abs(fromCx - toCx) <= 18) {
    const x = Math.round((fromCx + toCx) / 2);
    return `M ${x} ${y1} L ${x} ${y2}`;
  }

  // Orthogonal stepped route with subtle rounded corners
  const midY = Math.round((y1 + y2) / 2);
  const r = 10;
  const dirY = y2 > y1 ? 1 : -1;
  const dirX = toCx > fromCx ? 1 : -1;

  if (Math.abs(toCx - fromCx) < r * 2 || Math.abs(midY - y1) < r || Math.abs(y2 - midY) < r) {
    return `M ${fromCx} ${y1} L ${fromCx} ${midY} L ${toCx} ${midY} L ${toCx} ${y2}`;
  }

  return (
    `M ${fromCx} ${y1} ` +
    `L ${fromCx} ${midY - dirY * r} ` +
    `Q ${fromCx} ${midY} ${fromCx + dirX * r} ${midY} ` +
    `L ${toCx - dirX * r} ${midY} ` +
    `Q ${toCx} ${midY} ${toCx} ${midY + dirY * r} ` +
    `L ${toCx} ${y2}`
  );
}

export const ServiceDrilldown: React.FC<ServiceDrilldownProps> = ({
  service,
  snapshot,
  bindings = [],
  initialModuleId = null,
  loading,
  error,
  theme,
  onBack,
}) => {
  const [showTypes, setShowTypes] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialModuleId);

  useEffect(() => {
    if (initialModuleId) {
      setSelectedId(initialModuleId);
    }
  }, [initialModuleId]);
  const [ddSearch, setDdSearch] = useState("");
  const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, zoom: 1 });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        e.preventDefault();
        setDdSearch("");
        target.blur();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (selectedId) {
        setSelectedId(null);
      } else {
        onBack?.();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectedId, onBack]);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(
    null
  );

  const modules = snapshot?.facts.modules ?? [];
  const edges = snapshot?.facts.edges ?? [];
  const types = snapshot?.facts.types ?? [];
  const typeEdges = snapshot?.facts.typeEdges ?? [];
  const hasTypes = types.length > 0;

  const layout = useMemo(
    () => computeDrilldownLayout(modules, edges, types, typeEdges, showTypes),
    [modules, edges, types, typeEdges, showTypes]
  );

  const layerPalette = LAYER_STYLES[theme];
  const tokens = ATLAS_THEME_TOKENS[theme];
  const bgColor = `var(--aine-bg, ${tokens.canvasBg})`;
  const cardFill = `var(--aine-surface, ${tokens.serviceFill})`;
  const cardStroke = `var(--aine-border, ${tokens.serviceStroke})`;
  const typeFill = `var(--aine-surface, ${tokens.tileFill})`;
  const textColor = `var(--aine-text, ${tokens.text})`;
  const mutedColor = `var(--aine-muted, ${tokens.muted})`;
  const defaultEdgeColor = tokens.edge;

  const typeToModule = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of types) {
      map.set(t.id, t.moduleId);
    }
    return map;
  }, [types]);

  const matchesSelection = (endpointId: string) => {
    if (!selectedId) return false;
    return endpointId === selectedId || typeToModule.get(endpointId) === selectedId;
  };

  // Determine which nodes/edges are highlighted when a module or type is clicked
  const relatedNodes = useMemo(() => {
    if (!selectedId) return null;
    const set = new Set<string>([selectedId]);
    for (const e of layout.edges) {
      const fromMatches = e.from === selectedId || typeToModule.get(e.from) === selectedId;
      const toMatches = e.to === selectedId || typeToModule.get(e.to) === selectedId;
      if (fromMatches) {
        set.add(e.from);
        set.add(e.to);
        const modTo = typeToModule.get(e.to);
        if (modTo) set.add(modTo);
      }
      if (toMatches) {
        set.add(e.from);
        set.add(e.to);
        const modFrom = typeToModule.get(e.from);
        if (modFrom) set.add(modFrom);
      }
    }
    return set;
  }, [selectedId, layout.edges, typeToModule]);

  const selectedModule: FactModule | null = useMemo(() => {
    if (!selectedId) return null;
    const direct = modules.find((m) => m.id === selectedId);
    if (direct) return direct;
    const matchedType = types.find((t) => t.id === selectedId);
    if (matchedType) {
      return modules.find((m) => m.id === matchedType.moduleId) ?? null;
    }
    return null;
  }, [selectedId, modules, types]);

  const selectedModuleTypes = useMemo(() => {
    if (!selectedModule) return [];
    return types.filter((t) => t.moduleId === selectedModule.id);
  }, [selectedModule, types]);

  const selectedModuleDeps = useMemo(() => {
    if (!selectedModule) return { outgoing: [] as string[], incoming: [] as string[] };
    return {
      outgoing: edges.filter((e) => e.from === selectedModule.id).map((e) => e.to),
      incoming: edges.filter((e) => e.to === selectedModule.id).map((e) => e.from),
    };
  }, [selectedModule, edges]);

  const selectedModuleBindings = useMemo(() => {
    if (!selectedModule) return [];
    return bindings.filter(
      (b) => b.serviceId === service.id && b.moduleId === selectedModule.id
    );
  }, [selectedModule, bindings, service.id]);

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
      setViewport((prev) => zoomAroundPoint(prev, prev.zoom * factor, focalX, focalY, 0.45, 2.2));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [layout.canvasWidth, layout.canvasHeight]);

  const handlePointerDownBg = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.target !== e.currentTarget) return;
    setSelectedId(null);
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = panDragRef.current;
    if (!d) return;
    const ctm = svgRef.current?.getScreenCTM();
    const scaleX = ctm && ctm.a ? ctm.a : 1;
    const scaleY = ctm && ctm.d ? ctm.d : 1;
    setViewport((prev) => ({
      ...prev,
      x: d.originX + (e.clientX - d.startX) / scaleX,
      y: d.originY + (e.clientY - d.startY) / scaleY,
    }));
  };

  const handlePointerUp = () => {
    panDragRef.current = null;
  };

  const isEdgeHighlighted = (e: PlacedDrilldownEdge) =>
    !selectedId || matchesSelection(e.from) || matchesSelection(e.to);

  const getEdgeStroke = (e: PlacedDrilldownEdge) => {
    if (!selectedId) return defaultEdgeColor;
    if (matchesSelection(e.from)) return "#10b981";
    if (matchesSelection(e.to)) return "#f59e0b";
    return defaultEdgeColor;
  };

  // Compute safe side corridor X bounds for type-level arrows
  const corridorBounds = useMemo(() => {
    if (layout.modules.length === 0) return { left: 40, right: layout.canvasWidth - 40 };
    let minX = Infinity;
    let maxX = -Infinity;
    for (const m of layout.modules) {
      minX = Math.min(minX, m.rect.x);
      maxX = Math.max(maxX, m.rect.x + m.rect.w);
    }
    return { left: minX, right: maxX };
  }, [layout.modules, layout.canvasWidth]);

  return (
    <div className="drilldown-shell">
      <div className="drilldown-toolbar">
        <div className="drilldown-toolbar-left">
          {onBack && (
            <button className="btn" onClick={onBack}>
              ← Back to Map
            </button>
          )}
          <div>
            <h2>{service.name} — Internal Architecture</h2>
            <p className="muted" style={{ margin: 0 }}>
              Snapshot {snapshot?.version ?? service.snapshotVersion ?? "latest"} · Language:{" "}
              {snapshot?.language || service.language || "unknown"} · {modules.length} modules
              {hasTypes ? ` · ${types.length} types` : ""}
            </p>
          </div>
        </div>

        <div className="drilldown-toolbar-actions">
          {modules.length > 0 && (
            <input
              id="aie-drilldown-search"
              name="drilldownSearch"
              type="search"
              className="input-sm"
              style={{ width: 170 }}
              placeholder="Find module / type..."
              value={ddSearch}
              onChange={(e) => setDdSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && ddSearch.trim()) {
                  const q = ddSearch.trim().toLowerCase();
                  const modMatch = modules.find((m) => m.id.toLowerCase().includes(q));
                  if (modMatch) {
                    setSelectedId(modMatch.id);
                    return;
                  }
                  const typeMatch = types.find((t) => t.name.toLowerCase().includes(q));
                  if (typeMatch) {
                    if (!showTypes) setShowTypes(true);
                    setSelectedId(typeMatch.id);
                  }
                }
              }}
            />
          )}
          {hasTypes && (
            <div className="btn-group">
              <button
                className={`btn btn-sm ${!showTypes ? "btn-accent" : ""}`}
                onClick={() => {
                  setShowTypes(false);
                  setSelectedId(null);
                }}
              >
                Modules
              </button>
              <button
                className={`btn btn-sm ${showTypes ? "btn-accent" : ""}`}
                onClick={() => {
                  setShowTypes(true);
                  setSelectedId(null);
                }}
              >
                Modules + Types
              </button>
            </div>
          )}

          {modules.length > 0 && (
            <div className="btn-group">
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (svgRef.current) {
                    void downloadPng2x(svgRef.current, bgColor, `${service.name.toLowerCase().replace(/\s+/g, "-")}-arch.png`);
                  }
                }}
              >
                PNG
              </button>
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (svgRef.current) {
                    downloadSvg(svgRef.current, bgColor, `${service.name.toLowerCase().replace(/\s+/g, "-")}-arch.svg`);
                  }
                }}
              >
                SVG
              </button>
            </div>
          )}
        </div>
      </div>

      {loading && <div className="empty-state">Loading service snapshot...</div>}
      {error && <div className="error-banner" style={{ margin: 20 }}>{error}</div>}

      {!loading && !error && modules.length === 0 && (
        <div className="empty-state" style={{ flexDirection: "column", gap: 12, textAlign: "center", maxWidth: 560, margin: "0 auto" }}>
          <div>
            No internal architecture snapshot uploaded for <strong>{service.name}</strong> yet.
          </div>
          <div className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>
            No SDK required in service code — run <code>iris-cli scan</code> in CI (or use Iris SDK) and upload{" "}
            <code>facts.json</code> via <code>POST /api/services/{service.id}/snapshot</code>.
          </div>
          {(() => {
            const safeRepo = safeExternalUrl(service.catalog?.repoUrl);
            const safeRunbook = safeExternalUrl(service.catalog?.runbookUrl);
            const safeDash = safeExternalUrl(service.catalog?.dashboardUrl);
            if (!safeRepo && !safeRunbook && !safeDash) return null;
            return (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginTop: 4 }}>
                {safeRepo && (
                  <a className="btn btn-sm" href={safeRepo} target="_blank" rel="noopener noreferrer">
                    Repository ↗
                  </a>
                )}
                {safeRunbook && (
                  <a className="btn btn-sm" href={safeRunbook} target="_blank" rel="noopener noreferrer">
                    Runbook ↗
                  </a>
                )}
                {safeDash && (
                  <a className="btn btn-sm" href={safeDash} target="_blank" rel="noopener noreferrer">
                    Dashboard ↗
                  </a>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {!loading && !error && modules.length > 0 && (
        <div className="workspace">
          <div className="canvas-wrap">
            <div className="dock-wrap">
              <div className="canvas-dock">
                <div className="dock-zoom-group">
                  <button
                    className="btn-icon-mini"
                    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                    onClick={() =>
                      setViewport((prev) =>
                        zoomAroundPoint(prev, prev.zoom - 0.15, layout.canvasWidth / 2, layout.canvasHeight / 2, 0.45, 2.2)
                      )
                    }
                    title="Zoom out"
                  >
                    <MinusIcon size={13} />
                  </button>
                  <button
                    className="dock-zoom-label"
                    onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
                    title="Reset zoom to 100%"
                  >
                    {Math.round(viewport.zoom * 100)}%
                  </button>
                  <button
                    className="btn-icon-mini"
                    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                    onClick={() =>
                      setViewport((prev) =>
                        zoomAroundPoint(prev, prev.zoom + 0.15, layout.canvasWidth / 2, layout.canvasHeight / 2, 0.45, 2.2)
                      )
                    }
                    title="Zoom in"
                  >
                    <PlusIcon size={13} />
                  </button>
                </div>
                <button
                  className="btn-icon-mini"
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
                  title="Fit architecture to screen"
                >
                  <FitScreenIcon size={14} />
                </button>
              </div>
            </div>

            <svg
              ref={svgRef}
              className="atlas-svg"
              viewBox={`0 0 ${layout.canvasWidth} ${layout.canvasHeight}`}
              onPointerDown={handlePointerDownBg}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
            >
              <defs>
                <pattern id="dd-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <circle
                    cx="1"
                    cy="1"
                    r="1"
                    fill={theme === "light" ? "rgba(100, 116, 139, 0.24)" : "rgba(148, 163, 184, 0.14)"}
                  />
                </pattern>
                <filter id="dd-card-shadow" x="-12%" y="-12%" width="130%" height="140%">
                  <feDropShadow
                    dx="0"
                    dy="3"
                    stdDeviation="5"
                    floodColor={tokens.shadowColor}
                    floodOpacity={String(tokens.shadowOpacity)}
                  />
                </filter>
                <marker id="dd-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={defaultEdgeColor} />
                </marker>
                <marker id="dd-arrow-out" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981" />
                </marker>
                <marker id="dd-arrow-in" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b" />
                </marker>
              </defs>

              <g data-atlas-viewport transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
                <rect
                  x={-4000}
                  y={-4000}
                  width={12000}
                  height={12000}
                  fill="url(#dd-dot-grid)"
                  pointerEvents="none"
                />
                {/* 1. Architectural Layer Zones */}
                {layout.layers.map((zone) => {
                  const style = layerPalette[zone.layer];
                  return (
                    <g key={zone.layer}>
                      <rect
                        x={zone.rect.x}
                        y={zone.rect.y}
                        width={zone.rect.w}
                        height={zone.rect.h}
                        rx={10}
                        fill={style.fill}
                        stroke={style.stroke}
                        strokeWidth={1.5}
                      />
                      <text
                        x={zone.rect.x + 16}
                        y={zone.rect.y + 25}
                        fontSize="12"
                        fontWeight="700"
                        letterSpacing="0.06em"
                        fill={style.title}
                        pointerEvents="none"
                      >
                        {zone.layer.toUpperCase()}
                      </text>
                    </g>
                  );
                })}

                {/* 2. Directed Dependency Arrows (rendered under module cards so text is never crossed) */}
                {layout.edges.map((e, edgeIdx) => {
                  const highlighted = isEdgeHighlighted(e);
                  const stroke = getEdgeStroke(e);
                  const marker =
                    selectedId && matchesSelection(e.from)
                      ? "url(#dd-arrow-out)"
                      : selectedId && matchesSelection(e.to)
                        ? "url(#dd-arrow-in)"
                        : "url(#dd-arrow)";
                  const d = computeDrilldownEdgePath(
                    e.fromRect,
                    e.toRect,
                    e.kind,
                    edgeIdx,
                    corridorBounds.left,
                    corridorBounds.right
                  );
                  return (
                    <path
                      key={e.id}
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={highlighted && selectedId ? 2.2 : 1.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={highlighted ? 0.92 : 0.16}
                      markerEnd={marker}
                      pointerEvents="none"
                    />
                  );
                })}

                {/* 3. Module & Type Cards */}
                {layout.modules.map((pm) => {
                  const isModSelected = selectedId === pm.module.id;
                  const dimmed =
                    relatedNodes !== null &&
                    !relatedNodes.has(pm.module.id) &&
                    !pm.types.some((t) => relatedNodes.has(t.typeInfo.id));

                  return (
                    <g
                      key={pm.module.id}
                      opacity={dimmed ? 0.32 : 1}
                      style={{ cursor: "pointer" }}
                      filter="url(#dd-card-shadow)"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId((prev) => (prev === pm.module.id ? null : pm.module.id));
                      }}
                    >
                      <rect
                        x={pm.rect.x}
                        y={pm.rect.y}
                        width={pm.rect.w}
                        height={pm.rect.h}
                        rx={8}
                        fill={cardFill}
                        stroke={isModSelected ? "#3b82f6" : cardStroke}
                        strokeWidth={isModSelected ? 2.4 : 1.3}
                      />
                      <title>{pm.module.id}</title>
                      <text
                        x={pm.rect.x + 14}
                        y={pm.rect.y + 24}
                        fontSize="13"
                        fontWeight="600"
                        fontFamily="var(--font-mono)"
                        fill={textColor}
                        pointerEvents="none"
                      >
                        {(() => {
                          const maxChars = Math.max(12, Math.floor((pm.rect.w - 28) / 7.8));
                          return pm.module.id.length > maxChars
                            ? `…${pm.module.id.slice(-(maxChars - 1))}`
                            : pm.module.id;
                        })()}
                      </text>
                      <text
                        x={pm.rect.x + 14}
                        y={pm.rect.y + 42}
                        fontSize="11"
                        fill={mutedColor}
                        pointerEvents="none"
                      >
                        {[
                          pm.module.files !== undefined ? `${pm.module.files} files` : null,
                          pm.module.loc !== undefined ? `${pm.module.loc} LOC` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </text>

                      {/* Embedded Types inside Module when showTypes is ON */}
                      {pm.types.map((pt) => {
                        const isTypeSelected = selectedId === pt.typeInfo.id;
                        const typeDimmed =
                          relatedNodes !== null &&
                          !relatedNodes.has(pt.typeInfo.id) &&
                          selectedId !== pm.module.id;
                        const badge = pt.typeInfo.kind ? pt.typeInfo.kind.slice(0, 3) : "typ";

                        return (
                          <g
                            key={pt.typeInfo.id}
                            opacity={typeDimmed ? 0.35 : 1}
                            style={{ cursor: "pointer" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedId((prev) =>
                                prev === pt.typeInfo.id ? null : pt.typeInfo.id
                              );
                            }}
                          >
                            <title>{pt.typeInfo.name}</title>
                            <rect
                              x={pt.rect.x}
                              y={pt.rect.y}
                              width={pt.rect.w}
                              height={pt.rect.h}
                              rx={4}
                              fill={typeFill}
                              stroke={isTypeSelected ? "#3b82f6" : cardStroke}
                              strokeWidth={isTypeSelected ? 2 : 1}
                            />
                            <text
                              x={pt.rect.x + 8}
                              y={pt.rect.y + pt.rect.h / 2}
                              dominantBaseline="central"
                              fontSize="10"
                              fontWeight="700"
                              fontFamily="var(--font-mono)"
                              fill="#3b82f6"
                              pointerEvents="none"
                            >
                              {badge}
                            </text>
                            <text
                              x={pt.rect.x + 34}
                              y={pt.rect.y + pt.rect.h / 2}
                              dominantBaseline="central"
                              fontSize="11.5"
                              fontFamily="var(--font-mono)"
                              fill={textColor}
                              pointerEvents="none"
                            >
                              {(() => {
                                const maxT = Math.max(10, Math.floor((pt.rect.w - 42) / 6.9));
                                return pt.typeInfo.name.length > maxT
                                  ? `${pt.typeInfo.name.slice(0, maxT - 1)}…`
                                  : pt.typeInfo.name;
                              })()}
                            </text>
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>

          <aside className="inspector">
            {selectedModule ? (
              <>
                <div className="inspector-header">
                  <div>
                    <span className="pill">{selectedModule.layer || "Other"}</span>
                    <h3 className="mono">{selectedModule.id}</h3>
                  </div>
                  <button className="btn-icon" onClick={() => setSelectedId(null)} title="Clear selection">
                    ×
                  </button>
                </div>

                <dl className="meta-list">
                  <dt>Files</dt>
                  <dd>{selectedModule.files ?? "—"}</dd>
                  <dt>LOC</dt>
                  <dd>{selectedModule.loc ?? "—"}</dd>
                  <dt>Types</dt>
                  <dd>{selectedModuleTypes.length}</dd>
                </dl>

                {selectedModuleTypes.length > 0 && (
                  <>
                    <h4>Types ({selectedModuleTypes.length})</h4>
                    <ul className="edge-list">
                      {selectedModuleTypes.map((t) => (
                        <li
                          key={t.id}
                          className="edge-item mono"
                          style={{
                            cursor: "pointer",
                            border: selectedId === t.id ? "1px solid var(--accent)" : "1px solid transparent",
                          }}
                          onClick={() => {
                            if (!showTypes) setShowTypes(true);
                            setSelectedId(t.id);
                          }}
                        >
                          <span>{t.name}</span>
                          {t.kind && <span className="muted">{t.kind}</span>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                <h4>Depends On ({selectedModuleDeps.outgoing.length})</h4>
                <ul className="edge-list">
                  {selectedModuleDeps.outgoing.length === 0 ? (
                    <li className="muted">No outgoing dependencies</li>
                  ) : (
                    selectedModuleDeps.outgoing.map((dep) => (
                      <li
                        key={dep}
                        className="edge-item mono binding-item-clickable"
                        onClick={() => setSelectedId(dep)}
                        title={`Inspect ${dep}`}
                      >
                        → {dep}
                      </li>
                    ))
                  )}
                </ul>

                <h4>Used By ({selectedModuleDeps.incoming.length})</h4>
                <ul className="edge-list">
                  {selectedModuleDeps.incoming.length === 0 ? (
                    <li className="muted">No incoming dependencies</li>
                  ) : (
                    selectedModuleDeps.incoming.map((dep) => (
                      <li
                        key={dep}
                        className="edge-item mono binding-item-clickable"
                        onClick={() => setSelectedId(dep)}
                        title={`Inspect ${dep}`}
                      >
                        ← {dep}
                      </li>
                    ))
                  )}
                </ul>

                {selectedModuleBindings.length > 0 && (
                  <>
                    <h4>Bound Infrastructure ({selectedModuleBindings.length})</h4>
                    <ul className="edge-list">
                      {selectedModuleBindings.map((b, idx) => (
                        <li key={`${b.resourceId}-${idx}`} className="edge-item">
                          <div className="edge-item-row">
                            <strong>{b.resourceName}</strong>
                            {b.operation && <span className="protocol-tag">{b.operation}</span>}
                          </div>
                          {b.filePath && <span className="mono muted">{b.filePath}</span>}
                          {b.symbol && <span className="mono muted">{b.symbol}</span>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            ) : (
              <>
                <h3>Service Inspector</h3>
                <p className="muted">
                  Click any module{hasTypes ? " or type" : ""} on the diagram to highlight its incoming
                  (amber) and outgoing (green) dependencies.
                </p>
                <div className="stats-grid">
                  <div className="stat-card">
                    <span className="stat-val">{layout.layers.length}</span>
                    <span className="stat-lbl">Layers</span>
                  </div>
                  <div className="stat-card">
                    <span className="stat-val">{modules.length}</span>
                    <span className="stat-lbl">Modules</span>
                  </div>
                  <div className="stat-card">
                    <span className="stat-val">{layout.edges.length}</span>
                    <span className="stat-lbl">Edges</span>
                  </div>
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};
