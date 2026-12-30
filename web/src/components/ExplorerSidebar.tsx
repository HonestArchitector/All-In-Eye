import React, { useMemo, useRef, useState } from "react";
import { buildDeltaChips, formatChangeFeedOrigin, formatRelativeTime } from "../domain/drift";
import type { FocusTarget } from "../domain/focus";
import type { ChangeFeedEntry, Topology } from "../domain/types";
import { useScrollFades } from "../hooks/useScrollFades";
import { CloseIcon, ContainerIcon, FocusTargetIcon, ServiceIcon } from "./Icons";
import type { Selection } from "./InspectorPanel";

interface ExplorerSidebarProps {
  topology: Topology;
  selection: Selection;
  focusTarget: FocusTarget | null;
  errorCountByService?: Record<string, number>;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelect: (sel: Selection) => void;
  onToggleFocus: (target: FocusTarget | null) => void;
  activeTab?: "topology" | "changes";
  onTabChange?: (tab: "topology" | "changes") => void;
  changeFeed?: ChangeFeedEntry[];
  showChangesTab?: boolean;
  activeDiffFromId?: string | null;
  activeDiffToId?: string | null;
  onSelectChangeEntry?: (entry: ChangeFeedEntry) => void;
  onOpenDigestPreview?: () => void;
}

