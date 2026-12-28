import type { Edge } from "../domain/types.ts";
import type { Rect } from "./style2Layout.ts";

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ConnectorRoutingOptions {
  preferredSide?: "left" | "right" | "top" | "bottom";
  outerClearance?: number;
}

export interface ConnectorGeometry {
  d: string;
  labelX: number;
  labelY: number;
  points: Point[];
  bounds: Bounds;
}

const OBSTACLE_PAD = 4;
const CORRIDOR_MARGIN = 18;
const MIN_ENDPOINT_STUB = 18;
const CORNER_RADIUS = 10;
const OUTER_RETURN_CLEARANCE = 72;
const LANE_STEP_H = 36;
const LANE_STEP_V = 28;
const COLLINEAR_MIN_GAP = 10;
const MAX_COLLINEAR_ITERS = 6;

export function segmentHitsRect(a: Point, b: Point, r: Rect, pad = OBSTACLE_PAD): boolean {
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

function hasOwnEndpointRectHit(candPts: readonly Point[], fromRect: Rect, toRect: Rect): boolean {
  const n = candPts.length;
  for (let j = 0; j < n - 1; j++) {
    if (j >= 1 && segmentHitsRect(candPts[j], candPts[j + 1], fromRect, 2)) return true;
    if (j <= n - 3 && segmentHitsRect(candPts[j], candPts[j + 1], toRect, 2)) return true;
  }
  return false;
}

function hasShortEndpointStub(pts: readonly Point[], minStub = MIN_ENDPOINT_STUB): boolean {
  const n = pts.length;
  if (n < 3) return false;
  const firstLen = Math.abs(pts[1].x - pts[0].x) + Math.abs(pts[1].y - pts[0].y);
  const lastLen = Math.abs(pts[n - 1].x - pts[n - 2].x) + Math.abs(pts[n - 1].y - pts[n - 2].y);
  return firstLen < minStub || lastLen < minStub;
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

function computeBounds(pts: readonly Point[]): Bounds {
  if (pts.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = pts[0].x;
  let minY = pts[0].y;
  let maxX = pts[0].x;
  let maxY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function buildRoundedGeometry(rawPts: readonly Point[], radius = CORNER_RADIUS): ConnectorGeometry {
  const pts = simplifyPolyline(rawPts);
  const bounds = computeBounds(pts);
  if (pts.length < 2) {
    const p = pts[0] ?? { x: 0, y: 0 };
    return { d: `M ${p.x} ${p.y}`, labelX: p.x, labelY: p.y, points: pts, bounds };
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
      points: pts,
      bounds,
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
  return { d, labelX, labelY, points: pts, bounds };
}

/**
 * Computes strictly straight or clean 90-degree orthogonal connector paths with obstacle avoidance.
 * - Uses an explicit outer return lane when requested via `options.preferredSide` + `options.outerClearance`.
 * - Uses a straight line when aligned and clear of obstacles.
 * - Prefers clean 1-elbow routes (Resource->Service exits side first; Service->Resource travels side lane).
 * - Automatically detours around any intervening sibling tiles or containers via the nearest clear corridor.
 */
export function computeConnectorGeometry(
  from: Rect,
  to: Rect,
  fromIsResource: boolean,
  obstacles: readonly Rect[] = [],
  options?: ConnectorRoutingOptions
): ConnectorGeometry {
  const fromCx = Math.round(from.x + from.w / 2);
  const fromCy = Math.round(from.y + from.h / 2);
  const toCx = Math.round(to.x + to.w / 2);
  const toCy = Math.round(to.y + to.h / 2);

  if (options?.preferredSide && options.outerClearance !== undefined && options.outerClearance > 0) {
    const clearance = options.outerClearance;
    const side = options.preferredSide;
    let cand: Point[];
    if (side === "left" || side === "right") {
      const bandMinX = Math.min(from.x, to.x) - OBSTACLE_PAD;
      const bandMaxX = Math.max(from.x + from.w, to.x + to.w) + OBSTACLE_PAD;
      const bandMinY = Math.min(fromCy, toCy) - OBSTACLE_PAD;
      const bandMaxY = Math.max(fromCy, toCy) + OBSTACLE_PAD;
      const spanObs = obstacles.filter(
        (r) =>
          r.x + r.w > bandMinX &&
          r.x < bandMaxX &&
          r.y + r.h > bandMinY &&
          r.y < bandMaxY
      );
      if (side === "left") {
        const baseMinX = Math.min(from.x, to.x, ...spanObs.map((r) => r.x));
        const laneX = Math.round(baseMinX - clearance);
        cand = [
          { x: from.x, y: fromCy },
          { x: laneX, y: fromCy },
          { x: laneX, y: toCy },
          { x: to.x, y: toCy },
        ];
      } else {
        const baseMaxX = Math.max(from.x + from.w, to.x + to.w, ...spanObs.map((r) => r.x + r.w));
        const laneX = Math.round(baseMaxX + clearance);
        cand = [
          { x: from.x + from.w, y: fromCy },
          { x: laneX, y: fromCy },
          { x: laneX, y: toCy },
          { x: to.x + to.w, y: toCy },
        ];
      }
    } else {
      const bandMinX = Math.min(fromCx, toCx) - OBSTACLE_PAD;
      const bandMaxX = Math.max(fromCx, toCx) + OBSTACLE_PAD;
      const bandMinY = Math.min(from.y, to.y) - OBSTACLE_PAD;
      const bandMaxY = Math.max(from.y + from.h, to.y + to.h) + OBSTACLE_PAD;
      const spanObs = obstacles.filter(
        (r) =>
          r.x + r.w > bandMinX &&
          r.x < bandMaxX &&
          r.y + r.h > bandMinY &&
          r.y < bandMaxY
      );
      if (side === "top") {
        const baseMinY = Math.min(from.y, to.y, ...spanObs.map((r) => r.y));
        const laneY = Math.round(baseMinY - clearance);
        cand = [
          { x: fromCx, y: from.y },
          { x: fromCx, y: laneY },
          { x: toCx, y: laneY },
          { x: toCx, y: to.y },
        ];
      } else {
        const baseMaxY = Math.max(from.y + from.h, to.y + to.h, ...spanObs.map((r) => r.y + r.h));
        const laneY = Math.round(baseMaxY + clearance);
        cand = [
          { x: fromCx, y: from.y + from.h },
          { x: fromCx, y: laneY },
          { x: toCx, y: laneY },
          { x: toCx, y: to.y + to.h },
        ];
      }
    }
    if (getHitObstacles(cand, obstacles).length === 0) {
      return buildRoundedGeometry(cand);
    }
  }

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

  // Fast path: pick the first primary candidate that clears all obstacles and keeps clean stubs.
  let firstHits: Rect[] = [];
  for (let i = 0; i < primaryCandidates.length; i++) {
    const cand = primaryCandidates[i];
    const hits = obstacles.length > 0 ? getHitObstacles(cand, obstacles) : [];
    if (hits.length === 0 && !hasOwnEndpointRectHit(cand, from, to) && !hasShortEndpointStub(cand)) {
      return buildRoundedGeometry(cand);
    }
    if (i === 0) {
      firstHits = hits;
    }
  }

  // Detour candidates around the bounding box of blocking obstacles, plus
  // guaranteed-clear global outer corridors so connectors never cut through cards.
  // When primaryCandidates[0] was skipped only due to a short stub or own-rect hit
  // (firstHits is empty), fall back to [from, to] bounds to avoid Infinity coordinates.
  const blockRects = firstHits.length > 0 ? firstHits : [from, to];
  const blockMinX = Math.min(...blockRects.map((r) => r.x));
  const blockMaxX = Math.max(...blockRects.map((r) => r.x + r.w));
  const blockMinY = Math.min(...blockRects.map((r) => r.y));
  const blockMaxY = Math.max(...blockRects.map((r) => r.y + r.h));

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

  // Inner obstacle-union detours cover ALL obstacles strictly between endpoints,
  // preventing primary-hit blind spots when multiple cards sit across the span.
  const innerObsX = obstacles.filter(
    (r) =>
      r.y + r.h > Math.min(fromCy, toCy) - OBSTACLE_PAD &&
      r.y < Math.max(fromCy, toCy) + OBSTACLE_PAD &&
      r.x > Math.min(from.x + from.w, to.x + to.w) - OBSTACLE_PAD &&
      r.x + r.w < Math.max(from.x, to.x) + OBSTACLE_PAD
  );
  const innerObsY = obstacles.filter(
    (r) =>
      r.x + r.w > Math.min(fromCx, toCx) - OBSTACLE_PAD &&
      r.x < Math.max(fromCx, toCx) + OBSTACLE_PAD &&
      r.y > Math.min(from.y + from.h, to.y + to.h) - OBSTACLE_PAD &&
      r.y + r.h < Math.max(from.y, to.y) + OBSTACLE_PAD
  );

  const yCorridors = [
    tightAboveBlockY,
    tightBelowBlockY,
    topCorridorY,
    bottomCorridorY,
    globalTopY,
    globalBottomY,
    Math.round(from.y - CORRIDOR_MARGIN),
    Math.round(from.y + from.h + CORRIDOR_MARGIN),
    Math.round(to.y - CORRIDOR_MARGIN),
    Math.round(to.y + to.h + CORRIDOR_MARGIN),
  ];
  if (innerObsY.length > 0) {
    yCorridors.push(
      Math.round(Math.min(...innerObsY.map((r) => r.y)) - CORRIDOR_MARGIN),
      Math.round(Math.max(...innerObsY.map((r) => r.y + r.h)) + CORRIDOR_MARGIN)
    );
  }

  const xCorridors = [
    tightLeftBlockX,
    tightRightBlockX,
    leftCorridorX,
    rightCorridorX,
    globalLeftX,
    globalRightX,
    Math.round(from.x - CORRIDOR_MARGIN),
    Math.round(from.x + from.w + CORRIDOR_MARGIN),
    Math.round(to.x - CORRIDOR_MARGIN),
    Math.round(to.x + to.w + CORRIDOR_MARGIN),
  ];
  if (innerObsX.length > 0) {
    xCorridors.push(
      Math.round(Math.min(...innerObsX.map((r) => r.x)) - CORRIDOR_MARGIN),
      Math.round(Math.max(...innerObsX.map((r) => r.x + r.w)) + CORRIDOR_MARGIN)
    );
  }

  const detours: Point[][] = [];

  for (const cy of yCorridors) {
    const fromExitY = cy < fromCy ? from.y : from.y + from.h;
    const toEnterY = cy < toCy ? to.y : to.y + to.h;
    detours.push([
      { x: fromCx, y: fromExitY },
      { x: fromCx, y: cy },
      { x: toCx, y: cy },
      { x: toCx, y: toEnterY },
    ]);
  }

  for (const cx of xCorridors) {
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
  let bestShortStub = hasShortEndpointStub(primaryCandidates[0]) ? 1 : 0;
  let bestLen = polylineLength(primaryCandidates[0]);

  for (const cand of detours) {
    if (hasOwnEndpointRectHit(cand, from, to)) continue;
    const hits = getHitObstacles(cand, obstacles);
    const shortStub = hasShortEndpointStub(cand) ? 1 : 0;
    const len = polylineLength(cand);
    if (
      hits.length < bestHitCount ||
      (hits.length === bestHitCount && shortStub < bestShortStub) ||
      (hits.length === bestHitCount && shortStub === bestShortStub && len < bestLen)
    ) {
      bestHitCount = hits.length;
      bestShortStub = shortStub;
      bestLen = len;
      bestPts = cand;
    }
  }

  // Fallback for diagonal cross-column edges blocked on both endpoint axes:
  // route around the inner obstacle block via a clear horizontal gap between obstacles.
  if (bestHitCount > 0 && innerObsX.length > 0) {
    const innerLeft = Math.round(Math.min(...innerObsX.map((r) => r.x)) - CORRIDOR_MARGIN);
    const innerRight = Math.round(Math.max(...innerObsX.map((r) => r.x + r.w)) + CORRIDOR_MARGIN);
    const sorted = [...innerObsX].sort((a, b) => a.y - b.y);
    const gapYs: number[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const gapTop = sorted[i].y + sorted[i].h;
      const gapBot = sorted[i + 1].y;
      if (gapBot - gapTop >= CORRIDOR_MARGIN) {
        gapYs.push(Math.round((gapTop + gapBot) / 2));
      }
    }
    const sideXs = [innerLeft, innerRight];
    for (const fx of sideXs) {
      const fromExitX = fx < fromCx ? from.x : from.x + from.w;
      for (const tx of sideXs) {
        if (fx === tx) continue;
        const toEnterX = tx < toCx ? to.x : to.x + to.w;
        for (const gy of gapYs) {
          const cand: Point[] = [
            { x: fromExitX, y: fromCy },
            { x: fx, y: fromCy },
            { x: fx, y: gy },
            { x: tx, y: gy },
            { x: tx, y: toCy },
            { x: toEnterX, y: toCy },
          ];
          if (hasOwnEndpointRectHit(cand, from, to)) continue;
          const hits = getHitObstacles(cand, obstacles);
          const shortStub = hasShortEndpointStub(cand) ? 1 : 0;
          const len = polylineLength(cand);
          if (
            hits.length < bestHitCount ||
            (hits.length === bestHitCount && shortStub < bestShortStub) ||
            (hits.length === bestHitCount && shortStub === bestShortStub && len < bestLen)
          ) {
            bestHitCount = hits.length;
            bestShortStub = shortStub;
            bestLen = len;
            bestPts = cand;
          }
        }
      }
    }
  }

  return buildRoundedGeometry(bestPts);
}

export interface BatchEdgeInput {
  id: string;
  fromId: string;
  toId: string;
  fromRect: Rect;
  toRect: Rect;
  fromIsResource: boolean;
  obstacles: readonly Rect[];
  isCritical?: boolean;
}

export interface ColumnBounds {
  leftColMaxX?: number;
  rightColMinX?: number;
}

function isShiftedTrunkClear(
  shiftedPts: readonly Point[],
  fromRect: Rect,
  toRect: Rect,
  obstacles: readonly Rect[],
  axis: "h" | "v"
): boolean {
  if (getHitObstacles(shiftedPts, obstacles).length > 0) return false;
  const p0 = shiftedPts[0];
  const p1 = shiftedPts[1];
  const p2 = shiftedPts[2];
  const p3 = shiftedPts[3];
  const minLead = 10;

  if (axis === "v") {
    const laneX = p1.x;
    const fromExitLeft = Math.abs(p0.x - fromRect.x) <= 1;
    const fromExitRight = Math.abs(p0.x - (fromRect.x + fromRect.w)) <= 1;
    if (fromExitLeft && laneX > fromRect.x - minLead) return false;
    if (fromExitRight && laneX < fromRect.x + fromRect.w + minLead) return false;

    const toEnterLeft = Math.abs(p3.x - toRect.x) <= 1;
    const toEnterRight = Math.abs(p3.x - (toRect.x + toRect.w)) <= 1;
    if (toEnterLeft && laneX > toRect.x - minLead) return false;
    if (toEnterRight && laneX < toRect.x + toRect.w + minLead) return false;

    if (segmentHitsRect(p1, p2, fromRect, 2) || segmentHitsRect(p1, p2, toRect, 2)) return false;
    return true;
  }

  const laneY = p1.y;
  const fromExitTop = Math.abs(p0.y - fromRect.y) <= 1;
  const fromExitBottom = Math.abs(p0.y - (fromRect.y + fromRect.h)) <= 1;
  if (fromExitTop && laneY > fromRect.y - minLead) return false;
  if (fromExitBottom && laneY < fromRect.y + fromRect.h + minLead) return false;

  const toEnterTop = Math.abs(p3.y - toRect.y) <= 1;
  const toEnterBottom = Math.abs(p3.y - (toRect.y + toRect.h)) <= 1;
  if (toEnterTop && laneY > toRect.y - minLead) return false;
  if (toEnterBottom && laneY < toRect.y + toRect.h + minLead) return false;

  if (segmentHitsRect(p1, p2, fromRect, 2) || segmentHitsRect(p1, p2, toRect, 2)) return false;
  return true;
}

type FaceSide = "left" | "right" | "top" | "bottom";

function getPortPad(sideLen: number, isVert: boolean): number {
  return isVert
    ? Math.min(18, Math.max(10, Math.floor(sideLen * 0.2)))
    : Math.min(28, Math.max(12, Math.floor(sideLen * 0.15)));
}

function inferFaceSide(pt: Point, adj: Point, rect: Rect): FaceSide | null {
  if (Math.abs(pt.y - adj.y) < 0.5) {
    if (Math.abs(pt.x - rect.x) <= 1 && adj.x < pt.x) return "left";
    if (Math.abs(pt.x - (rect.x + rect.w)) <= 1 && adj.x > pt.x) return "right";
  }
  if (Math.abs(pt.x - adj.x) < 0.5) {
    if (Math.abs(pt.y - rect.y) <= 1 && adj.y < pt.y) return "top";
    if (Math.abs(pt.y - (rect.y + rect.h)) <= 1 && adj.y > pt.y) return "bottom";
  }
  return null;
}

function minSegmentLength(pts: readonly Point[]): number {
  let minLen = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y);
    if (len < minLen) minLen = len;
  }
  return minLen;
}

function segmentsPreserveDirection(orig: readonly Point[], cand: readonly Point[]): boolean {
  if (orig.length !== cand.length) return false;
  for (let i = 0; i < orig.length - 1; i++) {
    const odx = orig[i + 1].x - orig[i].x;
    const ody = orig[i + 1].y - orig[i].y;
    const cdx = cand[i + 1].x - cand[i].x;
    const cdy = cand[i + 1].y - cand[i].y;
    if (Math.abs(odx) >= 0.5 && Math.sign(cdx) !== Math.sign(odx)) return false;
    if (Math.abs(ody) >= 0.5 && Math.sign(cdy) !== Math.sign(ody)) return false;
  }
  return true;
}

interface PolySeg {
  edgeId: string;
  segIdx: number;
  axis: "h" | "v";
  coord: number;
  spanMin: number;
  spanMax: number;
  len: number;
  n: number;
}

function extractOrthogonalSegments(edgeId: string, pts: readonly Point[]): PolySeg[] {
  const segs: PolySeg[] = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (Math.abs(a.y - b.y) < 0.5) {
      const len = Math.abs(b.x - a.x);
      if (len >= 4) {
        segs.push({
          edgeId,
          segIdx: i,
          axis: "h",
          coord: a.y,
          spanMin: Math.min(a.x, b.x),
          spanMax: Math.max(a.x, b.x),
          len,
          n,
        });
      }
    } else if (Math.abs(a.x - b.x) < 0.5) {
      const len = Math.abs(b.y - a.y);
      if (len >= 4) {
        segs.push({
          edgeId,
          segIdx: i,
          axis: "v",
          coord: a.x,
          spanMin: Math.min(a.y, b.y),
          spanMax: Math.max(a.y, b.y),
          len,
          n,
        });
      }
    }
  }
  return segs;
}

function segmentsCollinearOverlap(a: PolySeg, b: PolySeg): boolean {
  return (
    a.edgeId !== b.edgeId &&
    a.axis === b.axis &&
    Math.abs(a.coord - b.coord) < COLLINEAR_MIN_GAP &&
    Math.min(a.spanMax, b.spanMax) - Math.max(a.spanMin, b.spanMin) > 2
  );
}

function countEdgeOverlaps(
  edgeId: string,
  pts: readonly Point[],
  allPolylines: ReadonlyMap<string, readonly Point[]>
): number {
  const mySegs = extractOrthogonalSegments(edgeId, pts);
  let count = 0;
  for (const [otherId, otherPts] of allPolylines.entries()) {
    if (otherId === edgeId) continue;
    const otherSegs = extractOrthogonalSegments(otherId, otherPts);
    for (const a of mySegs) {
      for (const b of otherSegs) {
        if (segmentsCollinearOverlap(a, b)) count++;
      }
    }
  }
  return count;
}

function minGapToParallel(
  candSeg: PolySeg,
  allPolylines: ReadonlyMap<string, readonly Point[]>
): number {
  let minGap = Number.POSITIVE_INFINITY;
  for (const [otherId, otherPts] of allPolylines.entries()) {
    if (otherId === candSeg.edgeId) continue;
    for (const other of extractOrthogonalSegments(otherId, otherPts)) {
      if (other.axis !== candSeg.axis) continue;
      if (Math.min(candSeg.spanMax, other.spanMax) - Math.max(candSeg.spanMin, other.spanMin) <= 2) continue;
      const gap = Math.abs(candSeg.coord - other.coord);
      if (gap < minGap) minGap = gap;
    }
  }
  return Number.isFinite(minGap) ? minGap : 1000;
}

function isInsidePortBand(coord: number, rect: Rect, isVert: boolean): boolean {
  const sideLen = isVert ? rect.h : rect.w;
  const pad = getPortPad(sideLen, isVert);
  const start = (isVert ? rect.y : rect.x) + pad;
  const end = (isVert ? rect.y + rect.h : rect.x + rect.w) - pad;
  return coord >= start && coord <= end;
}

function hasSiblingPortClearance(
  edgeId: string,
  nodeId: string,
  side: FaceSide,
  candCoord: number,
  allPolylines: ReadonlyMap<string, readonly Point[]>,
  edgeById: ReadonlyMap<string, BatchEdgeInput>
): boolean {
  const isVert = side === "left" || side === "right";
  for (const [otherId, otherPts] of allPolylines.entries()) {
    if (otherId === edgeId || otherPts.length < 2) continue;
    const otherEdge = edgeById.get(otherId);
    if (!otherEdge) continue;
    if (otherEdge.fromId === nodeId) {
      const s = inferFaceSide(otherPts[0], otherPts[1], otherEdge.fromRect);
      if (s === side) {
        const otherCoord = isVert ? otherPts[0].y : otherPts[0].x;
        if (Math.abs(otherCoord - candCoord) < 8) return false;
      }
    }
    if (otherEdge.toId === nodeId) {
      const n = otherPts.length;
      const s = inferFaceSide(otherPts[n - 1], otherPts[n - 2], otherEdge.toRect);
      if (s === side) {
        const otherCoord = isVert ? otherPts[n - 1].y : otherPts[n - 1].x;
        if (Math.abs(otherCoord - candCoord) < 8) return false;
      }
    }
  }
  return true;
}

/**
 * Routes all edges together across three polyline passes before rounding:
 * - Pass A: Outer return lanes for blocked same-column edges + parallel 4-point trunk staggering.
 * - Pass B: Per-side endpoint port distribution to separate shared-face attachments.
 * - Pass C: All-segment collinear overlap separation across distinct edges.
 */
export function routeAllConnectors(
  edges: readonly BatchEdgeInput[],
  colBounds?: ColumnBounds
): Map<string, ConnectorGeometry> {
  const polylines = new Map<string, Point[]>();
  const edgeById = new Map<string, BatchEdgeInput>();

  // Pass A1: Initial per-edge routing with outer return lanes for blocked same-column edges
  for (const e of edges) {
    edgeById.set(e.id, e);
    const fromCx = Math.round(e.fromRect.x + e.fromRect.w / 2);
    const fromCy = Math.round(e.fromRect.y + e.fromRect.h / 2);
    const toCx = Math.round(e.toRect.x + e.toRect.w / 2);
    const toCy = Math.round(e.toRect.y + e.toRect.h / 2);
    const dy = toCy - fromCy;

    let options: ConnectorRoutingOptions | undefined;
    if (Math.abs(fromCx - toCx) <= 24 && Math.abs(dy) > 24) {
      const midX = Math.round((fromCx + toCx) / 2);
      const direct: Point[] = [
        { x: midX, y: dy > 0 ? e.fromRect.y + e.fromRect.h : e.fromRect.y },
        { x: midX, y: dy > 0 ? e.toRect.y : e.toRect.y + e.toRect.h },
      ];
      if (getHitObstacles(direct, e.obstacles).length > 0) {
        if (colBounds?.leftColMaxX !== undefined && e.fromRect.x + e.fromRect.w <= colBounds.leftColMaxX + 2) {
          options = { preferredSide: "left", outerClearance: OUTER_RETURN_CLEARANCE };
        } else if (colBounds?.rightColMinX !== undefined && e.fromRect.x >= colBounds.rightColMinX - 2) {
          options = { preferredSide: "right", outerClearance: OUTER_RETURN_CLEARANCE };
        }
      }
    }

    const geom = computeConnectorGeometry(e.fromRect, e.toRect, e.fromIsResource, e.obstacles, options);
    polylines.set(e.id, geom.points.map((p) => ({ x: p.x, y: p.y })));
  }

  // Pass A2: Stagger parallel 4-point middle trunks sharing a corridor
  interface TrunkRef {
    id: string;
    axis: "h" | "v";
    coord: number;
    spanMin: number;
    spanMax: number;
    avgEndpointY: number;
    pts: Point[];
  }

  const trunks: TrunkRef[] = [];
  for (const [id, pts] of polylines.entries()) {
    if (pts.length !== 4) continue;
    const e = edgeById.get(id);
    if (!e) continue;
    const avgEndpointY = (e.fromRect.y + e.fromRect.h / 2 + e.toRect.y + e.toRect.h / 2) / 2;
    if (Math.abs(pts[1].y - pts[2].y) < 0.5 && Math.abs(pts[1].x - pts[2].x) >= 1) {
      trunks.push({
        id,
        axis: "h",
        coord: pts[1].y,
        spanMin: Math.min(pts[1].x, pts[2].x),
        spanMax: Math.max(pts[1].x, pts[2].x),
        avgEndpointY,
        pts,
      });
    } else if (Math.abs(pts[1].x - pts[2].x) < 0.5 && Math.abs(pts[1].y - pts[2].y) >= 1) {
      trunks.push({
        id,
        axis: "v",
        coord: pts[1].x,
        spanMin: Math.min(pts[1].y, pts[2].y),
        spanMax: Math.max(pts[1].y, pts[2].y),
        avgEndpointY,
        pts,
      });
    }
  }

  const clusters: TrunkRef[][] = [];
  const visited = new Set<string>();
  const closeOverlap = (a: TrunkRef, b: TrunkRef): boolean =>
    a.axis === b.axis &&
    Math.abs(a.coord - b.coord) <= 20 &&
    a.spanMin - 10 <= b.spanMax &&
    a.spanMax + 10 >= b.spanMin;

  for (const seed of trunks) {
    if (visited.has(seed.id)) continue;
    const cluster: TrunkRef[] = [];
    const queue: TrunkRef[] = [seed];
    visited.add(seed.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      cluster.push(curr);
      for (const other of trunks) {
        if (visited.has(other.id)) continue;
        if (closeOverlap(curr, other)) {
          visited.add(other.id);
          queue.push(other);
        }
      }
    }
    if (cluster.length >= 2) {
      clusters.push(cluster);
    }
  }

  for (const cluster of clusters) {
    cluster.sort((a, b) => a.avgEndpointY - b.avgEndpointY || a.id.localeCompare(b.id));
    const axis = cluster[0].axis;
    const step = axis === "h" ? LANE_STEP_H : LANE_STEP_V;
    const baseCoord = Math.round(cluster.reduce((acc, t) => acc + t.coord, 0) / cluster.length);
    const usedCoords: number[] = [];

    for (let i = 0; i < cluster.length; i++) {
      const trunk = cluster[i];
      const e = edgeById.get(trunk.id);
      if (!e) continue;

      const centered = i - (cluster.length - 1) / 2;
      const candidates: number[] = [
        Math.round(baseCoord + centered * step),
        Math.round(baseCoord + centered * (step / 2)),
      ];
      for (let k = 1; k <= cluster.length + 1; k++) {
        candidates.push(Math.round(baseCoord - k * step));
        candidates.push(Math.round(baseCoord + k * step));
      }
      candidates.push(trunk.coord);

      let chosen = trunk.coord;
      for (const candCoord of candidates) {
        if (candCoord !== trunk.coord && usedCoords.some((u) => Math.abs(u - candCoord) < step * 0.75)) {
          continue;
        }
        const shiftedPts: Point[] = trunk.pts.map((p, idx) => {
          if (idx === 1 || idx === 2) {
            return axis === "h" ? { x: p.x, y: candCoord } : { x: candCoord, y: p.y };
          }
          return { x: p.x, y: p.y };
        });
        if (isShiftedTrunkClear(shiftedPts, e.fromRect, e.toRect, e.obstacles, axis)) {
          chosen = candCoord;
          break;
        }
      }

      usedCoords.push(chosen);
      if (chosen !== trunk.coord) {
        const finalPts: Point[] = trunk.pts.map((p, idx) => {
          if (idx === 1 || idx === 2) {
            return axis === "h" ? { x: p.x, y: chosen } : { x: chosen, y: p.y };
          }
          return { x: p.x, y: p.y };
        });
        polylines.set(trunk.id, finalPts);
      }
    }
  }

  // Pass B: Per-side endpoint port distribution
  interface PortAttachment {
    edgeId: string;
    end: "from" | "to";
    nodeId: string;
    side: FaceSide;
    rect: Rect;
    otherRect: Rect;
  }

  const sideGroups = new Map<string, PortAttachment[]>();
  const addAttachment = (att: PortAttachment) => {
    const key = `${att.nodeId}:${att.side}`;
    const list = sideGroups.get(key);
    if (list) list.push(att);
    else sideGroups.set(key, [att]);
  };

  for (const e of edges) {
    const pts = polylines.get(e.id);
    if (!pts || pts.length < 2) continue;
    const n = pts.length;
    const fromSide = inferFaceSide(pts[0], pts[1], e.fromRect);
    if (fromSide) {
      addAttachment({
        edgeId: e.id,
        end: "from",
        nodeId: e.fromId,
        side: fromSide,
        rect: e.fromRect,
        otherRect: e.toRect,
      });
    }
    const toSide = inferFaceSide(pts[n - 1], pts[n - 2], e.toRect);
    if (toSide) {
      addAttachment({
        edgeId: e.id,
        end: "to",
        nodeId: e.toId,
        side: toSide,
        rect: e.toRect,
        otherRect: e.fromRect,
      });
    }
  }

  for (const group of sideGroups.values()) {
    const k = group.length;
    if (k < 2) continue;
    const { side, rect } = group[0];
    const isVert = side === "left" || side === "right";
    const sideLen = isVert ? rect.h : rect.w;
    const faceCenter = isVert ? rect.y + rect.h / 2 : rect.x + rect.w / 2;
    const usable = Math.max(0, sideLen - 2 * getPortPad(sideLen, isVert));
    const desiredStep = isVert ? Math.min(28, Math.max(14, Math.floor(usable * 0.55))) : 28;
    const step = Math.min(desiredStep, usable / (k - 1));

    const keyed = group.map((att) => {
      const pts = polylines.get(att.edgeId)!;
      const n = pts.length;
      const endPt = att.end === "from" ? pts[0] : pts[n - 1];
      const firstBend = att.end === "from" ? pts[1] : pts[n - 2];
      const otherCoord = isVert
        ? att.otherRect.y + att.otherRect.h / 2
        : att.otherRect.x + att.otherRect.w / 2;
      const dirSign = Math.abs(otherCoord - faceCenter) <= 2 ? 0 : Math.sign(otherCoord - faceCenter);
      const firstBendDist = isVert ? Math.abs(firstBend.x - endPt.x) : Math.abs(firstBend.y - endPt.y);
      return { att, dirSign, bendSort: -dirSign * firstBendDist, otherCoord };
    });

    keyed.sort(
      (a, b) =>
        a.dirSign - b.dirSign ||
        a.bendSort - b.bendSort ||
        a.otherCoord - b.otherCoord ||
        a.att.edgeId.localeCompare(b.att.edgeId)
    );

    const lockedCoords: number[] = [];
    for (const item of keyed) {
      const pts = polylines.get(item.att.edgeId)!;
      if (pts.length === 2) {
        lockedCoords.push(isVert ? pts[0].y : pts[0].x);
      }
    }

    for (let i = 0; i < k; i++) {
      const { att } = keyed[i];
      const pts = polylines.get(att.edgeId)!;
      // Never shift only one end of a 2-point straight edge (Pass C shifts both together if safe).
      if (pts.length < 3) continue;
      const e = edgeById.get(att.edgeId);
      if (!e) continue;

      const targetCoord = Math.round(faceCenter + (i - (k - 1) / 2) * step);
      const currentCoord = isVert
        ? (att.end === "from" ? pts[0].y : pts[pts.length - 1].y)
        : (att.end === "from" ? pts[0].x : pts[pts.length - 1].x);
      if (targetCoord === currentCoord) continue;

      // Guard against introducing a collinear overlap onto a centered 2-point straight edge.
      if (lockedCoords.some((lc) => Math.abs(targetCoord - lc) < 8)) continue;

      const n = pts.length;
      const candPts = pts.map((p, idx) => {
        const shouldShift = att.end === "from" ? idx === 0 || idx === 1 : idx === n - 1 || idx === n - 2;
        if (!shouldShift) return { x: p.x, y: p.y };
        return isVert ? { x: p.x, y: targetCoord } : { x: targetCoord, y: p.y };
      });

      if (getHitObstacles(candPts, e.obstacles).length > 0) continue;
      if (minSegmentLength(candPts) < 8) continue;
      if (!hasShortEndpointStub(pts, 14) && hasShortEndpointStub(candPts, 14)) continue;
      if (!segmentsPreserveDirection(pts, candPts)) continue;
      if (hasOwnEndpointRectHit(candPts, e.fromRect, e.toRect)) continue;

      polylines.set(att.edgeId, candPts);
    }
  }

  // Pass C: All-segment collinear overlap separation across distinct edges
  const getPriority = (edgeId: string, pts: readonly Point[]): number => {
    const e = edgeById.get(edgeId);
    return (e?.isCritical ? 100 : 0) + (pts.length === 2 ? 50 : 0);
  };

  const tryMoveSegment = (mover: PolySeg, anchor: PolySeg): boolean => {
    const e = edgeById.get(mover.edgeId);
    const pts = polylines.get(mover.edgeId);
    if (!e || !pts) return false;
    const n = pts.length;
    const isHoriz = mover.axis === "h";
    const isVertFace = isHoriz;

    const beforeOverlaps = countEdgeOverlaps(mover.edgeId, pts, polylines);
    if (beforeOverlaps === 0) return false;

    const sign = mover.coord >= anchor.coord ? 1 : -1;
    const offsets = [16, 24, 12, 10];
    const candCoords: number[] = [];
    for (const off of offsets) {
      candCoords.push(Math.round(anchor.coord + sign * off));
      candCoords.push(Math.round(anchor.coord - sign * off));
    }

    let bestPts: Point[] | null = null;
    let bestOverlaps = beforeOverlaps;
    let bestMinGap = -1;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const candCoord of candCoords) {
      if (candCoord === mover.coord) continue;

      if (n === 2) {
        const fromSide = inferFaceSide(pts[0], pts[1], e.fromRect);
        const toSide = inferFaceSide(pts[1], pts[0], e.toRect);
        if (!fromSide || !toSide) continue;
        if (!isInsidePortBand(candCoord, e.fromRect, isVertFace)) continue;
        if (!isInsidePortBand(candCoord, e.toRect, isVertFace)) continue;
        if (!hasSiblingPortClearance(mover.edgeId, e.fromId, fromSide, candCoord, polylines, edgeById)) continue;
        if (!hasSiblingPortClearance(mover.edgeId, e.toId, toSide, candCoord, polylines, edgeById)) continue;
      } else if (mover.segIdx === 0) {
        const fromSide = inferFaceSide(pts[0], pts[1], e.fromRect);
        if (!fromSide) continue;
        if (!isInsidePortBand(candCoord, e.fromRect, isVertFace)) continue;
        if (!hasSiblingPortClearance(mover.edgeId, e.fromId, fromSide, candCoord, polylines, edgeById)) continue;
      } else if (mover.segIdx === n - 2) {
        const toSide = inferFaceSide(pts[n - 1], pts[n - 2], e.toRect);
        if (!toSide) continue;
        if (!isInsidePortBand(candCoord, e.toRect, isVertFace)) continue;
        if (!hasSiblingPortClearance(mover.edgeId, e.toId, toSide, candCoord, polylines, edgeById)) continue;
      }

      const candPts = pts.map((p, idx) => {
        if (idx === mover.segIdx || idx === mover.segIdx + 1) {
          return isHoriz ? { x: p.x, y: candCoord } : { x: candCoord, y: p.y };
        }
        return { x: p.x, y: p.y };
      });

      if (getHitObstacles(candPts, e.obstacles).length > 0) continue;
      if (minSegmentLength(candPts) < 6) continue;
      if (!hasShortEndpointStub(pts, 14) && hasShortEndpointStub(candPts, 14)) continue;
      if (!segmentsPreserveDirection(pts, candPts)) continue;
      if (hasOwnEndpointRectHit(candPts, e.fromRect, e.toRect)) continue;

      const newOverlaps = countEdgeOverlaps(mover.edgeId, candPts, polylines);
      if (newOverlaps >= beforeOverlaps) continue;

      const candSeg: PolySeg = { ...mover, coord: candCoord };
      const minGap = minGapToParallel(candSeg, polylines);
      const dist = Math.abs(candCoord - mover.coord);

      if (
        newOverlaps < bestOverlaps ||
        (newOverlaps === bestOverlaps && minGap > bestMinGap) ||
        (newOverlaps === bestOverlaps && minGap === bestMinGap && dist < bestDist)
      ) {
        bestOverlaps = newOverlaps;
        bestMinGap = minGap;
        bestDist = dist;
        bestPts = candPts;
      }
    }

    if (bestPts) {
      polylines.set(mover.edgeId, bestPts);
      return true;
    }
    return false;
  };

  for (let iter = 0; iter < MAX_COLLINEAR_ITERS; iter++) {
    const allSegs: PolySeg[] = [];
    for (const [edgeId, pts] of polylines.entries()) {
      allSegs.push(...extractOrthogonalSegments(edgeId, pts));
    }

    const pairs: Array<[PolySeg, PolySeg]> = [];
    for (let i = 0; i < allSegs.length; i++) {
      for (let j = i + 1; j < allSegs.length; j++) {
        if (segmentsCollinearOverlap(allSegs[i], allSegs[j])) {
          pairs.push([allSegs[i], allSegs[j]]);
        }
      }
    }
    if (pairs.length === 0) break;

    let changed = false;
    for (const [origA, origB] of pairs) {
      const ptsA = polylines.get(origA.edgeId);
      const ptsB = polylines.get(origB.edgeId);
      if (!ptsA || !ptsB) continue;
      const segA = extractOrthogonalSegments(origA.edgeId, ptsA).find((s) => s.segIdx === origA.segIdx);
      const segB = extractOrthogonalSegments(origB.edgeId, ptsB).find((s) => s.segIdx === origB.segIdx);
      if (!segA || !segB || !segmentsCollinearOverlap(segA, segB)) continue;

      const prioA = getPriority(segA.edgeId, ptsA);
      const prioB = getPriority(segB.edgeId, ptsB);
      const aMovesFirst = prioA < prioB || (prioA === prioB && segA.edgeId > segB.edgeId);
      const firstMover = aMovesFirst ? segA : segB;
      const firstAnchor = aMovesFirst ? segB : segA;

      if (tryMoveSegment(firstMover, firstAnchor) || tryMoveSegment(firstAnchor, firstMover)) {
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Final pass: round all polylines once into SVG geometry
  const geometries = new Map<string, ConnectorGeometry>();
  for (const [id, pts] of polylines.entries()) {
    geometries.set(id, buildRoundedGeometry(pts));
  }
  return geometries;
}

export function formatRawEdgeBadge(edge: Pick<Edge, "kind" | "operations">): string | null {
  if (!edge.operations || edge.operations.length === 0) return null;
  if (edge.operations.length === 1) return edge.operations[0];
  if (edge.kind === "db") return "SQL";
  const joined = edge.operations.slice(0, 2).join("/");
  return joined.length <= 11 ? joined : edge.operations[0];
}

export function compactOperationLabel(raw: string, maxLen = 16): string {
  let s = raw.trim();
  s = s.replace(/^https?:\/\//i, "");
  const slashIdx = s.indexOf("/");
  if (slashIdx > 0 && !s.includes(" ")) {
    const host = s.slice(0, slashIdx);
    if (host.includes(".")) {
      s = s.slice(slashIdx);
    }
  }
  const envMatch = /^(.+?)(?:_SERVICE)?_(?:URL|URI|HOST|ADDR|ADDRESS|ENDPOINT|DSN)$/i.exec(s);
  if (envMatch && envMatch[1].length >= 2) {
    s = envMatch[1];
  }
  if (s.length > maxLen) {
    s = `${s.slice(0, maxLen - 1)}…`;
  }
  return s;
}

export function formatEdgeBadge(edge: Pick<Edge, "kind" | "operations">): string | null {
  const raw = formatRawEdgeBadge(edge);
  if (raw === null) return null;
  return compactOperationLabel(raw, 16);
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

export interface EdgeBadgeInput {
  id: string;
  points: readonly Point[];
  x: number;
  y: number;
  w: number;
  h: number;
  isCritical?: boolean;
  priority?: number;
}

export interface EdgeSegmentRef {
  id: string;
  points: readonly Point[];
  isCritical?: boolean;
}

function rectsOverlap(a: Rect, b: Rect, pad = 4): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Resolves overlapping edge operation pills by sampling slots exclusively along each badge's
 * own polyline segments, avoiding sibling pills, service/container cards, and crossing edges.
 */
export function resolveEdgeLabelPositions(
  badges: readonly EdgeBadgeInput[],
  cardObstacles: readonly Rect[] = [],
  allEdges: readonly EdgeSegmentRef[] = []
): Map<string, { x: number; y: number }> {
  const placed: Rect[] = [];
  const result = new Map<string, { x: number; y: number }>();

  const ordered = [...badges].sort((a, b) => {
    const prioDiff = (b.priority ?? (b.isCritical ? 10 : 0)) - (a.priority ?? (a.isCritical ? 10 : 0));
    if (prioDiff !== 0) return prioDiff;
    const lenDiff = polylineLength(a.points) - polylineLength(b.points);
    if (Math.abs(lenDiff) > 0.5) return lenDiff;
    return a.id.localeCompare(b.id);
  });

  const tValues = [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82, 0.42, 0.58];

  for (const b of ordered) {
    interface SlotCandidate {
      cx: number;
      cy: number;
      t: number;
      isHoriz: boolean;
    }

    const baseSlots: SlotCandidate[] = [];
    for (let i = 0; i < b.points.length - 1; i++) {
      const a = b.points[i];
      const c = b.points[i + 1];
      const len = Math.abs(c.x - a.x) + Math.abs(c.y - a.y);
      if (len < 28) continue;
      const isHoriz = Math.abs(a.y - c.y) < 0.5;
      const badgeSpan = isHoriz ? b.w : b.h;
      const minDist = badgeSpan / 2 + 12;
      const maxDist = len - badgeSpan / 2 - 12;

      for (const t of tValues) {
        let u = t;
        if (len >= badgeSpan + 24) {
          const clamped = Math.min(maxDist, Math.max(minDist, t * len));
          u = clamped / len;
        }
        baseSlots.push({
          cx: Math.round(a.x + (c.x - a.x) * u),
          cy: Math.round(a.y + (c.y - a.y) * u),
          t,
          isHoriz,
        });
      }
    }

    if (baseSlots.length === 0) {
      baseSlots.push({ cx: Math.round(b.x), cy: Math.round(b.y), t: 0.5, isHoriz: true });
    }

    const otherEdges = allEdges.filter((s) => s.id !== b.id);

    const evaluate = (cx: number, cy: number, t: number, isHoriz: boolean, perpPenalty: number) => {
      const rect: Rect = { x: cx - b.w / 2, y: cy - b.h / 2, w: b.w, h: b.h };
      const badgeHits = placed.filter((p) => rectsOverlap(rect, p, 6)).length;
      const cardHits = cardObstacles.filter((c) => rectsOverlap(rect, c, 12)).length;
      let critEdgeHits = 0;
      let otherEdgeHits = 0;
      for (const segRef of otherEdges) {
        const pad = segRef.isCritical ? 8 : 5;
        let hit = false;
        for (let i = 0; i < segRef.points.length - 1; i++) {
          if (segmentHitsRect(segRef.points[i], segRef.points[i + 1], rect, pad)) {
            hit = true;
            break;
          }
        }
        if (hit) {
          if (segRef.isCritical) critEdgeHits++;
          else otherEdgeHits++;
        }
      }
      const score =
        badgeHits * 10000 +
        cardHits * 5000 +
        critEdgeHits * 1200 +
        otherEdgeHits * 200 +
        Math.abs(t - 0.5) * 18 +
        (isHoriz ? 0 : 28) +
        perpPenalty;
      return { badgeHits, cardHits, score };
    };

    let bestX = baseSlots[0].cx;
    let bestY = baseSlots[0].cy;
    let bestScore = Number.POSITIVE_INFINITY;
    let foundClear = false;

    for (const slot of baseSlots) {
      const res = evaluate(slot.cx, slot.cy, slot.t, slot.isHoriz, 0);
      if (res.badgeHits === 0 && res.cardHits === 0) foundClear = true;
      if (res.score < bestScore) {
        bestScore = res.score;
        bestX = slot.cx;
        bestY = slot.cy;
      }
    }

    if (!foundClear) {
      for (const slot of baseSlots) {
        for (const perp of [-15, 15]) {
          const cx = slot.isHoriz ? slot.cx : slot.cx + perp;
          const cy = slot.isHoriz ? slot.cy + perp : slot.cy;
          const res = evaluate(cx, cy, slot.t, slot.isHoriz, 12);
          if (res.score < bestScore) {
            bestScore = res.score;
            bestX = cx;
            bestY = cy;
          }
        }
      }
    }

    placed.push({ x: bestX - b.w / 2, y: bestY - b.h / 2, w: b.w, h: b.h });
    result.set(b.id, { x: bestX, y: bestY });
  }

  return result;
}
