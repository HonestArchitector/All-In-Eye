import React from "react";
import {
  PLAYGROUND_DOCKER_COMMAND,
  PLAYGROUND_SHOWCASES,
} from "../domain/playground";

interface PlaygroundBarProps {
  activeWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onOpenDropzone?: () => void;
  onNotify: (message: string) => void;
}

export const PlaygroundBar: React.FC<PlaygroundBarProps> = ({
  activeWorkspaceId,
  onSelectWorkspace,
  onOpenDropzone,
  onNotify,
}) => {
  const handleCopyDocker = async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(PLAYGROUND_DOCKER_COMMAND);
        onNotify("Copied Docker command to clipboard");
        return;
      }
    } catch {
      // Fall through to manual copy notice.
    }
    onNotify(`Run locally: ${PLAYGROUND_DOCKER_COMMAND}`);
  };

  return (
    <div className="playground-bar" role="region" aria-label="Live Playground controls">
      <div className="playground-bar-left">
        <span className="playground-bar-label">
          <span className="playground-bar-dot" aria-hidden="true" />
          <span>Live Playground (Read-Only)</span>
        </span>
        <div className="playground-pills" role="group" aria-label="Showcase workspaces">
          {PLAYGROUND_SHOWCASES.map((ws) => {
            const active = activeWorkspaceId === ws.id;
            return (
              <button
                key={ws.id}
                type="button"
                className={`playground-pill ${active ? "playground-pill-active" : ""}`}
                aria-pressed={active}
                onClick={() => onSelectWorkspace(ws.id)}
              >
                {ws.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="playground-bar-actions">
        {onOpenDropzone && (
          <button
            type="button"
            className="playground-action-btn"
            onClick={onOpenDropzone}
            title="Inspect your own docker-compose or Kubernetes YAML locally in the browser"
          >
            Drop Your YAML
          </button>
        )}
        <button
          type="button"
          className="playground-action-btn playground-action-btn-secondary"
          onClick={() => void handleCopyDocker()}
          title={PLAYGROUND_DOCKER_COMMAND}
        >
          Self-Host (Docker)
        </button>
      </div>
    </div>
  );
};
