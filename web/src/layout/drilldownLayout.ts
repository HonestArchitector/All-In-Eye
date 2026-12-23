import type { FactEdge, FactModule, FactType } from "../domain/types";
import type { Rect } from "./style2Layout";

export const DRILLDOWN_LAYER_ORDER = [
  "Presentation",
  "Application",
  "Domain",
  "Infrastructure",
  "Other",
] as const;

export type DrilldownLayerName = (typeof DRILLDOWN_LAYER_ORDER)[number];

export interface PlacedType {
  typeInfo: FactType;
  rect: Rect;
}

export interface PlacedModule {
  module: FactModule;
  layer: DrilldownLayerName;
  rect: Rect;
  types: PlacedType[];
}

export interface PlacedLayerZone {
  layer: DrilldownLayerName;
  rect: Rect;
  modules: PlacedModule[];
}

export interface PlacedDrilldownEdge {
  id: string;
  from: string;
  to: string;
  fromRect: Rect;
  toRect: Rect;
  kind: "module" | "type";
}

export interface DrilldownLayoutResult {
  layers: PlacedLayerZone[];
  modules: PlacedModule[];
  edges: PlacedDrilldownEdge[];
  canvasWidth: number;
  canvasHeight: number;
}

const KNOWN_LAYERS = new Set<string>(DRILLDOWN_LAYER_ORDER);
const CANVAS_PAD_X = 64;
const CANVAS_PAD_Y = 48;
const LAYER_GAP_Y = 44;
const LAYER_PAD_X = 36;
const LAYER_PAD_TOP = 46;
const LAYER_PAD_BOTTOM = 24;
const MODULE_GAP_X = 32;
const MODULE_W_COMPACT = 204;
const MODULE_H_COMPACT = 64;
const MODULE_W_EXPANDED = 236;
const MODULE_HEADER_H = 54;
const TYPE_H = 26;
const TYPE_GAP_Y = 7;
const TYPE_PAD_X = 12;
const TYPE_PAD_BOTTOM = 12;

export function normalizeLayerName(raw?: string): DrilldownLayerName {
  if (raw && KNOWN_LAYERS.has(raw)) {
    return raw as DrilldownLayerName;
  }
  return "Other";
}

/**
 * Computes a deterministic layered SVG architecture layout for a service's Iris facts.json.
 * Pure TypeScript without React/DOM dependencies.
 */
