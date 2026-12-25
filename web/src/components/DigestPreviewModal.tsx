import React, { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, atlasApi } from "../api/client";
import { buildDeltaChips } from "../domain/drift";
import { formatHeuristicKindLabel } from "../domain/heuristics";
import type { ArchitectureDigestPreview } from "../domain/types";
import { CloseIcon, CopyIcon } from "./Icons";

interface DigestPreviewModalProps {
  open: boolean;
  fromId?: string;
  toId?: string;
  isAdmin: boolean;
  playgroundMode: boolean;
  onClose: () => void;
  onOpenDiff: (fromId: string, toId: string) => void;
  onDigestSent?: () => void;
  onNotify: (msg: string) => void;
}

export const DigestPreviewModal: React.FC<DigestPreviewModalProps> = ({
  open,
  fromId,
  toId,
  isAdmin,
  playgroundMode,
  onClose,
  onOpenDiff,
  onDigestSent,
  onNotify,
}) => {
  const [preview, setPreview] = useState<ArchitectureDigestPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setPreview(null);
      setError(null);
      setSendError(null);
      setSending(false);
      setCopied(false);
      if (previousFocusRef.current) {
        previousFocusRef.current.focus();
        previousFocusRef.current = null;
      }
      return;
    }

    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    closeBtnRef.current?.focus();

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSendError(null);

    void atlasApi
      .getDigestPreview(fromId, toId)
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setError("Requested snapshot is no longer available.");
        } else if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError("Failed to load digest preview.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, fromId, toId, onClose]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const deltaChips = useMemo(() => {
    if (!preview || !preview.hasBaseline) return [];
    return buildDeltaChips(preview.structural, preview.heuristics);
  }, [preview]);

  if (!open) return null;

  const handleCopyMarkdown = async () => {
    if (!preview?.summary) return;
    try {
      await navigator.clipboard.writeText(preview.summary);
      setCopied(true);
      onNotify("Copied digest Markdown");
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1800);
    } catch {
      onNotify("Unable to access clipboard");
    }
  };

  const handleSendDigest = async () => {
    if (!preview || !preview.hasBaseline || !isAdmin || playgroundMode) return;
    setSending(true);
    setSendError(null);
    try {
      const res = await atlasApi.sendDriftDigest({
        from: preview.from.id,
        to: preview.to.id,
      });
      onNotify(
        `Digest sent to ${res.webhookCount} webhook${res.webhookCount === 1 ? "" : "s"}`
      );
      onDigestSent?.();
    } catch (err) {
      let msg = "Failed to send architecture digest.";
      if (err instanceof ApiError) {
        if (err.status === 429) {
          const retrySecs =
            typeof err.data?.retryAfterSeconds === "number"
              ? err.data.retryAfterSeconds
              : null;
          msg = retrySecs
            ? `Cooldown active. Try sending again in ${retrySecs}s.`
            : "Cooldown active. Please wait before sending another digest.";
        } else if (err.status === 409) {
          msg = "Another digest send is already in progress.";
        } else if (err.status === 403) {
          msg = "Administrator permissions are required to send digests.";
        } else if (err.status === 400) {
          msg = "No webhook is configured for topology.drift in this workspace.";
        } else if (err.status === 502) {
          msg = err.message || "Webhook delivery failed.";
        } else {
          msg = err.message;
        }
      }
      setSendError(msg);
      onNotify(msg);
    } finally {
      setSending(false);
    }
  };

  const canSend =
    isAdmin &&
    !playgroundMode &&
    Boolean(preview?.hasBaseline) &&
    (preview?.webhookCount ?? 0) > 0 &&
    !sending;

  return (
    <div
      className="team-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="digest-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="team-modal digest-modal">
        <div className="team-modal-header">
          <div>
            <h2 id="digest-modal-title" className="team-modal-title">
              Architecture Digest Preview
            </h2>
            {preview?.hasBaseline && (
              <p className="team-modal-subtitle">
                Window: {preview.from.label} → {preview.to.label}
              </p>
            )}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn-icon-square"
            onClick={onClose}
            aria-label="Close architecture digest preview"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {error && (
          <div className="team-alert team-alert-error" role="alert">
            {error}
          </div>
        )}

        {sendError && (
          <div className="team-alert team-alert-error" role="alert">
            {sendError}
          </div>
        )}

        <div className="team-modal-body digest-modal-body">
          {loading ? (
            <div className="team-empty">Loading digest preview...</div>
          ) : !preview ? (
            !error && <div className="team-empty">No digest preview available.</div>
          ) : (
            <>
              {preview.hasBaseline && (
                <div className="change-feed-chips">
                  {deltaChips.length === 0 ? (
                    <span className="change-feed-chip change-feed-chip-neutral">
                      No changes observed
                    </span>
                  ) : (
                    deltaChips.map((chip) => (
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
              )}

              {preview.hasBaseline && preview.newFindings.length > 0 && (
                <div className="digest-findings-section">
                  <div className="digest-section-label">
                    Observed ({preview.newFindings.length})
                  </div>
                  <div className="digest-findings-list">
                    {preview.newFindings.map((finding) => (
                      <div key={finding.id} className="digest-finding-row">
                        <span className="digest-finding-kind">
                          {formatHeuristicKindLabel(finding.kind)}
                        </span>
                        <div className="digest-finding-text">
                          <span className="digest-finding-title">{finding.title}</span>
                          {finding.fact && (
                            <span className="digest-finding-fact">{finding.fact}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {preview.hasBaseline && preview.resolvedFindings.length > 0 && (
                <div className="digest-findings-section">
                  <div className="digest-section-label">
                    No longer observed ({preview.resolvedFindings.length})
                  </div>
                  <div className="digest-findings-list">
                    {preview.resolvedFindings.map((finding) => (
                      <div key={finding.id} className="digest-finding-row">
                        <span className="digest-finding-kind">
                          {formatHeuristicKindLabel(finding.kind)}
                        </span>
                        <div className="digest-finding-text">
                          <span className="digest-finding-title">{finding.title}</span>
                          {finding.fact && (
                            <span className="digest-finding-fact">{finding.fact}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="digest-findings-section">
                <div className="digest-section-label">Markdown summary</div>
                <pre className="digest-preview-pre">{preview.summary}</pre>
              </div>

              {playgroundMode ? (
                <div className="digest-note">
                  Configure notifications.webhooks in aine.yaml to deliver weekly digests to
                  Slack, Teams, or Telegram.
                </div>
              ) : (
                isAdmin &&
                preview.webhookCount === 0 && (
                  <div className="digest-note">
                    No webhook is configured for topology.drift in this workspace.
                  </div>
                )
              )}
            </>
          )}
        </div>

        <div className="digest-modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!preview?.summary || loading}
            onClick={() => void handleCopyMarkdown()}
          >
            <CopyIcon size={12} />
            <span>{copied ? "Copied" : "Copy Markdown"}</span>
          </button>

          {preview?.hasBaseline && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onClose();
                onOpenDiff(preview.from.id, preview.to.id);
              }}
            >
              Open Release Diff
            </button>
          )}

          {isAdmin && !playgroundMode && (
            <button
              type="button"
              className="btn btn-sm btn-accent"
              disabled={!canSend}
              onClick={() => void handleSendDigest()}
            >
              {sending ? "Sending..." : "Send Digest Now"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
