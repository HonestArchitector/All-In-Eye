import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, atlasApi, BoardLockedError, RevisionConflictError } from "../api/client";
import { isStaticPlaygroundMode } from "../api/staticPlayground";
import {
  deleteLocalBoard,
  parseBoardFromJson,
  serializeBoardToJson,
  stripTransientShareFields,
  upsertLocalBoard,
} from "../domain/boardStorage";
import {
  applyBulkDeleteToBoard,
  applyBulkMoveToBoard,
} from "../domain/boardInteractions";
import { createDraftNodeFromPreset } from "../domain/architecturePresets";
import {
  autoLayoutDraftOverlay,
  BOARD_TEMPLATES,
  buildBoardFromTemplate,
  findTemplateInsertOrigin,
  inferDraftEdgeMeta,
} from "../domain/boardTemplates";
import {
  instantiateObjectTemplate,
  type UserObjectTemplate,
} from "../domain/userTemplates";
import { buildForkFromConflict } from "../domain/collaboration";
import type {
  BoardEditLock,
  BoardPresenceEntry,
  BoardStatus,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNode,
  DraftOverlay,
  DraftVersion,
  NodePosition,
  Team,
  TeamInteraction,
} from "../domain/types";

export interface RevisionConflictState {
  boardId: string;
  currentRevision: number;
  latestDraft: DraftOverlay;
}

interface UseBoardStateOptions {
  dropzoneMode: boolean;
  readOnly?: boolean;
  collaborationEnabled?: boolean;
  clientId?: string;
  displayName?: string;
  localAuthEnabled?: boolean;
  onAuthExpired?: () => void;
  showToast: (msg: string) => void;
  onClearDiff: () => void;
  onClearFocus: () => void;
  onClearSelection: () => void;
}

const MAX_HISTORY_ENTRIES = 50;
const PRESENCE_HEARTBEAT_MS = 15_000;