export const ExplorerSidebar: React.FC<ExplorerSidebarProps> = React.memo(({
  topology,
  selection,
  focusTarget,
  errorCountByService,
  collapsed,
  onToggleCollapse,
  onSelect,
  onToggleFocus,
  activeTab = "topology",
  onTabChange,
  changeFeed = [],
  showChangesTab = false,
  activeDiffFromId = null,
  activeDiffToId = null,
  onSelectChangeEntry,
  onOpenDigestPreview,
}) => {
  const [filter, setFilter] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const effectiveTab = showChangesTab ? activeTab : "topology";
  const changedCount = useMemo(
    () => changeFeed.filter((entry) => entry.hasChanges).length,
    [changeFeed]
  );

  const q = filter.trim().toLowerCase();

  const groupedServices = useMemo(() => {
    const filtered = q
      ? topology.services.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            (s.domain ?? "").toLowerCase().includes(q) ||
            (s.language ?? "").toLowerCase().includes(q)
        )
      : topology.services;

    const map = new Map<string, typeof filtered>();
    for (const svc of filtered) {
      const key = svc.domain?.trim() || "Ungrouped";
      const list = map.get(key) ?? [];
      list.push(svc);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [topology.services, q]);

  const filteredContainers = useMemo(() => {
    if (!q) return topology.containers;
    return topology.containers
      .map((c) => {
        const containerMatches = c.name.toLowerCase().includes(q);
        const resources = containerMatches
          ? c.resources
          : c.resources.filter((r) => r.name.toLowerCase().includes(q));
        return { ...c, resources };
      })
      .filter((c) => c.resources.length > 0 || c.name.toLowerCase().includes(q));
  }, [topology.containers, q]);

  const filteredServicesCount = useMemo(
    () => groupedServices.reduce((sum, [, list]) => sum + list.length, 0),
    [groupedServices]
  );

  const scrollKey = `${effectiveTab}:${groupedServices.length}:${filteredServicesCount}:${filteredContainers.length}:${changeFeed.length}:${q}:${collapsed}`;
  const { hasScrollTop, hasScrollBottom, onScroll } = useScrollFades(scrollRef, scrollKey);

  if (collapsed) {
    return null;
  }

  const isSelected = (id: string) => {
    if (!selection) return false;
    if (selection.type === "service") return selection.service.id === id;
    if (selection.type === "resource") return selection.resource.id === id;
    return false;
  };

  const showDomainHeaders = groupedServices.length > 1;

  return (
    <aside className="floating-panel floating-explorer">
      <div className="explorer-header">
        {showChangesTab ? (
          <div className="explorer-tabs" role="tablist" aria-label="Explorer sections">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "topology"}
              className={`explorer-tab ${effectiveTab === "topology" ? "explorer-tab-active" : ""}`}
              onClick={() => onTabChange?.("topology")}
            >
              Topology
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === "changes"}
              className={`explorer-tab ${effectiveTab === "changes" ? "explorer-tab-active" : ""}`}
              onClick={() => onTabChange?.("changes")}
            >
              <span>Changes</span>
              {changedCount > 0 && (
                <span className="explorer-tab-badge" aria-label={`${changedCount} entries with changes`}>
                  {changedCount > 99 ? "99+" : changedCount}
                </span>
              )}
            </button>
          </div>
        ) : (
          <span className="explorer-title">Explorer</span>
        )}
        <button className="btn-icon" onClick={onToggleCollapse} title="Hide Explorer" aria-label="Hide Explorer">
          <CloseIcon size={14} />
        </button>
      </div>

      {effectiveTab === "topology" ? (
        <input
          id="aie-explorer-filter"
          name="explorerFilter"
          type="search"
          className="input-sm"
          placeholder="Filter explorer..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ width: "100%" }}
        />
      ) : (
        <div className="change-feed-toolbar">
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "100%", justifyContent: "center" }}
            onClick={onOpenDigestPreview}
          >
            Preview Digest
          </button>
        </div>
      )}

      <div
        className={`explorer-scroll-wrap ${hasScrollTop ? "has-scroll-top" : ""} ${hasScrollBottom ? "has-scroll-bottom" : ""}`}
      >
        <div className="explorer-scroll" ref={scrollRef} onScroll={onScroll}>
          {effectiveTab === "changes" ? (
            changeFeed.length === 0 ? (
              <div className="change-feed-empty">
                No snapshots yet. Save a baseline snapshot in Diff to track architecture changes.
              </div>
            ) : (
              <div className="change-feed-list">
                {changeFeed.map((entry) => {
                  const isActive =
                    activeDiffFromId === entry.from.id &&
                    (activeDiffToId ?? "live") === entry.to.id;
                  const chips = entry.hasChanges
                    ? buildDeltaChips(entry.structural, entry.heuristics)
                    : [];
                  const originClass =
                    entry.kind === "live_drift"
                      ? "change-feed-origin-live"
                      : entry.kind === "weekly_digest"
                        ? "change-feed-origin-weekly"
                        : "change-feed-origin-release";
                  const windowLabel = `${entry.from.label} → ${entry.to.label}`;
                  const relTime = formatRelativeTime(entry.timestamp);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`change-feed-card ${isActive ? "change-feed-card-active" : ""}`}
                      onClick={() => onSelectChangeEntry?.(entry)}
                      aria-pressed={isActive}
                    >
                      <div className="change-feed-card-head">
                        <span className={`change-feed-origin ${originClass}`}>
                          {formatChangeFeedOrigin(entry.kind)}
                        </span>
                        {relTime && (
                          <span className="change-feed-time" title={entry.timestamp}>
                            {relTime}
                          </span>
                        )}
                      </div>
                      <div className="change-feed-window" title={windowLabel}>
                        {windowLabel}
                      </div>
                      <div className="change-feed-chips">
                        {chips.length === 0 ? (
                          <span className="change-feed-chip change-feed-chip-neutral">
                            No changes observed
                          </span>
                        ) : (
                          chips.map((chip) => (
                            <span
                              key={chip.key}
                              className={`change-feed-chip ${
                                chip.tone === "added"
                                  ? "change-feed-chip-added"
                                  : "change-feed-chip-removed"
                              }`}
                            >
                              {chip.label}
                            </span>
                          ))
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <>
              <div className="explorer-section">
            <div className="explorer-section-label">
              <span>Services</span>
              <span className="explorer-count">
                {q ? `${filteredServicesCount}/${topology.services.length}` : topology.services.length}
              </span>
            </div>
            {groupedServices.length === 0 ? (
              <div className="muted" style={{ fontSize: 12, padding: "4px 6px" }}>
                No matching services
              </div>
            ) : (
              groupedServices.map(([domainName, list]) => (
                <div key={domainName} style={{ marginBottom: showDomainHeaders ? 6 : 0 }}>
                  {showDomainHeaders && (
                    <div className="explorer-domain-sublabel">
                      <span>{domainName}</span>
                      <span>{list.length}</span>
                    </div>
                  )}
                  <ul className="explorer-list">
                    {list.map((svc) => {
                      const active = isSelected(svc.id);
                      const focused = focusTarget?.id === svc.id;
                      const errs = errorCountByService?.[svc.id] ?? 0;
                      return (
                        <li key={svc.id} className={`explorer-item ${active ? "explorer-item-active" : ""}`}>
                          <button
                            className="explorer-item-btn"
                            onClick={() => onSelect({ type: "service", service: svc })}
                          >
                            <ServiceIcon size={14} color="var(--accent)" />
                            <span className="explorer-item-name" title={svc.name}>{svc.name}</span>
                            {errs > 0 ? (
                              <span className="explorer-err-pill" title={`${errs} recent errors`}>
                                {errs > 99 ? "99+" : errs}
                              </span>
                            ) : (
                              svc.language && <span className="explorer-tag">{svc.language}</span>
                            )}
                          </button>
                          <button
                            className={`explorer-focus-btn ${focused ? "explorer-focus-active" : ""}`}
                            title={focused ? "Exit subsystem focus" : "Focus on subsystem"}
                            onClick={() =>
                              onToggleFocus(
                                focused ? null : { type: "service", id: svc.id, label: svc.name }
                              )
                            }
                          >
                            <FocusTargetIcon size={13} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>

          <div className="explorer-section">
            <div className="explorer-section-label">
              <span>Infrastructure</span>
              <span className="explorer-count">
                {q ? `${filteredContainers.length}/${topology.containers.length}` : topology.containers.length}
              </span>
            </div>
            <div className="explorer-groups">
              {filteredContainers.map((c) => (
                <div key={c.id} className="explorer-group">
                  <div className="explorer-group-title">
                    <ContainerIcon kind={c.kind} size={14} />
                    <span>{c.name}</span>
                    <span className="explorer-count">{c.resources.length}</span>
                  </div>
                  <ul className="explorer-list explorer-sublist">
                    {c.resources.map((r) => {
                      const active = isSelected(r.id);
                      const focused = focusTarget?.id === r.id;
                      return (
                        <li key={r.id} className={`explorer-item ${active ? "explorer-item-active" : ""}`}>
                          <button
                            className="explorer-item-btn"
                            onClick={() =>
                              onSelect({ type: "resource", resource: r, containerName: c.name })
                            }
                          >
                            <span className="explorer-dot" />
                            <span className="explorer-item-name" title={r.name}>{r.name}</span>
                          </button>
                          <button
                            className={`explorer-focus-btn ${focused ? "explorer-focus-active" : ""}`}
                            title={focused ? "Exit focus" : "Focus on resource"}
                            onClick={() =>
                              onToggleFocus(
                                focused
                                  ? null
                                  : { type: "resource", id: r.id, label: `${c.name} / ${r.name}` }
                              )
                            }
                          >
                            <FocusTargetIcon size={13} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
            </>
          )}
        </div>
      </div>
    </aside>
  );
});
ExplorerSidebar.displayName = "ExplorerSidebar";
