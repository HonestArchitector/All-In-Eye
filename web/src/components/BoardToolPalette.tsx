import React, { useState } from "react";
import { BOARD_TEMPLATES } from "../domain/boardTemplates";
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
  templatesOpen?: boolean;
  onToggleTemplates?: () => void;
  canComment?: boolean;
  commentOnly?: boolean;
  shifted?: boolean;
}

const CONTAINER_KINDS: Array<{ value: DraftContainerKind; label: string }> = [
  { value: "postgres", label: "PostgreSQL" },
  { value: "kafka", label: "Kafka" },
  { value: "redis", label: "Redis" },
  { value: "rabbitmq", label: "RabbitMQ" },
  { value: "mysql", label: "MySQL" },
  { value: "mongodb", label: "MongoDB" },
  { value: "domain", label: "Domain" },
];

const RESOURCE_KINDS: Array<{ value: Exclude<DraftNode["kind"], "service">; label: string }> = [
  { value: "table", label: "Table" },
  { value: "topic", label: "Topic" },
  { value: "cache", label: "Cache" },
];

export const BoardToolPalette: React.FC<BoardToolPaletteProps> = ({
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
  templatesOpen: controlledTemplatesOpen,
  onToggleTemplates,
  canComment = false,
  commentOnly = false,
  shifted = false,
}) => {
  const [localTemplatesOpen, setLocalTemplatesOpen] = useState(false);
  const templatesOpen = controlledTemplatesOpen ?? localTemplatesOpen;
  const toggleTemplates = () => {
    if (onToggleTemplates) onToggleTemplates();
    else setLocalTemplatesOpen((v) => !v);
  };
  const closeTemplates = () => {
    if (onToggleTemplates && templatesOpen) onToggleTemplates();
    else setLocalTemplatesOpen(false);
  };

  if (commentOnly) {
    return (
      <aside className={`board-palette ${shifted ? "board-palette-shifted" : ""}`} aria-label="Board comment tools">
        <button
          className={`palette-btn ${activeTool === "select" ? "palette-btn-active" : ""}`}
          onClick={() => onSelectTool("select")}
          title="Select & Pan (V)"
        >
          <PointerIcon size={15} />
          <span className="palette-kbd">V</span>
        </button>
        <button
          className={`palette-btn ${activeTool === "comment" ? "palette-btn-active" : ""}`}
          onClick={() => onSelectTool("comment")}
          title="Drop Comment Pin on canvas (M)"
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
        className={`palette-btn ${activeTool === "select" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("select")}
        title="Select & Move (V)"
      >
        <PointerIcon size={15} />
        <span className="palette-kbd">V</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "service" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("service")}
        title="Place Service — click canvas to place (S)"
      >
        <BoxNodeIcon size={15} />
        <span className="palette-kbd">S</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "container" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("container")}
        title="Place Container / Group (G)"
      >
        <FrameContainerIcon size={15} />
        <span className="palette-kbd">G</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "resource" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("resource")}
        title="Place Resource — Table, Topic or Cache (R)"
      >
        <ResourceDiamondIcon size={15} />
        <span className="palette-kbd">R</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "connect" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("connect")}
        title="Connect nodes — or drag from any node port (C)"
      >
        <ArrowConnectIcon size={15} />
        <span className="palette-kbd">C</span>
      </button>

      <button
        className={`palette-btn ${activeTool === "note" ? "palette-btn-active" : ""}`}
        onClick={() => onSelectTool("note")}
        title="Place Architectural Note (N)"
      >
        <NoteIcon size={15} />
        <span className="palette-kbd">N</span>
      </button>

      {canComment && (
        <button
          className={`palette-btn ${activeTool === "comment" ? "palette-btn-active" : ""}`}
          onClick={() => onSelectTool("comment")}
          title="Drop Comment Pin on canvas (M)"
        >
          <CommentPinIcon size={15} />
          <span className="palette-kbd">M</span>
        </button>
      )}

      <div className="palette-sep" />

      <div style={{ position: "relative" }}>
        <button
          className={`palette-btn ${templatesOpen ? "palette-btn-active" : ""}`}
          onClick={toggleTemplates}
          title="Insert Architecture Pattern Template (T)"
        >
          <TemplatesGridIcon size={15} />
          <span className="palette-kbd">T</span>
        </button>

        {templatesOpen && (
          <div className="palette-popover" role="menu">
            <div className="dropdown-label">Pattern Templates</div>
            {BOARD_TEMPLATES.map((tpl) => (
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
          </div>
        )}
      </div>

      <button
        className="palette-btn"
        onClick={onAutoLayout}
        title="Auto-Layout manual nodes & containers"
      >
        <AutoLayoutIcon size={15} />
      </button>

      <div className="palette-sep" />

      <button
        className="palette-btn"
        onClick={onUndo}
        disabled={!canUndo}
        title="Undo (Ctrl+Z)"
      >
        <UndoIcon size={15} />
      </button>
      <button
        className="palette-btn"
        onClick={onRedo}
        disabled={!canRedo}
        title="Redo (Ctrl+Shift+Z)"
      >
        <RedoIcon size={15} />
      </button>

      {activeTool === "container" && (
        <div className="palette-subpicker">
          <div className="dropdown-label">Container Type</div>
          {CONTAINER_KINDS.map((k) => (
            <button
              key={k.value}
              className={`dropdown-item ${containerKind === k.value ? "dropdown-item-active" : ""}`}
              onClick={() => onContainerKindChange(k.value)}
            >
              <span>{k.label}</span>
            </button>
          ))}
        </div>
      )}

      {activeTool === "resource" && (
        <div className="palette-subpicker">
          <div className="dropdown-label">Resource Type</div>
          {RESOURCE_KINDS.map((k) => (
            <button
              key={k.value}
              className={`dropdown-item ${resourceKind === k.value ? "dropdown-item-active" : ""}`}
              onClick={() => onResourceKindChange(k.value)}
            >
              <span>{k.label}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
};
