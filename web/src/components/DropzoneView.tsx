import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFindingHighlightSets } from "../domain/heuristics";
import { exportToMermaid } from "../domain/mermaid";
import type { DraftOverlay, HeuristicFinding, Topology } from "../domain/types";
import { safeExternalUrl } from "../domain/url";
import {
  MAX_YAML_BYTES,
  SAMPLE_COMPOSE_YAML,
  SAMPLE_K8S_YAML,
  type DropzoneFileInput,
} from "../dropzone/parseClientYaml";
import { parseInDropzoneWorker } from "../dropzone/runDropzoneWorker";
import { downloadPng2x, downloadSvg } from "../export/canvasExport";
import { computeStyle2Layout } from "../layout/style2Layout";
import { ATLAS_THEME_TOKENS } from "../theme/tokens";
import { AtlasCanvas } from "./AtlasCanvas";
import {
  AineLogo,
  CopyIcon,
  LockIcon,
  MoonIcon,
  SunIcon,
} from "./Icons";
import { InspectorPanel, type Selection } from "./InspectorPanel";

const SELF_HOSTED_DOCKER_CMD =
  "docker run -p 8080:8080 ghcr.io/honestarchitector/aine:latest";
const GITHUB_URL = safeExternalUrl("https://github.com/HonestArchitector/All-In-Eye");

const READONLY_DRAFT: DraftOverlay = {
  id: "dropzone-readonly",
  name: "Local Dropzone",
  removedEdges: [],
  addedNodes: [],
  addedEdges: [],
  notes: [],
  positions: {},
};

const EMPTY_SET: ReadonlySet<string> = new Set();
const NOOP = () => {};

interface LoadedDropzoneState {
  topology: Topology;
  findings: HeuristicFinding[];
  format: "compose" | "kubernetes" | "mixed";
  fileCount: number;
  parseMs: number;
}

interface DropzoneViewProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onExitDropzone: () => void;
  disabled: boolean;
  onNotify: (msg: string) => void;
}

function formatLabel(format: LoadedDropzoneState["format"]): string {
  switch (format) {
    case "compose":
      return "Docker Compose";
    case "kubernetes":
      return "Kubernetes";
    case "mixed":
      return "Mixed";
  }
}

function isYamlFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".yml") || lower.endsWith(".yaml");
}

