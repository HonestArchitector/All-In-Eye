import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Service } from "../../domain/types.ts";
import {
  clipRayToRectPerimeter,
  formatMiniTelemetry,
  measureStickyNote,
  rectsOverlap,
  truncateText,
} from "./canvasGeometry.ts";

describe("canvasGeometry", () => {
  it("clips rays to rect perimeter across cardinal, diagonal, and zero directions", () => {
    const rect = { x: 100, y: 200, w: 100, h: 60 };
    assert.deepEqual(clipRayToRectPerimeter(150, 230, 1, 0, rect, 2), { x: 202, y: 230 });
    assert.deepEqual(clipRayToRectPerimeter(150, 230, -1, 0, rect, 2), { x: 98, y: 230 });
    assert.deepEqual(clipRayToRectPerimeter(150, 230, 0, 1, rect, 2), { x: 150, y: 262 });
    assert.deepEqual(clipRayToRectPerimeter(150, 230, 0, -1, rect, 2), { x: 150, y: 198 });
    assert.deepEqual(clipRayToRectPerimeter(150, 230, 0, 0, rect, 2), { x: 150, y: 230 });

    const diag = clipRayToRectPerimeter(150, 230, 2, 1, rect, 0);
    assert.equal(diag.x, 200);
    assert.equal(diag.y, 255);

    const steepDiag = clipRayToRectPerimeter(150, 230, 1, 2, rect, 0);
    assert.equal(steepDiag.x, 165);
    assert.equal(steepDiag.y, 260);
  });

  it("truncates text with ellipsis and clamps minimum limit to 4", () => {
    assert.equal(truncateText("short", 10), "short");
    assert.equal(truncateText("exactlen", 8), "exactlen");
    assert.equal(truncateText("hello world", 8), "hello w…");
    assert.equal(truncateText("abcdef", 1), "abc…");
  });

  it("detects rectangle overlaps including touching edges and padding", () => {
    const a = { x: 0, y: 0, w: 50, h: 50 };
    assert.equal(rectsOverlap(a, { x: 100, y: 100, w: 20, h: 20 }), false);
    assert.equal(rectsOverlap(a, { x: 25, y: 25, w: 50, h: 50 }), true);
    assert.equal(rectsOverlap(a, { x: 50, y: 0, w: 20, h: 20 }), false);
    assert.equal(rectsOverlap(a, { x: 50, y: 0, w: 20, h: 20 }, 1), true);
  });

  it("formats mini telemetry with decimal precision below 10ms", () => {
    const makeSvc = (avgLatencyMs?: number, throughput?: string): Service =>
      ({ id: "s1", name: "svc", avgLatencyMs, throughput }) as Service;

    assert.equal(formatMiniTelemetry(makeSvc()), null);
    assert.equal(formatMiniTelemetry(makeSvc(0, "")), null);
    assert.equal(formatMiniTelemetry(makeSvc(4.5, "120 rps")), "4.5 ms · 120 rps");
    assert.equal(formatMiniTelemetry(makeSvc(42.4, "1.2k/s")), "42 ms · 1.2k/s");
    assert.equal(formatMiniTelemetry(makeSvc(undefined, "90 rps")), "90 rps");
  });

  it("measures sticky notes for empty, single-line, and wrapped text", () => {
    assert.deepEqual(measureStickyNote("   "), {
      lines: [""],
      width: 210,
      height: 58,
    });

    assert.deepEqual(measureStickyNote("Short note"), {
      lines: ["Short note"],
      width: 210,
      height: 58,
    });

    const wrapped = measureStickyNote(
      "This is a longer architectural decision note that definitely wraps across multiple lines"
    );
    assert.equal(wrapped.width, 260);
    assert.ok(wrapped.lines.length >= 3);
    assert.equal(wrapped.height, 30 + wrapped.lines.length * 16 + 12);
    for (const line of wrapped.lines) {
      assert.ok(line.length <= 34, `expected line <= 34 chars, got "${line}" (${line.length})`);
    }
  });
});
