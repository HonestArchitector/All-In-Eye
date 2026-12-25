import { foldContainerResources, type FoldedGroup } from "../domain/folding.ts";
import type {
  Container,
  ContainerKind,
  Edge,
  NodePosition,
  Resource,
  Service,
  Topology,
} from "../domain/types";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedService {
  service: Service;
  rect: Rect;
}

export interface PlacedResource {
  id: string;
  label: string;
  kind: "resource" | "folded";
  resource?: Resource;
  foldedGroup?: FoldedGroup;
  rect: Rect;
  /** Column index inside its container (0 = leftmost). */
  col: number;
  /** Total columns in its container row. */
  cols: number;
}

export interface PlacedContainer {
  container: Container;
  rect: Rect;
  items: PlacedResource[];
}

export interface PlacedEdge {
  edge: Edge;
  fromId: string;
  toId: string;
  fromRect: Rect;
  toRect: Rect;
}

export interface AtlasLayoutResult {
  services: PlacedService[];
  containers: PlacedContainer[];
  edges: PlacedEdge[];
  nodeRects: Map<string, Rect>;
  canvasWidth: number;
  canvasHeight: number;
}

const SERVICE_W = 240;
const SERVICE_H = 86;
const SERVICE_GAP_Y = 76;
const CANVAS_PAD_Y = 72;
const RESOURCE_W = 184;
const RESOURCE_MAX_W = 256;
const RESOURCE_H = 46;
const RESOURCE_GAP_X = 24;
const RESOURCE_GAP_Y = 16;
const CONTAINER_PAD_X = 26;
const CONTAINER_PAD_TOP = 50;
const CONTAINER_PAD_BOTTOM = 24;
const CONTAINER_GAP_Y = 84;
const EMPTY_CONTAINER_W = 240;
const EMPTY_CONTAINER_H = 52;
const EMPTY_CONTAINER_SNAP_RADIUS = 32;
const EMPTY_CONTAINER_MIN_GAP_Y = 48;
const LEFT_X = 156;
const GAP_SIDE_TO_CENTER = 144;

function computeContainerResourceWidth(labels: readonly string[]): number {
  const longest = labels.reduce((m, s) => Math.max(m, s.length), 0);
  const needed = Math.ceil((longest * 7.2 + 56) / 4) * 4;
  return Math.min(RESOURCE_MAX_W, Math.max(RESOURCE_W, needed));
}

const KIND_ORDER: Record<ContainerKind, number> = {
  redis: 0,
  kafka: 1,
  rabbitmq: 2,
  postgres: 3,
  mysql: 4,
  mongodb: 5,
  http: 6,
  other: 7,
};

/**
 * Computes a deterministic, clean architecture layout:
 * - Services are distributed across left and right columns first so their sides are known.
 * - Resources inside each container are sorted by the horizontal affinity of their connected
 *   services (left-connected resources on the left, shared in the middle, right-connected on the right)
 *   so arrows never cross through sibling resource tiles.
 * - Infrastructure containers are stacked vertically in the center column.
 */
