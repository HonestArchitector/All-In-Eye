import type { Edge, Service, Topology } from "./types.ts";

export interface AffectedServiceEntry {
  service: Service;
  via: string; // e.g. "Kafka / Order 1" or "Direct HTTP"
}

export interface BlastRadiusResult {
  affectedServices: AffectedServiceEntry[];
  directResourceIds: string[];
  protocols: string[];
  totalImpactedCount: number;
}

export function inferEdgeProtocol(edge: Pick<Edge, "protocol" | "kind">): string {
  if (edge.protocol) return edge.protocol;
  switch (edge.kind) {
    case "db":
      return "SQL";
    case "cache":
      return "Redis";
    case "queue":
      return "Messaging";
    case "http":
      return "HTTP/REST";
    default:
      return "Dependency";
  }
}

/**
 * Computes the factual Blast Radius for a service or resource:
 * - Direct resources touched by the node
 * - Downstream / peer services impacted directly or via shared infrastructure resources
 * - Distinct protocols used across its connections
 */
export function computeBlastRadius(topology: Topology, nodeId: string): BlastRadiusResult {
  const serviceById = new Map(topology.services.map((s) => [s.id, s]));
  const resourceLabelById = new Map<string, string>();
  for (const c of topology.containers) {
    for (const r of c.resources) {
      resourceLabelById.set(r.id, `${c.name} / ${r.name}`);
    }
  }

  const directEdges = topology.edges.filter((e) => e.from === nodeId || e.to === nodeId);
  const protocolsSet = new Set<string>();
  const directResourceIds = new Set<string>();
  const affectedServiceMap = new Map<string, AffectedServiceEntry>();

  for (const edge of directEdges) {
    protocolsSet.add(inferEdgeProtocol(edge));
    const peerId = edge.from === nodeId ? edge.to : edge.from;

    if (serviceById.has(peerId) && peerId !== nodeId) {
      affectedServiceMap.set(peerId, {
        service: serviceById.get(peerId)!,
        via: inferEdgeProtocol(edge),
      });
    } else if (resourceLabelById.has(peerId)) {
      directResourceIds.add(peerId);
    }
  }

  // For each connected resource, find other services sharing that resource (2-hop cross-service impact)
  for (const resId of directResourceIds) {
    const resLabel = resourceLabelById.get(resId) ?? resId;
    for (const edge of topology.edges) {
      if (edge.from !== resId && edge.to !== resId) continue;
      const otherId = edge.from === resId ? edge.to : edge.from;
      if (otherId === nodeId) continue;
      const otherSvc = serviceById.get(otherId);
      if (otherSvc && !affectedServiceMap.has(otherId)) {
        affectedServiceMap.set(otherId, {
          service: otherSvc,
          via: resLabel,
        });
      }
    }
  }

  const affectedServices = Array.from(affectedServiceMap.values()).sort((a, b) =>
    a.service.name.localeCompare(b.service.name)
  );
  const directResList = Array.from(directResourceIds);
  const protocols = Array.from(protocolsSet).sort();

  return {
    affectedServices,
    directResourceIds: directResList,
    protocols,
    totalImpactedCount: affectedServices.length + directResList.length,
  };
}
