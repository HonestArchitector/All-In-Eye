import { useCallback, useEffect, useState } from "react";
import type { TelemetryTab } from "../components/TelemetryDrawer";
import type { TelemetrySummary } from "../domain/types";

const TELEMETRY_HEIGHT_KEY = "aine.telemetryHeight";
const DEFAULT_TELEMETRY_HEIGHT = 360;
const MIN_TELEMETRY_HEIGHT = 220;

export function clampTelemetryHeight(raw: number, viewportHeight?: number): number {
  const h = viewportHeight ?? (typeof window !== "undefined" ? window.innerHeight : 900);
  const maxH = Math.max(260, Math.min(h - 92, Math.round(h * 0.82)));
  return Math.max(MIN_TELEMETRY_HEIGHT, Math.min(maxH, Math.round(raw)));
}

function loadInitialTelemetryHeight(): number {
  try {
    const saved = Number(localStorage.getItem(TELEMETRY_HEIGHT_KEY));
    if (Number.isFinite(saved) && saved >= MIN_TELEMETRY_HEIGHT) {
      return clampTelemetryHeight(saved);
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TELEMETRY_HEIGHT;
}

export function useTelemetryState() {
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [telemetryTab, setTelemetryTab] = useState<TelemetryTab>("traces");
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerHeight : 900
  );
  const [telemetryHeight, setTelemetryHeight] = useState<number>(loadInitialTelemetryHeight);
  const [telemetrySummary, setTelemetrySummary] = useState<TelemetrySummary | null>(null);
  const [highlightedTraceId, setHighlightedTraceId] = useState<string | null>(null);
  const [highlightedTraceNodes, setHighlightedTraceNodes] = useState<string[]>([]);

  const handleTelemetryHeightChange = useCallback((next: number) => {
    const clamped = clampTelemetryHeight(next);
    setTelemetryHeight(clamped);
    try {
      localStorage.setItem(TELEMETRY_HEIGHT_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const onWinResize = () => {
      const vh = window.innerHeight;
      setViewportHeight(vh);
      setTelemetryHeight((prev) => clampTelemetryHeight(prev, vh));
    };
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, []);

  const clearTraceHighlight = useCallback(() => {
    setHighlightedTraceId(null);
    setHighlightedTraceNodes([]);
  }, []);

  const setTraceHighlight = useCallback((traceId: string | null, nodeIds: string[]) => {
    setHighlightedTraceId(traceId);
    setHighlightedTraceNodes(nodeIds);
  }, []);

  return {
    telemetryOpen,
    setTelemetryOpen,
    telemetryTab,
    setTelemetryTab,
    viewportHeight,
    telemetryHeight,
    handleTelemetryHeightChange,
    telemetrySummary,
    setTelemetrySummary,
    highlightedTraceId,
    highlightedTraceNodes,
    setTraceHighlight,
    clearTraceHighlight,
  };
}
