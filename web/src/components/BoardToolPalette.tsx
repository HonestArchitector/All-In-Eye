import React, { useEffect, useMemo, useRef, useState } from "react";
import { BOARD_TEMPLATES } from "../domain/boardTemplates";
import type { UserObjectTemplate } from "../domain/userTemplates";
import type { DraftContainerKind, DraftNode } from "../domain/types";
import {
  ArrowConnectIcon,
  AutoLayoutIcon,
  BoxNodeIcon,
  CommentPinIcon,
  FrameContainerIcon,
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
  | "connect"
  | "note"
  | "comment";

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
  canComment = false,
  commentOnly = false,
  shifted = false,
  allowedPalette,
}) => {
  const [localTemplatesOpen, setLocalTemplatesOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");
  const templatesRef = useRef<HTMLDivElement | null>(null);
  const templatesOpen = controlledTemplatesOpen ?? localTemplatesOpen;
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
  const filteredTemplates = useMemo(() => {
    if (!allowedSet) return BOARD_TEMPLATES;
    return BOARD_TEMPLATES.filter((tpl) => {
      const built = tpl.build(0, 0, "check");
      return (
        built.containers.every((c) => allowedSet.has(c.kind)) &&
        built.nodes.every((n) => allowedSet.has(n.kind))
      );
    });
  }, [allowedSet]);
  const toggleTemplates = () => {
    if (onToggleTemplates) onToggleTemplates();
    else setLocalTemplatesOpen((v) => !v);
  };
  const closeTemplates = () => {
    if (onToggleTemplates && templatesOpen) onToggleTemplates();
    else setLocalTemplatesOpen(false);
  };
  const selectTool = (tool: BoardEditorTool) => {
    closeTemplates();
    onSelectTool(tool);
  };

  useEffect(() => {
    if (!templatesOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (templatesRef.current && !templatesRef.current.contains(e.target as Node)) {
        closeTemplates();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeTemplates();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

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
        className={`palette-btn ${activeTool === "select" && !templatesOpen ? "palette-btn-active" : ""}`}
        onClick={() => selectTool("select")}
        title="Select & Move (V)"
        aria-label="Select and move"
        aria-pressed={activeTool === "select" && !templatesOpen}
      >
        <PointerIcon size={15} />
        <span className="palette-kbd">V</span>
      </button>

      {allowService && (
        <button
          className={`palette-btn ${activeTool === "service" ? "palette-btn-active" : ""}`}
          onClick={() => selectTool("service")}
          title="Place Service — click canvas to place (S)"
          aria-label="Place service"
          aria-pressed={activeTool === "service"}
        >
          <BoxNodeIcon size={15} />
          <span className="palette-kbd">S</span>
        </button>
      )}

      {allowContainer && (
        <button
          className={`palette-btn ${activeTool === "container" && !templatesOpen ? "palette-btn-active" : ""}`}
          onClick={() => {
            if (!filteredContainerKinds.some((k) => k.value === containerKind)) {
              onContainerKindChange(filteredContainerKinds[0].value);
            }
            if (activeTool === "container" && !templatesOpen) {
              selectTool("select");
            } else {
              selectTool("container");
            }
          }}
          title="Place Container / Group (G)"
          aria-label="Place container or group"
          aria-pressed={activeTool === "container" && !templatesOpen}
        >
          <FrameContainerIcon size={15} />
          <span className="palette-kbd">G</span>
        </button>
      )}

      {allowResource && (
        <button
          className={`palette-btn ${activeTool === "resource" && !templatesOpen ? "palette-btn-active" : ""}`}
          onClick={() => {
            if (!filteredResourceKinds.some((k) => k.value === resourceKind)) {
              onResourceKindChange(filteredResourceKinds[0].value);
            }
            if (activeTool === "resource" && !templatesOpen) {
              selectTool("select");
            } else {
              selectTool("resource");
            }
          }}
          title="Place Resource — Table, Topic or Cache (R)"
          aria-label="Place resource"
          aria-pressed={activeTool === "resource" && !templatesOpen}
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

      {filteredTemplates.length > 0 && (
        <div ref={templatesRef} style={{ position: "relative" }}>
          <button
            className={`palette-btn ${templatesOpen ? "palette-btn-active" : ""}`}
            onClick={toggleTemplates}
            title="Insert Architecture Pattern Template (T)"
            aria-label="Insert architecture pattern template"
            aria-expanded={templatesOpen}
            aria-haspopup="menu"
          >
            <TemplatesGridIcon size={15} />
            <span className="palette-kbd">T</span>
          </button>

          {templatesOpen && (
            <div className="palette-popover" role="menu">
              <div className="dropdown-label">Pattern Templates</div>
              {filteredTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  className="palette-template-item"
                  role="menuitem"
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
                        className="btn btn-secondary btn-sm"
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
                          role="menuitem"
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

      {!templatesOpen && activeTool === "container" && allowContainer && (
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

      {!templatesOpen && activeTool === "resource" && allowResource && (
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
