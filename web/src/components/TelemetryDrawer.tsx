import React, { useCallback, useEffect, useRef, useState } from "react";
import { atlasApi } from "../api/client";
import { ChevronDownIcon, MaximizeIcon, RestoreIcon } from "./Icons";
import type {
  ErrorGroup,
  LogRecord,
  MetricBucket,
  Service,
  ServiceMetrics,
  TelemetrySummary,
  TraceDetail,
  TraceSummary,
} from "../domain/types";
import { safeExternalUrl } from "../domain/url";

export type TelemetryTab = "traces" | "logs" | "errors" | "dashboards" | "operations";

interface TelemetryDrawerProps {
  workspaceId?: string;
  open: boolean;
  onToggleOpen: () => void;
  height: number;
  onHeightChange: (nextHeight: number) => void;
  activeTab: TelemetryTab;
  onSelectTab: (tab: TelemetryTab) => void;
  selectedService: Service | null;
  summary: TelemetrySummary | null;
  activeHighlightedTraceId: string | null;
  onHighlightTraceOnMap: (traceId: string | null, nodeIds: string[]) => void;
}

const MiniSparkline: React.FC<{
  values: number[];
  color: string;
  label: string;
  latestText: string;
}> = ({ values, color, label, latestText }) => {
  const width = 220;
  const height = 46;
  const maxVal = Math.max(...values, 1);
  const gradId = `spark-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const coords = values.map((v, i) => ({
    x: values.length === 1 ? width / 2 : (i / (values.length - 1)) * (width - 8) + 4,
    y: height - 6 - (v / maxVal) * (height - 14),
  }));
  const pts = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPts =
    coords.length > 1
      ? `${coords[0].x.toFixed(1)},${height - 2} ${pts} ${coords[coords.length - 1].x.toFixed(1)},${height - 2}`
      : "";

  return (
    <div className="red-card">
      <div className="red-card-head">
        <span className="muted" style={{ fontSize: 11 }}>{label}</span>
        <strong className="mono" style={{ fontSize: 13, color }}>{latestText}</strong>
      </div>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.24" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {values.length > 1 ? (
          <>
            <polygon fill={`url(#${gradId})`} points={areaPts} />
            <polyline fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={pts} />
          </>
        ) : values.length === 1 ? (
          <circle cx={width / 2} cy={height / 2} r={3.5} fill={color} />
        ) : (
          <line x1="4" y1={height - 8} x2={width - 4} y2={height - 8} stroke="var(--border)" strokeDasharray="3 3" />
        )}
      </svg>
    </div>
  );
};

