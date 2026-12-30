import type {
  ArchitectureLayer,
  ContainerKind,
  DraftContainerKind,
  DraftNode,
  DraftNodeKind,
  NodeArchetype,
  NodeSimProfile,
} from "./types.ts";

export interface ArchitecturePreset {
  id: string;
  name: string;
  shortLabel: string;
  description: string;
  layer: ArchitectureLayer;
  archetype: NodeArchetype;
  targetType: "node" | "container";
  nodeKind?: DraftNodeKind;
  containerKind?: DraftContainerKind;
  defaultSimProfile: NodeSimProfile;
  defaultZone?: string;
  keywords: string[];
}

export const ARCHITECTURE_LAYER_LABELS: Record<ArchitectureLayer, string> = {
  edge: "Edge",
  routing: "Routing",
  compute: "Compute",
  storage: "Storage",
  async: "Async",
};

export const ARCHITECTURE_PRESETS: readonly ArchitecturePreset[] = [
  {
    id: "client",
    name: "Client / Browser",
    shortLabel: "Client",
    description: "End-user browser or mobile app generating inbound traffic.",
    layer: "edge",
    archetype: "entry",
    targetType: "node",
    nodeKind: "service",
    defaultSimProfile: { capacityRps: 50000, baseLatencyMs: 2, replicas: 1 },
    keywords: ["client", "browser", "web", "mobile", "user", "entry"],
  },
  {
    id: "cdn",
    name: "CDN / Edge Cache",
    shortLabel: "CDN",
    description: "Geographically distributed edge cache offloading static and read traffic.",
    layer: "edge",
    archetype: "edge_cache",
    targetType: "node",
    nodeKind: "cache",
    defaultSimProfile: { capacityRps: 15000, baseLatencyMs: 5, replicas: 3, cacheHitRate: 0.85 },
    keywords: ["cdn", "edge", "cache", "cloudflare", "cloudfront", "static"],
  },
  {
    id: "load-balancer",
    name: "Load Balancer",
    shortLabel: "LB",
    description: "L4/L7 balancer distributing requests across healthy downstream targets.",
    layer: "routing",
    archetype: "router",
    targetType: "node",
    nodeKind: "service",
    defaultSimProfile: { capacityRps: 8000, baseLatencyMs: 3, replicas: 2 },
    keywords: ["load balancer", "lb", "nginx", "haproxy", "alb", "nlb", "envoy"],
  },
  {
    id: "api-gateway",
    name: "API Gateway",
    shortLabel: "Gateway",
    description: "Edge routing, auth termination, and protocol mediation for APIs.",
    layer: "routing",
    archetype: "router",
    targetType: "node",
    nodeKind: "endpoint",
    defaultSimProfile: { capacityRps: 4000, baseLatencyMs: 8, replicas: 2 },
    keywords: ["api gateway", "gateway", "kong", "ingress", "routing", "edge"],
  },
  {
    id: "rate-limiter",
    name: "Rate Limiter",
    shortLabel: "Rate Limit",
    description: "Protects downstream services from traffic spikes via request quotas.",
    layer: "routing",
    archetype: "router",
    targetType: "node",
    nodeKind: "service",
    defaultSimProfile: { capacityRps: 6000, baseLatencyMs: 4, replicas: 2 },
    keywords: ["rate limiter", "throttle", "quota", "token bucket", "limiter"],
  },
  {
    id: "worker",
    name: "Background Worker",
    shortLabel: "Worker",
    description: "Asynchronous compute worker consuming jobs or events from queues.",
    layer: "compute",
    archetype: "compute",
    targetType: "node",
    nodeKind: "service",
    defaultSimProfile: { capacityRps: 500, baseLatencyMs: 35, replicas: 2 },
    keywords: ["worker", "consumer", "background", "job", "async", "processor"],
  },
  {
    id: "scheduler",
    name: "Cron / Scheduler",
    shortLabel: "Scheduler",
    description: "Periodic job trigger initiating batch or maintenance workloads.",
    layer: "compute",
    archetype: "entry",
    targetType: "node",
    nodeKind: "service",
    defaultSimProfile: { capacityRps: 300, baseLatencyMs: 15, replicas: 1 },
    keywords: ["cron", "scheduler", "batch", "timer", "periodic", "trigger"],
  },
  {
    id: "object-storage",
    name: "Object Storage (S3)",
    shortLabel: "S3",
    description: "Durable blob storage for media, backups, and large static artifacts.",
    layer: "storage",
    archetype: "datastore",
    targetType: "node",
    nodeKind: "database",
    defaultSimProfile: { capacityRps: 5000, baseLatencyMs: 30, replicas: 3 },
    keywords: ["s3", "object storage", "blob", "bucket", "minio", "gcs", "files"],
  },
  {
    id: "search-index",
    name: "Search / Elasticsearch",
    shortLabel: "Search",
    description: "Sharded full-text search and indexing engine for read-heavy queries.",
    layer: "storage",
    archetype: "datastore",
    targetType: "node",
    nodeKind: "database",
    defaultSimProfile: { capacityRps: 1200, baseLatencyMs: 25, replicas: 2, shards: 3 },
    keywords: ["search", "elasticsearch", "opensearch", "index", "full-text", "solr"],
  },
  {
    id: "olap-store",
    name: "OLAP / ClickHouse",
    shortLabel: "OLAP",
    description: "Columnar analytical store optimized for aggregations and reporting.",
    layer: "storage",
    archetype: "datastore",
    targetType: "node",
    nodeKind: "database",
    defaultSimProfile: { capacityRps: 800, baseLatencyMs: 60, replicas: 2, shards: 2 },
    keywords: ["olap", "clickhouse", "analytics", "warehouse", "columnar", "bigquery"],
  },
  {
    id: "cdc-pipeline",
    name: "CDC / Stream Pipeline",
    shortLabel: "CDC",
    description: "Change Data Capture stream propagating committed DB mutations downstream.",
    layer: "async",
    archetype: "broker",
    targetType: "node",
    nodeKind: "topic",
    defaultSimProfile: { capacityRps: 3000, baseLatencyMs: 12, replicas: 2 },
    keywords: ["cdc", "debezium", "stream", "pipeline", "replication", "outbox"],
  },
  {
    id: "dlq",
    name: "Dead Letter Queue (DLQ)",
    shortLabel: "DLQ",
    description: "Quarantine queue capturing poison messages for inspection and replay.",
    layer: "async",
    archetype: "broker",
    targetType: "node",
    nodeKind: "queue",
    defaultSimProfile: { capacityRps: 2000, baseLatencyMs: 10, replicas: 1 },
    keywords: ["dlq", "dead letter", "retry", "poison", "queue", "failed"],
  },
  {
    id: "external-api",
    name: "External 3rd-Party API",
    shortLabel: "Ext API",
    description: "Third-party dependency outside your direct scaling and SLA control.",
    layer: "edge",
    archetype: "compute",
    targetType: "node",
    nodeKind: "endpoint",
    defaultSimProfile: { capacityRps: 400, baseLatencyMs: 120, replicas: 1 },
    keywords: ["external", "3rd-party", "vendor", "saas", "stripe", "webhook", "api"],
  },
];

