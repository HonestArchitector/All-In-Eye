import type { Container, Edge, Resource, Service, Topology } from "./types.ts";

export type TimeWindow = "15m" | "24h" | "7d" | "all";

export const TIME_WINDOW_MS: Record<Exclude<TimeWindow, "all">, number> = {
  "15m": 15 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export interface DomainSummary {
  name: string;
  serviceCount: number;
}

export function resolveServiceDomain(svc: Service): string {
  const d = (svc.domain ?? "").trim();
  if (d) return d;
  const o = (svc.owner ?? "").trim();
  if (o) return o;
  return "default";
}

export function extractDomains(services: Service[]): DomainSummary[] {
  const counts = new Map<string, number>();
  for (const svc of services) {
    const name = resolveServiceDomain(svc);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, serviceCount]) => ({ name, serviceCount }))
    .sort((a, b) => b.serviceCount - a.serviceCount || a.name.localeCompare(b.name));
}

/**
 * Returns the set of service IDs whose lastSeen timestamp is older than the selected time window.
 * Services in this set are rendered as dimmed "ghosts" so teams can spot inactive or decommissioned workloads.
 */
export function getStaleServiceIds(
  services: Service[],
  window: TimeWindow,
  nowMs: number = Date.now(),
): Set<string> {
  const stale = new Set<string>();
  if (window === "all") return stale;
  const threshold = TIME_WINDOW_MS[window];
  for (const svc of services) {
    if (!svc.lastSeen) continue;
    const seenMs = Date.parse(svc.lastSeen);
    if (!Number.isNaN(seenMs) && nowMs - seenMs > threshold) {
      stale.add(svc.id);
    }
  }
  return stale;
}

export interface DomainViewOptions {
  /** When set, drills into a single domain and hides unrelated services/resources. */
  activeDomain: string | null;
  /** Domains collapsed into a single aggregate node (id: "domain:<name>"). */
  collapsedDomains: Set<string>;
}

export function isCollapsedDomainNodeId(id: string): boolean {
  return id.startsWith("domain:");
}

export function domainNameFromNodeId(id: string): string {
  return id.slice("domain:".length);
}

/**
 * Transforms a Topology by optionally filtering to an activeDomain (drill-down)
 * or collapsing selected domains into single aggregate domain blocks.
 */
export function applyDomainView(topology: Topology, options: DomainViewOptions): Topology {
  const { activeDomain, collapsedDomains } = options;

  // 1. Drill-down into a specific domain
  if (activeDomain) {
    const keptServices = topology.services.filter((s) => resolveServiceDomain(s) === activeDomain);
    const svcIds = new Set(keptServices.map((s) => s.id));
    const keptEdges: Edge[] = [];
    const referencedResources = new Set<string>();

    for (const e of topology.edges) {
      const fromIsSvc = e.from.startsWith("svc:");
      const toIsSvc = e.to.startsWith("svc:");
      if (fromIsSvc && toIsSvc) {
        if (!svcIds.has(e.from) || !svcIds.has(e.to)) continue;
      } else if (fromIsSvc && !svcIds.has(e.from)) {
        continue;
      } else if (toIsSvc && !svcIds.has(e.to)) {
        continue;
      }
      keptEdges.push(e);
      if (!fromIsSvc) referencedResources.add(e.from);
      if (!toIsSvc) referencedResources.add(e.to);
    }

    const keptContainers: Container[] = [];
    for (const c of topology.containers) {
      const res: Resource[] = c.resources.filter((r) => referencedResources.has(r.id));
      if (res.length > 0 || referencedResources.has(c.id)) {
        keptContainers.push({ ...c, resources: res });
      }
    }

    return {
      schemaVersion: topology.schemaVersion,
      services: keptServices,
      containers: keptContainers,
      edges: keptEdges,
    };
  }

  // 2. Collapse selected domains into single aggregate blocks
  if (!collapsedDomains || collapsedDomains.size === 0) {
    return topology;
  }

  const remapNode = new Map<string, string>();
  const domainGroups = new Map<string, Service[]>();
  const keptServices: Service[] = [];

  for (const svc of topology.services) {
    const d = resolveServiceDomain(svc);
    if (collapsedDomains.has(d)) {
      const groupId = `domain:${d}`;
      remapNode.set(svc.id, groupId);
      const list = domainGroups.get(d) ?? [];
      list.push(svc);
      domainGroups.set(d, list);
    } else {
      keptServices.push(svc);
    }
  }

  for (const [domainName, members] of domainGroups.entries()) {
    const latestSeen = members.reduce((latest, m) => (m.lastSeen > latest ? m.lastSeen : latest), members[0]?.lastSeen ?? "");
    keptServices.push({
      id: `domain:${domainName}`,
      name: `${domainName} (${members.length} services)`,
      domain: domainName,
      owner: `${members.length} services`,
      health: "Domain Group",
      source: members[0]?.source ?? "manual",
      hasSnapshot: false,
      lastSeen: latestSeen,
    });
  }

  // Deduplicate and remap edges
  const mergedEdges = new Map<string, Edge>();
  for (const e of topology.edges) {
    const from = remapNode.get(e.from) ?? e.from;
    const to = remapNode.get(e.to) ?? e.to;
    if (from === to) continue; // hide internal domain edges when collapsed

    const key = `${from}=>${to}:${e.kind}`;
    const existing = mergedEdges.get(key);
    if (existing) {
      const totalCount = existing.count + e.count;
      const totalErrors = (existing.errorCount ?? 0) + (e.errorCount ?? 0);
      existing.count = totalCount;
      existing.errorCount = totalErrors;
      if (totalCount > 0 && totalErrors > 0) {
        existing.errorRate = Math.round((totalErrors / totalCount) * 10000) / 100;
      }
      if ((e.p95LatencyMs ?? 0) > (existing.p95LatencyMs ?? 0)) {
        existing.p95LatencyMs = e.p95LatencyMs;
      }
      if (e.direction !== existing.direction) {
        existing.direction = "both";
      }
    } else {
      mergedEdges.set(key, {
        ...e,
        id: `agg:${key}`,
        from,
        to,
      });
    }
  }

  return {
    schemaVersion: topology.schemaVersion,
    services: keptServices,
    containers: topology.containers,
    edges: Array.from(mergedEdges.values()),
  };
}
