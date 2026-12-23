import type { ContainerKind } from "../domain/types.ts";

export type ThemeMode = "light" | "dark";

export interface ContainerColorTokens {
  fill: string;
  stroke: string;
  accent: string;
  title: string;
}

export interface CanvasThemeTokens {
  canvasBg: string;
  serviceFill: string;
  serviceStroke: string;
  tileFill: string;
  tileStroke: string;
  pillFill: string;
  pillStroke: string;
  text: string;
  muted: string;
  edge: string;
  edgeHealth: {
    healthy: string;
    degraded: string;
    critical: string;
  };
  accent: string;
  activeStatus: string;
  staleStatus: string;
  shadowColor: string;
  shadowOpacity: number;
  radii: {
    container: number;
    service: number;
    resource: number;
    topic: number;
  };
  containers: Record<ContainerKind, ContainerColorTokens>;
}

/**
 * Single source of truth for All In Eye (AINE) visual design tokens.
 * Changing colors, radii, or container palettes here updates the entire SVG canvas
 * without touching component logic.
 */
export const ATLAS_THEME_TOKENS: Record<ThemeMode, CanvasThemeTokens> = {
  light: {
    canvasBg: "#f7f8fa",
    serviceFill: "#ffffff",
    serviceStroke: "#dbe2ec",
    tileFill: "#ffffff",
    tileStroke: "#e2e8f0",
    pillFill: "#ffffff",
    pillStroke: "#d2dbe7",
    text: "#0f172a",
    muted: "#64748b",
    edge: "#94a3b8",
    edgeHealth: {
      healthy: "#10b981",
      degraded: "#f59e0b",
      critical: "#ef4444",
    },
    accent: "#3b82f6",
    activeStatus: "#10b981",
    staleStatus: "#94a3b8",
    shadowColor: "#0f172a",
    shadowOpacity: 0.05,
    radii: {
      container: 10,
      service: 8,
      resource: 6,
      topic: 6,
    },
    containers: {
      redis: { fill: "#f5f3ff", stroke: "#ddd6fe", accent: "#7c3aed", title: "#4c1d95" },
      kafka: { fill: "#fff7ed", stroke: "#fed7aa", accent: "#ea580c", title: "#7c2d12" },
      rabbitmq: { fill: "#fff1f2", stroke: "#fecdd3", accent: "#e11d48", title: "#881337" },
      postgres: { fill: "#f0fdf4", stroke: "#bbf7d0", accent: "#16a34a", title: "#14532d" },
      mysql: { fill: "#f0f9ff", stroke: "#bae6fd", accent: "#0284c7", title: "#0c4a6e" },
      mongodb: { fill: "#ecfdf5", stroke: "#a7f3d0", accent: "#059669", title: "#064e3b" },
      http: { fill: "#eff6ff", stroke: "#bfdbfe", accent: "#2563eb", title: "#1e3a8a" },
      other: { fill: "#f8fafc", stroke: "#cbd5e1", accent: "#64748b", title: "#334155" },
    },
  },
  dark: {
    canvasBg: "#090d16",
    serviceFill: "#0f1624",
    serviceStroke: "#23324d",
    tileFill: "#0c1220",
    tileStroke: "#1b2942",
    pillFill: "#0f1624",
    pillStroke: "#253654",
    text: "#edf2ff",
    muted: "#8a9ab5",
    edge: "#526585",
    edgeHealth: {
      healthy: "#34d399",
      degraded: "#fbbf24",
      critical: "#f87171",
    },
    accent: "#3b82f6",
    activeStatus: "#34d399",
    staleStatus: "#64748b",
    shadowColor: "#020617",
    shadowOpacity: 0.3,
    radii: {
      container: 10,
      service: 8,
      resource: 6,
      topic: 6,
    },
    containers: {
      redis: { fill: "#121020", stroke: "#312652", accent: "#a78bfa", title: "#e2dcff" },
      kafka: { fill: "#17120d", stroke: "#4c311a", accent: "#fb923c", title: "#ffe0c2" },
      rabbitmq: { fill: "#1b1016", stroke: "#4a2232", accent: "#fb7185", title: "#ffd6dc" },
      postgres: { fill: "#0a1713", stroke: "#183d2f", accent: "#34d399", title: "#c7f2e0" },
      mysql: { fill: "#0b1521", stroke: "#183854", accent: "#38bdf8", title: "#d1ecff" },
      mongodb: { fill: "#091714", stroke: "#183d33", accent: "#2dd4bf", title: "#c2f5ec" },
      http: { fill: "#0c1424", stroke: "#213359", accent: "#60a5fa", title: "#d1e4ff" },
      other: { fill: "#0f1522", stroke: "#223047", accent: "#94a3b8", title: "#d8e1ee" },
    },
  },
};
