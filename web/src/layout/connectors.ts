import type { Edge } from "../domain/types.ts";
import type { Rect } from "./style2Layout.ts";

export interface ConnectorGeometry {
  d: string;
  labelX: number;
  labelY: number;
}

interface Point {
  x: number;
  y: number;
}

const OBSTACLE_PAD = 4;
const CORRIDOR_MARGIN = 18;
const CORNER_RADIUS = 10;

function segmentHitsRect(a: Point, b: Point, r: Rect, pad = OBSTACLE_PAD): boolean {
  const left = r.x - pad;
  const right = r.x + r.w + pad;
  const top = r.y - pad;
  const bottom = r.y + r.h + pad;

  if (Math.abs(a.y - b.y) < 0.5) {
    // Horizontal segment
    const y = a.y;
    if (y <= top || y >= bottom) return false;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    return maxX > left && minX < right;
  }

  if (Math.abs(a.x - b.x) < 0.5) {
    // Vertical segment
    const x = a.x;
    if (x <= left || x >= right) return false;
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return maxY > top && minY < bottom;
  }

  return false;
}

function getHitObstacles(pts: readonly Point[], obstacles: readonly Rect[]): Rect[] {
  const hits: Rect[] = [];
  for (const r of obstacles) {
    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentHitsRect(pts[i], pts[i + 1], r)) {
        hits.push(r);
        break;
      }
    }
  }
  return hits;
}

function polylineLength(pts: readonly Point[]): number {
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    total += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y);
  }
  return total;
}

function simplifyPolyline(pts: readonly Point[]): Point[] {
  const deduped: Point[] = [];
  for (const p of pts) {
    const rounded = { x: Math.round(p.x), y: Math.round(p.y) };
    const prev = deduped[deduped.length - 1];
    if (!prev || prev.x !== rounded.x || prev.y !== rounded.y) {
      deduped.push(rounded);
    }
  }
  if (deduped.length <= 2) return deduped;

  const out: Point[] = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    const sameX = prev.x === curr.x && curr.x === next.x;
    const sameY = prev.y === curr.y && curr.y === next.y;
    if (!sameX && !sameY) {
      out.push(curr);
    }
  }
  out.push(deduped[deduped.length - 1]);
  return out;
}

function buildRoundedGeometry(rawPts: readonly Point[], radius = CORNER_RADIUS): ConnectorGeometry {
  const pts = simplifyPolyline(rawPts);
  if (pts.length < 2) {
    const p = pts[0] ?? { x: 0, y: 0 };
    return { d: `M ${p.x} ${p.y}`, labelX: p.x, labelY: p.y };
  }

  // Pick the longest clear segment for label placement (slight preference for horizontal segments).
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const isHoriz = a.y === b.y;
    const score = len * (isHoriz ? 1.15 : 1);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const labelX = Math.round((pts[bestIdx].x + pts[bestIdx + 1].x) / 2);
  const labelY = Math.round((pts[bestIdx].y + pts[bestIdx + 1].y) / 2);

  if (pts.length === 2) {
    return {
      d: `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`,
      labelX,
      labelY,
    };
  }

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.abs(dx1) + Math.abs(dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.abs(dx2) + Math.abs(dy2);

    const r = Math.min(radius, Math.floor(len1 / 2), Math.floor(len2 / 2));
    if (r < 2) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const ux1 = Math.sign(dx1);
    const uy1 = Math.sign(dy1);
    const ux2 = Math.sign(dx2);
    const uy2 = Math.sign(dy2);

    const beforeX = curr.x - ux1 * r;
    const beforeY = curr.y - uy1 * r;
    const afterX = curr.x + ux2 * r;
    const afterY = curr.y + uy2 * r;

    d += ` L ${beforeX} ${beforeY} Q ${curr.x} ${curr.y} ${afterX} ${afterY}`;
  }

  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return { d, labelX, labelY };
}

/**
 * Computes strictly straight or clean 90-degree orthogonal connector paths with obstacle avoidance.
 * - Uses a straight line when aligned and clear of obstacles.
 * - Prefers clean 1-elbow routes (Resource->Service exits side first; Service->Resource travels side lane).
 * - Automatically detours around any intervening sibling tiles or containers via the nearest clear corridor.
 */