const PRESET_BY_ID = new Map<string, ArchitecturePreset>(
  ARCHITECTURE_PRESETS.map((p) => [p.id, p])
);

export function getArchitecturePreset(presetId?: string): ArchitecturePreset | undefined {
  if (!presetId) return undefined;
  return PRESET_BY_ID.get(presetId);
}

export function getPresetsByLayer(): Record<ArchitectureLayer, ArchitecturePreset[]> {
  const grouped: Record<ArchitectureLayer, ArchitecturePreset[]> = {
    edge: [],
    routing: [],
    compute: [],
    storage: [],
    async: [],
  };
  for (const preset of ARCHITECTURE_PRESETS) {
    grouped[preset.layer].push(preset);
  }
  return grouped;
}

export function resolveNodeArchetype(
  kind: string,
  containerKind?: ContainerKind,
  presetId?: string
): NodeArchetype {
  const preset = getArchitecturePreset(presetId);
  if (preset) return preset.archetype;

  const k = kind.toLowerCase();
  if (k === "cache" || k === "redis" || containerKind === "redis") {
    return "edge_cache";
  }
  if (
    k === "table" ||
    k === "database" ||
    k === "postgres" ||
    k === "mysql" ||
    k === "mongodb" ||
    containerKind === "postgres" ||
    containerKind === "mysql" ||
    containerKind === "mongodb"
  ) {
    return "datastore";
  }
  if (
    k === "topic" ||
    k === "queue" ||
    k === "kafka" ||
    k === "rabbitmq" ||
    containerKind === "kafka" ||
    containerKind === "rabbitmq"
  ) {
    return "broker";
  }
  if (k === "http" || k === "endpoint") {
    return "router";
  }
  return "compute";
}

export function createDraftNodeFromPreset(
  presetId: string,
  opts: {
    id: string;
    x: number;
    y: number;
    name?: string;
    containerId?: string;
    zone?: string;
  }
): DraftNode | null {
  const preset = getArchitecturePreset(presetId);
  if (!preset || preset.targetType !== "node" || !preset.nodeKind) {
    return null;
  }
  const zone = opts.zone ?? preset.defaultZone;
  return {
    id: opts.id,
    name: opts.name ?? preset.name,
    kind: preset.nodeKind,
    ...(opts.containerId ? { containerId: opts.containerId } : {}),
    x: opts.x,
    y: opts.y,
    presetId: preset.id,
    ...(zone ? { zone } : {}),
    simProfile: { ...preset.defaultSimProfile },
  };
}
