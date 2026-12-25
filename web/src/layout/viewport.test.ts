import assert from "node:assert/strict";
import test from "node:test";
import {
  centerPointInSafeArea,
  fitBoundsInSafeArea,
  isBoundsClippedBySafeArea,
  zoomAroundPoint,
} from "./viewport.ts";

test("keeps world point under cursor stationary when zooming in", () => {
  const current = { x: 0, y: 0, zoom: 1 };
  const focalX = 500;
  const focalY = 300;
  const next = zoomAroundPoint(current, 1.5, focalX, focalY);

  assert.equal(next.zoom, 1.5);
  assert.ok(Math.abs(next.x + 500 * next.zoom - focalX) < 1e-6);
  assert.ok(Math.abs(next.y + 300 * next.zoom - focalY) < 1e-6);
});

test("keeps world point under cursor stationary when zooming out from panned state", () => {
  const current = { x: -120, y: 40, zoom: 1.6 };
  const focalX = 420;
  const focalY = 260;
  const worldX = (focalX - current.x) / current.zoom;
  const worldY = (focalY - current.y) / current.zoom;

  const next = zoomAroundPoint(current, 0.8, focalX, focalY);

  assert.equal(next.zoom, 0.8);
  assert.ok(Math.abs(next.x + worldX * next.zoom - focalX) < 1e-6);
  assert.ok(Math.abs(next.y + worldY * next.zoom - focalY) < 1e-6);
});

test("clamps zoom within [minZoom, maxZoom] without shifting pan when already at limit", () => {
  const atMax = { x: -50, y: -25, zoom: 2.2 };
  const clamped = zoomAroundPoint(atMax, 3.0, 400, 300, 0.4, 2.2);
  assert.deepEqual(clamped, atMax);
});

test("fitBoundsInSafeArea shifts graph left when right inspector is open", () => {
  const bounds = { minX: 100, minY: 100, maxX: 1100, maxY: 600 };
  const closed = fitBoundsInSafeArea(bounds, 1200, 720, 1440, 900, {
    top: 72,
    right: 24,
    bottom: 72,
    left: 24,
  });
  const withInspector = fitBoundsInSafeArea(bounds, 1200, 720, 1440, 900, {
    top: 72,
    right: 344,
    bottom: 72,
    left: 24,
  });

  // With right inspector open, transformed right edge must stay left of the inspector
  const rightEdgeWithInspector = withInspector.x + bounds.maxX * withInspector.zoom;
  const rightEdgeClosed = closed.x + bounds.maxX * closed.zoom;
  assert.ok(rightEdgeWithInspector < rightEdgeClosed);
  assert.ok(withInspector.zoom <= closed.zoom);
});

test("centerPointInSafeArea places target world point in the center of unobstructed canvas", () => {
  const tf = centerPointInSafeArea(
    800,
    300,
    1,
    1440,
    900,
    1440,
    900,
    { top: 72, right: 344, bottom: 72, left: 24 }
  );
  // Safe center X = (24 + (1440 - 344)) / 2 = 560
  const screenX = tf.x + 800 * tf.zoom;
  assert.ok(Math.abs(screenX - 560) < 1);
});

test("isBoundsClippedBySafeArea detects clipping when Explorer + Board palette or Telemetry Drawer open", () => {
  const bounds = { minX: 40, minY: 72, maxX: 1445, maxY: 644 };
  const openInsets = { top: 76, right: 24, bottom: 76, left: 368 };
  const closedInsets = { top: 76, right: 24, bottom: 76, left: 24 };

  const identity = { x: 0, y: 0, zoom: 1 };
  assert.equal(
    isBoundsClippedBySafeArea(bounds, 1480, 716, 1280, 800, openInsets, identity),
    true
  );

  const fitted = fitBoundsInSafeArea(bounds, 1480, 716, 1280, 800, openInsets);
  assert.equal(
    isBoundsClippedBySafeArea(bounds, 1480, 716, 1280, 800, openInsets, fitted),
    false
  );

  // Fitted for closed insets clips when Explorer + Palette + Telemetry Drawer open
  const fittedClosed = fitBoundsInSafeArea(bounds, 1480, 716, 1280, 800, closedInsets);
  assert.equal(
    isBoundsClippedBySafeArea(bounds, 1480, 716, 1280, 800, openInsets, fittedClosed),
    true
  );
  assert.ok(fitted.zoom <= 1.2);
});
