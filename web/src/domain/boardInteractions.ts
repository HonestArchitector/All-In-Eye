import type { DraftContainer, DraftNode, DraftOverlay } from "./types.ts";

export interface SimpleRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DRAFT_NODE_W = 164;
export const DRAFT_NODE_H = 56;
export const MIN_CONTAINER_W = 180;
export const MIN_CONTAINER_H = 96;
export const CONTAINER_PAD = 12;

/**
 * Returns the smallest (by area) draft container whose bounds contain (centerX, centerY).
 */
export function findContainingDraftContainer(
  centerX: number,
  centerY: number,
  containers: DraftContainer[]
): DraftContainer | undefined {
  let best: DraftContainer | undefined;
  let bestArea = Infinity;
  for (const c of containers) {
    if (centerX >= c.x && centerX <= c.x + c.w && centerY >= c.y && centerY <= c.y + c.h) {
      const area = Math.max(0, c.w) * Math.max(0, c.h);
      if (area < bestArea) {
        bestArea = area;
        best = c;
      }
    }
  }
  return best;
}

/**
 * Determines the new containerId when a draft node is dropped.
 * Non-service nodes reparent into the smallest enclosing container (expanding it if the
 * node extends past the right/bottom padding), or detach when dropped outside all containers.
 * Service nodes keep their existing containerId unchanged.
 */
export function resolveReparentOnDrop(
  node: DraftNode,
  containers: DraftContainer[]
): { containerId: string | undefined; expandedContainer?: DraftContainer } {
  if (node.kind === "service") {
    return { containerId: node.containerId };
  }
  const centerX = node.x + DRAFT_NODE_W / 2;
  const centerY = node.y + DRAFT_NODE_H / 2;
  const hit = findContainingDraftContainer(centerX, centerY, containers);
  if (!hit) {
    return { containerId: undefined };
  }
  const neededW = Math.max(hit.w, Math.round(node.x + DRAFT_NODE_W + CONTAINER_PAD - hit.x));
  const neededH = Math.max(hit.h, Math.round(node.y + DRAFT_NODE_H + CONTAINER_PAD - hit.y));
  if (neededW > hit.w || neededH > hit.h) {
    return {
      containerId: hit.id,
      expandedContainer: { ...hit, w: neededW, h: neededH },
    };
  }
  return { containerId: hit.id };
}

/**
 * Computes minimum allowed dimensions when resizing a draft container so child nodes
 * are not clipped.
 */
export function computeMinContainerSize(
  container: DraftContainer,
  nodes: DraftNode[]
): { minW: number; minH: number } {
  let minW = MIN_CONTAINER_W;
  let minH = MIN_CONTAINER_H;
  for (const n of nodes) {
    if (n.containerId !== container.id) continue;
    const reqW = Math.ceil(n.x + DRAFT_NODE_W + CONTAINER_PAD - container.x);
    const reqH = Math.ceil(n.y + DRAFT_NODE_H + CONTAINER_PAD - container.y);
    if (reqW > minW) minW = reqW;
    if (reqH > minH) minH = reqH;
  }
  return { minW, minH };
}

/**
 * Returns IDs of all items whose rectangles intersect the normalized marquee rectangle.
 */
export function findItemsInMarquee(
  marquee: SimpleRect,
  items: Array<{ id: string; rect: SimpleRect }>
): string[] {
  const mx1 = marquee.w >= 0 ? marquee.x : marquee.x + marquee.w;
  const my1 = marquee.h >= 0 ? marquee.y : marquee.y + marquee.h;
  const mx2 = mx1 + Math.abs(marquee.w);
  const my2 = my1 + Math.abs(marquee.h);

  const ids: string[] = [];
  for (const item of items) {
    const r = item.rect;
    if (r.x <= mx2 && r.x + r.w >= mx1 && r.y <= my2 && r.y + r.h >= my1) {
      ids.push(item.id);
    }
  }
  return ids;
}

/**
 * Returns services and resources whose center points fall inside the given rectangle.
 */
export function resolveTeamMembersInRect(
  rect: SimpleRect,
  serviceRects: Map<string, SimpleRect>,
  resourceRects: Map<string, SimpleRect>
): { serviceIds: string[]; resourceIds: string[] } {
  const x1 = rect.w >= 0 ? rect.x : rect.x + rect.w;
  const y1 = rect.h >= 0 ? rect.y : rect.y + rect.h;
  const x2 = x1 + Math.abs(rect.w);
  const y2 = y1 + Math.abs(rect.h);

  const serviceIds: string[] = [];
  for (const [id, r] of serviceRects.entries()) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    if (cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2) {
      serviceIds.push(id);
    }
  }

  const resourceIds: string[] = [];
  for (const [id, r] of resourceRects.entries()) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    if (cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2) {
      resourceIds.push(id);
    }
  }

  return { serviceIds, resourceIds };
}

/**
 * Moves all selected draft containers, nodes, and notes by (dx, dy) without double-moving
 * child nodes whose parent container is also selected (and moving children of selected
 * containers even when the child wasn't individually selected).
 */
export function applyBulkMoveToBoard(
  board: DraftOverlay,
  selectedIds: Set<string>,
  dx: number,
  dy: number
): DraftOverlay {
  if (selectedIds.size === 0 || (dx === 0 && dy === 0)) return board;

  const movedContainerIds = new Set<string>();
  const addedContainers = (board.addedContainers ?? []).map((c) => {
    if (!selectedIds.has(c.id)) return c;
    movedContainerIds.add(c.id);
    return { ...c, x: c.x + dx, y: c.y + dy };
  });

  const addedNodes = board.addedNodes.map((n) => {
    const movedViaParent = Boolean(n.containerId && movedContainerIds.has(n.containerId));
    const movedDirectly = selectedIds.has(n.id);
    if (!movedViaParent && !movedDirectly) return n;
    return { ...n, x: n.x + dx, y: n.y + dy };
  });

  const notes = board.notes.map((n) => {
    if (!selectedIds.has(n.id)) return n;
    return { ...n, x: n.x + dx, y: n.y + dy };
  });

  return {
    ...board,
    addedContainers,
    addedNodes,
    notes,
  };
}

/**
 * Removes all selected draft containers (detaching orphaned child nodes), nodes, notes,
 * and any draft edges connected to removed items.
 */
export function applyBulkDeleteToBoard(
  board: DraftOverlay,
  selectedIds: Set<string>
): DraftOverlay {
  if (selectedIds.size === 0) return board;

  const removedIds = new Set<string>();
  const removedContainerIds = new Set<string>();

  const addedContainers = (board.addedContainers ?? []).filter((c) => {
    if (selectedIds.has(c.id)) {
      removedIds.add(c.id);
      removedContainerIds.add(c.id);
      return false;
    }
    return true;
  });

  const addedNodes = board.addedNodes
    .filter((n) => {
      if (selectedIds.has(n.id)) {
        removedIds.add(n.id);
        return false;
      }
      return true;
    })
    .map((n) =>
      n.containerId && removedContainerIds.has(n.containerId)
        ? { ...n, containerId: undefined }
        : n
    );

  const notes = board.notes.filter((n) => {
    if (selectedIds.has(n.id)) {
      removedIds.add(n.id);
      return false;
    }
    return true;
  });

  const addedEdges = board.addedEdges.filter(
    (e) => !removedIds.has(e.from) && !removedIds.has(e.to) && !selectedIds.has(e.id)
  );

  return {
    ...board,
    addedContainers,
    addedNodes,
    notes,
    addedEdges,
  };
}
