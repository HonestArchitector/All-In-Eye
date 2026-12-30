import type { Service } from "../../domain/types.ts";
import type { Rect } from "../../layout/style2Layout.ts";

export function clipRayToRectPerimeter(
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  rect: Rect,
  inset = 2
): { x: number; y: number } {
  const hw = Math.max(1, rect.w / 2 + inset);
  const hh = Math.max(1, rect.h / 2 + inset);
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return { x: cx, y: cy };
  const tx = Math.abs(dx) > 1e-4 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-4 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t };
}

export function truncateText(text: string, maxChars: number): string {
  const limit = Math.max(4, maxChars);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w > b.x - pad &&
    a.y < b.y + b.h + pad &&
    a.y + a.h > b.y - pad
  );
}

export function formatMiniTelemetry(service: Service): string | null {
  const parts: string[] = [];
  if (service.avgLatencyMs && service.avgLatencyMs > 0) {
    const ms =
      service.avgLatencyMs < 10
        ? service.avgLatencyMs.toFixed(1)
        : Math.round(service.avgLatencyMs);
    parts.push(`${ms} ms`);
  }
  if (service.throughput) {
    parts.push(service.throughput);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function measureStickyNote(text: string): { lines: string[]; width: number; height: number } {
  const maxChars = 34;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let currentLine = "";
  for (const word of words) {
    if (!currentLine) {
      currentLine = word;
    } else if (currentLine.length + 1 + word.length <= maxChars) {
      currentLine += " " + word;
    } else {
      lines.push(currentLine);
      currentLine = word;
    }
  }
  if (currentLine) lines.push(currentLine);
  if (lines.length === 0) lines.push("");
  const width = lines.length > 1 ? 260 : 210;
  const height = 30 + lines.length * 16 + 12;
  return { lines, width, height };
}
