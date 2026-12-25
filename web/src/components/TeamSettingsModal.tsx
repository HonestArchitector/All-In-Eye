import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, atlasApi } from "../api/client";
import type { AuthRole, LocalUser, UserInvite } from "../domain/types";
import { CloseIcon, CopyIcon } from "./Icons";

interface TeamSettingsModalProps {
  open: boolean;
  currentUserId?: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

type TeamTab = "members" | "invites";

function getInviteStatus(inv: UserInvite): { label: string; className: string } {
  if (inv.revokedAt) return { label: "Revoked", className: "team-badge-muted" };
  if (inv.acceptedAt) return { label: "Accepted", className: "team-badge-ok" };
  if (inv.expiresAt && Date.parse(inv.expiresAt) <= Date.now()) {
    return { label: "Expired", className: "team-badge-warn" };
  }
  return { label: "Active", className: "team-badge-accent" };
}

export const TeamSettingsModal: React.FC<TeamSettingsModalProps> = ({
  open,
  currentUserId,
  onClose,
  onNotify,
}) => {
  const [tab, setTab] = useState<TeamTab>("members");
  const [users, setUsers] = useState<LocalUser[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create invite form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<AuthRole>("editor");
  const [inviteTTLHours, setInviteTTLHours] = useState<number>(72);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [userList, inviteList] = await Promise.all([
        atlasApi.listUsers(),
        atlasApi.listInvites(),
      ]);
      setUsers(userList);
      setInvites(inviteList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load team settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setCreatedInviteUrl(null);
      setCopiedInvite(false);
      setError(null);
      return;
    }
    void loadData();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, loadData, onClose]);

  const userById = useMemo(() => {
    const map = new Map<string, LocalUser>();
    for (const u of users) {
      map.set(u.id, u);
    }
    return map;
  }, [users]);

  if (!open) return null;

