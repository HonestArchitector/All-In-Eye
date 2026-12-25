import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { atlasApi } from "../api/client";
import { autoLayoutDraftOverlay, BOARD_TEMPLATES } from "../domain/boardTemplates";
import type {
  BoardStatus,
  DraftContainerKind,
  DraftNode,
  DraftOverlay,
  DraftVersion,
  NodePosition,
} from "../domain/types";

interface UseBoardStateOptions {
  dropzoneMode: boolean;
  readOnly?: boolean;
  showToast: (msg: string) => void;
  onClearDiff: () => void;
  onClearFocus: () => void;
  onClearSelection: () => void;
}

const MAX_HISTORY_ENTRIES = 50;

export function useBoardState({
  dropzoneMode,
  readOnly = false,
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

  const dragStartBoardRef = useRef<DraftOverlay | null>(null);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const activeBoardIdRef = useRef(activeBoardId);
  activeBoardIdRef.current = activeBoardId;
  const editSeqRef = useRef(0);

  const activeBoard = useMemo(
    () => boards.find((b) => b.id === activeBoardId) ?? null,
    [boards, activeBoardId]
  );

  useEffect(() => {
    setBoardPast([]);
    setBoardFuture([]);
    setBoardDirty(false);
    dragStartBoardRef.current = null;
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
    [readOnly]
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
    setBoards(nextBoards);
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
    setBoards(nextBoards);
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
      setBoards((prev) => prev.map((b) => (b.id === newBoard.id ? saved : b)));
      showToast(`Created blank board: ${saved.name} — double-click or use left palette`);
    } catch (err) {
      showToast(`Created locally (save failed: ${(err as Error).message})`);
    }
  }, [onClearDiff, onClearFocus, onClearSelection, readOnly, showToast]);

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
        // ignore if board was never persisted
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
      updateActiveBoard((prev) => ({
        ...prev,
        addedEdges: [...prev.addedEdges, { id, from, to, label: label || undefined }],
      }));
    },
    [updateActiveBoard]
  );

  const handleSaveBoard = useCallback(async () => {
    if (readOnly) return;
    const targetId = activeBoardIdRef.current;
    if (!targetId) return;
    const targetBoard = boardsRef.current.find((b) => b.id === targetId);
    if (!targetBoard) return;
    const savedAtSeq = editSeqRef.current;
    setSavingBoard(true);
    try {
      const { shareToken: _st, isShared: _is, ...cleanBoard } = targetBoard;
      const saved = await atlasApi.saveDraft(cleanBoard);
      const stillSameBoard = activeBoardIdRef.current === targetId;
      const editedDuringSave = editSeqRef.current !== savedAtSeq;
      if (!editedDuringSave) {
        const nextBoards = boardsRef.current.map((b) => (b.id === saved.id ? saved : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        if (stillSameBoard) {
          setBoardDirty(false);
        }
      }
      showToast(`Saved board "${saved.name}"`);
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`);
    } finally {
      setSavingBoard(false);
    }
  }, [readOnly, showToast]);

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
      const offsetY = 80 + (current.addedNodes.length % 4) * 32;
      const built = tpl.build(80, offsetY, suffix);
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
    setSavingBoard(true);
    try {
      const { shareToken: _st, isShared: _is, ...cleanBoard } = targetBoard;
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

  const handleUpdateBoardStatus = useCallback(
    async (status: BoardStatus) => {
      if (readOnly) return;
      const targetId = activeBoardIdRef.current;
      if (!targetId) return;
      try {
        const updated = await atlasApi.updateDraftStatus(targetId, status);
        const nextBoards = boardsRef.current.map((b) => (b.id === targetId ? updated : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        const vers = await atlasApi.listDraftVersions(targetId).catch(() => boardVersions);
        if (activeBoardIdRef.current === targetId) setBoardVersions(vers);
        showToast(`Board status updated to ${status.replace("_", " ")}`);
      } catch (err) {
        showToast(`Status update failed: ${(err as Error).message}`);
      }
    },
    [boardVersions, readOnly, showToast]
  );

  const handleAddBoardComment = useCallback(
    async (targetId: string, text: string) => {
      if (readOnly) return;
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      try {
        const res = await atlasApi.addDraftComment(boardId, targetId, text);
        const nextBoards = boardsRef.current.map((b) => (b.id === boardId ? res.draft : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        showToast("Comment posted");
      } catch (err) {
        showToast(`Comment failed: ${(err as Error).message}`);
      }
    },
    [readOnly, showToast]
  );

  const handleResolveBoardComment = useCallback(
    async (commentId: string, resolved: boolean) => {
      if (readOnly) return;
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      try {
        const updated = await atlasApi.resolveDraftComment(boardId, commentId, resolved);
        const nextBoards = boardsRef.current.map((b) => (b.id === boardId ? updated : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
      } catch (err) {
        showToast(`Update comment failed: ${(err as Error).message}`);
      }
    },
    [readOnly, showToast]
  );

  const handleRestoreBoardVersion = useCallback(
    async (versionId: string) => {
      if (readOnly) return;
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      try {
        const restored = await atlasApi.restoreDraftVersion(boardId, versionId);
        editSeqRef.current += 1;
        const nextBoards = boardsRef.current.map((b) => (b.id === boardId ? restored : b));
        boardsRef.current = nextBoards;
        setBoards(nextBoards);
        if (activeBoardIdRef.current === boardId) {
          setBoardDirty(false);
          setBoardPast([]);
          setBoardFuture([]);
          dragStartBoardRef.current = null;
        }
        const vers = await atlasApi.listDraftVersions(boardId).catch(() => boardVersions);
        if (activeBoardIdRef.current === boardId) setBoardVersions(vers);
        showToast("Restored board version");
      } catch (err) {
        showToast(`Restore failed: ${(err as Error).message}`);
      }
    },
    [boardVersions, readOnly, showToast]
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
    confirmLeaveDirtyBoard,
    updateActiveBoard,
    handleUndoBoard,
    handleRedoBoard,
    handleMoveNode,
    handleCommitMove,
    handleAddDraftNodeAt,
    handleAddDraftContainerAt,
    handleAddDraftNoteAt,
    handleAddDraftEdge,
    handleToggleRemoveEdge,
    handleAutoLayoutBoard,
    handleInsertTemplate,
    handleSaveBoard,
    handleClearBoard,
    handleResetBoardPositions,
    handleShareBoard,
    handleRevokeShareBoard,
    handleUpdateBoardStatus,
    handleAddBoardComment,
    handleResolveBoardComment,
    handleRestoreBoardVersion,
    handleRenameBoard,
    handleDuplicateLive,
    handleCreateBlankBoard,
    handleDeleteBoard,
  };
}
