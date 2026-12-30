import type { Container, Edge, Service, Topology } from "./types.ts";

export interface FocusTarget {
  type: "service" | "resource";
  id: string;
  label: string;
}

/**
 * Returns a focused sub-topology containing the selected service or resource
 * and its direct 1-hop neighbors (connected resources, containers, services, and edges).
 * Pure function with no side effects so it can be tested independently of React/DOM.
 */
export function filterTopologyByFocus(topology: Topology, target: FocusTarget | null): Topology {
  if (!target) {
    return topology;
  }

  const visibleServiceIds = new Set<string>();
  const visibleResourceIds = new Set<string>();
  const visibleEdgeIds = new Set<string>();

  const serviceIds = new Set(topology.services.map((s) => s.id));
  const resourceIds = new Set<string>();
  for (const c of topology.containers) {
    for (const r of c.resources) {
      resourceIds.add(r.id);
    }
  }

  if (target.type === "service") {
    if (!serviceIds.has(target.id)) {
      return topology;
    }
    visibleServiceIds.add(target.id);

    for (const edge of topology.edges) {
      if (edge.from === target.id || edge.to === target.id) {
        visibleEdgeIds.add(edge.id);
        const peer = edge.from === target.id ? edge.to : edge.from;
        if (serviceIds.has(peer)) {
          visibleServiceIds.add(peer);
        } else if (resourceIds.has(peer)) {
          visibleResourceIds.add(peer);
        }
      }
    }
  } else if (target.type === "resource") {
    if (!resourceIds.has(target.id)) {
      return topology;
    }
    visibleResourceIds.add(target.id);

    for (const edge of topology.edges) {
      if (edge.from === target.id || edge.to === target.id) {
        visibleEdgeIds.add(edge.id);
        const peer = edge.from === target.id ? edge.to : edge.from;
        if (serviceIds.has(peer)) {
          visibleServiceIds.add(peer);
        } else if (resourceIds.has(peer)) {
          visibleResourceIds.add(peer);
        }
      }
    }
  }

  const services: Service[] = topology.services.filter((s) => visibleServiceIds.has(s.id));

  const containers: Container[] = [];
  for (const c of topology.containers) {
    const resources = c.resources.filter((r) => visibleResourceIds.has(r.id));
    if (resources.length > 0) {
      containers.push({ ...c, resources });
    }
  }

  const edges: Edge[] = topology.edges.filter((e) => visibleEdgeIds.has(e.id));

  return {
    schemaVersion: topology.schemaVersion,
    services,
    containers,
    edges,
  };
}