  const handleRoleChange = async (user: LocalUser, nextRole: AuthRole) => {
    if (user.role === nextRole) return;
    setError(null);
    setBusyId(user.id);
    try {
      const updated = await atlasApi.updateUser(user.id, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      onNotify(`Updated ${user.email} role to ${nextRole}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "last_admin") {
        setError("Cannot demote the last active administrator.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to update user role.");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleDisabled = async (user: LocalUser) => {
    const isCurrentlyDisabled = Boolean(user.disabledAt);
    if (!isCurrentlyDisabled) {
      const ok = window.confirm(
        `Disable account "${user.email}"? They will be signed out and unable to log in until re-enabled.`
      );
      if (!ok) return;
    }
    setError(null);
    setBusyId(user.id);
    try {
      const updated = await atlasApi.updateUser(user.id, { disabled: !isCurrentlyDisabled });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      onNotify(
        isCurrentlyDisabled ? `Re-enabled ${user.email}` : `Disabled ${user.email}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === "last_admin") {
        setError("Cannot disable the last active administrator.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to update account status.");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteUser = async (user: LocalUser) => {
    const ok = window.confirm(
      `Permanently delete user "${user.email}"? This action cannot be undone.`
    );
    if (!ok) return;
    setError(null);
    setBusyId(user.id);
    try {
      await atlasApi.deleteUser(user.id);
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      onNotify(`Deleted user ${user.email}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "last_admin") {
        setError("Cannot delete the last active administrator.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to delete user.");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreatedInviteUrl(null);
    setCopiedInvite(false);
    setCreatingInvite(true);
    try {
      const res = await atlasApi.createInvite({
        email: inviteEmail.trim() || undefined,
        role: inviteRole,
        ttlHours: inviteTTLHours,
      });
      const fullUrl = `${window.location.origin}${res.invitePath}`;
      setCreatedInviteUrl(fullUrl);
      setInvites((prev) => [res.invite, ...prev]);
      setInviteEmail("");
      onNotify("Invite link created — copy it now, it is shown only once.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create invite.");
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (inv: UserInvite) => {
    setError(null);
    setBusyId(inv.id);
    try {
      await atlasApi.revokeInvite(inv.id);
      setInvites((prev) =>
        prev.map((item) =>
          item.id === inv.id ? { ...item, revokedAt: new Date().toISOString() } : item
        )
      );
      onNotify("Invitation revoked");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke invitation.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="team-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="team-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="team-modal">
        <div className="team-modal-header">
          <div>
            <h2 id="team-modal-title" className="team-modal-title">
              Team &amp; Invites
            </h2>
            <p className="team-modal-subtitle">
              Manage local workspace accounts, roles, and one-time invitation links.
            </p>
          </div>
          <button
            type="button"
            className="btn-icon-square"
            onClick={onClose}
            aria-label="Close team settings"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="team-tabs" role="tablist" aria-label="Team settings tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "members"}
            className={`team-tab ${tab === "members" ? "team-tab-active" : ""}`}
            onClick={() => setTab("members")}
          >
            Members ({users.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "invites"}
            className={`team-tab ${tab === "invites" ? "team-tab-active" : ""}`}
            onClick={() => setTab("invites")}
          >
            Invites ({invites.length})
          </button>
        </div>

        {error && (
          <div className="team-alert team-alert-error" role="alert">
            {error}
          </div>
        )}

        <div className="team-modal-body">
          {loading ? (
            <div className="team-empty">Loading team records...</div>
          ) : tab === "members" ? (
            users.length === 0 ? (
              <div className="team-empty">No user accounts found.</div>
            ) : (
              <div className="team-list">
                {users.map((u) => {
                  const isDisabled = Boolean(u.disabledAt);
                  const isSelf = Boolean(currentUserId && u.id === currentUserId);
                  const isBusy = busyId === u.id;
                  return (
                    <div key={u.id} className={`team-row ${isDisabled ? "team-row-disabled" : ""}`}>
                      <div className="team-row-info">
                        <div className="team-row-head">
                          <span className="team-row-name">
                            {u.displayName || u.email}
                          </span>
                          {isSelf && <span className="team-badge team-badge-accent">You</span>}
                          <span
                            className={`team-badge ${isDisabled ? "team-badge-warn" : "team-badge-ok"}`}
                          >
                            {isDisabled ? "Disabled" : "Active"}
                          </span>
                        </div>
                        <div className="team-row-email">{u.email}</div>
                      </div>

                      <div className="team-row-actions">
                        <select
                          aria-label={`Role for ${u.email}`}
                          className="input-sm team-role-select"
                          value={u.role}
                          disabled={isBusy}
                          onChange={(e) => void handleRoleChange(u, e.target.value as AuthRole)}
                        >
                          <option value="viewer">Viewer</option>
                          <option value="editor">Editor</option>
                          <option value="admin">Admin</option>
                        </select>

                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleToggleDisabled(u)}
                        >
                          {isDisabled ? "Enable" : "Disable"}
                        </button>

                        <button
                          type="button"
                          className="btn btn-sm team-btn-danger"
                          disabled={isBusy}
                          onClick={() => void handleDeleteUser(u)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="team-invites-panel">
              <form className="team-invite-form" onSubmit={(e) => void handleCreateInvite(e)}>
                <div className="team-invite-grid">
                  <label className="auth-field">
                    <span className="auth-field-label">Email (optional)</span>
                    <input
                      type="email"
                      className="input input-sm"
                      placeholder="Lock invite to an email address"
                      value={inviteEmail}
                      disabled={creatingInvite}
                      onChange={(e) => setInviteEmail(e.target.value)}
                    />
                  </label>
                  <label className="auth-field">
                    <span className="auth-field-label">Role</span>
                    <select
                      className="input input-sm"
                      value={inviteRole}
                      disabled={creatingInvite}
                      onChange={(e) => setInviteRole(e.target.value as AuthRole)}
                    >
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                      <option value="admin">Admin</option>
                    </select>
                  </label>
                  <label className="auth-field">
                    <span className="auth-field-label">Expires in</span>
                    <select
                      className="input input-sm"
                      value={inviteTTLHours}
                      disabled={creatingInvite}
                      onChange={(e) => setInviteTTLHours(Number(e.target.value))}
                    >
                      <option value={24}>24h</option>
                      <option value={72}>72h</option>
                      <option value={168}>168h</option>
                    </select>
                  </label>
                </div>
                <div className="team-invite-actions">
                  <button type="submit" className="btn btn-sm btn-accent" disabled={creatingInvite}>
                    {creatingInvite ? "Creating..." : "Create Invite Link"}
                  </button>
                </div>
              </form>

              {createdInviteUrl && (
                <div className="team-once-box" role="status">
                  <div className="team-once-title">
                    Shown once — copy and share this link securely:
                  </div>
                  <div className="team-once-row">
                    <input
                      type="text"
                      className="input input-sm team-once-input"
                      readOnly
                      value={createdInviteUrl}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      onClick={() => {
                        void navigator.clipboard?.writeText(createdInviteUrl).catch(() => {});
                        setCopiedInvite(true);
                        window.setTimeout(() => setCopiedInvite(false), 1800);
                      }}
                    >
                      <CopyIcon size={12} color="#ffffff" />
                      <span>{copiedInvite ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="team-section-label">Existing Invitations</div>
              {invites.length === 0 ? (
                <div className="team-empty">No invitations created yet.</div>
              ) : (
                <div className="team-list">
                  {invites.map((inv) => {
                    const status = getInviteStatus(inv);
                    const canRevoke = status.label === "Active";
                    const acceptedUser = inv.acceptedBy ? userById.get(inv.acceptedBy) : undefined;
                    const acceptedLabel = acceptedUser
                      ? acceptedUser.displayName || acceptedUser.email
                      : inv.acceptedBy;
                    return (
                      <div key={inv.id} className="team-row">
                        <div className="team-row-info">
                          <div className="team-row-head">
                            <span className="team-row-name">
                              {inv.email || "Any email address"}
                            </span>
                            <span className="team-badge team-badge-muted">{inv.role}</span>
                            <span className={`team-badge ${status.className}`}>{status.label}</span>
                          </div>
                          <div className="team-row-email">
                            Expires {new Date(inv.expiresAt).toLocaleString()}
                            {acceptedLabel ? ` · Accepted by ${acceptedLabel}` : ""}
                          </div>
                        </div>
                        <div className="team-row-actions">
                          {canRevoke && (
                            <button
                              type="button"
                              className="btn btn-sm team-btn-danger"
                              disabled={busyId === inv.id}
                              onClick={() => void handleRevokeInvite(inv)}
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