export function computeConnectorGeometry(
  from: Rect,
  to: Rect,
  fromIsResource: boolean,
  obstacles: readonly Rect[] = []
): ConnectorGeometry {
  const fromCx = Math.round(from.x + from.w / 2);
  const fromCy = Math.round(from.y + from.h / 2);
  const toCx = Math.round(to.x + to.w / 2);
  const toCy = Math.round(to.y + to.h / 2);

  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  // Build ordered primary candidates (straight or 1-elbow).
  const primaryCandidates: Point[][] = [];

  if (Math.abs(dy) <= 24) {
    const x1 = dx >= 0 ? from.x + from.w : from.x;
    const x2 = dx >= 0 ? to.x : to.x + to.w;
    const y = Math.round((fromCy + toCy) / 2);
    primaryCandidates.push([
      { x: x1, y },
      { x: x2, y },
    ]);
  } else if (Math.abs(dx) <= 24) {
    const x = Math.round((fromCx + toCx) / 2);
    const y1 = dy > 0 ? from.y + from.h : from.y;
    const y2 = dy > 0 ? to.y : to.y + to.h;
    primaryCandidates.push([
      { x, y: y1 },
      { x, y: y2 },
    ]);
  } else {
    const hThenV: Point[] = [
      { x: dx >= 0 ? from.x + from.w : from.x, y: fromCy },
      { x: toCx, y: fromCy },
      { x: toCx, y: dy > 0 ? to.y : to.y + to.h },
    ];
    const vThenH: Point[] = [
      { x: fromCx, y: dy > 0 ? from.y + from.h : from.y },
      { x: fromCx, y: toCy },
      { x: dx >= 0 ? to.x : to.x + to.w, y: toCy },
    ];
    if (fromIsResource) {
      primaryCandidates.push(hThenV, vThenH);
    } else {
      primaryCandidates.push(vThenH, hThenV);
    }
  }

  // Fast path: pick the first primary candidate that clears all obstacles.
  let firstHits: Rect[] = [];
  for (let i = 0; i < primaryCandidates.length; i++) {
    const cand = primaryCandidates[i];
    const hits = obstacles.length > 0 ? getHitObstacles(cand, obstacles) : [];
    if (hits.length === 0) {
      return buildRoundedGeometry(cand);
    }
    if (i === 0) {
      firstHits = hits;
    }
  }

  // Detour candidates around the bounding box of blocking obstacles, plus
  // guaranteed-clear global outer corridors so connectors never cut through cards.
  const blockMinX = Math.min(...firstHits.map((r) => r.x));
  const blockMaxX = Math.max(...firstHits.map((r) => r.x + r.w));
  const blockMinY = Math.min(...firstHits.map((r) => r.y));
  const blockMaxY = Math.max(...firstHits.map((r) => r.y + r.h));

  const allMinY = obstacles.length > 0 ? Math.min(blockMinY, ...obstacles.map((r) => r.y)) : blockMinY;
  const allMaxY = obstacles.length > 0 ? Math.max(blockMaxY, ...obstacles.map((r) => r.y + r.h)) : blockMaxY;
  const allMinX = obstacles.length > 0 ? Math.min(blockMinX, ...obstacles.map((r) => r.x)) : blockMinX;
  const allMaxX = obstacles.length > 0 ? Math.max(blockMaxX, ...obstacles.map((r) => r.x + r.w)) : blockMaxX;

  const topCorridorY = Math.round(Math.min(blockMinY, from.y, to.y) - CORRIDOR_MARGIN);
  const bottomCorridorY = Math.round(Math.max(blockMaxY, from.y + from.h, to.y + to.h) + CORRIDOR_MARGIN);
  const tightAboveBlockY = Math.round(blockMinY - CORRIDOR_MARGIN);
  const tightBelowBlockY = Math.round(blockMaxY + CORRIDOR_MARGIN);
  const globalTopY = Math.round(Math.min(allMinY, from.y, to.y) - CORRIDOR_MARGIN - 8);
  const globalBottomY = Math.round(Math.max(allMaxY, from.y + from.h, to.y + to.h) + CORRIDOR_MARGIN + 8);

  const leftCorridorX = Math.round(Math.min(blockMinX, from.x, to.x) - CORRIDOR_MARGIN);
  const rightCorridorX = Math.round(Math.max(blockMaxX, from.x + from.w, to.x + to.w) + CORRIDOR_MARGIN);
  const tightLeftBlockX = Math.round(blockMinX - CORRIDOR_MARGIN);
  const tightRightBlockX = Math.round(blockMaxX + CORRIDOR_MARGIN);
  const globalLeftX = Math.round(Math.min(allMinX, from.x, to.x) - CORRIDOR_MARGIN - 8);
  const globalRightX = Math.round(Math.max(allMaxX, from.x + from.w, to.x + to.w) + CORRIDOR_MARGIN + 8);

  const detours: Point[][] = [];

  for (const cy of [tightAboveBlockY, tightBelowBlockY, topCorridorY, bottomCorridorY, globalTopY, globalBottomY]) {
    const fromExitY = cy < fromCy ? from.y : from.y + from.h;
    const toEnterY = cy < toCy ? to.y : to.y + to.h;
    detours.push([
      { x: fromCx, y: fromExitY },
      { x: fromCx, y: cy },
      { x: toCx, y: cy },
      { x: toCx, y: toEnterY },
    ]);
  }

  for (const cx of [tightLeftBlockX, tightRightBlockX, leftCorridorX, rightCorridorX, globalLeftX, globalRightX]) {
    const fromExitX = cx < fromCx ? from.x : from.x + from.w;
    const toEnterX = cx < toCx ? to.x : to.x + to.w;
    detours.push([
      { x: fromExitX, y: fromCy },
      { x: cx, y: fromCy },
      { x: cx, y: toCy },
      { x: toEnterX, y: toCy },
    ]);
  }

  let bestPts = primaryCandidates[0];
  let bestHitCount = firstHits.length;
  let bestLen = Number.POSITIVE_INFINITY;

  for (const cand of detours) {
    const hits = getHitObstacles(cand, obstacles);
    const len = polylineLength(cand);
    if (hits.length < bestHitCount || (hits.length === bestHitCount && len < bestLen)) {
      bestHitCount = hits.length;
      bestLen = len;
      bestPts = cand;
    }
  }

  return buildRoundedGeometry(bestPts);
}

export function formatEdgeBadge(edge: Pick<Edge, "kind" | "operations">): string | null {
  if (!edge.operations || edge.operations.length === 0) return null;
  if (edge.operations.length === 1) return edge.operations[0];
  if (edge.kind === "db") return "SQL";
  const joined = edge.operations.slice(0, 2).join("/");
  return joined.length <= 11 ? joined : edge.operations[0];
}

/**
 * Pure helper: decides whether edge operation pills should be shown by default
 * (compact graphs <= 16 edges) or only on hover/selection (dense graphs > 16 edges).
 */
export function shouldShowEdgeBadge(
  totalEdges: number,
  isHighlighted: boolean,
  isDimmed: boolean
): boolean {
  if (isDimmed) return false;
  if (isHighlighted) return true;
  return totalEdges <= 16;
}
