import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  filterCommandItems,
  type CommandPaletteGroup,
  type CommandPaletteItem,
} from "../domain/commandPalette";
import { ContainerIcon, LayersIcon, SearchIcon, ServiceIcon } from "./Icons";

interface CommandPaletteProps {
  open: boolean;
  items: CommandPaletteItem[];
  onClose: () => void;
  onExecute: (item: CommandPaletteItem) => void;
}

const GROUP_LABELS: Record<CommandPaletteGroup, string> = {
  service: "Services",
  resource: "Resources",
  domain: "Domains",
  preset: "Add Component",
  action: "Commands",
};

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  items,
  onClose,
  onExecute,
}) => {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    skipRestoreFocusRef.current = false;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (!skipRestoreFocusRef.current && prev && prev.isConnected) {
        prev.focus();
      }
      skipRestoreFocusRef.current = false;
    };
  }, [open]);

  const filtered = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      // Cap per group on empty query so lower groups (like "Add Component" presets)
      // stay discoverable even on large boards with many services/resources.
      const MAX_PER_GROUP = 6;
      const counts = new Map<CommandPaletteGroup, number>();
      const out: CommandPaletteItem[] = [];
      for (const item of items) {
        const count = counts.get(item.group) ?? 0;
        if (count >= MAX_PER_GROUP) continue;
        counts.set(item.group, count + 1);
        out.push(item);
      }
      return out;
    }
    return filterCommandItems(items, query, 40);
  }, [items, query]);

  // Order groups dynamically by each group's first (highest-scoring) appearance in `filtered`
  // so Enter always activates the true top-ranked match while preserving per-group ordering.
  const { grouped, flat } = useMemo(() => {
    const groupOrder: CommandPaletteGroup[] = [];
    const byGroup = new Map<CommandPaletteGroup, CommandPaletteItem[]>();
    for (const item of filtered) {
      let bucket = byGroup.get(item.group);
      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        groupOrder.push(item.group);
      }
      bucket.push(item);
    }
    const groups: Array<{ group: CommandPaletteGroup; label: string; items: CommandPaletteItem[] }> = [];
    const flatItems: CommandPaletteItem[] = [];
    for (const group of groupOrder) {
      const list = byGroup.get(group) ?? [];
      if (list.length === 0) continue;
      groups.push({ group, label: GROUP_LABELS[group], items: list });
      flatItems.push(...list);
    }
    return { grouped: groups, flat: flatItems };
  }, [filtered]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || flat.length === 0) return;
    const clamped = Math.min(activeIndex, flat.length - 1);
    if (clamped !== activeIndex) {
      setActiveIndex(clamped);
      return;
    }
    const el = listRef.current?.querySelector<HTMLElement>(`[data-cmdk-index="${clamped}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, flat.length, open]);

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
          'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flat.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % flat.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flat.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + flat.length) % flat.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = flat[activeIndex] ?? flat[0];
      if (target) {
        skipRestoreFocusRef.current = true;
        onExecute(target);
        onClose();
      }
    }
  };

  const listboxId = "aie-command-palette-listbox";
  const activeOptionId = flat[activeIndex] ? `aie-cmdk-opt-${activeIndex}` : undefined;
  let runningIndex = 0;

  return (
    <div
      className="cmdk-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="cmdk-input-row">
          <SearchIcon size={15} color="var(--muted)" />
          <input
            id="aie-command-palette-input"
            name="commandPaletteQuery"
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            className="cmdk-input"
            placeholder="Jump to service, resource, domain, or run a command..."
            aria-label="Search services, resources, domains, or commands"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd className="cmdk-kbd">Esc</kbd>
        </div>

        <div id={listboxId} className="cmdk-list" ref={listRef} role="listbox" aria-label="Command results">
          {flat.length === 0 ? (
            <div className="cmdk-empty">No matching services, resources, domains, or commands.</div>
          ) : (
            grouped.map(({ group, label, items: groupItems }) => {
              const groupHeadingId = `aie-cmdk-group-${group}`;
              return (
              <div key={group} className="cmdk-group" role="group" aria-labelledby={groupHeadingId}>
                <div id={groupHeadingId} className="cmdk-group-label">{label}</div>
                {groupItems.map((item) => {
                  const idx = runningIndex++;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      id={`aie-cmdk-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-cmdk-index={idx}
                      className={`cmdk-item ${isActive ? "cmdk-item-active" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        skipRestoreFocusRef.current = true;
                        onExecute(item);
                        onClose();
                      }}
                    >
                      <span
                        className={`cmdk-item-icon ${group === "preset" && !isActive ? "cmdk-item-icon-preset" : ""}`}
                        aria-hidden="true"
                      >
                        {group === "service" ? (
                          <ServiceIcon size={14} color={isActive ? "var(--accent)" : "var(--muted)"} />
                        ) : group === "resource" ? (
                          <ContainerIcon kind="other" size={14} color={isActive ? "var(--accent)" : "var(--muted)"} />
                        ) : group === "domain" ? (
                          <span className="cmdk-domain-dot" />
                        ) : group === "preset" ? (
                          <LayersIcon size={14} color={isActive ? "var(--accent)" : "currentColor"} />
                        ) : (
                          <span className="cmdk-action-glyph">&rsaquo;</span>
                        )}
                      </span>
                      <span className="cmdk-item-text">
                        <span className="cmdk-item-label">{item.label}</span>
                        {item.subtitle && (
                          <span className="cmdk-item-subtitle" title={item.subtitle}>
                            {item.subtitle}
                          </span>
                        )}
                      </span>
                      <span className="cmdk-item-meta">
                        {item.badge && (
                          <span
                            className={`cmdk-badge ${group === "preset" ? "cmdk-badge-preset" : ""}`}
                          >
                            {item.badge}
                          </span>
                        )}
                        {item.shortcut && <kbd className="cmdk-kbd">{item.shortcut}</kbd>}
                      </span>
                    </button>
                  );
                })}
              </div>
              );
            })
          )}
        </div>

        <div className="cmdk-footer">
          <span>
            <kbd className="cmdk-kbd">&uarr;</kbd> <kbd className="cmdk-kbd">&darr;</kbd> Navigate
          </span>
          <span>
            <kbd className="cmdk-kbd">&crarr;</kbd> Select
          </span>
          <span>
            <kbd className="cmdk-kbd">Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
};