export const DropzoneView: React.FC<DropzoneViewProps> = ({
  theme,
  onToggleTheme,
  onExitDropzone,
  disabled,
  onNotify,
}) => {
  const [inputMode, setInputMode] = useState<"upload" | "paste">("upload");
  const [pastedYaml, setPastedYaml] = useState("");
  const [isDragOver, setIsDragOver] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedDropzoneState | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [heuristicsEnabled, setHeuristicsEnabled] = useState(false);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [ctaDismissed, setCtaDismissed] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const runParse = useCallback(
    async (files: DropzoneFileInput[]) => {
      if (disabled) {
        setError("Local Dropzone is disabled by configuration (?dropzone=0).");
        return;
      }
      if (files.length === 0) {
        setError("Select or drop at least one .yml or .yaml file.");
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setError(null);
      setIsParsing(true);
      try {
        const res = await parseInDropzoneWorker(files, {
          timeoutMs: 2000,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLoaded({
          topology: res.topology,
          findings: res.findings,
          format: res.format,
          fileCount: res.fileCount,
          parseMs: res.parseMs,
        });
        setSelection(null);
        setActiveFindingId(null);
        setExpandedGroups(new Set());
        const hasFindings = res.findings.length > 0;
        setHeuristicsEnabled(hasFindings);
        setInspectorOpen(false);
        onNotify(
          `Parsed ${res.topology.services.length} services & ${res.topology.containers.length} datastores locally in ${res.parseMs} ms.`
        );
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to parse YAML.");
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsParsing(false);
        }
      }
    },
    [disabled, onNotify]
  );

  const handleFileList = useCallback(
    async (list: FileList | null) => {
      if (!list || list.length === 0) return;
      const accepted: File[] = [];
      const skipped: string[] = [];
      let totalSize = 0;

      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        if (!isYamlFilename(file.name)) {
          skipped.push(`${file.name} (unsupported extension)`);
          continue;
        }
        if (file.size > MAX_YAML_BYTES) {
          skipped.push(`${file.name} (exceeds 2 MiB limit)`);
          continue;
        }
        if (totalSize + file.size > MAX_YAML_BYTES) {
          skipped.push(`${file.name} (combined size exceeds 2 MiB limit)`);
          continue;
        }
        totalSize += file.size;
        accepted.push(file);
      }

      if (accepted.length === 0) {
        setError(
          skipped.length > 0
            ? `Rejected: ${skipped.join(", ")}. Only .yml/.yaml files up to 2 MiB total are allowed.`
            : "Only .yml and .yaml files are supported."
        );
        return;
      }

      if (skipped.length > 0) {
        onNotify(`Skipped: ${skipped.join(", ")}`);
      }

      try {
        const inputs: DropzoneFileInput[] = await Promise.all(
          accepted.map(async (f) => ({ name: f.name, content: await f.text() }))
        );
        await runParse(inputs);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to read selected file.");
      }
    },
    [onNotify, runParse]
  );

  const handleDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (disabled || isParsing) return;
      void handleFileList(e.dataTransfer.files);
    },
    [disabled, handleFileList, isParsing]
  );

  const handlePasteSubmit = useCallback(() => {
    if (!pastedYaml.trim()) {
      setError("Paste Docker Compose or Kubernetes YAML before analyzing.");
      return;
    }
    void runParse([{ name: "pasted.yaml", content: pastedYaml }]);
  }, [pastedYaml, runParse]);

  const handleExportSvg = useCallback(() => {
    if (!svgRef.current) return;
    downloadSvg(svgRef.current, ATLAS_THEME_TOKENS[theme].canvasBg, "aine-dropzone.svg");
    onNotify("Exported sanitized SVG.");
  }, [onNotify, theme]);

  const handleExportPng = useCallback(() => {
    if (!svgRef.current) return;
    void downloadPng2x(svgRef.current, ATLAS_THEME_TOKENS[theme].canvasBg, "aine-dropzone.png")
      .then(() => onNotify("Exported 2× PNG."))
      .catch((err) => onNotify(`PNG export failed: ${(err as Error).message}`));
  }, [onNotify, theme]);

  const handleExportMermaid = useCallback(() => {
    if (!loaded) return;
    const mmd = exportToMermaid(loaded.topology, null);
    const downloadFallback = () => {
      const blob = new Blob([mmd], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "aine-map.mmd";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("Clipboard unavailable — downloaded aine-map.mmd.");
    };
    if (!navigator.clipboard?.writeText) {
      downloadFallback();
      return;
    }
    void navigator.clipboard
      .writeText(mmd)
      .then(() => onNotify("Copied Mermaid diagram to clipboard."))
      .catch(downloadFallback);
  }, [loaded, onNotify]);

  const handleCopyDockerCmd = useCallback(() => {
    if (!navigator.clipboard?.writeText) {
      onNotify("Clipboard unavailable — copy the Docker command manually.");
      return;
    }
    void navigator.clipboard
      .writeText(SELF_HOSTED_DOCKER_CMD)
      .then(() => onNotify("Copied Docker run command."))
      .catch(() => onNotify("Clipboard blocked — copy the Docker command manually."));
  }, [onNotify]);

  const layout = useMemo(() => {
    if (!loaded) return null;
    return computeStyle2Layout(loaded.topology, {}, expandedGroups);
  }, [expandedGroups, loaded]);

  const findingHighlights = useMemo(() => {
    if (!loaded) return { nodeIds: new Set<string>(), edgeIds: new Set<string>() };
    return getFindingHighlightSets(loaded.findings, heuristicsEnabled, activeFindingId);
  }, [activeFindingId, heuristicsEnabled, loaded]);

  const handleSelect = useCallback((sel: Selection) => {
    setSelection(sel);
    if (sel) {
      setInspectorOpen(true);
    }
  }, []);

  if (!loaded || !layout) {
    return (
      <div className="dropzone-shell">
        <header className="dropzone-header">
          <div className="island island-left">
            <div className="brand" title="All In Eye (AINE)">
              <AineLogo size={26} />
              <span className="brand-title">All In Eye · Local Dropzone</span>
            </div>
            <span className="dropzone-privacy-pill">
              <LockIcon size={12} color="var(--dropzone-privacy-fg)" />
              <span>100% Local · 0 bytes sent to server</span>
            </span>
          </div>

          <div className="island island-right">
            <button className="btn btn-sm" onClick={onExitDropzone}>
              ← Back to App
            </button>
            <button
              className="btn-icon-square"
              onClick={onToggleTheme}
              title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
              aria-label="Toggle theme"
            >
              {theme === "light" ? <MoonIcon size={15} /> : <SunIcon size={15} />}
            </button>
          </div>
        </header>

        <main className="dropzone-landing">
          <section className="dropzone-card">
            <div className="dropzone-card-head">
              <h1>Visualize YAML without uploading a single byte</h1>
              <p className="muted">
                Drop one or more Docker Compose or Kubernetes YAML files. Everything is parsed
                strictly inside your browser in an isolated Web Worker.
              </p>
            </div>

            {disabled ? (
              <div className="dropzone-error" role="alert">
                Local Dropzone is disabled by configuration (?dropzone=0).
              </div>
            ) : (
              <>
                <div className="dropzone-tabs" role="tablist" aria-label="Input method">
                  <button
                    role="tab"
                    aria-selected={inputMode === "upload"}
                    className={`dropzone-tab ${inputMode === "upload" ? "dropzone-tab-active" : ""}`}
                    onClick={() => {
                      setInputMode("upload");
                      setError(null);
                    }}
                  >
                    Drop / Upload
                  </button>
                  <button
                    role="tab"
                    aria-selected={inputMode === "paste"}
                    className={`dropzone-tab ${inputMode === "paste" ? "dropzone-tab-active" : ""}`}
                    onClick={() => {
                      setInputMode("paste");
                      setError(null);
                    }}
                  >
                    Paste YAML
                  </button>
                </div>

                {inputMode === "upload" ? (
                  <div
                    className={`dropzone-droparea ${isDragOver ? "dropzone-droparea-active" : ""}`}
                    onDragEnter={handleDragEnter}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragOver(true);
                    }}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".yml,.yaml"
                      multiple
                      style={{ display: "none" }}
                      onChange={(e) => {
                        void handleFileList(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <div className="dropzone-droparea-title">
                      {isParsing
                        ? "Parsing YAML locally..."
                        : "Drag & drop docker-compose.yml or Kubernetes manifests"}
                    </div>
                    <div className="muted" style={{ fontSize: 13 }}>
                      Supports multiple files merged into a single read-only architecture map.
                    </div>
                    <button
                      className="btn btn-accent"
                      disabled={isParsing}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Browse YAML Files
                    </button>
                  </div>
                ) : (
                  <div className="dropzone-paste-area">
                    <textarea
                      className="dropzone-textarea"
                      value={pastedYaml}
                      onChange={(e) => setPastedYaml(e.target.value)}
                      placeholder="Paste docker-compose.yml or Kubernetes YAML here..."
                      spellCheck={false}
                      disabled={isParsing}
                    />
                    <div className="dropzone-paste-actions">
                      <span className="muted" style={{ fontSize: 12 }}>
                        No network requests are made.
                      </span>
                      <button
                        className="btn btn-accent"
                        disabled={isParsing || pastedYaml.trim() === ""}
                        onClick={handlePasteSubmit}
                      >
                        {isParsing ? "Analyzing..." : "Analyze YAML"}
                      </button>
                    </div>
                  </div>
                )}

                <div className="dropzone-samples">
                  <span className="muted" style={{ fontSize: 12 }}>
                    Or explore instantly:
                  </span>
                  <button
                    className="btn btn-sm"
                    disabled={isParsing}
                    onClick={() =>
                      void runParse([{ name: "docker-compose.sample.yml", content: SAMPLE_COMPOSE_YAML }])
                    }
                  >
                    Try Sample Compose
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={isParsing}
                    onClick={() =>
                      void runParse([{ name: "k8s-stack.sample.yaml", content: SAMPLE_K8S_YAML }])
                    }
                  >
                    Try Sample Kubernetes
                  </button>
                </div>
              </>
            )}

            {error && (
              <div className="dropzone-error" role="alert">
                {error}
              </div>
            )}

            <div className="dropzone-footnote">
              Max 2 MiB · 32 depth · 200 K8s docs · 25,000 AST nodes · Flat anchors supported; YAML merge keys (&lt;&lt;) disabled for safety · Isolated Web Worker
            </div>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell dropzone-viewer-shell">
      <header className="floating-topbar dropzone-topbar">
        <div className="island island-left">
          <div className="brand" title="All In Eye (AINE)">
            <AineLogo size={24} />
          </div>
          <button
            className="btn btn-sm"
            onClick={() => {
              setLoaded(null);
              setSelection(null);
              setInspectorOpen(false);
              setActiveFindingId(null);
              setError(null);
            }}
          >
            + New File
          </button>
          <button className="btn btn-sm" onClick={onExitDropzone}>
            ← Back to App
          </button>
          <span className="dropzone-format-pill">{formatLabel(loaded.format)}</span>
          <span className="dropzone-stats-pill">
            {loaded.topology.services.length} services · {loaded.topology.containers.length} datastores ·{" "}
            {loaded.findings.length} findings · {loaded.parseMs} ms · 0 bytes uploaded
          </span>
        </div>

        <div className="island island-right">
          <button
            className={`btn btn-sm ${heuristicsEnabled ? "btn-findings-active" : ""}`}
            onClick={() => {
              setHeuristicsEnabled((prev) => {
                const next = !prev;
                if (next) {
                  setInspectorOpen(true);
                } else {
                  setActiveFindingId(null);
                  if (!selection) setInspectorOpen(false);
                }
                return next;
              });
            }}
          >
            <span>Findings</span>
            {loaded.findings.length > 0 && (
              <span className="findings-count-badge">{loaded.findings.length}</span>
            )}
          </button>

          <button className="btn btn-sm" onClick={handleExportSvg} title="Download sanitized SVG">
            SVG
          </button>
          <button className="btn btn-sm" onClick={handleExportPng} title="Download 2x PNG">
            PNG 2×
          </button>
          <button className="btn btn-sm" onClick={handleExportMermaid} title="Copy Mermaid code">
            Mermaid
          </button>

          <button
            className="btn-icon-square"
            onClick={onToggleTheme}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            aria-label="Toggle theme"
          >
            {theme === "light" ? <MoonIcon size={15} /> : <SunIcon size={15} />}
          </button>
        </div>
      </header>

      <main
        className="workspace workspace-fullbleed"
        style={
          !ctaDismissed
            ? ({ "--telemetry-offset": "58px" } as React.CSSProperties)
            : undefined
        }
      >
        <AtlasCanvas
          svgRef={svgRef}
          layout={layout}
          layoutResetKey={`dropzone:${loaded.format}:${loaded.topology.services.length}:${loaded.topology.containers.length}:${loaded.parseMs}`}
          theme={theme}
          search=""
          selection={selection}
          readOnly
          showDraftOverlay={false}
          draft={READONLY_DRAFT}
          savingBoard={false}
          onAddDraftEdge={NOOP}
          onSaveBoard={NOOP}
          onClearBoard={NOOP}
          onResetBoardPositions={NOOP}
          onShareBoard={NOOP}
          onRevokeShareBoard={NOOP}
          onBackgroundClick={() => {
            setSelection(null);
            if (!heuristicsEnabled) setInspectorOpen(false);
          }}
          onSelect={handleSelect}
          onToggleExpandGroup={(groupId) => {
            setExpandedGroups((prev) => {
              const next = new Set(prev);
              if (next.has(groupId)) next.delete(groupId);
              else next.add(groupId);
              return next;
            });
          }}
          onOpenDrilldown={NOOP}
          onMoveNode={NOOP}
          onMoveDraftNode={NOOP}
          onMoveDraftNote={NOOP}
          onRemoveDraftNode={NOOP}
          onRemoveDraftNote={NOOP}
          highlightedNodeIds={findingHighlights.nodeIds}
          highlightedEdgeIds={findingHighlights.edgeIds}
          staleServiceIds={EMPTY_SET as Set<string>}
          showEdgeFlow={false}
          safeInsets={{
            top: 76,
            right: inspectorOpen ? 16 + 312 + 16 : 24,
            bottom: ctaDismissed ? 76 : 124,
            left: 24,
          }}
        />

        {inspectorOpen && (
          <InspectorPanel
            selection={selection}
            topology={loaded.topology}
            findings={loaded.findings}
            heuristicsEnabled={heuristicsEnabled}
            activeFindingId={activeFindingId}
            onSelectFinding={setActiveFindingId}
            bindings={[]}
            draftMode={false}
            dropzoneMode
            focusTarget={null}
            onToggleFocus={NOOP}
            isEdgeRemoved={() => false}
            onToggleRemoveEdge={NOOP}
            onOpenDrilldown={NOOP}
            onSelectService={(svc) => handleSelect({ type: "service", service: svc })}
            onClose={() => {
              setSelection(null);
              setInspectorOpen(false);
            }}
          />
        )}
      </main>

      {!ctaDismissed && (
        <aside className="dropzone-cta-bar" aria-label="Self-hosted deployment">
          <span className="dropzone-cta-text">
            Want live OTLP traces, diffs &amp; code drill-down?
          </span>
          <code className="dropzone-cta-cmd">{SELF_HOSTED_DOCKER_CMD}</code>
          <button className="btn btn-sm" onClick={handleCopyDockerCmd}>
            <CopyIcon size={12} />
            <span>Copy</span>
          </button>
          {GITHUB_URL && (
            <a
              className="btn btn-sm"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
          )}
          <button
            className="btn-icon-square dropzone-cta-dismiss"
            onClick={() => setCtaDismissed(true)}
            title="Dismiss banner"
            aria-label="Dismiss banner"
          >
            ×
          </button>
        </aside>
      )}
    </div>
  );
};