export const TelemetryDrawer: React.FC<TelemetryDrawerProps> = ({
  workspaceId,
  open,
  onToggleOpen,
  height,
  onHeightChange,
  activeTab,
  onSelectTab,
  selectedService,
  summary,
  activeHighlightedTraceId,
  onHighlightTraceOnMap,
}) => {
  const [draggingResize, setDraggingResize] = useState(false);
  const prevCompactHeightRef = useRef<number>(360);
  const expandedThreshold = typeof window !== "undefined" ? Math.round(window.innerHeight * 0.62) : 560;
  const isExpanded = height >= expandedThreshold;

  const handleToggleExpand = useCallback(() => {
    const targetExpanded = Math.max(480, Math.min(window.innerHeight - 92, Math.round(window.innerHeight * 0.72)));
    if (isExpanded) {
      onHeightChange(prevCompactHeightRef.current || 360);
    } else {
      prevCompactHeightRef.current = height;
      onHeightChange(targetExpanded);
    }
  }, [height, isExpanded, onHeightChange]);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = height;
      setDraggingResize(true);
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "ns-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: PointerEvent) => {
        const delta = startY - ev.clientY;
        onHeightChange(startH + delta);
      };
      const onUp = () => {
        setDraggingResize(false);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [height, onHeightChange]
  );
  const [scopeToSelected, setScopeToSelected] = useState(true);
  const [traceFilter, setTraceFilter] = useState<"all" | "error" | "slow">("all");
  const [traceSearch, setTraceSearch] = useState("");
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<TraceDetail | null>(null);

  const [logSeverity, setLogSeverity] = useState("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [logTraceFilter, setLogTraceFilter] = useState("");
  const [logs, setLogs] = useState<LogRecord[]>([]);

  const [errors, setErrors] = useState<ErrorGroup[]>([]);
  const [metrics, setMetrics] = useState<ServiceMetrics | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchGenRef = useRef(0);
  const prevWorkspaceRef = useRef(workspaceId);
  const activeServiceId = scopeToSelected && selectedService ? selectedService.id : "";

  useEffect(() => {
    if (prevWorkspaceRef.current === workspaceId) return;
    prevWorkspaceRef.current = workspaceId;
    fetchGenRef.current += 1;
    setTraces([]);
    setSelectedTrace(null);
    setLogs([]);
    setLogTraceFilter("");
    setErrors([]);
    setMetrics(null);
    setLoading(false);
  }, [workspaceId]);

  const refreshActiveTab = useCallback(async () => {
    if (!open) return;
    const gen = ++fetchGenRef.current;
    setLoading(true);
    try {
      if (activeTab === "traces") {
        const items = await atlasApi.getTelemetryTraces({
          service: activeServiceId || undefined,
          status: traceFilter === "all" ? undefined : traceFilter,
          q: traceSearch.trim() || undefined,
          limit: 40,
        });
        if (gen !== fetchGenRef.current) return;
        setTraces(items);
      } else if (activeTab === "logs") {
        const items = await atlasApi.getTelemetryLogs({
          service: activeServiceId || undefined,
          traceId: logTraceFilter.trim() || undefined,
          severity: logSeverity,
          q: logSearch.trim() || undefined,
          limit: 80,
        });
        if (gen !== fetchGenRef.current) return;
        setLogs(items);
      } else if (activeTab === "errors") {
        const items = await atlasApi.getTelemetryErrors(activeServiceId || undefined);
        if (gen !== fetchGenRef.current) return;
        setErrors(items);
      } else if (activeTab === "dashboards" || activeTab === "operations") {
        const m = await atlasApi.getTelemetryMetrics(activeServiceId || undefined);
        if (gen !== fetchGenRef.current) return;
        setMetrics(m);
      }
    } catch {
      // keep existing data on transient errors
    } finally {
      if (gen === fetchGenRef.current) {
        setLoading(false);
      }
    }
  }, [workspaceId, open, activeTab, activeServiceId, traceFilter, traceSearch, logSeverity, logSearch, logTraceFilter]);

  useEffect(() => {
    void refreshActiveTab();
  }, [refreshActiveTab]);

  const handleOpenTrace = async (traceId: string) => {
    const gen = fetchGenRef.current;
    try {
      const detail = await atlasApi.getTelemetryTraceDetail(traceId);
      if (gen !== fetchGenRef.current) return;
      setSelectedTrace(detail);
      onSelectTab("traces");
    } catch {
      // ignore
    }
  };

  const totalErrors = summary
    ? Object.values(summary.errorCountByService ?? {}).reduce((a, b) => a + b, 0)
    : 0;

  if (!open) {
    return (
      <button
        className="telemetry-launcher"
        onClick={onToggleOpen}
        title="Open All In Eye Telemetry Drawer (Traces, Logs, Errors, Dashboards)"
      >
        <span className="telemetry-dot" />
        <span>Telemetry</span>
        {summary && <span className="muted" style={{ fontSize: 11 }}>{summary.totalTraces} tr</span>}
        {totalErrors > 0 && <span className="telemetry-err-pill">{totalErrors} err</span>}
      </button>
    );
  }

  const buckets: MetricBucket[] = metrics?.buckets ?? [];
  const latestBucket = buckets[buckets.length - 1];
  const catalogDash = safeExternalUrl(selectedService?.catalog?.dashboardUrl);
  const catalogRunbook = safeExternalUrl(selectedService?.catalog?.runbookUrl);
  const catalogRepo = safeExternalUrl(selectedService?.catalog?.repoUrl);

  return (
    <section
      className={`telemetry-drawer ${draggingResize ? "telemetry-drawer-resizing" : ""}`}
      style={{ height }}
      aria-label="Observability Hub"
    >
      <div
        className="telemetry-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize Telemetry Drawer"
        title="Drag to resize • Double-click to expand"
        onPointerDown={handleResizePointerDown}
        onDoubleClick={handleToggleExpand}
      >
        <span className="telemetry-resize-pill" />
      </div>
      <div className="telemetry-header">
        <div className="telemetry-tabs">
          {(
            [
              ["traces", `Traces (${summary?.totalTraces ?? traces.length})`],
              ["logs", `Logs (${summary?.totalLogs ?? logs.length})`],
              ["errors", `Errors (${summary?.totalErrorGroups ?? errors.length})`],
              ["dashboards", "Dashboards"],
              ["operations", "Operations"],
            ] as Array<[TelemetryTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              className={`telemetry-tab ${activeTab === id ? "telemetry-tab-active" : ""}`}
              onClick={() => onSelectTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="telemetry-controls">
          {selectedService && (
            <button
              className={`btn btn-sm ${scopeToSelected ? "btn-accent" : ""}`}
              onClick={() => setScopeToSelected((v) => !v)}
              title="Toggle filtering by currently selected service"
            >
              {scopeToSelected ? `Service: ${selectedService.name}` : "All Services"}
            </button>
          )}
          {activeHighlightedTraceId && (
            <button
              className="btn btn-sm"
              onClick={() => onHighlightTraceOnMap(null, [])}
              title="Clear trace highlight on map"
            >
              Clear Map Path
            </button>
          )}
          <button className="btn btn-sm" onClick={() => void refreshActiveTab()} disabled={loading}>
            {loading ? "..." : "Refresh"}
          </button>
          <button
            className="btn-icon"
            onClick={handleToggleExpand}
            title={isExpanded ? "Restore Telemetry Drawer height" : "Expand Telemetry Drawer"}
          >
            {isExpanded ? <RestoreIcon size={14} /> : <MaximizeIcon size={14} />}
          </button>
          <button className="btn-icon" onClick={onToggleOpen} title="Minimize Telemetry Drawer">
            <ChevronDownIcon size={15} />
          </button>
        </div>
      </div>

      <div className="telemetry-body">
        {activeTab === "traces" && (
          <div className="telemetry-split">
            <div className="telemetry-list-col">
              <div className="telemetry-filter-bar">
                <div className="segmented-group">
                  {(["all", "error", "slow"] as const).map((f) => (
                    <button
                      key={f}
                      className={`btn btn-sm ${traceFilter === f ? "btn-accent" : ""}`}
                      onClick={() => setTraceFilter(f)}
                    >
                      {f === "all" ? "All" : f === "error" ? "Errors" : "Slow >200ms"}
                    </button>
                  ))}
                </div>
                <input
                  id="aie-trace-search"
                  name="traceSearch"
                  className="input-sm"
                  placeholder="Filter traceId / op..."
                  value={traceSearch}
                  onChange={(e) => setTraceSearch(e.target.value)}
                  style={{ flex: 1, minWidth: 110 }}
                />
              </div>
              {traces.length === 0 ? (
                <div className="telemetry-empty">
                  No traces in live buffer yet. Send OTLP to <code>POST /v1/traces</code> or load Demo.
                </div>
              ) : (
                <ul className="telemetry-items">
                  {traces.map((tr) => (
                    <li
                      key={tr.traceId}
                      className={`telemetry-row ${selectedTrace?.summary.traceId === tr.traceId ? "telemetry-row-active" : ""}`}
                      onClick={() => void handleOpenTrace(tr.traceId)}
                    >
                      <span className={`sev-dot ${tr.hasError ? "sev-error" : "sev-ok"}`} />
                      <strong className="mono">{tr.rootService}</strong>
                      <span className="truncate">{tr.rootOperation}</span>
                      <span className="muted mono" style={{ marginLeft: "auto" }}>
                        {tr.durationMs} ms · {tr.spanCount}sp
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="telemetry-detail-col">
              {selectedTrace ? (
                <>
                  <div className="telemetry-detail-head">
                    <div>
                      <strong>{selectedTrace.summary.rootOperation}</strong>{" "}
                      <span className="muted mono">({selectedTrace.summary.traceId})</span>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className={`btn btn-sm ${activeHighlightedTraceId === selectedTrace.summary.traceId ? "btn-accent" : ""}`}
                        onClick={() => {
                          if (activeHighlightedTraceId === selectedTrace.summary.traceId) {
                            onHighlightTraceOnMap(null, []);
                          } else {
                            onHighlightTraceOnMap(selectedTrace.summary.traceId, selectedTrace.nodeIds);
                          }
                        }}
                      >
                        {activeHighlightedTraceId === selectedTrace.summary.traceId ? "Shown on Map ✓" : "Show on Map"}
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          setLogTraceFilter(selectedTrace.summary.traceId);
                          onSelectTab("logs");
                        }}
                      >
                        View Logs
                      </button>
                    </div>
                  </div>
                  <div className="waterfall-list">
                    {(() => {
                      const totalMs = Math.max(selectedTrace.summary.durationMs, 1);
                      const baseStart = new Date(selectedTrace.summary.startTime).getTime();
                      return selectedTrace.spans.map((sp) => {
                        const offsetMs = Math.max(0, new Date(sp.startTime).getTime() - baseStart);
                        const leftPct = Math.min(92, (offsetMs / totalMs) * 100);
                        const widthPct = Math.max(4, Math.min(100 - leftPct, (sp.durationMs / totalMs) * 100));
                        return (
                          <div key={sp.spanId} className="waterfall-row">
                            <div className="waterfall-meta">
                              <span className="mono" style={{ fontWeight: 600 }}>{sp.serviceName}</span>
                              <span className="truncate muted">{sp.operation}</span>
                            </div>
                            <div className="waterfall-track">
                              <div
                                className={`waterfall-bar ${sp.status === "error" ? "waterfall-bar-err" : ""}`}
                                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                title={sp.errorMessage || `${sp.durationMs} ms`}
                              />
                            </div>
                            <span className="mono muted" style={{ width: 58, textAlign: "right", fontSize: 11 }}>
                              {sp.durationMs.toFixed(1)}ms
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </>
              ) : (
                <div className="telemetry-empty">Select a trace on the left to inspect spans and highlight its path on the map.</div>
              )}
            </div>
          </div>
        )}

        {activeTab === "logs" && (
          <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 6 }}>
            <div className="telemetry-filter-bar">
              <div className="segmented-group">
                {["ALL", "ERROR", "WARN", "INFO", "DEBUG"].map((sev) => (
                  <button
                    key={sev}
                    className={`btn btn-sm ${logSeverity === sev ? "btn-accent" : ""}`}
                    onClick={() => setLogSeverity(sev)}
                  >
                    {sev}
                  </button>
                ))}
              </div>
              {logTraceFilter && (
                <button className="btn btn-sm btn-accent" onClick={() => setLogTraceFilter("")}>
                  traceId: {logTraceFilter.slice(0, 10)}… ×
                </button>
              )}
              <input
                id="aie-log-search"
                name="logSearch"
                className="input-sm"
                placeholder="Search logs..."
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                style={{ flex: 1, maxWidth: 260 }}
              />
            </div>
            {logs.length === 0 ? (
              <div className="telemetry-empty">
                No logs matching filter. Send OTLP logs to <code>POST /v1/logs</code>.
              </div>
            ) : (
              <ul className="telemetry-items">
                {logs.map((rec) => (
                  <li key={rec.id} className="telemetry-row">
                    <span className={`sev-pill sev-pill-${rec.severity.toLowerCase()}`}>{rec.severity}</span>
                    <span className="mono muted" style={{ fontSize: 11 }}>
                      {new Date(rec.timestamp).toLocaleTimeString()}
                    </span>
                    <strong className="mono" style={{ minWidth: 92 }}>{rec.service}</strong>
                    <span className="truncate" style={{ flex: 1 }}>{rec.body}</span>
                    {rec.traceId && (
                      <button
                        className="btn btn-sm"
                        style={{ padding: "1px 6px", fontSize: 10 }}
                        onClick={() => void handleOpenTrace(rec.traceId!)}
                      >
                        Trace ↗
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {activeTab === "errors" && (
          <div style={{ height: "100%", overflow: "auto" }}>
            {errors.length === 0 ? (
              <div className="telemetry-empty">No error groups recorded in the current buffer window.</div>
            ) : (
              <ul className="telemetry-items">
                {errors.map((eg) => (
                  <li key={eg.id} className="telemetry-row" style={{ alignItems: "flex-start", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", width: "100%", alignItems: "center", gap: 8 }}>
                      <span className="telemetry-err-pill">{eg.count}×</span>
                      <strong>{eg.serviceName}</strong>
                      <span className="truncate" style={{ flex: 1 }}>{eg.message}</span>
                      <span className="muted mono" style={{ fontSize: 11 }}>
                        {new Date(eg.lastSeen).toLocaleTimeString()}
                      </span>
                      {eg.sampleTraceId && (
                        <button className="btn btn-sm" onClick={() => void handleOpenTrace(eg.sampleTraceId!)}>
                          Open Trace
                        </button>
                      )}
                    </div>
                    {eg.stacktrace && <pre className="telemetry-stack">{eg.stacktrace}</pre>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {activeTab === "dashboards" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", overflow: "auto" }}>
            <div className="red-sparkline-grid">
              <MiniSparkline
                values={buckets.map((b) => b.rps)}
                color="#2563eb"
                label="Throughput (RPS)"
                latestText={latestBucket ? `${latestBucket.rps} rps` : "—"}
              />
              <MiniSparkline
                values={buckets.map((b) => b.errorRate)}
                color="#ef4444"
                label="Error Rate (%)"
                latestText={latestBucket ? `${latestBucket.errorRate}%` : "0%"}
              />
              <MiniSparkline
                values={buckets.map((b) => b.p95Ms)}
                color="#06b6d4"
                label="Latency P95 (ms)"
                latestText={latestBucket ? `${latestBucket.p95Ms} ms` : "—"}
              />
            </div>

            <div className="telemetry-ext-links">
              <span className="muted" style={{ fontSize: 11 }}>External Stack Deep-Links:</span>
              {catalogDash ? (
                <a className="btn btn-sm" href={catalogDash} target="_blank" rel="noopener noreferrer">
                  Grafana / Dashboard ↗
                </a>
              ) : (
                <span className="muted" style={{ fontSize: 11 }}>
                  Configure <code>service.catalog.dashboardUrl</code> to link Grafana / Kibana / Sentry.
                </span>
              )}
              {catalogRunbook && (
                <a className="btn btn-sm" href={catalogRunbook} target="_blank" rel="noopener noreferrer">
                  Runbook ↗
                </a>
              )}
              {catalogRepo && (
                <a className="btn btn-sm" href={catalogRepo} target="_blank" rel="noopener noreferrer">
                  Repository ↗
                </a>
              )}
            </div>
          </div>
        )}

        {activeTab === "operations" && (
          <div style={{ height: "100%", overflow: "auto" }}>
            {!metrics || metrics.operations.length === 0 ? (
              <div className="telemetry-empty">No operations captured yet.</div>
            ) : (
              <table className="telemetry-table">
                <thead>
                  <tr>
                    <th>Operation / Endpoint</th>
                    <th>Kind</th>
                    <th className="num-col">Requests</th>
                    <th className="num-col">Errors</th>
                    <th className="num-col">Avg</th>
                    <th className="num-col">P95</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.operations.map((op) => (
                    <tr key={`${op.kind}-${op.operation}`}>
                      <td className="mono">{op.operation}</td>
                      <td className="muted">{op.kind}</td>
                      <td className="num-col">{op.requests}</td>
                      <td className="num-col" style={{ color: op.errors > 0 ? "#ef4444" : undefined }}>
                        {op.errors} ({op.errorRate}%)
                      </td>
                      <td className="num-col">{op.avgMs} ms</td>
                      <td className="num-col">{op.p95Ms} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
