import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ARCHITECTURE_LAYER_LABELS,
  getPresetsByLayer,
  type ArchitecturePreset,
} from "../domain/architecturePresets";
import { BOARD_TEMPLATES } from "../domain/boardTemplates";
import type { UserObjectTemplate } from "../domain/userTemplates";
import type { ArchitectureLayer, DraftContainerKind, DraftNode } from "../domain/types";
import { useScrollFades } from "../hooks/useScrollFades";
import {
  ArrowConnectIcon,
  AutoLayoutIcon,
  BoxNodeIcon,
  CommentPinIcon,
  FrameContainerIcon,
  LayersIcon,
  NoteIcon,
  PointerIcon,
  RedoIcon,
  ResourceDiamondIcon,
  TemplatesGridIcon,
  UndoIcon,
} from "./Icons";

export type BoardEditorTool =
  | "select"
  | "service"
  | "container"
  | "resource"
  | "preset"
  | "connect"
  | "note"
  | "comment";

const LAYER_ORDER: readonly ArchitectureLayer[] = [
  "edge",
  "routing",
  "compute",
  "storage",
  "async",
];

export function getFilteredPresetGroups(
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>
): Array<{ layer: ArchitectureLayer; label: string; presets: ArchitecturePreset[] }> {
  const allowedSet = allowedPalette ? new Set<string>(allowedPalette) : null;
  const byLayer = getPresetsByLayer();
  const groups: Array<{ layer: ArchitectureLayer; label: string; presets: ArchitecturePreset[] }> = [];
  for (const layer of LAYER_ORDER) {
    const list = byLayer[layer].filter((preset) => {
      if (!allowedSet) return true;
      return preset.targetType === "node"
        ? Boolean(preset.nodeKind && allowedSet.has(preset.nodeKind))
        : Boolean(preset.containerKind && allowedSet.has(preset.containerKind));
    });
    if (list.length > 0) {
      groups.push({ layer, label: ARCHITECTURE_LAYER_LABELS[layer], presets: list });
    }
  }
  return groups;
}

export function getFilteredTemplates(
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>
) {
  if (!allowedPalette) return BOARD_TEMPLATES;
  const allowedSet = new Set<string>(allowedPalette);
  return BOARD_TEMPLATES.filter((tpl) => {
    const built = tpl.build(0, 0, "check");
    return (
      built.containers.every((c) => allowedSet.has(c.kind)) &&
      built.nodes.every((n) => allowedSet.has(n.kind))
    );
  });
}

interface BoardToolPaletteProps {
  activeTool: BoardEditorTool;
  onSelectTool: (tool: BoardEditorTool) => void;
  containerKind: DraftContainerKind;
  onContainerKindChange: (kind: DraftContainerKind) => void;
  resourceKind: Exclude<DraftNode["kind"], "service">;
  onResourceKindChange: (kind: Exclude<DraftNode["kind"], "service">) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onAutoLayout: () => void;
  onInsertTemplate: (templateId: string) => void;
  userTemplates?: UserObjectTemplate[];
  onInsertUserTemplate?: (tpl: UserObjectTemplate) => void;
  onSaveAsTemplate?: (name: string) => void;
  onDeleteUserTemplate?: (id: string) => void;
  canSaveTemplate?: boolean;
  templatesOpen?: boolean;
  onToggleTemplates?: () => void;
  activePresetId?: string | null;
  onSelectPreset?: (presetId: string) => void;
  presetsOpen?: boolean;
  onTogglePresets?: () => void;
  canComment?: boolean;
  commentOnly?: boolean;
  shifted?: boolean;
  allowedPalette?: Array<DraftNode["kind"] | DraftContainerKind>;
}

const CONTAINER_KINDS: Array<{ value: DraftContainerKind; label: string }> = [
  { value: "postgres", label: "PostgreSQL" },
  { value: "kafka", label: "Kafka" },
  { value: "redis", label: "Redis" },
  { value: "rabbitmq", label: "RabbitMQ" },
  { value: "mysql", label: "MySQL" },
  { value: "mongodb", label: "MongoDB" },
  { value: "http", label: "HTTP / External" },
  { value: "domain", label: "Domain" },
];

const RESOURCE_KINDS: Array<{ value: Exclude<DraftNode["kind"], "service">; label: string }> = [
  { value: "table", label: "Table" },
  { value: "topic", label: "Topic" },
  { value: "queue", label: "Queue" },
  { value: "cache", label: "Cache" },
  { value: "endpoint", label: "Endpoint" },
  { value: "database", label: "Database" },
];

