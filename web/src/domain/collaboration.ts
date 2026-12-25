import type { BoardPresenceEntry, DraftOverlay } from "./types.ts";

export const MAX_PIN_COORD = 100_000;

export interface DedupedPresenceParticipant {
  key: string;
  clientId: string;
  subject: string;
  displayName: string;
  lastSeenAt: string;
  tabCount: number;
  isEditing: boolean;
}

/**
 * Collapses multiple browser tabs belonging to the same user into a single avatar entry,
 * keeping the freshest lastSeenAt timestamp and marking isEditing if any tab holds the lock.
 */
export function dedupePresenceParticipants(
  participants: BoardPresenceEntry[],
  lockClientId?: string | null
): DedupedPresenceParticipant[] {
  const byUser = new Map<string, DedupedPresenceParticipant>();

  for (const entry of participants) {
    const key = (entry.subject || entry.displayName || entry.clientId).trim().toLowerCase();
    const isEditing = Boolean(lockClientId && entry.clientId === lockClientId);
    const existing = byUser.get(key);
    if (!existing) {
      byUser.set(key, {
        key,
        clientId: entry.clientId,
        subject: entry.subject,
        displayName: entry.displayName || entry.subject || "User",
        lastSeenAt: entry.lastSeenAt,
        tabCount: 1,
        isEditing,
      });
      continue;
    }

    const existingTs = Date.parse(existing.lastSeenAt) || 0;
    const nextTs = Date.parse(entry.lastSeenAt) || 0;
    const isNewer = nextTs >= existingTs;
    byUser.set(key, {
      ...existing,
      clientId: isEditing ? entry.clientId : isNewer ? entry.clientId : existing.clientId,
      displayName: isNewer && entry.displayName ? entry.displayName : existing.displayName,
      lastSeenAt: isNewer ? entry.lastSeenAt : existing.lastSeenAt,
      tabCount: existing.tabCount + 1,
      isEditing: existing.isEditing || isEditing,
    });
  }

  return Array.from(byUser.values()).sort((a, b) => {
    if (a.isEditing !== b.isEditing) return a.isEditing ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });
}

/**
 * Returns 1-2 uppercase initials from a display name or email address.
 */
export function getInitials(nameOrEmail?: string | null): string {
  const raw = (nameOrEmail ?? "").trim();
  if (!raw) return "?";

  // If it looks like an email with no spaces, derive initials from the local part.
  const base = raw.includes("@") && !raw.includes(" ") ? raw.split("@")[0] : raw;
  const parts = base
    .split(/[\s._-]+/)
    .map((p) => p.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ""))
    .filter(Boolean);

  if (parts.length === 0) return "?";
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Validates that a pin coordinate pair consists of finite numbers inside [-100000, 100000].
 */
export function isValidPinCoords(x?: number, y?: number): x is number {
  return (
    typeof x === "number" &&
    typeof y === "number" &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= -MAX_PIN_COORD &&
    x <= MAX_PIN_COORD &&
    y >= -MAX_PIN_COORD &&
    y <= MAX_PIN_COORD
  );
}

/**
 * Clamps world pin coordinates to [-100000, 100000]. Non-finite values collapse to 0.
 */
export function clampPinCoords(x: number, y: number): { x: number; y: number } {
  const cx = Number.isFinite(x)
    ? Math.max(-MAX_PIN_COORD, Math.min(MAX_PIN_COORD, Math.round(x * 10) / 10))
    : 0;
  const cy = Number.isFinite(y)
    ? Math.max(-MAX_PIN_COORD, Math.min(MAX_PIN_COORD, Math.round(y * 10) / 10))
    : 0;
  return { x: cx, y: cy };
}

/**
 * Creates a clean forked copy of a board after a revision conflict or lock takeover decision.
 * Strips server-owned sharing fields, comments, and revision so it saves as a new draft.
 */
export function buildForkFromConflict(
  localDraft: DraftOverlay,
  idSuffix?: string
): DraftOverlay {
  const suffix = idSuffix ?? `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const {
    revision: _revision,
    shareToken: _shareToken,
    isShared: _isShared,
    shareExpiresAt: _shareExpiresAt,
    comments: _comments,
    updatedAt: _updatedAt,
    ...rest
  } = localDraft;

  const baseName = (localDraft.name || "Architecture Plan").trim();
  const forkName = baseName.endsWith("(Fork)") ? baseName : `${baseName} (Fork)`;

  return {
    ...rest,
    id: `board-fork-${suffix}`,
    name: forkName,
    status: "draft",
    revision: undefined,
    removedEdges: [...(localDraft.removedEdges ?? [])],
    addedContainers: localDraft.addedContainers
      ? localDraft.addedContainers.map((c) => ({ ...c }))
      : undefined,
    addedNodes: (localDraft.addedNodes ?? []).map((n) => ({ ...n })),
    addedEdges: (localDraft.addedEdges ?? []).map((e) => ({ ...e })),
    notes: (localDraft.notes ?? []).map((n) => ({ ...n })),
    positions: localDraft.positions ? { ...localDraft.positions } : undefined,
  };
}
