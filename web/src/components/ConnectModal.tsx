import React, { useCallback, useEffect, useRef, useState } from "react";
import { atlasApi } from "../api/client";
import { parseConnectInput } from "../domain/connectParser";
import type {
  ConnectKind,
  ConnectProbeRequest,
  ConnectProbeResponse,
  ConnectTarget,
  Topology,
} from "../domain/types";

interface ConnectModalProps {
  open: boolean;
  onClose: () => void;
  onTopologyUpdated: (topo: Topology, message: string) => void;
  onNotify: (msg: string) => void;
}

const KIND_OPTIONS: Array<{ value: ConnectKind; label: string; portHint: string }> = [
  { value: "postgres", label: "PostgreSQL", portHint: "5432" },
  { value: "kafka", label: "Kafka", portHint: "9092" },
  { value: "rabbitmq", label: "RabbitMQ", portHint: "15672" },
  { value: "redis", label: "Redis", portHint: "6379" },
];

const SSL_MODES = ["disable", "prefer", "require", "verify-ca", "verify-full"];

export const ConnectModal: React.FC<ConnectModalProps> = ({
  open,
  onClose,
  onTopologyUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<"add" | "connected">("add");
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Server policy & connected list
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [allowedCidrsCount, setAllowedCidrsCount] = useState(0);
  const [targets, setTargets] = useState<ConnectTarget[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Form state
  const [pasteText, setPasteText] = useState("");
  const [parseHint, setParseHint] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [kind, setKind] = useState<ConnectKind>("postgres");
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("5432");
  const [database, setDatabase] = useState("");
  const [schemas, setSchemas] = useState("public");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [sslMode, setSslMode] = useState("prefer");
  const [brokersText, setBrokersText] = useState("");
  const [excludeInternal, setExcludeInternal] = useState(true);
  const [managementUrl, setManagementUrl] = useState("");
  const [vhost, setVhost] = useState("");
  const [useTls, setUseTls] = useState(false);

  // Probe & attach state
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ConnectProbeResponse | null>(null);
  const [probeReqError, setProbeReqError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [busyTargetId, setBusyTargetId] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const pasteInputRef = useRef<HTMLInputElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const loadTargets = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await atlasApi.listConnectTargets();
      setFeatureEnabled(res.enabled);
      setAllowPrivate(res.allowPrivateNetworks);
      setAllowedCidrsCount(res.allowedCidrsCount);
      setTargets(res.targets ?? []);
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Failed to load connected targets");
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setPasteText("");
      setPassword("");
      setParseHint(null);
      setParseError(null);
      return;
    }
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTab("add");
    setStep(1);
    setProbeResult(null);
    setProbeReqError(null);
    setAttachError(null);
    void loadTargets();

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);

    const raf = window.requestAnimationFrame(() => {
      pasteInputRef.current?.focus();
    });
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.cancelAnimationFrame(raf);
      const prev = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      } else {
        const sourcesTrigger = document.querySelector<HTMLElement>('[data-sources-trigger="true"]');
        sourcesTrigger?.focus();
      }
    };
  }, [open, loadTargets]);

  if (!open) return null;

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "Tab") {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!current || current === first || !dialog.contains(current)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!current || current === last || !dialog.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const applyPasteValue = (value: string) => {
    setPasteText(value);
    setProbeResult(null);
    setProbeReqError(null);
    setAttachError(null);

    if (!value.trim()) {
      setParseHint(null);
      setParseError(null);
      return;
    }
    const parsed = parseConnectInput(value);
    if (parsed.error) {
      setParseError(parsed.error);
      setParseHint(null);
      return;
    }
    setParseError(null);
    setParseHint(parsed.detectedHint ?? null);
    setKind(parsed.kind);
    setName(parsed.name ?? "");
    setHost(parsed.host ?? "");
    setPort(
      parsed.port !== undefined
        ? String(parsed.port)
        : (KIND_OPTIONS.find((o) => o.value === parsed.kind)?.portHint ?? "5432")
    );
    setDatabase(parsed.database ?? "");
    setUsername(parsed.username ?? "");
    setPassword(parsed.password ?? "");
    setSslMode(parsed.sslMode ?? "prefer");
    setBrokersText(parsed.brokers?.join(", ") ?? "");
    setManagementUrl(parsed.managementUrl ?? "");
    setVhost(parsed.vhost ?? "");
    setUseTls(Boolean(parsed.tls));
  };

  const handleKindChange = (nextKind: ConnectKind) => {
    setKind(nextKind);
    setProbeResult(null);
    setProbeReqError(null);
    setAttachError(null);
    const match = KIND_OPTIONS.find((o) => o.value === nextKind);
    if (match) setPort(match.portHint);
  };

  const buildRequest = (): ConnectProbeRequest => {
    const parsedPort = Number(port) || 0;
    const base: ConnectProbeRequest = {
      name: name.trim() || undefined,
      kind,
    };
    if (kind === "postgres") {
      return {
        ...base,
        host: host.trim(),
        port: parsedPort || 5432,
        database: database.trim(),
        username: username.trim(),
        password,
        sslMode,
        schemas: schemas
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
    }
    if (kind === "kafka") {
      const brokers = brokersText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (brokers.length === 0 && host.trim()) {
        brokers.push(`${host.trim()}:${parsedPort || 9092}`);
      }
      return {
        ...base,
        brokers,
        excludeInternal,
      };
    }
    if (kind === "rabbitmq") {
      return {
        ...base,
        managementUrl: managementUrl.trim() || undefined,
        host: host.trim() || undefined,
        port: parsedPort || 15672,
        username: username.trim(),
        password,
        vhost: vhost.trim(),
        tls: useTls,
      };
    }
    return {
      ...base,
      host: host.trim(),
      port: parsedPort || 6379,
      username: username.trim(),
      password,
      tls: useTls,
    };
  };

  const canProceedToProbe = (): boolean => {
    if (parseError) return false;
    if (kind === "postgres") {
      return Boolean(host.trim() && database.trim() && username.trim());
    }
    if (kind === "kafka") {
      return Boolean(brokersText.trim() || host.trim());
    }
    if (kind === "rabbitmq") {
      return Boolean(managementUrl.trim() || host.trim());
    }
    return Boolean(host.trim());
  };

  const handleRunProbe = async () => {
    setProbing(true);
    setProbeResult(null);
    setProbeReqError(null);
    setAttachError(null);
    try {
      const res = await atlasApi.probeConnectTarget(buildRequest());
      setProbeResult(res);
    } catch (err) {
      setProbeReqError(err instanceof Error ? err.message : "Probe request failed");
    } finally {
      setProbing(false);
    }
  };

  const handleAttach = async () => {
    setAttaching(true);
    setAttachError(null);
    try {
      const res = await atlasApi.attachConnectTarget(buildRequest());
      const msg = res.probeError
        ? `Attached ${res.target.name} (sync warning: ${res.probeError})`
        : `Connected ${res.target.name} (${res.target.discoveredResources} resources)`;
      onTopologyUpdated(res.topology, msg);
      await loadTargets();
      setPassword("");
      setPasteText("");
      setProbeResult(null);
      setStep(1);
      setTab("connected");
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : "Failed to attach target");
    } finally {
      setAttaching(false);
    }
  };

  const handleSyncTarget = async (target: ConnectTarget) => {
    setBusyTargetId(target.id);
    try {
      const res = await atlasApi.syncConnectTarget(target.id);
      if (res.target.lastError) {
        onNotify(`Sync error for ${target.name}: ${res.target.lastError}`);
      } else {
        onTopologyUpdated(
          res.topology,
          `Synced ${res.target.name} (${res.target.discoveredResources} resources)`
        );
      }
      await loadTargets();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setBusyTargetId(null);
    }
  };

  const handleDeleteTarget = async (target: ConnectTarget) => {
    setBusyTargetId(target.id);
    try {
      await atlasApi.deleteConnectTarget(target.id);
      onNotify(`Removed ${target.name}`);
      await loadTargets();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusyTargetId(null);
    }
  };

  const ssrfBadgeText = allowPrivate
    ? "SSRF Guard: Private allowed (metadata blocked)"
    : allowedCidrsCount > 0
      ? `SSRF Guard: ${allowedCidrsCount} CIDR allowlist${allowedCidrsCount === 1 ? "" : "s"}`
      : "SSRF Guard: Public only (metadata blocked)";

  return (
    <div
      className="connect-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="connect-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Connect infrastructure"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="connect-header">
          <div>
            <h2 className="connect-title">Connect Infrastructure</h2>
            <p className="connect-subtitle">
              Attach read-only metadata sources with live TCP/HTTP verification.
            </p>
          </div>
          <button
            type="button"
            className="btn-icon-square connect-close-btn"
            aria-label="Close connect dialog"
            onClick={onClose}
          >
            &times;
          </button>
        </div>

        <div className="connect-tabs-row">
          <div className="connect-tabs" role="tablist" aria-label="Connect modal views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "add"}
              className={`connect-tab ${tab === "add" ? "connect-tab-active" : ""}`}
              onClick={() => setTab("add")}
            >
              Add Connection
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "connected"}
              className={`connect-tab ${tab === "connected" ? "connect-tab-active" : ""}`}
              onClick={() => {
                setTab("connected");
                void loadTargets();
              }}
            >
              Connected ({targets.length})
            </button>
          </div>
          <span className="connect-guard-badge" title="Link-local, cloud metadata, and unix/file schemes are always blocked.">
            {ssrfBadgeText}
          </span>
        </div>

        {!featureEnabled && (
          <div className="connect-alert connect-alert-warn">
            Manual connections are disabled by server policy (<code>connect.enabled: false</code>).
          </div>
        )}

        {tab === "add" ? (
          <div className="connect-body">
            <div className="connect-stepper" aria-label="Connection steps">
              {[
                { num: 1 as const, label: "Smart Paste" },
                { num: 2 as const, label: "Live Probe" },
                { num: 3 as const, label: "Attach" },
              ].map((s) => (
                <button
                  key={s.num}
                  type="button"
                  className={`connect-step ${step === s.num ? "connect-step-active" : ""} ${step > s.num ? "connect-step-done" : ""}`}
                  onClick={() => setStep(s.num)}
                  disabled={s.num > 1 && !canProceedToProbe()}
                >
                  <span className="connect-step-num">{s.num}</span>
                  <span>{s.label}</span>
                </button>
              ))}
            </div>

            {step === 1 && (
              <div className="connect-step-pane">
                <label className="connect-field">
                  <span className="connect-label">Smart Paste (host:port or URI)</span>
                  <input
                    ref={pasteInputRef}
                    type="text"
                    className="connect-input connect-input-mono"
                    placeholder="postgres://user:pass@db:5432/orders  or  redis.internal:6379"
                    value={pasteText}
                    onChange={(e) => applyPasteValue(e.target.value)}
                  />
                  {parseHint && <span className="connect-hint">{parseHint}</span>}
                  {parseError && <span className="connect-error-inline">{parseError}</span>}
                </label>

                <div className="connect-kind-row" role="radiogroup" aria-label="Infrastructure type">
                  {KIND_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={kind === opt.value}
                      className={`connect-kind-btn ${kind === opt.value ? "connect-kind-btn-active" : ""}`}
                      onClick={() => handleKindChange(opt.value)}
                    >
                      <span>{opt.label}</span>
                      <span className="connect-kind-port">:{opt.portHint}</span>
                    </button>
                  ))}
                </div>

                <div className="connect-grid">
                  <label className="connect-field connect-field-full">
                    <span className="connect-label">Display Name</span>
                    <input
                      type="text"
                      className="connect-input"
                      placeholder={`e.g. ${KIND_OPTIONS.find((k) => k.value === kind)?.label} Prod`}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>

                  {kind === "postgres" && (
                    <>
                      <label className="connect-field">
                        <span className="connect-label">Host *</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="db.internal"
                          value={host}
                          onChange={(e) => setHost(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Port</span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          className="connect-input connect-input-mono"
                          value={port}
                          onChange={(e) => setPort(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Database *</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="orders"
                          value={database}
                          onChange={(e) => setDatabase(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Schemas</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="public"
                          value={schemas}
                          onChange={(e) => setSchemas(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Username *</span>
                        <input
                          type="text"
                          className="connect-input"
                          placeholder="readonly_user"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Password</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          className="connect-input"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </label>
                      <label className="connect-field connect-field-full">
                        <span className="connect-label">SSL Mode</span>
                        <select
                          className="connect-input"
                          value={sslMode}
                          onChange={(e) => setSslMode(e.target.value)}
                        >
                          {SSL_MODES.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}

                  {kind === "kafka" && (
                    <>
                      <label className="connect-field connect-field-full">
                        <span className="connect-label">Brokers (comma-separated host:port) *</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="broker-1.internal:9092, broker-2.internal:9092"
                          value={brokersText}
                          onChange={(e) => setBrokersText(e.target.value)}
                        />
                      </label>
                      <label className="connect-checkbox-row connect-field-full">
                        <input
                          type="checkbox"
                          checked={excludeInternal}
                          onChange={(e) => setExcludeInternal(e.target.checked)}
                        />
                        <span>Exclude internal topics (<code>__*</code>)</span>
                      </label>
                    </>
                  )}

                  {kind === "rabbitmq" && (
                    <>
                      <label className="connect-field connect-field-full">
                        <span className="connect-label">Management API URL *</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="http://rabbitmq.internal:15672"
                          value={managementUrl}
                          onChange={(e) => setManagementUrl(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Username</span>
                        <input
                          type="text"
                          className="connect-input"
                          placeholder="observer"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Password</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          className="connect-input"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </label>
                      <label className="connect-field connect-field-full">
                        <span className="connect-label">VHost (optional)</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="all vhosts if blank"
                          value={vhost}
                          onChange={(e) => setVhost(e.target.value)}
                        />
                      </label>
                    </>
                  )}

                  {kind === "redis" && (
                    <>
                      <label className="connect-field">
                        <span className="connect-label">Host *</span>
                        <input
                          type="text"
                          className="connect-input connect-input-mono"
                          placeholder="redis.internal"
                          value={host}
                          onChange={(e) => setHost(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Port</span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          className="connect-input connect-input-mono"
                          value={port}
                          onChange={(e) => setPort(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Username (ACL optional)</span>
                        <input
                          type="text"
                          className="connect-input"
                          placeholder="default"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                        />
                      </label>
                      <label className="connect-field">
                        <span className="connect-label">Password</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          className="connect-input"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </label>
                      <label className="connect-checkbox-row connect-field-full">
                        <input
                          type="checkbox"
                          checked={useTls}
                          onChange={(e) => setUseTls(e.target.checked)}
                        />
                        <span>Use TLS (rediss://)</span>
                      </label>
                    </>
                  )}
                </div>

                <div className="connect-footer">
                  <button type="button" className="btn btn-sm" onClick={onClose}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    disabled={!canProceedToProbe() || !featureEnabled}
                    onClick={() => setStep(2)}
                  >
                    Next: Live Probe &rarr;
                  </button>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="connect-step-pane">
                <div className="connect-summary-card">
                  <div>
                    <div className="connect-summary-kind">{kind.toUpperCase()}</div>
                    <div className="connect-summary-title">{name.trim() || `${kind} target`}</div>
                  </div>
                  <code className="connect-summary-endpoint">
                    {kind === "kafka"
                      ? brokersText || `${host}:${port || 9092}`
                      : kind === "rabbitmq"
                        ? managementUrl || `http://${host}:${port || 15672}`
                        : kind === "postgres"
                          ? `${host}:${port || 5432}/${database}`
                          : `${host}:${port || 6379}`}
                  </code>
                </div>

                <div className="connect-probe-actions">
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={probing || !featureEnabled}
                    onClick={() => void handleRunProbe()}
                  >
                    {probing ? "Probing..." : "Test Connection (≤ 3s)"}
                  </button>
                </div>

                {probeReqError && (
                  <div className="connect-alert connect-alert-error">{probeReqError}</div>
                )}

                {probeResult && probeResult.ok && (
                  <div className="connect-alert connect-alert-ok">
                    <div className="connect-probe-result-head">
                      <strong>Connection verified</strong>
                      <span className="connect-latency-pill">{probeResult.latencyMs} ms</span>
                    </div>
                    <div className="connect-probe-meta">
                      Discovered {probeResult.discoveredResources} resource
                      {probeResult.discoveredResources === 1 ? "" : "s"} (read-only metadata).
                    </div>
                    {probeResult.sampleResources?.length > 0 && (
                      <div className="connect-chips">
                        {probeResult.sampleResources.map((r) => (
                          <span key={r} className="connect-chip">
                            {r}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {probeResult && !probeResult.ok && (
                  <div className="connect-alert connect-alert-error">
                    <div className="connect-probe-result-head">
                      <strong>
                        {probeResult.blockedBySSRF ? "Blocked by SSRF Guard" : "Probe failed"}
                      </strong>
                      {probeResult.latencyMs > 0 && (
                        <span className="connect-latency-pill">{probeResult.latencyMs} ms</span>
                      )}
                    </div>
                    <div className="connect-probe-meta">{probeResult.error}</div>
                    {probeResult.blockedBySSRF && (
                      <div className="connect-probe-guidance">
                        To allow an internal RFC1918 range, configure{" "}
                        <code>connect.allowedCidrs</code> in <code>aine.yaml</code> (or{" "}
                        <code>AINE_CONNECT_ALLOWED_CIDRS</code>). Cloud metadata and link-local
                        addresses are always blocked.
                      </div>
                    )}
                  </div>
                )}

                <div className="connect-footer">
                  <button type="button" className="btn btn-sm" onClick={() => setStep(1)}>
                    &larr; Back
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    disabled={!featureEnabled || Boolean(probeResult?.blockedBySSRF)}
                    onClick={() => setStep(3)}
                  >
                    Next: Attach &rarr;
                  </button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="connect-step-pane">
                <div className="connect-summary-card">
                  <div>
                    <div className="connect-summary-kind">{kind.toUpperCase()}</div>
                    <div className="connect-summary-title">{name.trim() || `${kind} target`}</div>
                  </div>
                  <div className="connect-attach-status">
                    {probeResult?.blockedBySSRF ? (
                      <span className="connect-error-inline">Blocked by SSRF Guard</span>
                    ) : probeResult?.ok ? (
                      <span className="connect-status-ok">
                        Verified ({probeResult.discoveredResources} res · {probeResult.latencyMs} ms)
                      </span>
                    ) : (
                      <span className="connect-status-pending">Ready to attach &amp; sync</span>
                    )}
                  </div>
                </div>

                {probeResult?.blockedBySSRF && (
                  <div className="connect-alert connect-alert-error">
                    <strong>Cannot attach this target:</strong> {probeResult.error}
                  </div>
                )}

                <p className="connect-hint">
                  Credentials are stored encrypted when <code>connect.encryptionKey</code> is
                  configured and never returned by API responses. All discovery runs read-only
                  metadata commands only.
                </p>

                {attachError && (
                  <div className="connect-alert connect-alert-error">{attachError}</div>
                )}

                <div className="connect-footer">
                  <button type="button" className="btn btn-sm" onClick={() => setStep(2)}>
                    &larr; Back
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    disabled={attaching || !featureEnabled || Boolean(probeResult?.blockedBySSRF)}
                    onClick={() => void handleAttach()}
                  >
                    {attaching ? "Attaching..." : "Attach & Sync"}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="connect-body">
            {listLoading && <div className="connect-empty">Loading connected sources...</div>}
            {listError && <div className="connect-alert connect-alert-error">{listError}</div>}
            {!listLoading && !listError && targets.length === 0 && (
              <div className="connect-empty">
                No manually connected sources yet. Switch to <strong>Add Connection</strong> to
                probe and attach PostgreSQL, Kafka, RabbitMQ, or Redis.
              </div>
            )}
            {!listLoading && targets.length > 0 && (
              <div className="connect-target-list">
                {targets.map((t) => {
                  const isBusyRow = busyTargetId === t.id;
                  const statusOk = Boolean(t.lastSuccessAt && !t.lastError);
                  return (
                    <div key={t.id} className="connect-target-row">
                      <div className="connect-target-info">
                        <div className="connect-target-head">
                          <span className="connect-target-name">{t.name}</span>
                          <span className="connect-target-kind">{t.kind}</span>
                          <span
                            className={`connect-target-badge ${statusOk ? "connect-target-badge-ok" : t.lastError ? "connect-target-badge-err" : ""}`}
                          >
                            {t.lastError
                              ? "Error"
                              : statusOk
                                ? `${t.discoveredResources} res`
                                : "Pending"}
                          </span>
                        </div>
                        <div className="connect-target-endpoint">{t.endpoint}</div>
                        {t.lastError && <div className="connect-target-err">{t.lastError}</div>}
                      </div>
                      <div className="connect-target-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusyRow || !featureEnabled}
                          onClick={() => void handleSyncTarget(t)}
                        >
                          {isBusyRow ? "..." : "Sync"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ color: "var(--danger)" }}
                          disabled={isBusyRow || !featureEnabled}
                          onClick={() => void handleDeleteTarget(t)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
