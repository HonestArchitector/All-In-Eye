import React, { useEffect, useState } from "react";
import { ApiError, atlasApi } from "../api/client";
import type { InvitePreview, LocalUser } from "../domain/types";
import { AineLogo } from "./Icons";

interface AuthGateModalProps {
  setupRequired: boolean;
  inviteToken: string | null;
  sessionExpired?: boolean;
  onAuthenticated: (user: LocalUser) => void;
  onClearInvite: () => void;
}

type GateMode = "setup" | "login" | "invite";

function formatInviteErrorMessage(code?: string, fallback?: string): string {
  switch (code) {
    case "invite_expired":
      return "This invitation link has expired. Ask your workspace administrator to send a new one.";
    case "invite_revoked":
      return "This invitation link has been revoked by an administrator.";
    case "invite_used":
      return "This invitation link has already been used.";
    case "invite_not_found":
      return "This invitation link is invalid or could not be found.";
    default:
      return fallback || "This invitation link is no longer valid.";
  }
}

export const AuthGateModal: React.FC<AuthGateModalProps> = ({
  setupRequired,
  inviteToken,
  sessionExpired = false,
  onAuthenticated,
  onClearInvite,
}) => {
  const mode: GateMode = inviteToken ? "invite" : setupRequired ? "setup" : "login";

  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [inviteLoading, setInviteLoading] = useState(false);
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setPassword("");
    if (mode !== "invite" || !inviteToken) {
      setInvitePreview(null);
      setInviteError(null);
      setInviteLoading(false);
      return;
    }

    let cancelled = false;
    setInviteLoading(true);
    setInvitePreview(null);
    setInviteError(null);

    void atlasApi
      .previewInvite(inviteToken)
      .then((preview) => {
        if (cancelled) return;
        setInvitePreview(preview);
        if (preview.email) {
          setEmail(preview.email);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const apiErr = err instanceof ApiError ? err : null;
        setInviteError(formatInviteErrorMessage(apiErr?.code, apiErr?.message));
      })
      .finally(() => {
        if (!cancelled) setInviteLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, inviteToken]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Email address is required.");
      return;
    }
    if (!password) {
      setError("Password is required.");
      return;
    }
    if (mode === "setup" || mode === "invite") {
      const pwBytes = new TextEncoder().encode(password).length;
      if (password.length < 10) {
        setError("Password must be at least 10 characters long.");
        return;
      }
      if (pwBytes > 128) {
        setError("Password must not exceed 128 bytes.");
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === "setup") {
        const res = await atlasApi.setupAdmin({
          email: trimmedEmail,
          displayName: displayName.trim(),
          password,
        });
        setPassword("");
        onAuthenticated(res.user);
      } else if (mode === "invite" && inviteToken) {
        const res = await atlasApi.acceptInvite({
          token: inviteToken,
          email: invitePreview?.email ? invitePreview.email : trimmedEmail,
          displayName: displayName.trim(),
          password,
        });
        setPassword("");
        onClearInvite();
        onAuthenticated(res.user);
      } else {
        const res = await atlasApi.login({
          email: trimmedEmail,
          password,
        });
        setPassword("");
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError("Too many attempts. Please wait a moment and try again.");
        } else if (mode === "login" && err.status === 401) {
          setError("Invalid email or password.");
        } else if (mode === "invite" && (err.status === 404 || err.status === 410)) {
          setInviteError(formatInviteErrorMessage(err.code, err.message));
          setInvitePreview(null);
        } else {
          setError(err.message || "Authentication failed.");
        }
      } else {
        setError("Unable to reach the server. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    mode === "setup"
      ? "Create Administrator Account"
      : mode === "invite"
        ? "Accept Invitation"
        : "Sign In to All In Eye";

  const subtitle =
    mode === "setup"
      ? "Initialize this self-hosted instance with your first admin account."
      : mode === "invite"
        ? invitePreview
          ? `Join this workspace as ${invitePreview.role}.`
          : "Checking your invitation link..."
        : sessionExpired
          ? "Your session expired. Sign in again to keep working — unsaved tab edits are preserved until reload."
          : "Enter your email and password to continue.";

  return (
    <div className="auth-gate-backdrop" role="dialog" aria-modal="true" aria-labelledby="auth-gate-title">
      <div className="auth-gate-card">
        <div className="auth-gate-brand">
          <AineLogo size={28} />
          <span className="auth-gate-brand-name">All In Eye</span>
        </div>

        <h1 id="auth-gate-title" className="auth-gate-title">
          {title}
        </h1>
        <p className="auth-gate-subtitle">{subtitle}</p>

        {mode === "invite" && inviteLoading && (
          <div className="auth-gate-info" role="status">
            Validating invitation token...
          </div>
        )}

        {mode === "invite" && !inviteLoading && inviteError && (
          <div className="auth-gate-stack">
            <div className="auth-gate-error" role="alert">
              {inviteError}
            </div>
            <button
              type="button"
              className="btn btn-accent auth-gate-submit"
              onClick={() => {
                setInviteError(null);
                onClearInvite();
              }}
            >
              Go to Sign In
            </button>
          </div>
        )}

        {(mode !== "invite" || (!inviteLoading && invitePreview && !inviteError)) && (
          <form className="auth-gate-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            {error && (
              <div className="auth-gate-error" role="alert">
                {error}
              </div>
            )}

            <label className="auth-field">
              <span className="auth-field-label">Email</span>
              <input
                type="email"
                className="input auth-input"
                autoComplete="email"
                autoFocus={!(mode === "invite" && Boolean(invitePreview?.email))}
                required
                placeholder="you@company.com"
                value={email}
                readOnly={mode === "invite" && Boolean(invitePreview?.email)}
                disabled={submitting}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>

            {(mode === "setup" || mode === "invite") && (
              <label className="auth-field">
                <span className="auth-field-label">Display Name</span>
                <input
                  type="text"
                  className="input auth-input"
                  autoComplete="name"
                  autoFocus={mode === "invite" && Boolean(invitePreview?.email)}
                  maxLength={64}
                  placeholder="Alex Rivera"
                  value={displayName}
                  disabled={submitting}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
            )}

            <label className="auth-field">
              <span className="auth-field-label">Password</span>
              <input
                type="password"
                className="input auth-input"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
                placeholder={mode === "login" ? "Enter your password" : "At least 10 characters"}
                value={password}
                disabled={submitting}
                onChange={(e) => setPassword(e.target.value)}
              />
              {(mode === "setup" || mode === "invite") && (
                <span className="auth-field-hint">
                  Minimum 10 characters, up to 128 bytes.
                </span>
              )}
            </label>

            {mode === "invite" && invitePreview && (
              <div className="auth-invite-meta">
                Assigned role: <strong>{invitePreview.role}</strong>
                {invitePreview.expiresAt && (
                  <span> · Expires {new Date(invitePreview.expiresAt).toLocaleDateString()}</span>
                )}
              </div>
            )}

            <button type="submit" className="btn btn-accent auth-gate-submit" disabled={submitting}>
              {submitting
                ? mode === "setup"
                  ? "Creating Account..."
                  : mode === "invite"
                    ? "Joining..."
                    : "Signing In..."
                : mode === "setup"
                  ? "Create Admin Account"
                  : mode === "invite"
                    ? "Create Account & Join"
                    : "Sign In"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
