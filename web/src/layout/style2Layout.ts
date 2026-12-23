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

const SERVICE_W = 212;
const SERVICE_H = 86;
const RESOURCE_W = 184;
const RESOURCE_H = 46;
const RESOURCE_GAP_X = 24;
const RESOURCE_GAP_Y = 16;
const CONTAINER_PAD_X = 26;
const CONTAINER_PAD_TOP = 50;
const CONTAINER_PAD_BOTTOM = 24;
const CONTAINER_GAP_Y = 44;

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
  const centerX = 340;
  let cursorY = 52;
  let maxContainerW = 380;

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

    const totalItems = sortedVisible.length + sortedFolded.length;
    const cols = totalItems <= 1 ? 1 : totalItems <= 4 ? 2 : 3;
    const rows = Math.max(1, Math.ceil(totalItems / cols));

    const contentW = cols * RESOURCE_W + Math.max(0, cols - 1) * RESOURCE_GAP_X;
    const w = Math.max(320, contentW + CONTAINER_PAD_X * 2);
    const h =
      totalItems === 0
        ? 96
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
        x: innerStartX + col * (RESOURCE_W + RESOURCE_GAP_X),
        y: cy + CONTAINER_PAD_TOP + row * (RESOURCE_H + RESOURCE_GAP_Y),
        w: RESOURCE_W,
        h: RESOURCE_H,
      };
      items.push({ id: r.id, label: r.name, kind: "resource", resource: r, rect, col, cols });
      nodeRects.set(r.id, rect);
      idx++;
    }

    for (const g of sortedFolded) {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const ownerName = serviceNameById.get(g.ownerServiceId) ?? g.ownerServiceId;
      const rect: Rect = {
        x: innerStartX + col * (RESOURCE_W + RESOURCE_GAP_X),
        y: cy + CONTAINER_PAD_TOP + row * (RESOURCE_H + RESOURCE_GAP_Y),
        w: RESOURCE_W,
        h: RESOURCE_H,
      };
      items.push({
        id: g.id,
        label: `${ownerName} (+${g.count})`,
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

  // 2. Lay out custom services on left and right sides, aligned vertically with their
  //    primary shared resource (e.g. Kafka Order 1) so cross-service flow arrows are dead straight!
  const leftX = 64;
  const rightX = centerX + maxContainerW + 116;
  const totalHeight = Math.max(460, cursorY);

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

    const step = totalHeight / (list.length + 1);
    list.forEach((svc, i) => {
      const saved = savedPositions[svc.id];
      const rect: Rect = {
        x: saved ? saved.x : x,
        y: saved ? saved.y : Math.round(step * (i + 1) - SERVICE_H / 2),
        w: SERVICE_W,
        h: SERVICE_H,
      };
      placedServices.push({ service: svc, rect });
      nodeRects.set(svc.id, rect);
    });
  };

  placeColumn(leftServices, leftX);
  placeColumn(rightServices, rightX);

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

  // Compute bounding canvas size
  let maxX = rightX + SERVICE_W + 80;
  let maxY = totalHeight + 60;
  for (const rect of nodeRects.values()) {
    maxX = Math.max(maxX, rect.x + rect.w + 80);
    maxY = Math.max(maxY, rect.y + rect.h + 80);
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
