import React, { useEffect, useRef, useState } from "react";
import { MAX_BOARD_JSON_BYTES } from "../domain/boardStorage";
import { dedupePresenceParticipants, getInitials } from "../domain/collaboration";
import type { BoardEditLock, BoardPresenceEntry, DraftOverlay } from "../domain/types";
import { CloseIcon, LockIcon, MoreHorizontalIcon, UnlockIcon } from "./Icons";

interface DraftToolbarProps {
  draft: DraftOverlay;
  isDirty?: boolean;
  onSaveDraft: () => void;
  onClearDraft: () => void;
  onResetPositions: () => void;
  onExportBoardJson?: () => void;
  onImportBoardJson?: (rawJson: string) => void;
  onShareDraft?: () => void;
  onRevokeShare?: () => void;
  onOpenBoardInfo?: () => void;
  boardInfoOpen?: boolean;
  saving: boolean;
  participants?: BoardPresenceEntry[];
  boardLock?: BoardEditLock | null;
  clientId?: string;
  canEdit?: boolean;
  onAcquireLock?: () => void;
  onReleaseLock?: () => void;
  resolvedPinsCount?: number;
  hideResolvedPins?: boolean;
  onToggleHideResolvedPins?: () => void;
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
  onExportBoardJson,
  onImportBoardJson,
  onShareDraft,
  onRevokeShare,
  onOpenBoardInfo,
  boardInfoOpen = false,
  saving,
  participants = [],
  boardLock = null,
  clientId = "",
  canEdit = true,
  onAcquireLock,
  onReleaseLock,
  resolvedPinsCount = 0,
  hideResolvedPins = false,
  onToggleHideResolvedPins,
}) => {
  const [activeTool, setActiveTool] = useState<PopoverTool>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeTool) {
      setConfirmClear(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setActiveTool(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setActiveTool(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeTool]);

  const deduped = dedupePresenceParticipants(participants, boardLock?.clientId ?? null);
  const visibleAvatars = deduped.slice(0, 5);
  const overflowCount = Math.max(0, deduped.length - visibleAvatars.length);
  const holdsLock = Boolean(boardLock && clientId && boardLock.clientId === clientId);
  const lockedByOther = Boolean(boardLock && clientId && boardLock.clientId !== clientId);

  const totalChanges =
    draft.addedNodes.length +
    (draft.addedContainers?.length ?? 0) +
    draft.addedEdges.length +
    draft.removedEdges.length +
    draft.notes.length;

  return (
    <>
      {activeTool === "share" && onShareDraft && (
        <div ref={popoverRef} className="dock-popover" role="dialog" aria-label="Share Read-Only Plan Link">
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
                  id="aie-share-url"
                  name="shareUrl"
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
        <div ref={popoverRef} className="dock-popover" role="menu" aria-label="Board actions" style={{ minWidth: 210 }}>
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
            {onExportBoardJson && (
              <button
                className="dropdown-item"
                onClick={() => {
                  onExportBoardJson();
                  setActiveTool(null);
                }}
              >
                <span>Export Board (.json)</span>
                <span className="dropdown-hint">JSON</span>
              </button>
            )}
            {onImportBoardJson && (
              <button
                className="dropdown-item"
                onClick={() => {
                  setActiveTool(null);
                  importInputRef.current?.click();
                }}
              >
                <span>Import Board (.json)</span>
                <span className="dropdown-hint">JSON</span>
              </button>
            )}
            {totalChanges > 0 && (
              <button
                className="dropdown-item"
                style={{ color: "var(--danger)", fontWeight: confirmClear ? 700 : undefined }}
                onClick={() => {
                  if (!confirmClear) {
                    setConfirmClear(true);
                    return;
                  }
                  onClearDraft();
                  setConfirmClear(false);
                  setActiveTool(null);
                }}
              >
                <span>{confirmClear ? "Confirm Clear All?" : "Clear Planned Changes"}</span>
                <span className="dropdown-hint">{confirmClear ? "Click" : totalChanges}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <input
        id="aie-dock-import-board"
        name="dockImportBoardFile"
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: "none" }}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f && onImportBoardJson) {
            if (f.size > MAX_BOARD_JSON_BYTES) {
              window.alert(`Board file is too large (max ${MAX_BOARD_JSON_BYTES / (1024 * 1024)} MiB).`);
            } else {
              const text = await f.text();
              onImportBoardJson(text);
            }
          }
          e.target.value = "";
        }}
      />
      <div className="dock-edit-group">
        {visibleAvatars.length > 0 && (
          <div className="presence-avatar-stack" aria-label={`${deduped.length} active viewers`}>
            {visibleAvatars.map((p) => {
              const title = p.isEditing
                ? `${p.displayName} — Editing`
                : p.tabCount > 1
                  ? `${p.displayName} (${p.tabCount} tabs)`
                  : p.displayName;
              return (
                <span
                  key={p.key}
                  className={`presence-avatar ${p.isEditing ? "presence-avatar-editing" : ""}`}
                  title={title}
                  aria-label={title}
                >
                  {getInitials(p.displayName || p.subject)}
                  {p.isEditing && <span className="presence-editing-dot" aria-hidden="true" />}
                </span>
              );
            })}
            {overflowCount > 0 && (
              <span
                className="presence-avatar presence-avatar-overflow"
                title={`${overflowCount} more viewer${overflowCount === 1 ? "" : "s"}`}
              >
                +{overflowCount}
              </span>
            )}
          </div>
        )}

        {canEdit && onAcquireLock && onReleaseLock && !lockedByOther && (
          holdsLock ? (
            <button
              type="button"
              className="btn btn-sm lock-chip-editing"
              onClick={onReleaseLock}
              title="You hold the advisory edit lock — click to release"
            >
              <LockIcon size={11} />
              <span>Editing · Unlock</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onAcquireLock}
              title="Acquire advisory edit lock to prevent overlapping edits"
            >
              <UnlockIcon size={11} />
              <span>Lock</span>
            </button>
          )
        )}

        {resolvedPinsCount > 0 && onToggleHideResolvedPins && (
          <button
            type="button"
            className={`btn btn-sm ${hideResolvedPins ? "btn-findings-active" : ""}`}
            onClick={onToggleHideResolvedPins}
            title={hideResolvedPins ? "Show resolved comment pins" : "Hide resolved comment pins"}
          >
            {hideResolvedPins ? `Show resolved (${resolvedPinsCount})` : "Hide resolved"}
          </button>
        )}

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

        {onShareDraft && (
          <button
            className={`btn btn-sm ${activeTool === "share" || draft.shareToken || draft.isShared ? "btn-accent" : ""}`}
            onClick={() => setActiveTool((t) => (t === "share" ? null : "share"))}
            title="Share this plan via read-only link"
          >
            {draft.shareToken || draft.isShared ? "Shared ✓" : "Share"}
          </button>
        )}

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
