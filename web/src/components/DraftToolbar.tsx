import React, { useState } from "react";
import type { DraftOverlay } from "../domain/types";
import { CloseIcon, MoreHorizontalIcon } from "./Icons";

interface DraftToolbarProps {
  draft: DraftOverlay;
  isDirty?: boolean;
  onSaveDraft: () => void;
  onClearDraft: () => void;
  onResetPositions: () => void;
  onShareDraft: () => void;
  onRevokeShare: () => void;
  onOpenBoardInfo?: () => void;
  boardInfoOpen?: boolean;
  saving: boolean;
}

type PopoverTool = "share" | "more" | null;

/**
 * Compact Board Lifecycle controls rendered inside the bottom dock.
 * Element creation (Service / Container / Resource / Edge / Note / Templates) lives
 * exclusively in the left BoardToolPalette to avoid duplicate controls.
 */
export const DraftToolbar: React.FC<DraftToolbarProps> = ({
  draft,
  isDirty = false,
  onSaveDraft,
  onClearDraft,
  onResetPositions,
  onShareDraft,
  onRevokeShare,
  onOpenBoardInfo,
  boardInfoOpen = false,
  saving,
}) => {
  const [activeTool, setActiveTool] = useState<PopoverTool>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  const totalChanges =
    draft.addedNodes.length +
    (draft.addedContainers?.length ?? 0) +
    draft.addedEdges.length +
    draft.removedEdges.length +
    draft.notes.length;

  return (
    <>
      {activeTool === "share" && (
        <div className="dock-popover" role="dialog" aria-label="Share Read-Only Plan Link">
          <div className="dock-popover-header">
            <span>Share Read-Only Plan Link</span>
            <button className="btn-icon" onClick={() => setActiveTool(null)} title="Close">
              <CloseIcon size={14} />
            </button>
          </div>
          <div className="dock-popover-form">
            {draft.shareToken ? (
              <>
                <input
                  className="input-sm"
                  readOnly
                  style={{ minWidth: 230 }}
                  value={`${window.location.origin}/?share=${draft.shareToken}`}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  className="btn btn-sm btn-accent"
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/?share=${draft.shareToken}`;
                    void navigator.clipboard?.writeText(url);
                    setCopiedShare(true);
                    window.setTimeout(() => setCopiedShare(false), 1800);
                  }}
                >
                  {copiedShare ? "Copied" : "Copy"}
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={onRevokeShare}
                  title="Revoke public read-only link"
                >
                  Revoke
                </button>
              </>
            ) : draft.isShared ? (
              <>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  Active read-only link (token hashed on server)
                </span>
                <button
                  className="btn btn-sm btn-accent"
                  type="button"
                  onClick={onShareDraft}
                  disabled={saving}
                >
                  Rotate Link
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={onRevokeShare}
                  title="Revoke public read-only link"
                >
                  Revoke
                </button>
              </>
            ) : (
              <>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  Create a read-only link for RFC / Slack / Confluence
                </span>
                <button
                  className="btn btn-sm btn-accent"
                  type="button"
                  onClick={onShareDraft}
                  disabled={saving}
                >
                  Create Link
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {activeTool === "more" && (
        <div className="dock-popover" role="menu" aria-label="Board actions" style={{ minWidth: 210 }}>
          <div className="dock-popover-header">
            <span>Board Actions</span>
            <button className="btn-icon" onClick={() => setActiveTool(null)} title="Close">
              <CloseIcon size={14} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <button
              className="dropdown-item"
              onClick={() => {
                onResetPositions();
                setActiveTool(null);
              }}
            >
              <span>Reset Node Positions</span>
              <span className="dropdown-hint">Layout</span>
            </button>
            {totalChanges > 0 && (
              <button
                className="dropdown-item"
                style={{ color: "var(--danger)" }}
                onClick={() => {
                  onClearDraft();
                  setActiveTool(null);
                }}
              >
                <span>Clear Planned Changes</span>
                <span className="dropdown-hint">{totalChanges}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="dock-edit-group">
        {totalChanges > 0 && (
          <span className="dock-changes-pill" title="Planned changes on this board">
            {totalChanges}
          </span>
        )}

        <button
          className={`btn btn-sm ${isDirty ? "btn-accent" : ""}`}
          onClick={onSaveDraft}
          disabled={saving}
          title={isDirty ? "Save unsaved board changes" : "Save board"}
        >
          {saving ? "Saving..." : isDirty ? "Save •" : "Save"}
        </button>

        <button
          className={`btn btn-sm ${activeTool === "share" || draft.shareToken || draft.isShared ? "btn-accent" : ""}`}
          onClick={() => setActiveTool((t) => (t === "share" ? null : "share"))}
          title="Share this plan via read-only link"
        >
          {draft.shareToken || draft.isShared ? "Shared ✓" : "Share"}
        </button>

        {onOpenBoardInfo && (
          <button
            className={`btn btn-sm ${boardInfoOpen ? "btn-accent" : ""}`}
            onClick={onOpenBoardInfo}
            title="Open Board Info: Approval Status, Version History & Comments"
          >
            Board Info
          </button>
        )}

        <button
          className={`btn btn-sm ${activeTool === "more" ? "btn-accent" : ""}`}
          onClick={() => setActiveTool((t) => (t === "more" ? null : "more"))}
          title="More board actions (Reset Layout, Clear)"
          aria-label="More board actions"
        >
          <MoreHorizontalIcon size={14} />
        </button>
      </div>
    </>
  );
};
