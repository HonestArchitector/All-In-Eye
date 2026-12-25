export interface ViewportTransform {
  x: number;
  y: number;
  zoom: number;
}

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Computes the updated { x, y, zoom } transform so that the SVG point (focalX, focalY)
 * remains anchored at the exact same position under the user's cursor when zooming.
 */
export function zoomAroundPoint(
  current: ViewportTransform,
  targetZoom: number,
  focalX: number,
  focalY: number,
  minZoom = 0.4,
  maxZoom = 2.2
): ViewportTransform {
  const nextZoom = Math.min(maxZoom, Math.max(minZoom, Number(targetZoom.toFixed(3))));
  if (nextZoom === current.zoom) {
    return current;
  }
  const ratio = nextZoom / current.zoom;
  return {
    x: focalX - (focalX - current.x) * ratio,
    y: focalY - (focalY - current.y) * ratio,
    zoom: nextZoom,
  };
}

/**
 * Converts screen-pixel safe-area insets into SVG viewBox coordinates for an SVG rendered
 * with `preserveAspectRatio="xMidYMid meet"`.
 */
function safeRectInViewBox(
  viewBoxW: number,
  viewBoxH: number,
  screenW: number,
  screenH: number,
  insets: SafeAreaInsets
): { x: number; y: number; w: number; h: number } {
  if (screenW <= 0 || screenH <= 0 || viewBoxW <= 0 || viewBoxH <= 0) {
    return { x: 0, y: 0, w: Math.max(1, viewBoxW), h: Math.max(1, viewBoxH) };
  }
  // SVG scale factor under xMidYMid meet
  const scale = Math.min(screenW / viewBoxW, screenH / viewBoxH);
  const offsetX = (screenW - viewBoxW * scale) / 2;
  const offsetY = (screenH - viewBoxH * scale) / 2;

  const safeLeftPx = Math.max(0, insets.left);
  const safeTopPx = Math.max(0, insets.top);
  const safeRightPx = Math.max(safeLeftPx + 120, screenW - Math.max(0, insets.right));
  const safeBottomPx = Math.max(safeTopPx + 120, screenH - Math.max(0, insets.bottom));

  const x0 = (safeLeftPx - offsetX) / scale;
  const y0 = (safeTopPx - offsetY) / scale;
  const x1 = (safeRightPx - offsetX) / scale;
  const y1 = (safeBottomPx - offsetY) / scale;

  return {
    x: x0,
    y: y0,
    w: Math.max(80, x1 - x0),
    h: Math.max(80, y1 - y0),
  };
}

/**
 * Computes { x, y, zoom } to fit `bounds` cleanly inside the unobstructed safe area
 * (accounting for open TopBar, Explorer, Inspector, and Telemetry Drawer).
 */
export function fitBoundsInSafeArea(
  bounds: WorldBounds,
  viewBoxW: number,
  viewBoxH: number,
  screenW: number,
  screenH: number,
  insets: SafeAreaInsets,
  padding = 28,
  minZoom = 0.4,
  maxZoom = 1.2
): ViewportTransform {
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const safe = safeRectInViewBox(viewBoxW, viewBoxH, screenW, screenH, insets);

  const availW = Math.max(60, safe.w - padding * 2);
  const availH = Math.max(60, safe.h - padding * 2);
  const rawZoom = Math.min(availW / bw, availH / bh);
  const zoom = Math.min(maxZoom, Math.max(minZoom, Number(rawZoom.toFixed(3))));

  const worldCenterX = (bounds.minX + bounds.maxX) / 2;
  const worldCenterY = (bounds.minY + bounds.maxY) / 2;
  const safeCenterX = safe.x + safe.w / 2;
  const safeCenterY = safe.y + safe.h / 2;

  return {
    x: Number((safeCenterX - worldCenterX * zoom).toFixed(2)),
    y: Number((safeCenterY - worldCenterY * zoom).toFixed(2)),
    zoom,
  };
}

/**
 * Computes { x, y, zoom } so that `(worldX, worldY)` is placed at the center of the
 * unobstructed safe area at `targetZoom`.
 */
export function centerPointInSafeArea(
  worldX: number,
  worldY: number,
  targetZoom: number,
  viewBoxW: number,
  viewBoxH: number,
  screenW: number,
  screenH: number,
  insets: SafeAreaInsets,
  minZoom = 0.4,
  maxZoom = 2.2
): ViewportTransform {
  const zoom = Math.min(maxZoom, Math.max(minZoom, Number(targetZoom.toFixed(3))));
  const safe = safeRectInViewBox(viewBoxW, viewBoxH, screenW, screenH, insets);
  const safeCenterX = safe.x + safe.w / 2;
  const safeCenterY = safe.y + safe.h / 2;
  return {
    x: Number((safeCenterX - worldX * zoom).toFixed(2)),
    y: Number((safeCenterY - worldY * zoom).toFixed(2)),
    zoom,
  };
}

/**
 * Returns true if any edge of `bounds` falls outside the unobstructed safe area
 * (accounting for `margin` in SVG viewBox units).
 */
export function isBoundsClippedBySafeArea(
  bounds: WorldBounds,
  viewBoxW: number,
  viewBoxH: number,
  screenW: number,
  screenH: number,
  insets: SafeAreaInsets,
  viewport: ViewportTransform,
  margin = 8
): boolean {
  if (screenW <= 0 || screenH <= 0 || viewBoxW <= 0 || viewBoxH <= 0) {
    return false;
  }
  const safe = safeRectInViewBox(viewBoxW, viewBoxH, screenW, screenH, insets);
  const minX = viewport.x + bounds.minX * viewport.zoom;
  const minY = viewport.y + bounds.minY * viewport.zoom;
  const maxX = viewport.x + bounds.maxX * viewport.zoom;
  const maxY = viewport.y + bounds.maxY * viewport.zoom;

  return (
    minX < safe.x + margin ||
    minY < safe.y + margin ||
    maxX > safe.x + safe.w - margin ||
    maxY > safe.y + safe.h - margin
  );
}