export function computeDrilldownLayout(
  modules: FactModule[],
  edges: FactEdge[],
  types: FactType[] = [],
  typeEdges: FactEdge[] = [],
  showTypes = false
): DrilldownLayoutResult {
  const typesByModule = new Map<string, FactType[]>();
  for (const t of types) {
    const list = typesByModule.get(t.moduleId) ?? [];
    list.push(t);
    typesByModule.set(t.moduleId, list);
  }

  const byLayer = new Map<DrilldownLayerName, FactModule[]>();
  for (const m of modules) {
    const layer = normalizeLayerName(m.layer);
    const list = byLayer.get(layer) ?? [];
    list.push(m);
    byLayer.set(layer, list);
  }

  const activeLayers = DRILLDOWN_LAYER_ORDER.filter((l) => (byLayer.get(l)?.length ?? 0) > 0);

  const moduleWidth = showTypes && types.length > 0 ? MODULE_W_EXPANDED : MODULE_W_COMPACT;

  // Determine widest layer so all layer zones share a clean unified width.
  let maxModulesInLayer = 1;
  for (const layer of activeLayers) {
    maxModulesInLayer = Math.max(maxModulesInLayer, byLayer.get(layer)?.length ?? 0);
  }

  const minZoneWidth = 520;
  const zoneWidth = Math.max(
    minZoneWidth,
    LAYER_PAD_X * 2 +
      maxModulesInLayer * moduleWidth +
      Math.max(0, maxModulesInLayer - 1) * MODULE_GAP_X
  );

  const placedLayers: PlacedLayerZone[] = [];
  const allPlacedModules: PlacedModule[] = [];
  const moduleRects = new Map<string, Rect>();
  const typeRects = new Map<string, Rect>();

  const sidePad = showTypes && types.length > 0 ? CANVAS_PAD_X + 72 : CANVAS_PAD_X;
  let cursorY = CANVAS_PAD_Y;

  for (const layer of activeLayers) {
    const layerModules = byLayer.get(layer) ?? [];

    // Compute per-module height (uniform within a layer row for visual balance)
    let rowModuleHeight = MODULE_H_COMPACT;
    if (showTypes && types.length > 0) {
      for (const m of layerModules) {
        const modTypes = typesByModule.get(m.id) ?? [];
        if (modTypes.length > 0) {
          const h =
            MODULE_HEADER_H +
            modTypes.length * TYPE_H +
            Math.max(0, modTypes.length - 1) * TYPE_GAP_Y +
            TYPE_PAD_BOTTOM;
          rowModuleHeight = Math.max(rowModuleHeight, h);
        }
      }
    }

    const zoneHeight = LAYER_PAD_TOP + rowModuleHeight + LAYER_PAD_BOTTOM;
    const zoneRect: Rect = {
      x: sidePad,
      y: cursorY,
      w: zoneWidth,
      h: zoneHeight,
    };

    const rowContentW =
      layerModules.length * moduleWidth + Math.max(0, layerModules.length - 1) * MODULE_GAP_X;
    const startX = zoneRect.x + (zoneWidth - rowContentW) / 2;

    const placedModulesInLayer: PlacedModule[] = [];

    layerModules.forEach((mod, idx) => {
      const mx = Math.round(startX + idx * (moduleWidth + MODULE_GAP_X));
      const my = Math.round(zoneRect.y + LAYER_PAD_TOP);
      const mRect: Rect = { x: mx, y: my, w: moduleWidth, h: rowModuleHeight };
      moduleRects.set(mod.id, mRect);

      const placedTypes: PlacedType[] = [];
      if (showTypes && types.length > 0) {
        const modTypes = typesByModule.get(mod.id) ?? [];
        modTypes.forEach((t, tIdx) => {
          const tRect: Rect = {
            x: mx + TYPE_PAD_X,
            y: my + MODULE_HEADER_H + tIdx * (TYPE_H + TYPE_GAP_Y),
            w: moduleWidth - TYPE_PAD_X * 2,
            h: TYPE_H,
          };
          placedTypes.push({ typeInfo: t, rect: tRect });
          typeRects.set(t.id, tRect);
        });
      }

      const pm: PlacedModule = {
        module: mod,
        layer,
        rect: mRect,
        types: placedTypes,
      };
      placedModulesInLayer.push(pm);
      allPlacedModules.push(pm);
    });

    placedLayers.push({
      layer,
      rect: zoneRect,
      modules: placedModulesInLayer,
    });

    cursorY += zoneHeight + LAYER_GAP_Y;
  }

  const placedEdges: PlacedDrilldownEdge[] = [];
  const useTypeEdges = showTypes && typeEdges.length > 0 && typeRects.size > 0;

  if (useTypeEdges) {
    typeEdges.forEach((e, idx) => {
      const fromRect = typeRects.get(e.from);
      const toRect = typeRects.get(e.to);
      if (!fromRect || !toRect) return;
      placedEdges.push({
        id: `type-edge:${e.from}->${e.to}:${idx}`,
        from: e.from,
        to: e.to,
        fromRect,
        toRect,
        kind: "type",
      });
    });
  } else {
    edges.forEach((e, idx) => {
      const fromRect = moduleRects.get(e.from);
      const toRect = moduleRects.get(e.to);
      if (!fromRect || !toRect) return;
      placedEdges.push({
        id: `mod-edge:${e.from}->${e.to}:${idx}`,
        from: e.from,
        to: e.to,
        fromRect,
        toRect,
        kind: "module",
      });
    });
  }

  const canvasWidth = Math.round(zoneWidth + sidePad * 2);
  const canvasHeight = Math.round(Math.max(360, cursorY - LAYER_GAP_Y + CANVAS_PAD_Y));

  return {
    layers: placedLayers,
    modules: allPlacedModules,
    edges: placedEdges,
    canvasWidth,
    canvasHeight,
  };
}