export function useBoardState({
  dropzoneMode,
  readOnly = false,
  collaborationEnabled = false,
  clientId = "",
  displayName,
  localAuthEnabled = false,
  onAuthExpired,
  showToast,
  onClearDiff,
  onClearFocus,
  onClearSelection,
}: UseBoardStateOptions) {
  const [boards, setBoards] = useState<DraftOverlay[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);
  const [boardPast, setBoardPast] = useState<DraftOverlay[]>([]);
  const [boardFuture, setBoardFuture] = useState<DraftOverlay[]>([]);
  const [boardDirty, setBoardDirty] = useState(false);
  const [boardVersions, setBoardVersions] = useState<DraftVersion[]>([]);
  const [participants, setParticipants] = useState<BoardPresenceEntry[]>([]);
  const [boardLock, setBoardLock] = useState<BoardEditLock | null>(null);
  const [revisionConflict, setRevisionConflict] = useState<RevisionConflictState | null>(null);

  const dragStartBoardRef = useRef<DraftOverlay | null>(null);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const activeBoardIdRef = useRef(activeBoardId);
  activeBoardIdRef.current = activeBoardId;
  const boardLockRef = useRef<BoardEditLock | null>(boardLock);
  boardLockRef.current = boardLock;
  const lockAttemptedForBoardRef = useRef<string | null>(null);
  const heartbeatStoppedRef = useRef(false);
  const editSeqRef = useRef(0);
  const onAuthExpiredRef = useRef(onAuthExpired);
  onAuthExpiredRef.current = onAuthExpired;

  const activeBoard = useMemo(
    () => boards.find((b) => b.id === activeBoardId) ?? null,
    [boards, activeBoardId]
  );

  useEffect(() => {
    setBoardPast([]);
    setBoardFuture([]);
    setBoardDirty(false);
    setRevisionConflict(null);
    dragStartBoardRef.current = null;
    lockAttemptedForBoardRef.current = null;
  }, [activeBoardId]);

  useEffect(() => {
    if (dropzoneMode || !activeBoardId) {
      setBoardVersions([]);
      return;
    }
    let cancelled = false;
    void atlasApi
      .listDraftVersions(activeBoardId)
      .then((vers) => {
        if (!cancelled) setBoardVersions(vers);
      })
      .catch(() => {
        if (!cancelled) setBoardVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeBoardId, dropzoneMode]);

  // Presence heartbeat (15s, paused when tab hidden) + cleanup on switch/unmount.
  useEffect(() => {
    if (!collaborationEnabled || !activeBoardId || !clientId || dropzoneMode) {
      setParticipants([]);
      setBoardLock(null);
      return;
    }

    const boardId = activeBoardId;
    let cancelled = false;
    heartbeatStoppedRef.current = false;

    const sendHeartbeat = async () => {
      if (cancelled || heartbeatStoppedRef.current || document.hidden) return;
      try {
        const res = await atlasApi.heartbeatPresence(boardId, clientId, displayName);
        if (cancelled) return;
        setParticipants(res.participants ?? []);
        setBoardLock(res.lock ?? null);
        // Renew advisory lock while this tab holds it.
        if (res.lock && res.lock.clientId === clientId && !readOnly) {
          void atlasApi
            .acquireDraftLock(boardId, clientId, { displayName })
            .then((lockRes) => {
              if (!cancelled && lockRes.lock) setBoardLock(lockRes.lock);
            })
            .catch(() => {});
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        }
      }
    };

    void sendHeartbeat();
    const intervalId = window.setInterval(() => {
      void sendHeartbeat();
    }, PRESENCE_HEARTBEAT_MS);

    const onVisibilityChange = () => {
      if (!document.hidden) {
        void sendHeartbeat();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (boardLockRef.current?.clientId === clientId) {
        void atlasApi.releaseDraftLock(boardId, clientId).catch(() => {});
      }
      void atlasApi.leavePresence(boardId, clientId).catch(() => {});
    };
  }, [activeBoardId, clientId, collaborationEnabled, displayName, dropzoneMode, localAuthEnabled, readOnly]);

  const handleAcquireLock = useCallback(async () => {
    if (readOnly || !collaborationEnabled || !clientId) return;
    const boardId = activeBoardIdRef.current;
    if (!boardId) return;
    try {
      const res = await atlasApi.acquireDraftLock(boardId, clientId, { displayName });
      if (activeBoardIdRef.current === boardId) {
        setBoardLock(res.lock);
      }
      showToast("Edit lock acquired");
    } catch (err) {
      if (err instanceof BoardLockedError) {
        if (activeBoardIdRef.current === boardId) setBoardLock(err.lock);
        showToast(`Board is locked by ${err.lock.displayName || err.lock.subject}`);
      } else if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
        heartbeatStoppedRef.current = true;
        onAuthExpiredRef.current?.();
      } else {
        showToast(`Lock failed: ${(err as Error).message}`);
      }
    }
  }, [clientId, collaborationEnabled, displayName, localAuthEnabled, readOnly, showToast]);

  const handleReleaseLock = useCallback(async () => {
    if (!collaborationEnabled || !clientId) return;
    const boardId = activeBoardIdRef.current;
    if (!boardId) return;
    try {
      await atlasApi.releaseDraftLock(boardId, clientId);
      if (activeBoardIdRef.current === boardId) {
        setBoardLock((prev) => (prev?.clientId === clientId ? null : prev));
        lockAttemptedForBoardRef.current = null;
      }
      showToast("Edit lock released");
    } catch (err) {
      showToast(`Unlock failed: ${(err as Error).message}`);
    }
  }, [clientId, collaborationEnabled, showToast]);

  const handleTakeOverLock = useCallback(async () => {
    if (readOnly || !collaborationEnabled || !clientId) return;
    const boardId = activeBoardIdRef.current;
    if (!boardId) return;
    const currentHolder =
      boardLockRef.current?.displayName || boardLockRef.current?.subject || "another editor";
    const ok = window.confirm(
      `Take over editing from "${currentHolder}"? Any unsaved changes in their tab may conflict on save.`
    );
    if (!ok) return;
    try {
      const res = await atlasApi.acquireDraftLock(boardId, clientId, {
        displayName,
        force: true,
      });
      if (activeBoardIdRef.current === boardId) {
        setBoardLock(res.lock);
        if (res.draft) {
          const nextBoards = boardsRef.current.map((b) =>
            b.id === boardId ? res.draft! : b
          );
          boardsRef.current = nextBoards;
          setBoards(nextBoards);
          setBoardDirty(false);
          setRevisionConflict(null);
        }
      }
      showToast("Took over edit lock and synced latest revision");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
        heartbeatStoppedRef.current = true;
        onAuthExpiredRef.current?.();
      } else {
        showToast(`Take over failed: ${(err as Error).message}`);
      }
    }
  }, [clientId, collaborationEnabled, displayName, localAuthEnabled, readOnly, showToast]);

  const maybeAutoAcquireLock = useCallback(
    (boardId: string) => {
      if (readOnly || !collaborationEnabled || !clientId) return;
      if (boardLockRef.current) return;
      if (lockAttemptedForBoardRef.current === boardId) return;
      lockAttemptedForBoardRef.current = boardId;
      void atlasApi
        .acquireDraftLock(boardId, clientId, { displayName })
        .then((res) => {
          if (activeBoardIdRef.current === boardId) setBoardLock(res.lock);
        })
        .catch((err) => {
          if (err instanceof BoardLockedError && activeBoardIdRef.current === boardId) {
            setBoardLock(err.lock);
          }
        });
    },
    [clientId, collaborationEnabled, displayName, readOnly]
  );

  const confirmLeaveDirtyBoard = useCallback(() => {
    if (!activeBoardId || !boardDirty) return true;
    return window.confirm("You have unsaved changes on this board. Leave without saving?");
  }, [activeBoardId, boardDirty]);

  const updateActiveBoard = useCallback(
    (updater: (board: DraftOverlay) => DraftOverlay, recordHistory = true) => {
      if (readOnly) return;
      const targetId = activeBoardIdRef.current;
      if (!targetId) return;
      const current = boardsRef.current.find((b) => b.id === targetId);
      if (!current) return;
      const next = updater(current);
      if (next === current) return;

      editSeqRef.current += 1;
      setBoardDirty(true);
      maybeAutoAcquireLock(targetId);
      if (recordHistory) {
        setBoardPast((p) =>
          p.length >= MAX_HISTORY_ENTRIES ? [...p.slice(1), current] : [...p, current]
        );
        setBoardFuture([]);
      } else if (!dragStartBoardRef.current) {
        dragStartBoardRef.current = current;
      }
      const nextBoards = boardsRef.current.map((b) => (b.id === targetId ? next : b));
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
    },
    [maybeAutoAcquireLock, readOnly]
  );

  const handleCommitMove = useCallback(() => {
    if (readOnly) return;
    const start = dragStartBoardRef.current;
    if (!start) return;
    dragStartBoardRef.current = null;
    setBoardPast((p) =>
      p.length >= MAX_HISTORY_ENTRIES ? [...p.slice(1), start] : [...p, start]
    );
    setBoardFuture([]);
  }, [readOnly]);

  const handleUndoBoard = useCallback(() => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId || boardPast.length === 0) return;
    const current = boardsRef.current.find((b) => b.id === targetId);
    if (!current) return;
    const previous = boardPast[boardPast.length - 1];
    editSeqRef.current += 1;
    setBoardPast((p) => p.slice(0, -1));
    setBoardFuture((f) => [current, ...f]);
    const nextBoards = boardsRef.current.map((b) => (b.id === targetId ? previous : b));
    boardsRef.current = nextBoards;
    dragStartBoardRef.current = null;
    setBoards(nextBoards);
    setBoardDirty(true);
  }, [boardPast, readOnly]);

  const handleRedoBoard = useCallback(() => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId || boardFuture.length === 0) return;
    const current = boardsRef.current.find((b) => b.id === targetId);
    if (!current) return;
    const next = boardFuture[0];
    editSeqRef.current += 1;
    setBoardFuture((f) => f.slice(1));
    setBoardPast((p) =>
      p.length >= MAX_HISTORY_ENTRIES ? [...p.slice(1), current] : [...p, current]
    );
    const nextBoards = boardsRef.current.map((b) => (b.id === targetId ? next : b));
    boardsRef.current = nextBoards;
    dragStartBoardRef.current = null;
    setBoards(nextBoards);
    setBoardDirty(true);
  }, [boardFuture, readOnly]);

  const handleCreateBlankBoard = useCallback(async () => {
    if (readOnly) return;
    const nextIndex = boardsRef.current.length + 1;
    const newBoard: DraftOverlay = {
      id: `board-${Date.now()}`,
      name: `Blank Board ${nextIndex}`,
      mode: "blank",
      removedEdges: [],
      addedContainers: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
    };
    const nextBoards = [...boardsRef.current, newBoard];
    boardsRef.current = nextBoards;
    setBoards(nextBoards);
    setActiveBoardId(newBoard.id);
    onClearDiff();
    onClearFocus();
    onClearSelection();
    try {
      const saved = await atlasApi.saveDraft(newBoard);
      upsertLocalBoard(saved);
      setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
      showToast(`Created blank board: ${saved.name} — double-click or use left palette`);
    } catch {
      upsertLocalBoard(newBoard);
      showToast(`Created blank board locally: ${newBoard.name}`);
    }
  }, [onClearDiff, onClearFocus, onClearSelection, readOnly, showToast]);

  const handleCreateBoardFromTemplate = useCallback(
    async (templateId: string) => {
      if (readOnly) return;
      const now = Date.now();
      const newBoard = buildBoardFromTemplate(templateId, {
        boardId: `board-${now}`,
        suffix: String(now).slice(-5),
      });
      if (!newBoard) return;
      const nextBoards = [...boardsRef.current, newBoard];
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
      setActiveBoardId(newBoard.id);
      onClearDiff();
      onClearFocus();
      onClearSelection();
      try {
        const saved = await atlasApi.saveDraft(newBoard);
        upsertLocalBoard(saved);
        setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
        showToast(`Started from template: ${saved.name}`);
      } catch {
        upsertLocalBoard(newBoard);
        showToast(`Started locally from template: ${newBoard.name}`);
      }
    },
    [onClearDiff, onClearFocus, onClearSelection, readOnly, showToast]
  );

  const handleDuplicateLive = useCallback(async () => {
    if (readOnly) return;
    const nextIndex = boardsRef.current.length + 1;
    const newBoard: DraftOverlay = {
      id: `board-${Date.now()}`,
      name: `Board ${nextIndex}`,
      removedEdges: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
    };
    const nextBoards = [...boardsRef.current, newBoard];
    boardsRef.current = nextBoards;
    setBoards(nextBoards);
    setActiveBoardId(newBoard.id);
    try {
      const saved = await atlasApi.saveDraft(newBoard);
      setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
      showToast(`Created editable duplicate: ${saved.name}`);
    } catch (err) {
      showToast(`Created locally (save failed: ${(err as Error).message})`);
    }
  }, [readOnly, showToast]);

  const handleDeleteBoard = useCallback(
    async (boardId: string) => {
      if (readOnly) return;
      const nextBoards = boardsRef.current.filter((b) => b.id !== boardId);
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
      if (activeBoardIdRef.current === boardId) {
        setActiveBoardId(null);
      }
      try {
        await atlasApi.deleteDraft(boardId);
        showToast("Board deleted");
      } catch {
        // ignore if board was never persisted on server
      } finally {
        deleteLocalBoard(boardId);
      }
    },
    [readOnly, showToast]
  );

  const handleMoveNode = useCallback(
    (id: string, pos: NodePosition) => {
      updateActiveBoard(
        (b) => ({
          ...b,
          positions: { ...(b.positions ?? {}), [id]: pos },
        }),
        false
      );
    },
    [updateActiveBoard]
  );

  const handleRenameBoard = useCallback(
    (boardId: string, nextName: string) => {
      if (boardId !== activeBoardIdRef.current) return;
      updateActiveBoard((b) => ({ ...b, name: nextName }));
      showToast(`Renamed board to "${nextName}"`);
    },
    [showToast, updateActiveBoard]
  );

  const handleResetBoardPositions = useCallback(() => {
    updateActiveBoard((b) => ({ ...b, positions: {} }));
    showToast("Reset node positions on this board");
  }, [showToast, updateActiveBoard]);

  const handleToggleRemoveEdge = useCallback(
    (edgeId: string) => {
      updateActiveBoard((prev) => {
        const exists = prev.removedEdges.includes(edgeId);
        return {
          ...prev,
          removedEdges: exists
            ? prev.removedEdges.filter((id) => id !== edgeId)
            : [...prev.removedEdges, edgeId],
        };
      });
    },
    [updateActiveBoard]
  );

  const handleAddDraftEdge = useCallback(
    (from: string, to: string, label: string) => {
      const id = `draft:edge:${Date.now()}`;
      updateActiveBoard((prev) => {
        const inferred = inferDraftEdgeMeta(from, to, prev);
        const trimmed = label.trim();
        return {
          ...prev,
          addedEdges: [
            ...prev.addedEdges,
            {
              id,
              from,
              to,
              label: trimmed || inferred.label,
              protocol: inferred.protocol,
              sync: inferred.sync,
            },
          ],
        };
      });
    },
    [updateActiveBoard]
  );

  const handleUpdateDraftNode = useCallback(
    (id: string, patch: Partial<Omit<DraftNode, "id">>) => {
      updateActiveBoard((prev) => ({
        ...prev,
        addedNodes: prev.addedNodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
      }));
    },
    [updateActiveBoard]
  );

  const handleUpdateDraftContainer = useCallback(
    (id: string, patch: Partial<Omit<DraftContainer, "id">>) => {
      updateActiveBoard((prev) => ({
        ...prev,
        addedContainers: (prev.addedContainers ?? []).map((c) =>
          c.id === id ? { ...c, ...patch } : c
        ),
      }));
    },
    [updateActiveBoard]
  );

  const handleUpdateDraftEdge = useCallback(
    (id: string, patch: Partial<Omit<DraftEdge, "id">>) => {
      updateActiveBoard((prev) => ({
        ...prev,
        addedEdges: prev.addedEdges.map((e) => {
          if (e.id !== id) return e;
          const next: DraftEdge = { ...e, ...patch };
          if ("resilience" in patch && patch.resilience === undefined) {
            delete next.resilience;
          }
          if ("timeoutMs" in patch && patch.timeoutMs === undefined) {
            delete next.timeoutMs;
          }
          return next;
        }),
      }));
    },
    [updateActiveBoard]
  );

  const handleUpdateDraftNote = useCallback(
    (id: string, text: string) => {
      updateActiveBoard((prev) => ({
        ...prev,
        notes: prev.notes.map((n) => (n.id === id ? { ...n, text } : n)),
      }));
    },
    [updateActiveBoard]
  );

  const handleExportBoardJson = useCallback(() => {
    const targetId = activeBoardIdRef.current;
    if (!targetId) return;
    const targetBoard = boardsRef.current.find((b) => b.id === targetId);
    if (!targetBoard) return;
    const json = serializeBoardToJson(targetBoard);
    const slug =
      targetBoard.name
        .toLowerCase()
        .replace(/[^a-z0-9а-яё]+/gi, "-")
        .replace(/^-+|-+$/g, "") || targetBoard.id;
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.board.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported "${targetBoard.name}" to JSON`);
  }, [showToast]);

  const handleImportBoardJson = useCallback(
    async (rawJson: string) => {
      if (readOnly) return;
      let parsed: DraftOverlay;
      try {
        parsed = parseBoardFromJson(rawJson);
      } catch (err) {
        showToast(`Import failed: ${(err as Error).message}`);
        return;
      }
      const existingIds = new Set(boardsRef.current.map((b) => b.id));
      const safeIdRe = /^[a-zA-Z0-9._:-]{1,128}$/;
      const needsFreshId = !safeIdRe.test(parsed.id) || existingIds.has(parsed.id);
      const board: DraftOverlay = {
        ...stripTransientShareFields(parsed),
        id: needsFreshId
          ? `board-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          : parsed.id,
        revision: undefined,
      };

      const nextBoards = [board, ...boardsRef.current];
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
      setActiveBoardId(board.id);
      onClearDiff();
      onClearFocus();
      onClearSelection();
      const stored = upsertLocalBoard(board);
      try {
        const saved = await atlasApi.saveDraft(board);
        upsertLocalBoard(saved);
        setBoards((prev) => prev.map((b) => (b.id === board.id ? saved : b)));
        showToast(`Imported board "${saved.name}"`);
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          showToast(`Imported locally (server rejected: ${err.message})`);
        } else if (!stored) {
          showToast(`Imported "${board.name}" in memory (browser storage full)`);
        } else {
          showToast(`Imported board locally: "${board.name}"`);
        }
      }
    },
    [onClearDiff, onClearFocus, onClearSelection, readOnly, showToast]
  );

  const handleSaveBoard = useCallback(async () => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId) return;
    const targetBoard = boardsRef.current.find((b) => b.id === targetId);
    if (!targetBoard) return;
    const savedAtSeq = editSeqRef.current;
    if (isStaticPlaygroundMode()) {
      const stored = upsertLocalBoard(targetBoard);
      if (stored) {
        if (activeBoardIdRef.current === targetId && editSeqRef.current === savedAtSeq) {
          setBoardDirty(false);
        }
        showToast("Saved board locally (browser storage)");
      } else {
        showToast("Save failed: browser storage is full");
      }
      return;
    }
    setSavingBoard(true);
    try {
      const cleanBoard = stripTransientShareFields(targetBoard);
      const saved = await atlasApi.saveDraft(cleanBoard);
      upsertLocalBoard(saved);
      const stillSameBoard = activeBoardIdRef.current === targetId;
      const editedDuringSave = editSeqRef.current !== savedAtSeq;
      if (!editedDuringSave) {
        const nextBoards = boardsRef.current.map((b) => (b.id === saved.id ? saved : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        if (stillSameBoard) {
          setBoardDirty(false);
          setRevisionConflict(null);
        }
      }
      showToast(`Saved board "${saved.name}"`);
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        if (activeBoardIdRef.current === targetId) {
          setRevisionConflict({
            boardId: targetId,
            currentRevision: err.currentRevision,
            latestDraft: err.latestDraft,
          });
        }
        showToast("Board was updated by another user — resolve conflict to save");
      } else if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
        heartbeatStoppedRef.current = true;
        onAuthExpiredRef.current?.();
      } else if (err instanceof ApiError) {
        showToast(`Save failed (${err.status}): ${err.message}`);
      } else {
        const stored = upsertLocalBoard(targetBoard);
        if (stored) {
          if (activeBoardIdRef.current === targetId && editSeqRef.current === savedAtSeq) {
            setBoardDirty(false);
          }
          showToast("Saved board locally (browser storage)");
        } else {
          showToast("Save failed: server unreachable and browser storage is full");
        }
      }
    } finally {
      setSavingBoard(false);
    }
  }, [localAuthEnabled, readOnly, showToast]);

  const handleAddDraftNodeAt = useCallback(
    (name: string, kind: DraftNode["kind"], x: number, y: number, containerId?: string) => {
      const id = `draft:node:${Date.now()}`;
      updateActiveBoard((prev) => ({
        ...prev,
        addedNodes: [...prev.addedNodes, { id, name, kind, containerId, x, y }],
      }));
    },
    [updateActiveBoard]
  );

  const handleAddPresetNodeAt = useCallback(
    (presetId: string, x: number, y: number, containerId?: string): string | null => {
      if (readOnly) return null;
      const targetId = activeBoardIdRef.current;
      const current = targetId ? boardsRef.current.find((b) => b.id === targetId) : undefined;
      if (!current) return null;
      const baseId = `draft:node:${Date.now()}`;
      const existing = new Set(current.addedNodes.map((n) => n.id));
      let id = baseId;
      let suffix = 1;
      while (existing.has(id)) {
        id = `${baseId}-${suffix++}`;
      }
      const node = createDraftNodeFromPreset(presetId, { id, x, y, containerId });
      if (!node) return null;
      updateActiveBoard((prev) => ({
        ...prev,
        addedNodes: [...prev.addedNodes, node],
      }));
      return id;
    },
    [readOnly, updateActiveBoard]
  );

  const handleQuickAddPreset = useCallback(
    (presetId: string): string | null => {
      if (readOnly) return null;
      const targetId = activeBoardIdRef.current;
      const current = targetId ? boardsRef.current.find((b) => b.id === targetId) : undefined;
      if (!current) return null;
      const origin = findTemplateInsertOrigin(current) ?? { x: 160, y: 120 };
      return handleAddPresetNodeAt(presetId, origin.x, origin.y);
    },
    [handleAddPresetNodeAt, readOnly]
  );

  const handleAddDraftContainerAt = useCallback(
    (name: string, kind: DraftContainerKind, x: number, y: number) => {
      const id = `draft:cont:${Date.now()}`;
      updateActiveBoard((prev) => ({
        ...prev,
        addedContainers: [...(prev.addedContainers ?? []), { id, name, kind, x, y, w: 240, h: 128 }],
      }));
    },
    [updateActiveBoard]
  );

  const handleAddDraftNoteAt = useCallback(
    (text: string, x: number, y: number) => {
      const id = `draft:note:${Date.now()}`;
      updateActiveBoard((prev) => ({
        ...prev,
        notes: [...prev.notes, { id, text, x, y }],
      }));
    },
    [updateActiveBoard]
  );

  const handleSpawnAndConnect = useCallback(
    (
      fromId: string,
      item:
        | { type: "node"; kind: DraftNode["kind"]; name: string }
        | { type: "container"; kind: DraftContainerKind; name: string },
      x: number,
      y: number
    ) => {
      const ts = Date.now();
      const targetId =
        item.type === "container"
          ? `draft:cont:${ts}`
          : `draft:node:${ts}`;
      const edgeId = `draft:edge:${ts}`;
      updateActiveBoard((prev) => {
        const nextContainers =
          item.type === "container"
            ? [
                ...(prev.addedContainers ?? []),
                { id: targetId, name: item.name, kind: item.kind, x, y, w: 240, h: 128 },
              ]
            : prev.addedContainers;
        const nextNodes =
          item.type === "node"
            ? [...prev.addedNodes, { id: targetId, name: item.name, kind: item.kind, x, y }]
            : prev.addedNodes;
        const tempBoard: DraftOverlay = {
          ...prev,
          addedContainers: nextContainers,
          addedNodes: nextNodes,
        };
        const inferred = inferDraftEdgeMeta(fromId, targetId, tempBoard);
        return {
          ...tempBoard,
          addedEdges: [
            ...prev.addedEdges,
            {
              id: edgeId,
              from: fromId,
              to: targetId,
              label: inferred.label,
              protocol: inferred.protocol,
              sync: inferred.sync,
            },
          ],
        };
      });
    },
    [updateActiveBoard]
  );

  const handleResizeDraftContainer = useCallback(
    (id: string, rect: { x: number; y: number; w: number; h: number }) => {
      updateActiveBoard(
        (prev) => ({
          ...prev,
          addedContainers: (prev.addedContainers ?? []).map((c) =>
            c.id === id ? { ...c, ...rect } : c
          ),
        }),
        false
      );
    },
    [updateActiveBoard]
  );

  const handleReparentDraftNode = useCallback(
    (id: string, containerId: string | undefined, expandedContainer?: DraftContainer) => {
      updateActiveBoard((prev) => ({
        ...prev,
        addedContainers: expandedContainer
          ? (prev.addedContainers ?? []).map((c) =>
              c.id === expandedContainer.id ? expandedContainer : c
            )
          : prev.addedContainers,
        addedNodes: prev.addedNodes.map((n) =>
          n.id === id ? { ...n, containerId } : n
        ),
      }));
    },
    [updateActiveBoard]
  );

  const handleBulkMoveDraftItems = useCallback(
    (selectedIds: Set<string>, dx: number, dy: number) => {
      updateActiveBoard((prev) => applyBulkMoveToBoard(prev, selectedIds, dx, dy), false);
    },
    [updateActiveBoard]
  );

  const handleBulkDeleteDraftItems = useCallback(
    (selectedIds: Set<string>) => {
      updateActiveBoard((prev) => applyBulkDeleteToBoard(prev, selectedIds), true);
    },
    [updateActiveBoard]
  );

  const handleAutoLayoutBoard = useCallback(() => {
    updateActiveBoard((prev) => autoLayoutDraftOverlay(prev));
    showToast("Auto-aligned board layout");
  }, [showToast, updateActiveBoard]);

  const handleInsertTemplate = useCallback(
    (templateId: string) => {
      const tpl = BOARD_TEMPLATES.find((t) => t.id === templateId);
      const targetId = activeBoardIdRef.current;
      const current = targetId ? boardsRef.current.find((b) => b.id === targetId) : undefined;
      if (!tpl || !current) return;
      const suffix = String(Date.now()).slice(-5);
      const origin = findTemplateInsertOrigin(current);
      const built = tpl.build(origin.x, origin.y, suffix);
      updateActiveBoard((prev) => ({
        ...prev,
        addedContainers: [...(prev.addedContainers ?? []), ...built.containers],
        addedNodes: [...prev.addedNodes, ...built.nodes],
        addedEdges: [...prev.addedEdges, ...built.edges],
      }));
      showToast(`Inserted template: ${tpl.name}`);
    },
    [showToast, updateActiveBoard]
  );

  const handleInsertUserTemplate = useCallback(
    (tpl: UserObjectTemplate) => {
      const targetId = activeBoardIdRef.current;
      const current = targetId ? boardsRef.current.find((b) => b.id === targetId) : undefined;
      if (!current) return;
      const suffix = String(Date.now()).slice(-5);
      const origin = findTemplateInsertOrigin(current);
      const built = instantiateObjectTemplate(tpl, origin.x, origin.y, suffix);
      updateActiveBoard((prev) => ({
        ...prev,
        addedContainers: [...(prev.addedContainers ?? []), ...built.containers],
        addedNodes: [...prev.addedNodes, ...built.nodes],
        addedEdges: [...prev.addedEdges, ...built.edges],
      }));
      showToast(`Inserted template: ${tpl.name}`);
    },
    [showToast, updateActiveBoard]
  );

  const handleClearBoard = useCallback(() => {
    updateActiveBoard((prev) => ({
      ...prev,
      removedEdges: [],
      addedContainers: [],
      addedNodes: [],
      addedEdges: [],
      notes: [],
      positions: {},
      teams: [],
      teamInteractions: [],
    }));
    showToast("Board edits cleared");
  }, [showToast, updateActiveBoard]);

  const handleShareBoard = useCallback(async () => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId) return;
    const targetBoard = boardsRef.current.find((b) => b.id === targetId);
    if (!targetBoard) return;
    const savedAtSeq = editSeqRef.current;
    if (isStaticPlaygroundMode()) {
      const stored = upsertLocalBoard(targetBoard);
      if (stored) {
        if (activeBoardIdRef.current === targetId && editSeqRef.current === savedAtSeq) {
          setBoardDirty(false);
        }
        showToast("Saved board locally (browser storage)");
      } else {
        showToast("Save failed: browser storage is full");
      }
      return;
    }
    setSavingBoard(true);
    try {
      const cleanBoard = stripTransientShareFields(targetBoard);
      await atlasApi.saveDraft(cleanBoard);
      const stillSameBoard = activeBoardIdRef.current === targetId;
      const editedDuringSave = editSeqRef.current !== savedAtSeq;
      if (stillSameBoard && !editedDuringSave) {
        setBoardDirty(false);
      }
      const res = await atlasApi.shareDraft(targetId);
      const boardWithOneTimeToken: DraftOverlay = {
        ...res.draft,
        isShared: true,
        shareToken: res.shareToken,
      };
      if (!editedDuringSave) {
        const nextBoards = boardsRef.current.map((b) =>
          b.id === boardWithOneTimeToken.id ? boardWithOneTimeToken : b
        );
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
      }
      const fullUrl = `${window.location.origin}${res.shareUrl}`;
      void navigator.clipboard?.writeText(fullUrl).catch(() => {});
      showToast("Read-only share link created & copied");
    } catch (err) {
      showToast(`Share failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  }, [readOnly, showToast]);

  const handleRevokeShareBoard = useCallback(async () => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId) return;
    setSavingBoard(true);
    try {
      const res = await atlasApi.revokeDraftShare(targetId);
      const nextBoards = boardsRef.current.map((b) => (b.id === res.draft.id ? res.draft : b));
      boardsRef.current = nextBoards;
      setBoards(nextBoards);
      showToast("Share link revoked");
    } catch (err) {
      showToast(`Revoke failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  }, [readOnly, showToast]);

  const handleReloadLatestFromConflict = useCallback(() => {
    if (!revisionConflict) return;
    const { boardId, latestDraft } = revisionConflict;
    const nextBoards = boardsRef.current.map((b) => (b.id === boardId ? latestDraft : b));
    boardsRef.current = nextBoards;
    setBoards(nextBoards);
    setBoardDirty(false);
    setBoardPast([]);
    setBoardFuture([]);
    dragStartBoardRef.current = null;
    setRevisionConflict(null);
    showToast(`Reloaded latest revision of "${latestDraft.name}"`);
  }, [revisionConflict, showToast]);

  const handleForkBoard = useCallback(
    async (sourceDraft?: DraftOverlay) => {
      if (readOnly) return;
      const target =
        sourceDraft ??
        (activeBoardIdRef.current
          ? boardsRef.current.find((b) => b.id === activeBoardIdRef.current)
          : undefined);
      if (!target) return;
      const forked = buildForkFromConflict(target);
      setSavingBoard(true);
      try {
        const saved = await atlasApi.saveDraft(forked);
        const nextBoards = [...boardsRef.current, saved];
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        setActiveBoardId(saved.id);
        setBoardDirty(false);
        setRevisionConflict(null);
        showToast(`Forked as new board "${saved.name}"`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        } else {
          showToast(`Fork failed: ${(err as Error).message}`);
        }
      } finally {
        setSavingBoard(false);
      }
    },
    [localAuthEnabled, readOnly, showToast]
  );

  const handleUpdateBoardStatus = useCallback(
    async (status: BoardStatus) => {
      if (readOnly) return;
      const targetId = activeBoardIdRef.current;
      if (!targetId) return;
      const current = boardsRef.current.find((b) => b.id === targetId);
      try {
        const updated = await atlasApi.updateDraftStatus(
          targetId,
          status,
          undefined,
          current?.revision
        );
        const nextBoards = boardsRef.current.map((b) => (b.id === targetId ? updated : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        setRevisionConflict(null);
        const vers = await atlasApi.listDraftVersions(targetId).catch(() => boardVersions);
        if (activeBoardIdRef.current === targetId) setBoardVersions(vers);
        showToast(`Board status updated to ${status.replace("_", " ")}`);
      } catch (err) {
        if (err instanceof RevisionConflictError) {
          if (activeBoardIdRef.current === targetId) {
            setRevisionConflict({
              boardId: targetId,
              currentRevision: err.currentRevision,
              latestDraft: err.latestDraft,
            });
          }
          showToast("Board was updated by another user — reload or fork");
        } else if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        } else {
          showToast(`Status update failed: ${(err as Error).message}`);
        }
      }
    },
    [boardVersions, localAuthEnabled, readOnly, showToast]
  );

  const handleAddBoardComment = useCallback(
    async (targetId: string, text: string, pin?: { x: number; y: number }) => {
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      try {
        const res = await atlasApi.addDraftComment(boardId, targetId, text, pin);
        const nextBoards = boardsRef.current.map((b) => {
          if (b.id !== boardId) return b;
          // Preserve local unsaved geometry edits while updating comments list from server.
          return {
            ...b,
            comments: res.draft.comments ?? [...(b.comments ?? []), res.comment],
          };
        });
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        showToast(pin ? "Comment pin added" : "Comment posted");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        } else {
          showToast(`Comment failed: ${(err as Error).message}`);
        }
      }
    },
    [localAuthEnabled, showToast]
  );

  const handleResolveBoardComment = useCallback(
    async (commentId: string, resolved: boolean) => {
      if (readOnly) return;
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      try {
        const updated = await atlasApi.resolveDraftComment(boardId, commentId, resolved);
        const nextBoards = boardsRef.current.map((b) => {
          if (b.id !== boardId) return b;
          return { ...b, comments: updated.comments ?? b.comments };
        });
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        } else {
          showToast(`Update comment failed: ${(err as Error).message}`);
        }
      }
    },
    [localAuthEnabled, readOnly, showToast]
  );

  const handleRestoreBoardVersion = useCallback(
    async (versionId: string) => {
      if (readOnly) return;
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      const current = boardsRef.current.find((b) => b.id === boardId);
      try {
        const restored = await atlasApi.restoreDraftVersion(
          boardId,
          versionId,
          current?.revision
        );
        editSeqRef.current += 1;
        const nextBoards = boardsRef.current.map((b) => (b.id === boardId ? restored : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        if (activeBoardIdRef.current === boardId) {
          setBoardDirty(false);
          setBoardPast([]);
          setBoardFuture([]);
          setRevisionConflict(null);
          dragStartBoardRef.current = null;
        }
        const vers = await atlasApi.listDraftVersions(boardId).catch(() => boardVersions);
        if (activeBoardIdRef.current === boardId) setBoardVersions(vers);
        showToast("Restored board version");
      } catch (err) {
        if (err instanceof RevisionConflictError) {
          if (activeBoardIdRef.current === boardId) {
            setRevisionConflict({
              boardId,
              currentRevision: err.currentRevision,
              latestDraft: err.latestDraft,
            });
          }
          showToast("Board was updated by another user — reload or fork");
        } else if (err instanceof ApiError && err.status === 401 && localAuthEnabled) {
          heartbeatStoppedRef.current = true;
          onAuthExpiredRef.current?.();
        } else {
          showToast(`Restore failed: ${(err as Error).message}`);
        }
      }
    },
    [boardVersions, localAuthEnabled, readOnly, showToast]
  );

  const updateBoardTeams = useCallback(
    (teams: Team[], teamInteractions: TeamInteraction[]) => {
      updateActiveBoard(
        (prev) => ({
          ...prev,
          teams,
          teamInteractions,
        }),
        true
      );
    },
    [updateActiveBoard]
  );

  return {
    boards,
    setBoards,
    activeBoardId,
    setActiveBoardId,
    activeBoard,
    boardDirty,
    savingBoard,
    boardPast,
    boardFuture,
    boardVersions,
    participants,
    boardLock,
    revisionConflict,
    confirmLeaveDirtyBoard,
    updateActiveBoard,
    updateBoardTeams,
    handleUndoBoard,
    handleRedoBoard,
    handleMoveNode,
    handleCommitMove,
    handleAddDraftNodeAt,
    handleAddPresetNodeAt,
    handleQuickAddPreset,
    handleAddDraftContainerAt,
    handleAddDraftNoteAt,
    handleSpawnAndConnect,
    handleResizeDraftContainer,
    handleReparentDraftNode,
    handleBulkMoveDraftItems,
    handleBulkDeleteDraftItems,
    handleAddDraftEdge,
    handleUpdateDraftNode,
    handleUpdateDraftContainer,
    handleUpdateDraftEdge,
    handleUpdateDraftNote,
    handleExportBoardJson,
    handleImportBoardJson,
    handleToggleRemoveEdge,
    handleAutoLayoutBoard,
    handleInsertTemplate,
    handleInsertUserTemplate,
    handleSaveBoard,
    handleClearBoard,
    handleResetBoardPositions,
    handleShareBoard,
    handleRevokeShareBoard,
    handleAcquireLock,
    handleReleaseLock,
    handleTakeOverLock,
    handleReloadLatestFromConflict,
    handleForkBoard,
    handleUpdateBoardStatus,
    handleAddBoardComment,
    handleResolveBoardComment,
    handleRestoreBoardVersion,
    handleRenameBoard,
    handleDuplicateLive,
    handleCreateBlankBoard,
    handleCreateBoardFromTemplate,
    handleDeleteBoard,
  };
}
