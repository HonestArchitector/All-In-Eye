import React from "react";
import type { UserFlow } from "../domain/types";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from "./Icons";

interface FlowPlayerBarProps {
  flow: UserFlow;
  stepIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onExportMarkdown: () => void;
  onClose: () => void;
}

export const FlowPlayerBar: React.FC<FlowPlayerBarProps> = React.memo(({
  flow,
  stepIndex,
  onPrev,
  onNext,
  onExportMarkdown,
  onClose,
}) => {
  const total = flow.steps.length;
  const current = flow.steps[Math.max(0, Math.min(stepIndex, total - 1))];

  return (
    <div className="flow-player-bar">
      <span className="status-chip">
        <span className="status-chip-dot" style={{ background: "#8b5cf6" }} />
        Flow {stepIndex + 1}/{total}
      </span>
      <div style={{ display: "flex", flexDirection: "column", minWidth: 160 }}>
        <strong style={{ fontSize: 12.5 }}>
          {flow.name}: {current?.title ?? "—"}
        </strong>
        {current?.note && (
          <span className="muted" style={{ fontSize: 11 }}>
            {current.note}
          </span>
        )}
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <button className="btn btn-sm" onClick={onPrev} disabled={stepIndex <= 0} title="Previous step">
          <ChevronLeftIcon size={13} />
        </button>
        <button className="btn btn-sm" onClick={onNext} disabled={stepIndex >= total - 1} title="Next step">
          <ChevronRightIcon size={13} />
        </button>
        <button className="btn btn-sm" onClick={onExportMarkdown} title="Copy Markdown + Mermaid sequence">
          Export MD
        </button>
        <button className="btn btn-sm" onClick={onClose} title="Close flow player">
          <CloseIcon size={13} />
        </button>
      </div>
    </div>
  );
});
FlowPlayerBar.displayName = "FlowPlayerBar";
