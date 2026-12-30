import type {
  ContainerKind,
  DatastoreRole,
  DraftOverlay,
  NodeSimProfile,
  StressEdgeMeta,
} from "./types.ts";

export type ResolvedNodeSimProfile = Required<
  Pick<NodeSimProfile, "capacityRps" | "baseLatencyMs" | "replicas" | "cacheHitRate">
> &
  Pick<NodeSimProfile, "shards" | "hotShardSkew" | "readRatio" | "role">;

const VALID_ROLES = new Set<DatastoreRole>(["primary", "replica"]);

export const DEFAULT_SIM_PROFILES: Record<string, ResolvedNodeSimProfile> = {
  service: { capacityRps: 600, baseLatencyMs: 18, replicas: 2, cacheHitRate: 0 },
  postgres: { capacityRps: 400, baseLatencyMs: 25, replicas: 1, cacheHitRate: 0 },
  mysql: { capacityRps: 400, baseLatencyMs: 25, replicas: 1, cacheHitRate: 0 },
  mongodb: { capacityRps: 450, baseLatencyMs: 22, replicas: 1, cacheHitRate: 0 },
  table: { capacityRps: 400, baseLatencyMs: 25, replicas: 1, cacheHitRate: 0 },
  database: { capacityRps: 400, baseLatencyMs: 25, replicas: 1, cacheHitRate: 0 },
  redis: { capacityRps: 3000, baseLatencyMs: 3, replicas: 1, cacheHitRate: 0.8 },
  cache: { capacityRps: 3000, baseLatencyMs: 3, replicas: 1, cacheHitRate: 0.8 },
  kafka: { capacityRps: 2500, baseLatencyMs: 8, replicas: 1, cacheHitRate: 0 },
  rabbitmq: { capacityRps: 2500, baseLatencyMs: 8, replicas: 1, cacheHitRate: 0 },
  topic: { capacityRps: 2500, baseLatencyMs: 8, replicas: 1, cacheHitRate: 0 },
  queue: { capacityRps: 2500, baseLatencyMs: 8, replicas: 1, cacheHitRate: 0 },
  http: { capacityRps: 1500, baseLatencyMs: 10, replicas: 2, cacheHitRate: 0 },
  endpoint: { capacityRps: 1500, baseLatencyMs: 10, replicas: 2, cacheHitRate: 0 },
  other: { capacityRps: 500, baseLatencyMs: 20, replicas: 1, cacheHitRate: 0 },
};

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function sanitizeNonNeg(val: number | undefined, max = 60_000): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(max, val));
}

export function isCacheKind(kind: string, containerKind?: ContainerKind): boolean {
  return kind === "cache" || kind === "redis" || containerKind === "redis";
}

export function isDbKind(kind: string, containerKind?: ContainerKind): boolean {
  return (
    kind === "table" ||
    kind === "database" ||
    kind === "postgres" ||
    kind === "mysql" ||
    kind === "mongodb" ||
    containerKind === "postgres" ||
    containerKind === "mysql" ||
    containerKind === "mongodb"
  );
}

export function isBrokerKind(kind: string, containerKind?: ContainerKind): boolean {
  return (
    kind === "topic" ||
    kind === "queue" ||
    kind === "kafka" ||
    kind === "rabbitmq" ||
    containerKind === "kafka" ||
    containerKind === "rabbitmq"
  );
}

export function resolveProfile(
  kind: string,
  containerKind: ContainerKind | undefined,
  override?: NodeSimProfile
): ResolvedNodeSimProfile {
  const base =
    DEFAULT_SIM_PROFILES[kind] ??
    (containerKind ? DEFAULT_SIM_PROFILES[containerKind] : undefined) ??
    DEFAULT_SIM_PROFILES.other;
  const capacityRps =
    override?.capacityRps !== undefined &&
    Number.isFinite(override.capacityRps) &&
    override.capacityRps > 0
      ? Math.min(1_000_000, Math.max(1, override.capacityRps))
      : base.capacityRps;
  const baseLatencyMs =
    override?.baseLatencyMs !== undefined &&
    Number.isFinite(override.baseLatencyMs) &&
    override.baseLatencyMs >= 0
      ? Math.min(60_000, Math.max(0.5, override.baseLatencyMs))
      : base.baseLatencyMs;
  const replicas =
    override?.replicas !== undefined &&
    Number.isFinite(override.replicas) &&
    override.replicas >= 1
      ? Math.min(1000, Math.round(override.replicas))
      : base.replicas;
  const cacheHitRate =
    override?.cacheHitRate !== undefined && Number.isFinite(override.cacheHitRate)
      ? clamp(override.cacheHitRate, 0, 0.99)
      : base.cacheHitRate;
  const out: ResolvedNodeSimProfile = { capacityRps, baseLatencyMs, replicas, cacheHitRate };
  if (
    override?.shards !== undefined &&
    Number.isFinite(override.shards) &&
    override.shards >= 1
  ) {
    out.shards = Math.min(256, Math.max(1, Math.floor(override.shards)));
  }
  if (
    override?.hotShardSkew !== undefined &&
    Number.isFinite(override.hotShardSkew)
  ) {
    out.hotShardSkew = clamp(override.hotShardSkew, 0, 1);
  }
  if (
    override?.readRatio !== undefined &&
    Number.isFinite(override.readRatio)
  ) {
    out.readRatio = clamp(override.readRatio, 0, 1);
  }
  if (override?.role !== undefined && VALID_ROLES.has(override.role)) {
    out.role = override.role;
  }
  return out;
}

/**
 * Extracts per-node simulation profiles from a DraftOverlay's added nodes and containers.
 */
export function extractBoardSimProfiles(
  board?: DraftOverlay | null
): Record<string, NodeSimProfile> {
  const out: Record<string, NodeSimProfile> = {};
  if (!board) return out;
  for (const dc of board.addedContainers ?? []) {
    if (dc.simProfile) {
      out[dc.id] = { ...dc.simProfile };
    }
  }
  for (const dn of board.addedNodes ?? []) {
    if (dn.simProfile) {
      out[dn.id] = { ...dn.simProfile };
    }
  }
  return out;
}

/**
 * Extracts edge sync/timeout metadata from a DraftOverlay's added edges.
 */
export function extractBoardEdgeMeta(
  board?: DraftOverlay | null
): Record<string, StressEdgeMeta> {
  const out: Record<string, StressEdgeMeta> = {};
  if (!board) return out;
  for (const de of board.addedEdges ?? []) {
    if (de.sync !== undefined || (de.timeoutMs !== undefined && de.timeoutMs > 0)) {
      out[de.id] = {
        sync: de.sync,
        timeoutMs: de.timeoutMs,
      };
    }
  }
  return out;
}
