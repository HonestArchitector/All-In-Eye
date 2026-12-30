import { sanitizeEdgeResiliencePolicy } from "./edgeResilience.ts";
import type {
  BoardComment,
  DatastoreRole,
  DraftContainer,
  DraftContainerKind,
  DraftEdge,
  DraftNode,
  DraftNodeKind,
  DraftNote,
  DraftOverlay,
  EdgeDirection,
  EdgeKind,
  NodePosition,
  NodeSimProfile,
  Team,
  TeamInteraction,
  TeamInteractionKind,
  TeamKind,
} from "./types.ts";

export const LOCAL_BOARDS_STORAGE_KEY = "aine.localBoards.v1";
export const MAX_BOARD_JSON_BYTES = 2 * 1024 * 1024; // 2 MiB

const MAX_CONTAINERS = 2000;
const MAX_NODES = 2000;
const MAX_EDGES = 4000;
const MAX_NOTES = 2000;
const MAX_TEAMS = 200;
const MAX_TEAM_INTERACTIONS = 500;

// Mirror validation regexes in backend/internal/api/server.go.
const SAFE_COLOR_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_COLOR_VAR_RE = /^var\(--aine-[a-z0-9-]+\)$/;
const SAFE_META_TOKEN_RE = /^[a-zA-Z0-9._:-]+$/;
const FORBIDDEN_POS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const VALID_DATASTORE_ROLES = new Set<DatastoreRole>(["primary", "replica"]);

const VALID_TEAM_KINDS = new Set<TeamKind>([
  "stream-aligned",
  "platform",
  "enabling",
  "complicated-subsystem",
]);

const VALID_INTERACTION_KINDS = new Set<TeamInteractionKind>([
  "collaboration",
  "x-as-a-service",
  "facilitating",
]);

const VALID_CONTAINER_KINDS = new Set<DraftContainerKind>([
  "postgres",
  "mysql",
  "mongodb",
  "redis",
  "kafka",
  "rabbitmq",
  "http",
  "other",
  "domain",
]);

const VALID_NODE_KINDS = new Set<DraftNodeKind>([
  "service",
  "table",
  "topic",
  "queue",
  "cache",
  "endpoint",
  "database",
]);

const VALID_EDGE_KINDS = new Set<EdgeKind>([
  "db",
  "cache",
  "queue",
  "http",
  "depends_on",
  "replication",
]);
const VALID_EDGE_DIRECTIONS = new Set<EdgeDirection>(["out", "in", "both"]);

const VALID_BOARD_STATUSES = new Set<NonNullable<DraftOverlay["status"]>>([
  "draft",
  "in_review",
  "approved",
  "archived",
]);