export const BoardToolPalette: React.FC<BoardToolPaletteProps> = React.memo(({
  activeTool,
  onSelectTool,
  containerKind,
  onContainerKindChange,
  resourceKind,
  onResourceKindChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onAutoLayout,
  onInsertTemplate,
  userTemplates = [],
  onInsertUserTemplate,
  onSaveAsTemplate,
  onDeleteUserTemplate,
  canSaveTemplate = false,
  templatesOpen: controlledTemplatesOpen,
  onToggleTemplates,
  activePresetId = null,
  onSelectPreset,
  presetsOpen: controlledPresetsOpen,
  onTogglePresets,
  canComment = false,
  commentOnly = false,
  shifted = false,
  allowedPalette,
}) => {
  const [localTemplatesOpen, setLocalTemplatesOpen] = useState(false);
  const [localPresetsOpen, setLocalPresetsOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");
  const templatesRef = useRef<HTMLDivElement | null>(null);
  const templatesBtnRef = useRef<HTMLButtonElement | null>(null);
  const presetsBtnRef = useRef<HTMLButtonElement | null>(null);
  const presetsPopoverRef = useRef<HTMLDivElement | null>(null);
  const presetsScrollRef = useRef<HTMLDivElement | null>(null);
  const templatesOpen = controlledTemplatesOpen ?? localTemplatesOpen;
  const presetsOpen = controlledPresetsOpen ?? localPresetsOpen;
  const presetScrollFades = useScrollFades(presetsScrollRef, presetsOpen ? "open" : "closed");
  const allowedSet = useMemo(
    () => (allowedPalette ? new Set<string>(allowedPalette) : null),
    [allowedPalette]
  );
  const allowService = !allowedSet || allowedSet.has("service");
  const filteredContainerKinds = allowedSet
    ? CONTAINER_KINDS.filter((k) => allowedSet.has(k.value))
    : CONTAINER_KINDS;
  const filteredResourceKinds = allowedSet
    ? RESOURCE_KINDS.filter((k) => allowedSet.has(k.value))
    : RESOURCE_KINDS;
  const allowContainer = filteredContainerKinds.length > 0;
  const allowResource = filteredResourceKinds.length > 0;
  const filteredPresetGroups = useMemo(
    () => getFilteredPresetGroups(allowedPalette),
    [allowedPalette]
  );
  const totalFilteredPresets = useMemo(
    () => filteredPresetGroups.reduce((sum, g) => sum + g.presets.length, 0),
    [filteredPresetGroups]
  );
  const filteredTemplates = useMemo(
    () => getFilteredTemplates(allowedPalette),
    [allowedPalette]
  );
  const closeTemplates = useCallback(
    (restoreFocus = false) => {
      if (onToggleTemplates && templatesOpen) onToggleTemplates();
      else setLocalTemplatesOpen(false);
      if (restoreFocus) {
        window.requestAnimationFrame(() => {
          templatesBtnRef.current?.focus();
        });
      }
    },
    [onToggleTemplates, templatesOpen]
  );
  const closePresets = useCallback(
    (restoreFocus = false) => {
      if (onTogglePresets && presetsOpen) onTogglePresets();
      else setLocalPresetsOpen(false);
      if (restoreFocus) {
        window.requestAnimationFrame(() => {
          presetsBtnRef.current?.focus();
        });
      }
    },
    [onTogglePresets, presetsOpen]
  );
  const toggleTemplates = () => {
    if (!templatesOpen && presetsOpen) closePresets(false);
    if (onToggleTemplates) onToggleTemplates();
    else setLocalTemplatesOpen((v) => !v);
  };
  const togglePresets = () => {
    if (!presetsOpen && templatesOpen) closeTemplates(false);
    if (onTogglePresets) onTogglePresets();
    else setLocalPresetsOpen((v) => !v);
  };
  const selectTool = (tool: BoardEditorTool) => {
    closeTemplates(false);
    closePresets(false);
    onSelectTool(tool);
  };

  useEffect(() => {
    if (!presetsOpen) return;
    const raf = window.requestAnimationFrame(() => {
      const pop = presetsPopoverRef.current;
      if (!pop) return;
      const preferred = activePresetId
        ? pop.querySelector<HTMLButtonElement>(`[data-preset-id="${activePresetId}"]`)
        : null;
      const first = pop.querySelector<HTMLButtonElement>('[role="menuitem"]');
      (preferred ?? first)?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [presetsOpen, activePresetId]);

  useEffect(() => {
    if (!templatesOpen && !presetsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (templatesOpen && templatesRef.current && !templatesRef.current.contains(target)) {
        closeTemplates(false);
      }
      if (
        presetsOpen &&
        presetsPopoverRef.current &&
        !presetsPopoverRef.current.contains(target) &&
        !presetsBtnRef.current?.contains(target)
      ) {
        closePresets(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Capture-phase stopImmediatePropagation ensures Esc closes only the open
        // palette popover without cascading to canvas selection/tool-reset listeners.
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (presetsOpen) closePresets(true);
        if (templatesOpen) closeTemplates(true);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [templatesOpen, presetsOpen, closeTemplates, closePresets]);

  if (commentOnly) {
    return (
      <aside className={`board-palette ${shifted ? "board-palette-shifted" : ""}`} aria-label="Board comment tools">
        <button
          className={`palette-btn ${activeTool === "select" ? "palette-btn-active" : ""}`}
          onClick={() => onSelectTool("select")}
          title="Select & Pan (V)"
          aria-label="Select and pan"
          aria-pressed={activeTool === "select"}
        >
          <PointerIcon size={15} />
          <span className="palette-kbd">V</span>
        </button>
        <button
          className={`palette-btn ${activeTool === "comment" ? "palette-btn-active" : ""}`}
          onClick={() => onSelectTool("comment")}
          title="Drop Comment Pin on canvas (M)"
          aria-label="Drop comment pin"
          aria-pressed={activeTool === "comment"}
        >
          <CommentPinIcon size={15} />
          <span className="palette-kbd">M</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className={`board-palette ${shifted ? "board-palette-shifted" : ""}`} aria-label="Board drawing tools">
      <button
        className={`palette-btn ${activeTool === "select" && !templatesOpen && !presetsOpen ? "palette-btn-active" : ""}`}
        onClick={() => selectTool("select")}
        title="Select & Move (V)"
        aria-label="Select and move"
        aria-pressed={activeTool === "select" && !templatesOpen && !presetsOpen}
      >
        <PointerIcon size={15} />
        <span className="palette-kbd">V</span>
      </button>

      {allowService && (
        <button
          className={`palette-btn ${activeTool === "service" && !presetsOpen && !templatesOpen ? "palette-btn-active" : ""}`}
          onClick={() => selectTool("service")}
          title="Place Service — click canvas to place (S)"
          aria-label="Place service"
          aria-pressed={activeTool === "service" && !presetsOpen && !templatesOpen}
        >
          <BoxNodeIcon size={15} />
          <span className="palette-kbd">S</span>
        </button>
      )}

      {allowContainer && (
        <button
          className={`palette-btn ${activeTool === "container" && !templatesOpen && !presetsOpen ? "palette-btn-active" : ""}`}
          onClick={() => {
            if (!filteredContainerKinds.some((k) => k.value === containerKind)) {
              onContainerKindChange(filteredContainerKinds[0].value);
            }
            if (activeTool === "container" && !templatesOpen && !presetsOpen) {
              selectTool("select");
            } else {
              selectTool("container");
            }
          }}
          title="Place Container / Group (G)"
          aria-label="Place container or group"
          aria-pressed={activeTool === "container" && !templatesOpen && !presetsOpen}
        >
          <FrameContainerIcon size={15} />
          <span className="palette-kbd">G</span>
        </button>
      )}

      {allowResource && (
        <button
          className={`palette-btn ${activeTool === "resource" && !templatesOpen && !presetsOpen ? "palette-btn-active" : ""}`}
          onClick={() => {
            if (!filteredResourceKinds.some((k) => k.value === resourceKind)) {
              onResourceKindChange(filteredResourceKinds[0].value);
            }
            if (activeTool === "resource" && !templatesOpen && !presetsOpen) {
              selectTool("select");
            } else {
              selectTool("resource");
            }
          }}
          title="Place Resource — Table, Topic or Cache (R)"
          aria-label="Place resource"
          aria-pressed={activeTool === "resource" && !templatesOpen && !presetsOpen}
        >
          <ResourceDiamondIcon size={15} />
          <span className="palette-kbd">R</span>
        </button>
      )}

      <button
        className={`palette-btn ${activeTool === "connect" ? "palette-btn-active" : ""}`}
        onClick={() => selectTool("connect")}
        title="Connect nodes — or drag from any node port (C)"
        aria-label="Connect nodes"
        aria-pressed={activeTool === "connect"}
      >
        <ArrowConnectIcon size={15} />
        <span className="palette-kbd">C</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "note" ? "palette-btn-active" : ""}`}
        onClick={() => selectTool("note")}
        title="Place Architectural Note (N)"
        aria-label="Place architectural note"
        aria-pressed={activeTool === "note"}
      >
        <NoteIcon size={15} />
        <span className="palette-kbd">N</span>
      </button>

      {canComment && (
        <button
          className={`palette-btn ${activeTool === "comment" ? "palette-btn-active" : ""}`}
          onClick={() => selectTool("comment")}
          title="Drop Comment Pin on canvas (M)"
          aria-label="Drop comment pin"
          aria-pressed={activeTool === "comment"}
        >
          <CommentPinIcon size={15} />
          <span className="palette-kbd">M</span>
        </button>
      )}

      <div className="palette-sep" />

      {totalFilteredPresets > 0 && (
        <button
          ref={presetsBtnRef}
          className={`palette-btn ${presetsOpen || activeTool === "preset" ? "palette-btn-active" : ""}`}
          onClick={togglePresets}
          title="Add Architecture Component (P)"
          aria-label={
            activeTool === "preset" && !presetsOpen
              ? "Add architecture component (P, armed)"
              : "Add architecture component (P)"
          }
          aria-keyshortcuts="P"
          aria-expanded={presetsOpen}
          aria-controls="aie-palette-presets-menu"
          aria-haspopup="menu"
        >
          <LayersIcon size={15} />
          <span className="palette-kbd">P</span>
        </button>
      )}

      {filteredTemplates.length > 0 && (
        <div ref={templatesRef}>
          <button
            ref={templatesBtnRef}
            className={`palette-btn ${templatesOpen ? "palette-btn-active" : ""}`}
            onClick={toggleTemplates}
            title="Insert Architecture Pattern Template (T)"
            aria-label="Insert architecture pattern template"
            aria-expanded={templatesOpen}
            aria-controls="aie-palette-templates-dialog"
            aria-haspopup="dialog"
          >
            <TemplatesGridIcon size={15} />
            <span className="palette-kbd">T</span>
          </button>

          {templatesOpen && (
            <div id="aie-palette-templates-dialog" className="palette-popover" role="dialog" aria-label="Pattern and saved templates">
              <div className="dropdown-label">Pattern Templates</div>
              {filteredTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  className="palette-template-item"
                  onClick={() => {
                    onInsertTemplate(tpl.id);
                    closeTemplates();
                    onSelectTool("select");
                  }}
                >
                  <strong>{tpl.name}</strong>
                  <span>{tpl.description}</span>
                </button>
              ))}

              {(onSaveAsTemplate || userTemplates.length > 0) && (
                <>
                  <div className="dropdown-label" style={{ marginTop: 6, borderTop: "1px solid var(--border)", paddingTop: 6 }}>
                    My Templates
                  </div>
                  {onSaveAsTemplate && (
                    <div style={{ display: "flex", gap: 4, padding: "2px 6px 6px" }}>
                      <input
                        id="aie-save-obj-template"
                        name="saveObjectTemplateName"
                        type="text"
                        className="input input-sm"
                        aria-label="Template name"
                        placeholder="Save board as..."
                        value={newTemplateName}
                        onChange={(e) => setNewTemplateName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && canSaveTemplate && newTemplateName.trim()) {
                            onSaveAsTemplate(newTemplateName.trim());
                            setNewTemplateName("");
                          }
                        }}
                        disabled={!canSaveTemplate}
                        style={{ flex: 1, minWidth: 0, fontSize: 11.5, padding: "4px 6px" }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!canSaveTemplate || !newTemplateName.trim()}
                        onClick={() => {
                          if (!newTemplateName.trim()) return;
                          onSaveAsTemplate(newTemplateName.trim());
                          setNewTemplateName("");
                        }}
                        style={{ fontSize: 11, padding: "4px 8px" }}
                      >
                        Save
                      </button>
                    </div>
                  )}
                  {userTemplates.length === 0 ? (
                    <div className="muted" style={{ fontSize: 11, padding: "2px 8px 6px" }}>
                      No saved templates yet
                    </div>
                  ) : (
                    userTemplates.map((tpl) => (
                      <div
                        key={tpl.id}
                        style={{ display: "flex", alignItems: "center", gap: 4 }}
                      >
                        <button
                          className="palette-template-item"
                          style={{ flex: 1, minWidth: 0 }}
                          onClick={() => {
                            onInsertUserTemplate?.(tpl);
                            closeTemplates();
                            onSelectTool("select");
                          }}
                        >
                          <strong>{tpl.name}</strong>
                          <span>{tpl.description}</span>
                        </button>
                        {onDeleteUserTemplate && (
                          <button
                            type="button"
                            className="btn-icon"
                            title={`Delete template "${tpl.name}"`}
                            aria-label={`Delete template ${tpl.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteUserTemplate(tpl.id);
                            }}
                            style={{ fontSize: 14, padding: "2px 6px", color: "var(--muted)" }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      <button
        className="palette-btn"
        onClick={onAutoLayout}
        title="Auto-Layout manual nodes & containers"
        aria-label="Auto-layout board"
      >
        <AutoLayoutIcon size={15} />
      </button>

      <div className="palette-sep" />

      <button
        className="palette-btn"
        onClick={onUndo}
        disabled={!canUndo}
        title="Undo (Ctrl+Z)"
        aria-label="Undo"
      >
        <UndoIcon size={15} />
      </button>
      <button
        className="palette-btn"
        onClick={onRedo}
        disabled={!canRedo}
        title="Redo (Ctrl+Shift+Z)"
        aria-label="Redo"
      >
        <RedoIcon size={15} />
      </button>

      {presetsOpen && totalFilteredPresets > 0 && (
        <div
          ref={presetsPopoverRef}
          id="aie-palette-presets-menu"
          className="palette-preset-picker"
          role="menu"
          aria-label="Architecture Components"
          onKeyDown={(e) => {
            const pop = presetsPopoverRef.current;
            if (!pop) return;
            const items = Array.from(
              pop.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
            );
            if (items.length === 0) return;
            const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "ArrowDown") {
              e.preventDefault();
              items[(currentIdx + 1) % items.length].focus();
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              items[currentIdx <= 0 ? items.length - 1 : currentIdx - 1].focus();
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              items[(currentIdx + 1) % items.length].focus();
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              items[currentIdx <= 0 ? items.length - 1 : currentIdx - 1].focus();
            } else if (e.key === "Home") {
              e.preventDefault();
              items[0].focus();
            } else if (e.key === "End") {
              e.preventDefault();
              items[items.length - 1].focus();
            } else if (e.key === "Tab") {
              closePresets(false);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closePresets(true);
            }
          }}
        >
          <div className="palette-preset-header">
            <span>Architecture Components</span>
            <span className="palette-preset-esc-hint">Esc</span>
          </div>
          <div
            className={`palette-preset-scroll-wrap ${presetScrollFades.hasScrollTop ? "has-scroll-top" : ""} ${presetScrollFades.hasScrollBottom ? "has-scroll-bottom" : ""}`}
          >
            <div
              ref={presetsScrollRef}
              className="palette-preset-scroll"
              onScroll={presetScrollFades.onScroll}
            >
              {filteredPresetGroups.map(({ layer, label, presets }) => {
                const headingId = `aie-preset-layer-${layer}`;
                return (
                  <div
                    key={layer}
                    role="group"
                    aria-labelledby={headingId}
                    className="palette-preset-layer"
                  >
                    <div id={headingId} className="palette-preset-layer-label">
                      {label}
                    </div>
                    <div className="palette-preset-grid">
                      {presets.map((preset) => {
                        const isArmed = activeTool === "preset" && activePresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="menuitem"
                            data-preset-id={preset.id}
                            title={`${preset.name} — ${preset.description}`}
                            className={`palette-preset-btn ${isArmed ? "palette-preset-btn-active" : ""}`}
                            onClick={() => {
                              onSelectPreset?.(preset.id);
                              closePresets(false);
                              onSelectTool("preset");
                            }}
                          >
                            <span className="palette-preset-name">{preset.name}</span>
                            <span className="palette-preset-chip">{preset.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {!templatesOpen && !presetsOpen && activeTool === "container" && allowContainer && (
        <div className="palette-subpicker">
          <div className="dropdown-label">Container Type</div>
          {filteredContainerKinds.map((k) => (
            <button
              key={k.value}
              className={`dropdown-item ${containerKind === k.value ? "dropdown-item-active" : ""}`}
              aria-pressed={containerKind === k.value}
              onClick={() => onContainerKindChange(k.value)}
            >
              <span>{k.label}</span>
              {containerKind === k.value && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}

      {!templatesOpen && !presetsOpen && activeTool === "resource" && allowResource && (
        <div className="palette-subpicker">
          <div className="dropdown-label">Resource Type</div>
          {filteredResourceKinds.map((k) => (
            <button
              key={k.value}
              className={`dropdown-item ${resourceKind === k.value ? "dropdown-item-active" : ""}`}
              aria-pressed={resourceKind === k.value}
              onClick={() => onResourceKindChange(k.value)}
            >
              <span>{k.label}</span>
              {resourceKind === k.value && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
});
BoardToolPalette.displayName = "BoardToolPalette";