export function computeStyle2Layout(
  topo: Topology,
  savedPositions: Record<string, NodePosition>,
  expandedGroups: ReadonlySet<string>
): AtlasLayoutResult {
  const nodeRects = new Map<string, Rect>();
  const redirectMap = new Map<string, string>();
  const serviceNameById = new Map(topo.services.map((s) => [s.id, s.name]));

  // Pre-assign services to left (-1) or right (+1) side so container resources
  // can be ordered to match the side of their connected services (prevents crossed arrows).
  const leftServices: Service[] = [];
  const rightServices: Service[] = [];
  const serviceSide = new Map<string, number>();

  topo.services.forEach((svc, index) => {
    if (index % 2 === 0) {
      leftServices.push(svc);
      serviceSide.set(svc.id, -1);
    } else {
      rightServices.push(svc);
      serviceSide.set(svc.id, 1);
    }
  });

  // Compute horizontal affinity for every resource based on connected services.
  const resourceAffinity = new Map<string, number>();
  const resourceConnSides = new Map<string, number[]>();
  for (const edge of topo.edges) {
    const fromSide = serviceSide.get(edge.from);
    const toSide = serviceSide.get(edge.to);
    if (fromSide !== undefined) {
      const list = resourceConnSides.get(edge.to) ?? [];
      list.push(fromSide);
      resourceConnSides.set(edge.to, list);
    }
    if (toSide !== undefined) {
      const list = resourceConnSides.get(edge.from) ?? [];
      list.push(toSide);
      resourceConnSides.set(edge.from, list);
    }
  }
  for (const [resId, sides] of resourceConnSides.entries()) {
    const avg = sides.reduce((acc, s) => acc + s, 0) / sides.length;
    resourceAffinity.set(resId, avg);
  }

  // Sort containers cleanly: Cache -> Brokers -> Databases -> Other
  const sortedContainers = [...topo.containers].sort((a, b) => {
    const diff = (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });

  // 1. Lay out infrastructure containers in the center column
  const centerX = LEFT_X + SERVICE_W + GAP_SIDE_TO_CENTER;
  let cursorY = 60;
  let maxContainerW = 400;

  const placedContainers: PlacedContainer[] = [];

  for (const container of sortedContainers) {
    const folded = foldContainerResources(container, expandedGroups);
    for (const [k, v] of folded.redirectMap.entries()) {
      redirectMap.set(k, v);
    }

    // Sort visible resources by horizontal affinity (-1 left -> 0 shared -> +1 right)
    const sortedVisible = [...folded.visibleResources].sort((a, b) => {
      const affA = resourceAffinity.get(a.id) ?? 0;
      const affB = resourceAffinity.get(b.id) ?? 0;
      if (Math.abs(affA - affB) > 0.01) return affA - affB;
      return a.name.localeCompare(b.name);
    });

    const sortedFolded = [...folded.foldedGroups].sort((a, b) => {
      const affA = serviceSide.get(a.ownerServiceId) ?? 0;
      const affB = serviceSide.get(b.ownerServiceId) ?? 0;
      if (affA !== affB) return affA - affB;
      return a.ownerServiceId.localeCompare(b.ownerServiceId);
    });

    const foldedLabels = sortedFolded.map((g) => {
      const ownerName = serviceNameById.get(g.ownerServiceId) ?? g.ownerServiceId;
      return `${ownerName} (+${g.count})`;
    });
    const resW = computeContainerResourceWidth([
      ...sortedVisible.map((r) => r.name),
      ...foldedLabels,
    ]);

    const totalItems = sortedVisible.length + sortedFolded.length;
    const cols = totalItems <= 1 ? 1 : totalItems <= 4 ? 2 : 3;
    const rows = Math.max(1, Math.ceil(totalItems / cols));

    const contentW = cols * resW + Math.max(0, cols - 1) * RESOURCE_GAP_X;
    const w = totalItems === 0 ? EMPTY_CONTAINER_W : Math.max(320, contentW + CONTAINER_PAD_X * 2);
    const h =
      totalItems === 0
        ? EMPTY_CONTAINER_H
        : CONTAINER_PAD_TOP +
          rows * RESOURCE_H +
          Math.max(0, rows - 1) * RESOURCE_GAP_Y +
          CONTAINER_PAD_BOTTOM;

    maxContainerW = Math.max(maxContainerW, w);

    const saved = savedPositions[container.id];
    const cx = saved ? saved.x : centerX;
    const cy = saved ? saved.y : cursorY;

    const containerRect: Rect = { x: cx, y: cy, w, h };
    nodeRects.set(container.id, containerRect);

    const items: PlacedResource[] = [];
    const innerStartX = cx + (w - contentW) / 2;

    let idx = 0;
    for (const r of sortedVisible) {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const rect: Rect = {
        x: innerStartX + col * (resW + RESOURCE_GAP_X),
        y: cy + CONTAINER_PAD_TOP + row * (RESOURCE_H + RESOURCE_GAP_Y),
        w: resW,
        h: RESOURCE_H,
      };
      items.push({ id: r.id, label: r.name, kind: "resource", resource: r, rect, col, cols });
      nodeRects.set(r.id, rect);
      idx++;
    }

    for (let fIdx = 0; fIdx < sortedFolded.length; fIdx++) {
      const g = sortedFolded[fIdx];
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const rect: Rect = {
        x: innerStartX + col * (resW + RESOURCE_GAP_X),
        y: cy + CONTAINER_PAD_TOP + row * (RESOURCE_H + RESOURCE_GAP_Y),
        w: resW,
        h: RESOURCE_H,
      };
      items.push({
        id: g.id,
        label: foldedLabels[fIdx],
        kind: "folded",
        foldedGroup: g,
        rect,
        col,
        cols,
      });
      nodeRects.set(g.id, rect);
      idx++;
    }

    placedContainers.push({ container, rect: containerRect, items });
    if (!saved) {
      cursorY += h + CONTAINER_GAP_Y;
    }
  }

  // Center containers horizontally around the widest container when no custom X is set
  const centerAxis = centerX + maxContainerW / 2;
  for (const pc of placedContainers) {
    if (!savedPositions[pc.container.id]) {
      const dx = centerAxis - (pc.rect.x + pc.rect.w / 2);
      if (Math.abs(dx) > 0.5) {
        pc.rect.x += dx;
        nodeRects.set(pc.container.id, pc.rect);
        for (const item of pc.items) {
          item.rect.x += dx;
          nodeRects.set(item.id, item.rect);
        }
      }
    }
  }

  // 2. Lay out custom services on left and right sides with generous vertical & horizontal breathing room
  const leftX = LEFT_X;
  const rightX = centerX + maxContainerW + GAP_SIDE_TO_CENTER;
  const maxColCount = Math.max(leftServices.length, rightServices.length);
  const maxServiceColH =
    maxColCount > 0 ? maxColCount * SERVICE_H + Math.max(0, maxColCount - 1) * SERVICE_GAP_Y : 0;
  const containersStackH = placedContainers.length > 0 ? cursorY - CONTAINER_GAP_Y - 60 : 0;
  const totalHeight = Math.max(
    520,
    maxServiceColH + CANVAS_PAD_Y * 2,
    containersStackH + CANVAS_PAD_Y * 2
  );

  // Vertically center unpinned infrastructure containers inside totalHeight for balanced whitespace
  const hasAnyPinnedContainer = placedContainers.some((pc) => Boolean(savedPositions[pc.container.id]));
  if (placedContainers.length > 0 && !hasAnyPinnedContainer) {
    const shiftY = Math.round((totalHeight - containersStackH) / 2) - 60;
    if (Math.abs(shiftY) > 10) {
      for (const pc of placedContainers) {
        pc.rect.y += shiftY;
        nodeRects.set(pc.container.id, pc.rect);
        for (const item of pc.items) {
          item.rect.y += shiftY;
          nodeRects.set(item.id, item.rect);
        }
      }
    }
  }

  // Identify shared resources (connected to 2+ distinct services)
  const resourceServicePeers = new Map<string, Set<string>>();
  for (const e of topo.edges) {
    const fromIsSvc = serviceSide.has(e.from);
    const toIsSvc = serviceSide.has(e.to);
    if (fromIsSvc && !toIsSvc) {
      const set = resourceServicePeers.get(e.to) ?? new Set<string>();
      set.add(e.from);
      resourceServicePeers.set(e.to, set);
    } else if (toIsSvc && !fromIsSvc) {
      const set = resourceServicePeers.get(e.from) ?? new Set<string>();
      set.add(e.to);
      resourceServicePeers.set(e.from, set);
    }
  }

  const placedServices: PlacedService[] = [];
  const placeColumn = (list: Service[], x: number) => {
    if (list.length === 1) {
      const svc = list[0];
      const saved = savedPositions[svc.id];
      let targetCenterY = totalHeight / 2;

      const sharedYs: number[] = [];
      const connectedYs: number[] = [];
      for (const e of topo.edges) {
        const peerId = e.from === svc.id ? e.to : e.to === svc.id ? e.from : null;
        if (!peerId) continue;
        const resolved = redirectMap.get(peerId) ?? peerId;
        const r = nodeRects.get(resolved);
        if (!r) continue;
        const cy = r.y + r.h / 2;
        connectedYs.push(cy);
        if ((resourceServicePeers.get(peerId)?.size ?? 0) >= 2) {
          sharedYs.push(cy);
        }
      }

      if (sharedYs.length > 0) {
        sharedYs.sort((a, b) => a - b);
        targetCenterY = sharedYs[Math.floor((sharedYs.length - 1) / 2)];
      } else if (connectedYs.length > 0) {
        connectedYs.sort((a, b) => a - b);
        targetCenterY = connectedYs[Math.floor((connectedYs.length - 1) / 2)];
      }

      const rect: Rect = {
        x: saved ? saved.x : x,
        y: saved ? saved.y : Math.round(targetCenterY - SERVICE_H / 2),
        w: SERVICE_W,
        h: SERVICE_H,
      };
      placedServices.push({ service: svc, rect });
      nodeRects.set(svc.id, rect);
      return;
    }

    const colH = list.length * SERVICE_H + (list.length - 1) * SERVICE_GAP_Y;
    const startY = Math.round((totalHeight - colH) / 2);
    list.forEach((svc, i) => {
      const saved = savedPositions[svc.id];
      const rect: Rect = {
        x: saved ? saved.x : x,
        y: saved ? saved.y : startY + i * (SERVICE_H + SERVICE_GAP_Y),
        w: SERVICE_W,
        h: SERVICE_H,
      };
      placedServices.push({ service: svc, rect });
      nodeRects.set(svc.id, rect);
    });
  };

  placeColumn(leftServices, leftX);
  placeColumn(rightServices, rightX);

  // Pass 1: Snap empty unpinned containers onto a nearby service row centerline
  // (preferring rows containing connected services) so straight links stay aligned.
  for (const pc of placedContainers) {
    if (pc.items.length !== 0 || savedPositions[pc.container.id]) continue;
    const midY = pc.rect.y + pc.rect.h / 2;

    const connectedServiceIds = new Set<string>();
    for (const e of topo.edges) {
      const fromId = redirectMap.get(e.from) ?? e.from;
      const toId = redirectMap.get(e.to) ?? e.to;
      if (fromId === pc.container.id && serviceSide.has(toId)) {
        connectedServiceIds.add(toId);
      } else if (toId === pc.container.id && serviceSide.has(fromId)) {
        connectedServiceIds.add(fromId);
      }
    }

    const connectedRowCys = new Set<number>();
    const allRowCys = new Set<number>();
    for (const s of placedServices) {
      const cy = s.rect.y + s.rect.h / 2;
      if (Math.abs(midY - cy) <= EMPTY_CONTAINER_SNAP_RADIUS) {
        allRowCys.add(cy);
        if (connectedServiceIds.has(s.service.id)) {
          connectedRowCys.add(cy);
        }
      }
    }

    const candidates = connectedRowCys.size > 0 ? connectedRowCys : allRowCys;
    if (candidates.size === 0) continue;

    let targetCy = Number.POSITIVE_INFINITY;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const cy of candidates) {
      const dist = Math.abs(midY - cy);
      if (dist < bestDist - 0.001 || (Math.abs(dist - bestDist) <= 0.001 && cy < targetCy)) {
        bestDist = dist;
        targetCy = cy;
      }
    }

    const newY = Math.round(targetCy - pc.rect.h / 2);
    if (Math.abs(newY - pc.rect.y) < 1) continue;
    if (newY < CANVAS_PAD_Y || newY + pc.rect.h > totalHeight - CANVAS_PAD_Y) continue;

    let blocked = false;
    for (const other of placedContainers) {
      if (other === pc) continue;
      const gap =
        newY >= other.rect.y + other.rect.h
          ? newY - (other.rect.y + other.rect.h)
          : other.rect.y >= newY + pc.rect.h
            ? other.rect.y - (newY + pc.rect.h)
            : -1;
      if (gap < EMPTY_CONTAINER_MIN_GAP_Y) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    pc.rect.y = newY;
    nodeRects.set(pc.container.id, pc.rect);
  }

  // 3. Resolve & deduplicate edges (handling folded resource redirects)
  const seenPairs = new Set<string>();
  const placedEdges: PlacedEdge[] = [];

  for (const edge of topo.edges) {
    const fromId = redirectMap.get(edge.from) ?? edge.from;
    const toId = redirectMap.get(edge.to) ?? edge.to;
    const dedupeKey = `${fromId}->${toId}`;
    if (seenPairs.has(dedupeKey)) {
      continue;
    }
    const fromRect = nodeRects.get(fromId);
    const toRect = nodeRects.get(toId);
    if (!fromRect || !toRect) {
      continue;
    }
    seenPairs.add(dedupeKey);
    placedEdges.push({ edge, fromId, toId, fromRect, toRect });
  }

  // Compute symmetric bounding canvas size
  let maxX = rightX + SERVICE_W + LEFT_X;
  let maxY = totalHeight;
  for (const rect of nodeRects.values()) {
    maxX = Math.max(maxX, rect.x + rect.w + LEFT_X);
    maxY = Math.max(maxY, rect.y + rect.h + CANVAS_PAD_Y);
  }

  return {
    services: placedServices,
    containers: placedContainers,
    edges: placedEdges,
    nodeRects,
    canvasWidth: Math.round(maxX),
    canvasHeight: Math.round(maxY),
  };
}
