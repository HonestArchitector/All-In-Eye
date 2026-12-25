import { useEffect } from "react";

interface UseKeyboardShortcutsOptions {
  disabled: boolean;
  isDrilldown: boolean;
  embedMode: boolean;
  commandPaletteOpen: boolean;
  onToggleCommandPalette: () => void;
  onOpenCommandPalette: () => void;
  onCloseCommandPalette: () => void;
  onEscape: () => void;
  canEditBoard: boolean;
  onUndo: () => void;
  onRedo: () => void;
  canDeleteSelectedEdge: boolean;
  onDeleteSelectedEdge: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    Boolean(el.isContentEditable)
  );
}

function isInteractiveDeleteGuard(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "BUTTON" || el.tagName === "A") return true;
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest('button, a, [role="menu"], [role="menuitem"], [role="dialog"], [role="tablist"]')
    );
  }
  return false;
}

/**
 * Registers global studio keyboard shortcuts with strict guards against
 * editable inputs, textareas, selects, contentEditable, and interactive controls.
 */
export function useKeyboardShortcuts({
  disabled,
  isDrilldown,
  embedMode,
  commandPaletteOpen,
  onToggleCommandPalette,
  onOpenCommandPalette,
  onCloseCommandPalette,
  onEscape,
  canEditBoard,
  onUndo,
  onRedo,
  canDeleteSelectedEdge,
  onDeleteSelectedEdge,
}: UseKeyboardShortcutsOptions): void {
  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const inInput = isEditableTarget(e.target);

      // Cmd/Ctrl+K toggles Command Palette (works anywhere outside dropzone/drilldown/embed).
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (isDrilldown || embedMode) return;
        e.preventDefault();
        onToggleCommandPalette();
        return;
      }

      if (e.key === "Escape") {
        if (commandPaletteOpen) {
          e.preventDefault();
          onCloseCommandPalette();
          return;
        }
        if (isDrilldown || inInput) return;
        onEscape();
        return;
      }

      if (commandPaletteOpen || inInput || isDrilldown) return;

      if (e.key === "/" && !embedMode && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        onOpenCommandPalette();
        return;
      }

      if (canEditBoard && (e.metaKey || e.ctrlKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "z") {
          e.preventDefault();
          if (e.shiftKey) {
            onRedo();
          } else {
            onUndo();
          }
          return;
        }
        if (key === "y" && !e.shiftKey) {
          e.preventDefault();
          onRedo();
          return;
        }
      }

      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        canDeleteSelectedEdge &&
        !e.defaultPrevented &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isInteractiveDeleteGuard(e.target)
      ) {
        e.preventDefault();
        onDeleteSelectedEdge();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    disabled,
    isDrilldown,
    embedMode,
    commandPaletteOpen,
    onToggleCommandPalette,
    onOpenCommandPalette,
    onCloseCommandPalette,
    onEscape,
    canEditBoard,
    onUndo,
    onRedo,
    canDeleteSelectedEdge,
    onDeleteSelectedEdge,
  ]);
}