export function sanitizeColorToken(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (SAFE_COLOR_HEX_RE.test(trimmed) || SAFE_COLOR_VAR_RE.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

export function stripTransientShareFields(board: DraftOverlay): DraftOverlay {
  const { shareToken: _st, isShared: _is, shareExpiresAt: _se, ...clean } = board;
  return clean;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function sanitizePresetId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || !SAFE_META_TOKEN_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeZone(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32 || !SAFE_META_TOKEN_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeSimProfile(raw: unknown): NodeSimProfile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: NodeSimProfile = {};
  if (isFiniteNumber(obj.capacityRps) && obj.capacityRps >= 0) {
    out.capacityRps = Math.min(1_000_000, obj.capacityRps);
  }
  if (isFiniteNumber(obj.baseLatencyMs) && obj.baseLatencyMs >= 0) {
    out.baseLatencyMs = Math.min(60_000, obj.baseLatencyMs);
  }
  if (isFiniteNumber(obj.replicas) && obj.replicas >= 0) {
    out.replicas = Math.min(1000, Math.floor(obj.replicas));
  }
  if (isFiniteNumber(obj.cacheHitRate) && obj.cacheHitRate >= 0 && obj.cacheHitRate <= 1) {
    out.cacheHitRate = obj.cacheHitRate;
  }
  if (isFiniteNumber(obj.shards) && obj.shards >= 1) {
    out.shards = Math.min(256, Math.floor(obj.shards));
  }
  if (isFiniteNumber(obj.hotShardSkew) && obj.hotShardSkew >= 0 && obj.hotShardSkew <= 1) {
    out.hotShardSkew = obj.hotShardSkew;
  }
  if (isFiniteNumber(obj.readRatio) && obj.readRatio >= 0 && obj.readRatio <= 1) {
    out.readRatio = obj.readRatio;
  }
  if (typeof obj.role === "string" && VALID_DATASTORE_ROLES.has(obj.role as DatastoreRole)) {
    out.role = obj.role as DatastoreRole;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeContainers(raw: unknown): DraftContainer[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftContainer[] = [];
  for (const item of raw) {
    if (out.length >= MAX_CONTAINERS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const id = typeof c.id === "string" ? c.id.trim() : "";
    const name = typeof c.name === "string" ? c.name.trim() : "";
    const kind =
      typeof c.kind === "string" && VALID_CONTAINER_KINDS.has(c.kind as DraftContainerKind)
        ? (c.kind as DraftContainerKind)
        : null;
    if (!id || !name || !kind) continue;
    if (!isFiniteNumber(c.x) || !isFiniteNumber(c.y) || !isFiniteNumber(c.w) || !isFiniteNumber(c.h)) {
      continue;
    }
    const presetId = sanitizePresetId(c.presetId);
    const zone = sanitizeZone(c.zone);
    const simProfile = sanitizeSimProfile(c.simProfile);
    out.push({
      id,
      name,
      kind,
      x: c.x,
      y: c.y,
      w: Math.max(40, c.w),
      h: Math.max(32, c.h),
      ...(presetId ? { presetId } : {}),
      ...(zone ? { zone } : {}),
      ...(simProfile ? { simProfile } : {}),
    });
  }
  return out;
}

function normalizeNodes(raw: unknown): DraftNode[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftNode[] = [];
  for (const item of raw) {
    if (out.length >= MAX_NODES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const n = item as Record<string, unknown>;
    const id = typeof n.id === "string" ? n.id.trim() : "";
    const name = typeof n.name === "string" ? n.name.trim() : "";
    const kind =
      typeof n.kind === "string" && VALID_NODE_KINDS.has(n.kind as DraftNodeKind)
        ? (n.kind as DraftNodeKind)
        : null;
    if (!id || !name || !kind) continue;
    if (!isFiniteNumber(n.x) || !isFiniteNumber(n.y)) continue;
    const presetId = sanitizePresetId(n.presetId);
    const zone = sanitizeZone(n.zone);
    const simProfile = sanitizeSimProfile(n.simProfile);
    out.push({
      id,
      name,
      kind,
      ...(typeof n.containerId === "string" && n.containerId.trim()
        ? { containerId: n.containerId.trim() }
        : {}),
      x: n.x,
      y: n.y,
      ...(presetId ? { presetId } : {}),
      ...(zone ? { zone } : {}),
      ...(simProfile ? { simProfile } : {}),
    });
  }
  return out;
}

function normalizeEdges(raw: unknown): DraftEdge[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftEdge[] = [];
  for (const item of raw) {
    if (out.length >= MAX_EDGES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    const id = typeof e.id === "string" ? e.id.trim() : "";
    const from = typeof e.from === "string" ? e.from.trim() : "";
    const to = typeof e.to === "string" ? e.to.trim() : "";
    if (!id || !from || !to) continue;
    const kind =
      typeof e.kind === "string" && VALID_EDGE_KINDS.has(e.kind as EdgeKind)
        ? (e.kind as EdgeKind)
        : undefined;
    const direction =
      typeof e.direction === "string" && VALID_EDGE_DIRECTIONS.has(e.direction as EdgeDirection)
        ? (e.direction as EdgeDirection)
        : undefined;
    const sync = typeof e.sync === "boolean" ? e.sync : undefined;
    const timeoutMs = isFiniteNumber(e.timeoutMs) && e.timeoutMs > 0 ? Math.min(300_000, e.timeoutMs) : undefined;
    const resilience = sanitizeEdgeResiliencePolicy(e.resilience);
    out.push({
      id,
      from,
      to,
      ...(kind ? { kind } : {}),
      ...(typeof e.label === "string" && e.label.trim() ? { label: e.label } : {}),
      ...(typeof e.protocol === "string" && e.protocol.trim() ? { protocol: e.protocol } : {}),
      ...(direction ? { direction } : {}),
      ...(sync !== undefined ? { sync } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(resilience ? { resilience } : {}),
    });
  }
  return out;
}

function normalizeNotes(raw: unknown): DraftNote[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftNote[] = [];
  for (const item of raw) {
    if (out.length >= MAX_NOTES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const n = item as Record<string, unknown>;
    const id = typeof n.id === "string" ? n.id.trim() : "";
    if (!id || typeof n.text !== "string") continue;
    if (!isFiniteNumber(n.x) || !isFiniteNumber(n.y)) continue;
    out.push({ id, text: n.text, x: n.x, y: n.y });
  }
  return out;
}

function normalizeComments(raw: unknown): BoardComment[] {
  if (!Array.isArray(raw)) return [];
  const out: BoardComment[] = [];
  for (const item of raw) {
    if (out.length >= MAX_NOTES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const id = typeof c.id === "string" ? c.id.trim() : "";
    const targetId = typeof c.targetId === "string" ? c.targetId.trim() : "";
    const author = typeof c.author === "string" ? c.author.trim() : "";
    if (!id || !targetId || typeof c.text !== "string" || typeof c.createdAt !== "string") {
      continue;
    }
    if (typeof c.resolved !== "boolean") continue;
    out.push({
      id,
      targetId,
      author,
      text: c.text,
      ...(isFiniteNumber(c.x) ? { x: c.x } : {}),
      ...(isFiniteNumber(c.y) ? { y: c.y } : {}),
      resolved: c.resolved,
      createdAt: c.createdAt,
    });
  }
  return out;
}

function normalizePositions(raw: unknown): Record<string, NodePosition> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, NodePosition> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_POS_KEYS.has(key)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const pos = value as Record<string, unknown>;
    if (!isFiniteNumber(pos.x) || !isFiniteNumber(pos.y)) continue;
    out[key] = { x: pos.x, y: pos.y };
  }
  return out;
}

export function normalizeTeams(raw: unknown): Team[] {
  if (!Array.isArray(raw)) return [];
  const out: Team[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TEAMS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const t = item as Record<string, unknown>;
    const id = typeof t.id === "string" ? t.id.trim() : "";
    const name = typeof t.name === "string" ? t.name.trim() : "";
    const kind =
      typeof t.kind === "string" && VALID_TEAM_KINDS.has(t.kind as TeamKind)
        ? (t.kind as TeamKind)
        : null;
    if (!id || !name || !kind) continue;
    const colorToken = sanitizeColorToken(t.colorToken);
    out.push({
      id,
      name,
      kind,
      ...(typeof t.description === "string" && t.description.trim()
        ? { description: t.description }
        : {}),
      ...(colorToken ? { colorToken } : {}),
      serviceIds: Array.isArray(t.serviceIds)
        ? t.serviceIds.filter((x): x is string => typeof x === "string")
        : [],
      ...(Array.isArray(t.resourceIds)
        ? { resourceIds: t.resourceIds.filter((x): x is string => typeof x === "string") }
        : {}),
    });
  }
  return out;
}

export function normalizeTeamInteractions(raw: unknown): TeamInteraction[] {
  if (!Array.isArray(raw)) return [];
  const out: TeamInteraction[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TEAM_INTERACTIONS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const ti = item as Record<string, unknown>;
    const id = typeof ti.id === "string" ? ti.id.trim() : "";
    const fromTeamId = typeof ti.fromTeamId === "string" ? ti.fromTeamId.trim() : "";
    const toTeamId = typeof ti.toTeamId === "string" ? ti.toTeamId.trim() : "";
    const kind =
      typeof ti.kind === "string" && VALID_INTERACTION_KINDS.has(ti.kind as TeamInteractionKind)
        ? (ti.kind as TeamInteractionKind)
        : null;
    if (!id || !fromTeamId || !toTeamId || fromTeamId === toTeamId || !kind) continue;
    out.push({
      id,
      fromTeamId,
      toTeamId,
      kind,
      ...(typeof ti.notes === "string" && ti.notes.trim() ? { notes: ti.notes } : {}),
    });
  }
  return out;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore storage access restrictions (e.g. sandboxed iframe / private browsing)
  }
  return null;
}

function normalizeBoard(raw: unknown): DraftOverlay {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Board JSON must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!id) throw new Error("Board JSON is missing a valid string 'id'");
  if (!name) throw new Error("Board JSON is missing a valid string 'name'");

  const mode =
    obj.mode === "blank" || obj.mode === "fork" || obj.mode === "overlay" || obj.mode === "standalone"
      ? obj.mode
      : undefined;

  const status =
    typeof obj.status === "string" && VALID_BOARD_STATUSES.has(obj.status as NonNullable<DraftOverlay["status"]>)
      ? (obj.status as DraftOverlay["status"])
      : undefined;

  const revision = isFiniteNumber(obj.revision) && obj.revision >= 0 ? Math.floor(obj.revision) : undefined;
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt.trim() ? obj.updatedAt : undefined;

  return {
    id,
    name,
    ...(mode ? { mode } : {}),
    ...(status ? { status } : {}),
    ...(revision !== undefined ? { revision } : {}),
    removedEdges: Array.isArray(obj.removedEdges)
      ? obj.removedEdges.filter((x): x is string => typeof x === "string")
      : [],
    addedContainers: normalizeContainers(obj.addedContainers),
    addedNodes: normalizeNodes(obj.addedNodes),
    addedEdges: normalizeEdges(obj.addedEdges),
    notes: normalizeNotes(obj.notes),
    ...(Array.isArray(obj.comments) ? { comments: normalizeComments(obj.comments) } : {}),
    positions: normalizePositions(obj.positions),
    ...(Array.isArray(obj.teams) ? { teams: normalizeTeams(obj.teams) } : {}),
    ...(Array.isArray(obj.teamInteractions)
      ? { teamInteractions: normalizeTeamInteractions(obj.teamInteractions) }
      : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function loadLocalBoards(): DraftOverlay[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(LOCAL_BOARDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: DraftOverlay[] = [];
    for (const item of parsed) {
      try {
        out.push(normalizeBoard(item));
      } catch {
        // skip corrupted entries without breaking remaining boards
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveLocalBoards(boards: DraftOverlay[]): boolean {
  const storage = getSafeStorage();
  if (!storage) return false;
  try {
    const sanitized = boards.map(stripTransientShareFields);
    storage.setItem(LOCAL_BOARDS_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function upsertLocalBoard(board: DraftOverlay): boolean {
  const existing = loadLocalBoards();
  const idx = existing.findIndex((b) => b.id === board.id);
  const clean = stripTransientShareFields(board);
  if (idx >= 0) {
    existing[idx] = clean;
  } else {
    existing.unshift(clean);
  }
  return saveLocalBoards(existing);
}

export function deleteLocalBoard(boardId: string): boolean {
  const existing = loadLocalBoards();
  return saveLocalBoards(existing.filter((b) => b.id !== boardId));
}

export function serializeBoardToJson(board: DraftOverlay): string {
  return JSON.stringify(stripTransientShareFields(board), null, 2);
}

export function parseBoardFromJson(raw: string): DraftOverlay {
  if (raw.length > MAX_BOARD_JSON_BYTES) {
    throw new Error(`Board JSON exceeds maximum size of ${MAX_BOARD_JSON_BYTES / (1024 * 1024)} MiB`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid board JSON: ${(err as Error).message}`);
  }
  return normalizeBoard(parsed);
}
