import { resolveNodeArchetype } from "./architecturePresets.ts";
import { computeBlastRadius } from "./blastRadius.ts";
import { analyzeClientHeuristics } from "./clientHeuristics.ts";
import {
  clamp,
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
  isBrokerKind,
  isCacheKind,
  isDbKind,
  resolveProfile,
  sanitizeNonNeg,
  type ResolvedNodeSimProfile,
} from "./stressProfiles.ts";
import type {
  ContainerKind,
  DraftOverlay,
  Edge,
  EdgeKind,
  NodeArchetype,
  NodeSimProfile,
  ResourceKind,
  StressBottleneck,
  StressBottleneckCause,
  StressEdgeMeta,
  StressEdgeMetrics,
  StressNodeMeta,
  StressNodeMetrics,
  StressNodeStatus,
  StressRampUpFrame,
  StressRampUpResult,
  StressReport,
  StressScenario,
  Topology,
} from "./types.ts";

export {
  DEFAULT_SIM_PROFILES,
  extractBoardEdgeMeta,
  extractBoardNodeMeta,
  extractBoardSimProfiles,
} from "./stressProfiles.ts";
export {
  computeStressBaselineDelta,
  createPinnedBaseline,
  formatStressBriefForAI,
  type PinnedStressBaseline,
  type StressBaselineDelta,
} from "./stressBaseline.ts";

export const EDUCATIONAL_LOAD_MODEL_DISCLAIMER =
  "Estimated / educational load model (does not replace k6/Locust)";

interface NodeInfo {
  id: string;
  name: string;
  kind: string;
  containerKind?: ContainerKind;
  archetype: NodeArchetype;
  presetId?: string;
  zone?: string;
  isService: boolean;
  isCache: boolean;
  isDb: boolean;
  isBroker: boolean;
  profile: ResolvedNodeSimProfile;
  effectiveCapacityRps: number;
}

interface DirectedEdge {
  edge: Edge;
  from: string;
  to: string;
  sync: boolean;
  timeoutMs?: number;
}

const MAX_PROPAGATION_DEPTH = 12;

function calcEffectiveCapacity(profile: ResolvedNodeSimProfile): number {
  const shards = profile.shards && profile.shards > 1 ? profile.shards : 1;
  return Math.max(1, profile.capacityRps * profile.replicas * shards);
}

function computeEffectiveUtilization(
  node: NodeInfo,
  rps: number
): { utilization: number; isHotShard: boolean } {
  const avgUtil = rps / node.effectiveCapacityRps;
  const shards = node.profile.shards && node.profile.shards > 1 ? node.profile.shards : 1;
  if (shards <= 1) {
    return { utilization: avgUtil, isHotShard: false };
  }
  const skew = node.profile.hotShardSkew ?? 0;
  const hotFraction = Math.max(1 / shards, skew);
  const perShardCap = Math.max(1, node.profile.capacityRps * node.profile.replicas);
  const hotShardUtil = (rps * hotFraction) / perShardCap;
  const isHotShard = hotShardUtil > avgUtil * 1.15 && hotShardUtil >= 0.8;
  return { utilization: Math.max(avgUtil, hotShardUtil), isHotShard };
}

function indexTopologyNodes(
  topology: Topology,
  profileOverrides?: Record<string, NodeSimProfile>,
  nodeMetaOverrides?: Record<string, StressNodeMeta>
): Map<string, NodeInfo> {
  const nodes = new Map<string, NodeInfo>();

  for (const svc of topology.services) {
    const meta = nodeMetaOverrides?.[svc.id];
    const presetId = meta?.presetId;
    const zone = meta?.zone?.trim() || undefined;
    const profile = resolveProfile("service", undefined, profileOverrides?.[svc.id], presetId);
    const archetype = resolveNodeArchetype("service", undefined, presetId);
    nodes.set(svc.id, {
      id: svc.id,
      name: svc.name,
      kind: "service",
      archetype,
      ...(presetId ? { presetId } : {}),
      ...(zone ? { zone } : {}),
      isService: true,
      isCache: false,
      isDb: false,
      isBroker: false,
      profile,
      effectiveCapacityRps: calcEffectiveCapacity(profile),
    });
  }

  const edgeRefs = new Set<string>();
  for (const e of topology.edges) {
    edgeRefs.add(e.from);
    edgeRefs.add(e.to);
  }

  for (const cont of topology.containers) {
    const contKind = cont.kind;
    const contMeta = nodeMetaOverrides?.[cont.id];
    const contZone = contMeta?.zone?.trim() || undefined;
    if (cont.resources.length === 0 || edgeRefs.has(cont.id)) {
      if (!nodes.has(cont.id)) {
        const presetId = contMeta?.presetId;
        const profile = resolveProfile(contKind, contKind, profileOverrides?.[cont.id], presetId);
        const archetype = resolveNodeArchetype(contKind, contKind, presetId);
        nodes.set(cont.id, {
          id: cont.id,
          name: cont.name,
          kind: contKind,
          containerKind: contKind,
          archetype,
          ...(presetId ? { presetId } : {}),
          ...(contZone ? { zone: contZone } : {}),
          isService: false,
          isCache: isCacheKind(contKind, contKind),
          isDb: isDbKind(contKind, contKind),
          isBroker: isBrokerKind(contKind, contKind),
          profile,
          effectiveCapacityRps: calcEffectiveCapacity(profile),
        });
      }
    }
    for (const res of cont.resources) {
      if (nodes.has(res.id)) continue;
      const resMeta = nodeMetaOverrides?.[res.id];
      const presetId = resMeta?.presetId;
      const zone = resMeta?.zone?.trim() || contZone;
      // Prefer resource-level override, fall back to parent container override if present
      const override = profileOverrides?.[res.id] ?? profileOverrides?.[cont.id];
      const profile = resolveProfile(res.kind as ResourceKind, contKind, override, presetId);
      const archetype = resolveNodeArchetype(res.kind, contKind, presetId);
      nodes.set(res.id, {
        id: res.id,
        name: res.name,
        kind: res.kind,
        containerKind: contKind,
        archetype,
        ...(presetId ? { presetId } : {}),
        ...(zone ? { zone } : {}),
        isService: false,
        isCache: isCacheKind(res.kind, contKind),
        isDb: isDbKind(res.kind, contKind),
        isBroker: isBrokerKind(res.kind, contKind),
        profile,
        effectiveCapacityRps: calcEffectiveCapacity(profile),
      });
    }
  }

  return nodes;
}

function resolveDirectedEdges(
  topology: Topology,
  nodes: Map<string, NodeInfo>,
  edgeMetaOverrides?: Record<string, StressEdgeMeta>
): DirectedEdge[] {
  const result: DirectedEdge[] = [];
  for (const e of topology.edges) {
    if (e.kind === "depends_on") continue;
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    const meta = edgeMetaOverrides?.[e.id];
    const from = e.direction === "in" ? e.to : e.from;
    const to = e.direction === "in" ? e.from : e.to;
    const defaultSync = e.kind !== "queue" && e.kind !== "replication";
    result.push({
      edge: e,
      from,
      to,
      sync: meta?.sync ?? defaultSync,
      timeoutMs: meta?.timeoutMs,
    });
  }
  return result;
}

function detectEntryNodeIds(nodes: Map<string, NodeInfo>, directedEdges: DirectedEdge[]): string[] {
  const hasIncoming = new Set<string>();
  for (const de of directedEdges) {
    if (de.from !== de.to) {
      hasIncoming.add(de.to);
    }
  }
  const entryServices: string[] = [];
  const allServices: string[] = [];
  for (const node of nodes.values()) {
    if (node.isService) {
      allServices.push(node.id);
      if (!hasIncoming.has(node.id)) {
        entryServices.push(node.id);
      }
    }
  }
  if (entryServices.length > 0) return entryServices;
  if (allServices.length > 0) return allServices;
  const allNodes = Array.from(nodes.keys());
  return allNodes.slice(0, 1);
}

function evaluateQueueingCurve(
  utilization: number,
  baseLatencyMs: number,
  killed: boolean,
  latencySpikeMs: number
): { p95LatencyMs: number; errorRate: number } {
  if (killed) {
    return { p95LatencyMs: 0, errorRate: 100 };
  }
  const u = Number.isFinite(utilization) ? Math.max(0, utilization) : 0;
  const base = Number.isFinite(baseLatencyMs) ? Math.max(0, baseLatencyMs) : 0;
  const spike = sanitizeNonNeg(latencySpikeMs);
  let p95LatencyMs: number;
  if (u <= 0.7) {
    p95LatencyMs = base * (1 + 0.35 * u);
  } else if (u < 1.0) {
    const t = (u - 0.7) / 0.3;
    p95LatencyMs = base * (1.245 + 3.5 * t * t);
  } else {
    p95LatencyMs = base * (4.75 + 6.0 * Math.min(5, u - 1.0));
  }
  p95LatencyMs += spike;

  let errorRate = 0;
  if (u <= 0.85) {
    errorRate = 0;
  } else if (u <= 1.0) {
    errorRate = ((u - 0.85) / 0.15) * 5;
  } else {
    errorRate = Math.min(95, 5 + ((u - 1.0) / u) * 100);
  }
  return { p95LatencyMs, errorRate };
}

function addReason(map: Map<string, Set<string>>, nodeId: string, reason: string): void {
  let set = map.get(nodeId);
  if (!set) {
    set = new Set<string>();
    map.set(nodeId, set);
  }
  set.add(reason);
}

function classifyCause(reasons: Set<string>, killed: boolean): {
  causeCode: StressBottleneckCause;
  primaryCause: string;
} {
  if (reasons.has("az_outage")) {
    return {
      causeCode: "killed",
      primaryCause: "AZ Outage: availability zone disabled (Kill AZ)",
    };
  }
  if (killed || reasons.has("killed")) {
    return {
      causeCode: "killed",
      primaryCause: "Single Point of Failure: node disabled (Kill Node)",
    };
  }
  if (reasons.has("cold_start_thundering_herd")) {
    return {
      causeCode: "cold_start",
      primaryCause: "Cold Start / Thundering Herd: cache misses hit the DB directly",
    };
  }
  if (reasons.has("hot_shard_skew")) {
    return {
      causeCode: "hot_shard",
      primaryCause: "Hot-Shard Skew: uneven partition key saturates a single shard",
    };
  }
  if (reasons.has("write_heavy_bypass")) {
    return {
      causeCode: "write_heavy",
      primaryCause: "Write-Heavy profile: cache does not offload writes, DB saturated",
    };
  }
  if (reasons.has("retry_storm")) {
    return {
      causeCode: "retry_storm",
      primaryCause: "Retry Storm: sync retries amplified load on a failing dependency",
    };
  }
  if (reasons.has("queue_consumer_lag")) {
    return {
      causeCode: "consumer_lag",
      primaryCause: "Queue Consumer Lag: consumers cannot keep up with incoming rate",
    };
  }
  if (reasons.has("timeout_breach")) {
    return {
      causeCode: "timeout_breach",
      primaryCause: "Timeout Breach: cumulative P95 latency exceeded timeoutMs",
    };
  }
  return {
    causeCode: "saturation",
    primaryCause: "Capacity exhausted (saturation)",
  };
}

function metricStatus(
  utilization: number,
  p95LatencyMs: number,
  errorRate: number,
  queueLagRps: number,
  incomingRps: number,
  effectiveCapacityRps: number,
  killed: boolean
): StressNodeStatus {
  if (killed) return "killed";
  if (
    errorRate >= 5 ||
    p95LatencyMs >= 1000 ||
    utilization >= 1.0 ||
    (queueLagRps > 0 && (queueLagRps >= effectiveCapacityRps * 0.25 || queueLagRps >= incomingRps * 0.2))
  ) {
    return "critical";
  }
  if (errorRate >= 0.5 || p95LatencyMs >= 250 || utilization >= 0.8 || queueLagRps > 0) {
    return "degraded";
  }
  return "healthy";
}

function edgeStatus(
  errorRate: number,
  p95LatencyMs: number,
  timeoutBreached: boolean
): "healthy" | "degraded" | "critical" {
  if (timeoutBreached || errorRate >= 5 || p95LatencyMs >= 1000) return "critical";
  if (errorRate >= 0.5 || p95LatencyMs >= 250) return "degraded";
  return "healthy";
}

/**
 * Deterministic Zero-AI stress test simulator.
 * Models read/write ratios, cold-start thundering herd, retry storms,
 * queue consumer lag, chaos kill-node, latency spikes, and timeout breaches.
 */
export function runStressTest(topology: Topology, scenario: StressScenario): StressReport {
  const nodes = indexTopologyNodes(topology, scenario.profileOverrides, scenario.nodeMetaOverrides);
  const directedEdges = resolveDirectedEdges(topology, nodes, scenario.edgeMetaOverrides);
  const killedSet = new Set(scenario.chaos?.killedNodeIds ?? []);
  const killedZonesSet = new Set(
    (scenario.chaos?.killedZones ?? []).map((z) => z.trim().toUpperCase()).filter(Boolean)
  );
  const readWriteRatio = clamp(scenario.readWriteRatio, 0, 1);

  const outgoing = new Map<string, DirectedEdge[]>();
  const incoming = new Map<string, DirectedEdge[]>();
  for (const de of directedEdges) {
    let outList = outgoing.get(de.from);
    if (!outList) {
      outList = [];
      outgoing.set(de.from, outList);
    }
    outList.push(de);

    let inList = incoming.get(de.to);
    if (!inList) {
      inList = [];
      incoming.set(de.to, inList);
    }
    inList.push(de);
  }

  const incomingRps = new Map<string, number>();
  const readRpsMap = new Map<string, number>();
  const writeRpsMap = new Map<string, number>();
  const queueLagMap = new Map<string, number>();
  const edgeRpsMap = new Map<string, number>();
  const reasonsMap = new Map<string, Set<string>>();

  for (const node of nodes.values()) {
    incomingRps.set(node.id, 0);
    readRpsMap.set(node.id, 0);
    writeRpsMap.set(node.id, 0);
    queueLagMap.set(node.id, 0);
    const normalizedZone = node.zone?.trim().toUpperCase();
    if (normalizedZone && killedZonesSet.has(normalizedZone)) {
      killedSet.add(node.id);
      addReason(reasonsMap, node.id, "killed");
      addReason(reasonsMap, node.id, "az_outage");
    } else if (killedSet.has(node.id)) {
      addReason(reasonsMap, node.id, "killed");
    }
  }

  const validEntries = (scenario.entryNodeIds ?? []).filter((id) => nodes.has(id));
  const entryIds = validEntries.length > 0 ? validEntries : detectEntryNodeIds(nodes, directedEdges);
  const targetRps = Number.isFinite(scenario.targetRps)
    ? Math.max(0, Math.min(1_000_000, scenario.targetRps))
    : 0;
  const cacheFallbackEdgeIds = new Set<string>();

  const addEdgeRps = (edgeId: string, delta: number) => {
    if (delta <= 0) return;
    edgeRpsMap.set(edgeId, (edgeRpsMap.get(edgeId) ?? 0) + delta);
  };

  // Recursive cycle-safe traffic propagation
  const propagate = (
    nodeId: string,
    rps: number,
    rRatio: number,
    depth: number,
    path: Set<string>
  ): void => {
    if (rps <= 0.01 || depth > MAX_PROPAGATION_DEPTH) return;
    const node = nodes.get(nodeId);
    if (!node) return;

    const rpsRead = rps * rRatio;
    const rpsWrite = rps * (1 - rRatio);

    incomingRps.set(nodeId, (incomingRps.get(nodeId) ?? 0) + rps);
    readRpsMap.set(nodeId, (readRpsMap.get(nodeId) ?? 0) + rpsRead);
    writeRpsMap.set(nodeId, (writeRpsMap.get(nodeId) ?? 0) + rpsWrite);

    // Killed node stops forwarding traffic (except caller-side cache fallthrough handled by parent)
    if (killedSet.has(nodeId)) return;

    let outs = outgoing.get(nodeId);
    if (!outs || outs.length === 0) return;

    // Archetype: edge_cache (CDN inline offload — cache-aside leaves have outs.length === 0)
    if (node.archetype === "edge_cache") {
      const hitRate = scenario.coldStart
        ? 0.05
        : clamp(node.profile.cacheHitRate ?? 0.85, 0, 0.99);
      const missReadRps = rpsRead * (1 - hitRate);
      const forwardedTotal = rpsWrite + missReadRps;
      const forwardedRatio = forwardedTotal > 0 ? missReadRps / forwardedTotal : 0;
      const healthyOuts = outs.filter((de) => !killedSet.has(de.to));
      const targets = healthyOuts.length > 0 ? healthyOuts : outs;
      const perTarget = forwardedTotal / targets.length;
      for (const de of targets) {
        if (scenario.coldStart && rpsRead > 0) {
          addReason(reasonsMap, de.to, "cold_start_thundering_herd");
        }
        const revisited = path.has(de.to);
        const forwarded = revisited ? perTarget * 0.5 : perTarget;
        addEdgeRps(de.edge.id, forwarded);
        const nextPath = new Set(path);
        nextPath.add(de.to);
        if (!revisited) {
          propagate(de.to, forwarded, forwardedRatio, depth + 1, nextPath);
        } else {
          incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
        }
      }
      return;
    }

    // Archetype: router (Load Balancer / API Gateway / Rate Limiter with healthy-target failover)
    if (node.archetype === "router") {
      const healthyOuts = outs.filter((de) => !killedSet.has(de.to));
      const targets = healthyOuts.length > 0 ? healthyOuts : outs;
      const perTarget = rps / targets.length;
      for (const de of targets) {
        const revisited = path.has(de.to);
        const forwarded = revisited ? perTarget * 0.5 : perTarget;
        addEdgeRps(de.edge.id, forwarded);
        const nextPath = new Set(path);
        nextPath.add(de.to);
        if (!revisited) {
          propagate(de.to, forwarded, rRatio, depth + 1, nextPath);
        } else {
          incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
        }
      }
      return;
    }

    // Datastore replication: Primary -> Read Replica(s) via "replication" edge
    if (node.archetype === "datastore") {
      const replEdges = outs.filter((de) => de.edge.kind === "replication" && !path.has(de.to));
      if (replEdges.length > 0) {
        const healthyRepls = replEdges.filter((de) => !killedSet.has(de.to));
        const offloadedRead =
          healthyRepls.length > 0 && rpsRead > 0
            ? rpsRead * (healthyRepls.length / (1 + healthyRepls.length))
            : 0;
        if (offloadedRead > 0) {
          incomingRps.set(nodeId, Math.max(0, (incomingRps.get(nodeId) ?? 0) - offloadedRead));
          readRpsMap.set(nodeId, Math.max(0, (readRpsMap.get(nodeId) ?? 0) - offloadedRead));
        }
        const readPerReplica = healthyRepls.length > 0 ? offloadedRead / healthyRepls.length : 0;
        for (const de of replEdges) {
          if (killedSet.has(de.to)) continue;
          const replicaTotal = readPerReplica + rpsWrite;
          const replicaReadRatio = replicaTotal > 0 ? readPerReplica / replicaTotal : 0;
          addEdgeRps(de.edge.id, replicaTotal);
          const nextPath = new Set(path);
          nextPath.add(de.to);
          propagate(de.to, replicaTotal, replicaReadRatio, depth + 1, nextPath);
        }
        outs = outs.filter((de) => de.edge.kind !== "replication");
        if (outs.length === 0) return;
      }
    }

    // Special case: broker / queue / topic buffers bursts and computes consumer lag
    if (node.isBroker) {
      const consumers = outs.filter((de) => !path.has(de.to));
      if (consumers.length === 0) return;
      const totalConsumerCap = consumers.reduce((acc, de) => {
        const c = nodes.get(de.to);
        return acc + (c && !killedSet.has(de.to) ? c.effectiveCapacityRps : 0);
      }, 0);
      const isLagging = totalConsumerCap > 0 && rps > totalConsumerCap;
      if (isLagging) {
        const lag = rps - totalConsumerCap;
        queueLagMap.set(nodeId, (queueLagMap.get(nodeId) ?? 0) + lag);
        addReason(reasonsMap, nodeId, "queue_consumer_lag");
      } else if (totalConsumerCap === 0 && rps > 0) {
        queueLagMap.set(nodeId, (queueLagMap.get(nodeId) ?? 0) + rps);
        addReason(reasonsMap, nodeId, "queue_consumer_lag");
      }

      for (const de of consumers) {
        const consumer = nodes.get(de.to);
        if (!consumer) continue;
        let delivered = rps / consumers.length;
        if (isLagging && totalConsumerCap > 0) {
          const share = killedSet.has(de.to) ? 0 : consumer.effectiveCapacityRps / totalConsumerCap;
          delivered = Math.min(rps * share, consumer.effectiveCapacityRps * 1.15);
        }
        addEdgeRps(de.edge.id, delivered);
        const nextPath = new Set(path);
        nextPath.add(de.to);
        propagate(de.to, delivered, rRatio, depth + 1, nextPath);
      }
      return;
    }

    // Special case: Cache Shielding (only when this node connects to BOTH cache and DB)
    const cacheEdges = outs.filter((de) => {
      const target = nodes.get(de.to);
      return target && (de.edge.kind === "cache" || target.isCache);
    });
    const dbEdges = outs.filter((de) => {
      const target = nodes.get(de.to);
      return target && (de.edge.kind === "db" || target.isDb);
    });
    const otherEdges = outs.filter(
      (de) => !cacheEdges.includes(de) && !dbEdges.includes(de)
    );

    const forwardDbEdges = (
      targets: DirectedEdge[],
      totalRps: number,
      dbRatio: number,
      onTarget?: (de: DirectedEdge) => void
    ): void => {
      const sendToEdge = (de: DirectedEdge, rpsForTarget: number, ratioForTarget: number): void => {
        onTarget?.(de);
        const revisited = path.has(de.to);
        const forwarded = revisited ? rpsForTarget * 0.5 : rpsForTarget;
        addEdgeRps(de.edge.id, forwarded);
        const nextPath = new Set(path);
        nextPath.add(de.to);
        if (!revisited) {
          propagate(de.to, forwarded, ratioForTarget, depth + 1, nextPath);
        } else {
          incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
        }
      };

      const primaries = targets.filter((de) => nodes.get(de.to)?.profile.role !== "replica");
      const replicas = targets.filter((de) => nodes.get(de.to)?.profile.role === "replica");
      if (primaries.length > 0 && replicas.length > 0) {
        const dbRead = totalRps * dbRatio;
        const dbWrite = totalRps * (1 - dbRatio);
        const healthyPrimaries = primaries.filter((de) => !killedSet.has(de.to));
        const healthyReplicas = replicas.filter((de) => !killedSet.has(de.to));

        if (healthyPrimaries.length > 0) {
          const readCount = healthyPrimaries.length + healthyReplicas.length;
          const readShare = readCount > 0 ? dbRead / readCount : 0;
          const writeShare = dbWrite / healthyPrimaries.length;

          for (const de of healthyPrimaries) {
            const targetTotal = writeShare + readShare;
            const targetReadRatio = targetTotal > 0 ? readShare / targetTotal : 0;
            sendToEdge(de, targetTotal, targetReadRatio);
          }
          for (const de of healthyReplicas) {
            sendToEdge(de, readShare, 1);
          }
          return;
        }

        if (healthyReplicas.length > 0) {
          const promoted = healthyReplicas[0];
          addReason(reasonsMap, promoted.to, "failover_promoted");
          const readShare = dbRead / healthyReplicas.length;

          for (let i = 0; i < healthyReplicas.length; i += 1) {
            const de = healthyReplicas[i];
            const targetTotal = (i === 0 ? dbWrite : 0) + readShare;
            const targetReadRatio = targetTotal > 0 ? readShare / targetTotal : 0;
            sendToEdge(de, targetTotal, targetReadRatio);
          }
          return;
        }

        // Total outage: route writes + reads to primaries so errors cascade upstream.
        const readShare = dbRead / primaries.length;
        const writeShare = dbWrite / primaries.length;
        for (const de of primaries) {
          const targetTotal = writeShare + readShare;
          const targetReadRatio = targetTotal > 0 ? readShare / targetTotal : 0;
          sendToEdge(de, targetTotal, targetReadRatio);
        }
        return;
      }

      const healthyTargets = targets.filter((de) => !killedSet.has(de.to));
      const activeTargets =
        healthyTargets.length > 0 && healthyTargets.length < targets.length
          ? healthyTargets
          : targets;
      const perDbRps = totalRps / activeTargets.length;
      for (const de of activeTargets) {
        sendToEdge(de, perDbRps, dbRatio);
      }
    };

    if (cacheEdges.length > 0 && dbEdges.length > 0) {
      let missReadRps = 0;
      const readPerCache = rpsRead / cacheEdges.length;
      let anyCacheKilled = false;

      for (const ce of cacheEdges) {
        cacheFallbackEdgeIds.add(ce.edge.id);
        const cacheNode = nodes.get(ce.to)!;
        addEdgeRps(ce.edge.id, readPerCache);
        const nextPath = new Set(path);
        nextPath.add(ce.to);
        propagate(ce.to, readPerCache, 1, depth + 1, nextPath);

        if (killedSet.has(ce.to)) {
          anyCacheKilled = true;
          missReadRps += readPerCache;
        } else {
          const hitRate = scenario.coldStart
            ? 0.05
            : clamp(cacheNode.profile.cacheHitRate ?? 0.8, 0, 0.99);
          missReadRps += readPerCache * (1 - hitRate);
        }
      }

      const dbTotalRps = rpsWrite + missReadRps;
      const dbRatio = dbTotalRps > 0 ? missReadRps / dbTotalRps : 0;

      forwardDbEdges(dbEdges, dbTotalRps, dbRatio, (de) => {
        if (anyCacheKilled) {
          addReason(reasonsMap, de.to, "cache_killed_fallthrough");
        } else if (scenario.coldStart && rpsRead > 0) {
          addReason(reasonsMap, de.to, "cold_start_thundering_herd");
        }
        if (rRatio < 0.5 && rpsWrite > 0) {
          addReason(reasonsMap, de.to, "write_heavy_bypass");
        }
      });
    } else {
      // Standard fan-out across cache/db edges when only one side exists
      for (const de of cacheEdges) {
        const revisited = path.has(de.to);
        const forwarded = revisited ? rps * 0.5 : rps;
        addEdgeRps(de.edge.id, forwarded);
        const nextPath = new Set(path);
        nextPath.add(de.to);
        if (!revisited) {
          propagate(de.to, forwarded, rRatio, depth + 1, nextPath);
        } else {
          incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
        }
      }
      if (dbEdges.length > 0) {
        const hasSplitRoles =
          dbEdges.some((de) => nodes.get(de.to)?.profile.role === "replica") &&
          dbEdges.some((de) => nodes.get(de.to)?.profile.role !== "replica");
        if (hasSplitRoles) {
          forwardDbEdges(dbEdges, rps, rRatio, (de) => {
            if (rRatio < 0.5 && rpsWrite > 0 && nodes.get(de.to)?.profile.role !== "replica") {
              addReason(reasonsMap, de.to, "write_heavy_bypass");
            }
          });
        } else {
          for (const de of dbEdges) {
            const revisited = path.has(de.to);
            const forwarded = revisited ? rps * 0.5 : rps;
            if (de.edge.kind === "db" || nodes.get(de.to)?.isDb) {
              if (rRatio < 0.5 && rpsWrite > 0) {
                addReason(reasonsMap, de.to, "write_heavy_bypass");
              }
            }
            addEdgeRps(de.edge.id, forwarded);
            const nextPath = new Set(path);
            nextPath.add(de.to);
            if (!revisited) {
              propagate(de.to, forwarded, rRatio, depth + 1, nextPath);
            } else {
              // Apply damped load to cycle target without recursing infinitely
              incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
            }
          }
        }
      }
    }

    // Remaining outgoing edges (service-to-service HTTP, queues, etc.)
    for (const de of otherEdges) {
      const revisited = path.has(de.to);
      const forwarded = revisited ? rps * 0.5 : rps;
      addEdgeRps(de.edge.id, forwarded);
      const nextPath = new Set(path);
      nextPath.add(de.to);
      if (!revisited) {
        propagate(de.to, forwarded, rRatio, depth + 1, nextPath);
      } else {
        incomingRps.set(de.to, (incomingRps.get(de.to) ?? 0) + forwarded);
      }
    }
  };

  if (entryIds.length > 0 && targetRps > 0) {
    const perEntry = targetRps / entryIds.length;
    for (const entryId of entryIds) {
      propagate(entryId, perEntry, readWriteRatio, 0, new Set([entryId]));
    }
  }

  // Pass 1: Self-node queueing curve
  const selfP95 = new Map<string, number>();
  const selfErr = new Map<string, number>();
  const evaluateAllSelf = () => {
    for (const node of nodes.values()) {
      const rps = incomingRps.get(node.id) ?? 0;
      const { utilization: u, isHotShard } = computeEffectiveUtilization(node, rps);
      if (isHotShard) {
        addReason(reasonsMap, node.id, "hot_shard_skew");
      }
      const spike = sanitizeNonNeg(scenario.chaos?.latencySpikeNodeIds?.[node.id]);
      const { p95LatencyMs, errorRate } = evaluateQueueingCurve(
        u,
        node.profile.baseLatencyMs,
        killedSet.has(node.id),
        spike
      );
      selfP95.set(node.id, p95LatencyMs);
      selfErr.set(node.id, errorRate);
    }
  };
  evaluateAllSelf();

  // Pass 2: Retry Storm on failing/slow sync downstream targets
  if (scenario.retryStormEnabled) {
    const retryAdditions = new Map<string, number>();
    const retryEdgeAdditions = new Map<string, number>();
    for (const de of directedEdges) {
      if (!de.sync) continue;
      if (cacheFallbackEdgeIds.has(de.edge.id) && killedSet.has(de.to)) continue;
      const edgeRps = edgeRpsMap.get(de.edge.id) ?? 0;
      if (edgeRps <= 0) continue;
      const targetErr = selfErr.get(de.to) ?? 0;
      const targetP95 =
        (selfP95.get(de.to) ?? 0) +
        sanitizeNonNeg(scenario.chaos?.latencySpikeEdgeIds?.[de.edge.id]);
      const isTimedOut = Boolean(de.timeoutMs && de.timeoutMs > 0 && targetP95 > de.timeoutMs);
      if (targetErr >= 2 || killedSet.has(de.to) || isTimedOut) {
        const effectiveErrForRetry = Math.max(targetErr, isTimedOut ? 25 : 20);
        const retryMultiplier = 1 + Math.min(2.0, (effectiveErrForRetry / 100) * 2.2);
        const extra = edgeRps * (retryMultiplier - 1);
        if (extra > 0) {
          retryAdditions.set(de.to, (retryAdditions.get(de.to) ?? 0) + extra);
          retryEdgeAdditions.set(de.edge.id, (retryEdgeAdditions.get(de.edge.id) ?? 0) + extra);
          addReason(reasonsMap, de.to, "retry_storm");
        }
      }
    }
    for (const [nodeId, extra] of retryAdditions.entries()) {
      incomingRps.set(nodeId, (incomingRps.get(nodeId) ?? 0) + extra);
    }
    for (const [edgeId, extra] of retryEdgeAdditions.entries()) {
      edgeRpsMap.set(edgeId, (edgeRpsMap.get(edgeId) ?? 0) + extra);
    }
    if (retryAdditions.size > 0) {
      evaluateAllSelf();
    }
  }

  // Pass 3: Cycle-safe cumulative sync P95 latency (each node counted at most once per path)
  const totalP95 = new Map<string, number>();
  const totalErr = new Map<string, number>();
  for (const id of nodes.keys()) {
    totalErr.set(id, selfErr.get(id) ?? 0);
  }

  const computeSyncP95 = (nodeId: string, path: Set<string>, depth: number): number => {
    if (killedSet.has(nodeId)) return 0;
    const self = selfP95.get(nodeId) ?? 0;
    if (depth >= MAX_PROPAGATION_DEPTH) return self;
    const outs = outgoing.get(nodeId);
    if (!outs || outs.length === 0) return self;
    let maxDown = 0;
    for (const de of outs) {
      if (!de.sync) continue;
      if (cacheFallbackEdgeIds.has(de.edge.id) && killedSet.has(de.to)) continue;
      const edgeRps = edgeRpsMap.get(de.edge.id) ?? 0;
      if (edgeRps <= 0 && !killedSet.has(de.to)) continue;
      if (path.has(de.to)) continue;
      const edgeSpike = sanitizeNonNeg(scenario.chaos?.latencySpikeEdgeIds?.[de.edge.id]);
      const nextPath = new Set(path);
      nextPath.add(de.to);
      const down = computeSyncP95(de.to, nextPath, depth + 1) + edgeSpike;
      if (down > maxDown) maxDown = down;
    }
    return self + maxDown;
  };

  for (const id of nodes.keys()) {
    totalP95.set(id, computeSyncP95(id, new Set([id]), 0));
  }

  // Synchronous upstream error cascade & timeout breaches (idempotent relaxation)
  for (let sweep = 0; sweep < 6; sweep++) {
    let changed = false;
    for (const de of directedEdges) {
      if (!de.sync) continue;
      if (cacheFallbackEdgeIds.has(de.edge.id) && killedSet.has(de.to)) continue;
      const edgeRps = edgeRpsMap.get(de.edge.id) ?? 0;
      if (edgeRps <= 0 && !killedSet.has(de.to)) continue;
      if (killedSet.has(de.from)) continue;

      const edgeSpike = sanitizeNonNeg(scenario.chaos?.latencySpikeEdgeIds?.[de.edge.id]);
      const downstreamP95 = (totalP95.get(de.to) ?? 0) + edgeSpike;
      const timeoutBreached = Boolean(
        de.timeoutMs && de.timeoutMs > 0 && downstreamP95 > de.timeoutMs
      );
      const downstreamErr = killedSet.has(de.to)
        ? 100
        : timeoutBreached
          ? Math.max(totalErr.get(de.to) ?? 0, 45)
          : (totalErr.get(de.to) ?? 0);

      // Propagate sync failure upward ONLY when the caller actually sends traffic to the target
      if (edgeRps > 0 && downstreamErr > (totalErr.get(de.from) ?? 0) + 0.01) {
        totalErr.set(de.from, downstreamErr);
        changed = true;
        if (timeoutBreached) {
          addReason(reasonsMap, de.from, "timeout_breach");
        } else if (downstreamErr >= 5) {
          addReason(reasonsMap, de.from, "upstream_cascade");
        }
      }
    }
    if (!changed) break;
  }

  // Build final nodeMetrics
  const nodeMetrics: Record<string, StressNodeMetrics> = {};
  let maxErrorRate = 0;
  let maxP95LatencyMs = 0;

  for (const node of nodes.values()) {
    const rps = incomingRps.get(node.id) ?? 0;
    const { utilization: util } = computeEffectiveUtilization(node, rps);
    const p95 = totalP95.get(node.id) ?? 0;
    const err = totalErr.get(node.id) ?? 0;
    const lag = queueLagMap.get(node.id) ?? 0;
    const killed = killedSet.has(node.id);
    const status = metricStatus(util, p95, err, lag, rps, node.effectiveCapacityRps, killed);

    if (err > maxErrorRate) maxErrorRate = err;
    if (p95 > maxP95LatencyMs) maxP95LatencyMs = p95;

    nodeMetrics[node.id] = {
      nodeId: node.id,
      name: node.name,
      kind: node.kind,
      effectiveCapacityRps: node.effectiveCapacityRps,
      incomingRps: Math.round(rps * 10) / 10,
      readRps: Math.round((readRpsMap.get(node.id) ?? 0) * 10) / 10,
      writeRps: Math.round((writeRpsMap.get(node.id) ?? 0) * 10) / 10,
      utilization: Math.round(util * 1000) / 1000,
      p95LatencyMs: Math.round(p95 * 10) / 10,
      errorRate: Math.round(err * 10) / 10,
      queueLagRps: Math.round(lag * 10) / 10,
      status,
      reasons: Array.from(reasonsMap.get(node.id) ?? []),
    };
  }

  // Build final edgeMetrics
  const edgeMetrics: Record<string, StressEdgeMetrics> = {};
  for (const de of directedEdges) {
    const rps = edgeRpsMap.get(de.edge.id) ?? 0;
    const edgeSpike = scenario.chaos?.latencySpikeEdgeIds?.[de.edge.id] ?? 0;
    const targetMetrics = nodeMetrics[de.to];
    const p95 = (targetMetrics?.p95LatencyMs ?? 0) + edgeSpike;
    const timeoutBreached = Boolean(
      de.sync && de.timeoutMs && de.timeoutMs > 0 && p95 > de.timeoutMs
    );
    const err =
      targetMetrics?.status === "killed"
        ? 100
        : timeoutBreached
          ? Math.max(targetMetrics?.errorRate ?? 0, 45)
          : (targetMetrics?.errorRate ?? 0);
    const status = rps > 0 || targetMetrics?.status === "killed"
      ? edgeStatus(err, p95, timeoutBreached)
      : "healthy";

    edgeMetrics[de.edge.id] = {
      edgeId: de.edge.id,
      from: de.from,
      to: de.to,
      kind: de.edge.kind as EdgeKind,
      sync: de.sync,
      rps: Math.round(rps * 10) / 10,
      p95LatencyMs: Math.round(p95 * 10) / 10,
      errorRate: Math.round(err * 10) / 10,
      timeoutBreached,
      timeoutMs: de.timeoutMs,
      status,
    };
  }

  // Rank bottlenecks (prefer root causes over pure upstream_cascade victims)
  const bottlenecks: StressBottleneck[] = [];
  for (const nm of Object.values(nodeMetrics)) {
    if (nm.status === "healthy") continue;
    const reasons = reasonsMap.get(nm.nodeId) ?? new Set<string>();
    const isPureCascade =
      reasons.has("upstream_cascade") &&
      !reasons.has("killed") &&
      !reasons.has("az_outage") &&
      !reasons.has("cold_start_thundering_herd") &&
      !reasons.has("hot_shard_skew") &&
      !reasons.has("write_heavy_bypass") &&
      !reasons.has("retry_storm") &&
      !reasons.has("queue_consumer_lag") &&
      !reasons.has("timeout_breach") &&
      nm.utilization < 0.95;

    if (isPureCascade) continue;

    const { causeCode, primaryCause } = classifyCause(reasons, nm.status === "killed");
    const cascadeNodeIds = (incoming.get(nm.nodeId) ?? [])
      .filter((de) => de.sync && nodeMetrics[de.from]?.reasons.includes("upstream_cascade"))
      .map((de) => de.from);

    bottlenecks.push({
      nodeId: nm.nodeId,
      nodeName: nm.name,
      kind: nm.kind,
      causeCode,
      primaryCause,
      utilization: nm.utilization,
      p95LatencyMs: nm.p95LatencyMs,
      errorRate: nm.errorRate,
      queueLagRps: nm.queueLagRps,
      cascadeNodeIds: Array.from(new Set(cascadeNodeIds)),
    });
  }

  const severityRank: Record<StressNodeStatus, number> = {
    killed: 4,
    critical: 3,
    degraded: 2,
    healthy: 1,
  };
  const causePriority: Record<StressBottleneckCause, number> = {
    killed: 8,
    cold_start: 7,
    hot_shard: 6,
    write_heavy: 5,
    retry_storm: 4,
    consumer_lag: 3,
    timeout_breach: 2,
    saturation: 1,
  };

  bottlenecks.sort((a, b) => {
    const sevDiff =
      severityRank[nodeMetrics[b.nodeId].status] - severityRank[nodeMetrics[a.nodeId].status];
    if (sevDiff !== 0) return sevDiff;
    const causeDiff = causePriority[b.causeCode] - causePriority[a.causeCode];
    if (causeDiff !== 0) return causeDiff;
    return b.utilization - a.utilization;
  });

  const firstBottleneck = bottlenecks[0] ?? null;

  let overallStatus: "healthy" | "degraded" | "critical" = "healthy";
  for (const nm of Object.values(nodeMetrics)) {
    if (nm.status === "killed" || nm.status === "critical") {
      overallStatus = "critical";
      break;
    }
    if (nm.status === "degraded") {
      overallStatus = "degraded";
    }
  }
  if (Object.values(edgeMetrics).some((em) => em.timeoutBreached)) {
    overallStatus = "critical";
  }

  const summary =
    overallStatus === "healthy"
      ? `System holds ${Math.round(targetRps)} RPS (max P95 ${Math.round(maxP95LatencyMs)} ms, 0% errors).`
      : firstBottleneck
        ? `First bottleneck: ${firstBottleneck.nodeName} — ${firstBottleneck.primaryCause}.`
        : `Degradation at ${Math.round(targetRps)} RPS (max P95 ${Math.round(maxP95LatencyMs)} ms, max err ${maxErrorRate.toFixed(1)}%).`;

  return {
    scenarioId: scenario.id,
    targetRps: Math.round(targetRps),
    overallStatus,
    maxErrorRate: Math.round(maxErrorRate * 10) / 10,
    maxP95LatencyMs: Math.round(maxP95LatencyMs * 10) / 10,
    nodeMetrics,
    edgeMetrics,
    firstBottleneck,
    bottlenecks,
    summary,
    educationalDisclaimer: EDUCATIONAL_LOAD_MODEL_DISCLAIMER,
  };
}

/**
 * Runs an accelerated 10-15 frame ramp-up curve and binary-searches the exact Breaking Point RPS.
 */
export function runStressRampUp(
  topology: Topology,
  scenario: StressScenario,
  options?: { frames?: number; maxRps?: number }
): StressRampUpResult {
  const frameCount = Math.max(10, Math.min(15, options?.frames ?? 12));
  const nodes = indexTopologyNodes(topology, scenario.profileOverrides, scenario.nodeMetaOverrides);
  const capacities = Array.from(nodes.values()).map((n) => n.effectiveCapacityRps);
  const minCapacity = capacities.length > 0 ? Math.min(...capacities) : 400;

  const autoMaxRps = Math.max(
    Math.round(scenario.targetRps * 2),
    Math.round(minCapacity * 3),
    1200
  );
  const maxRps =
    options?.maxRps && Number.isFinite(options.maxRps) && options.maxRps > 0
      ? Math.round(options.maxRps)
      : autoMaxRps;
  const minRps = Math.min(maxRps, Math.max(1, Math.min(50, Math.round(maxRps * 0.08)) || 1));

  const frames: StressRampUpFrame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const t = frameCount === 1 ? 1 : i / (frameCount - 1);
    // Gentle exponential curve so lower RPS gets fine resolution and spikes ramp cleanly
    const ratio = (Math.pow(2.4, t) - 1) / (2.4 - 1);
    const rps = Math.round(minRps + (maxRps - minRps) * ratio);
    const report = runStressTest(topology, { ...scenario, targetRps: rps });
    frames.push({ stepIndex: i, targetRps: rps, report });
  }

  let breakingPointRps: number | null = null;
  let firstBottleneckAtBreak: StressBottleneck | null = null;

  const firstCritIdx = frames.findIndex((f) => f.report.overallStatus === "critical");
  if (firstCritIdx !== -1) {
    // Binary search for a crisp breaking point integer
    let lo = firstCritIdx === 0 ? 1 : frames[firstCritIdx - 1].targetRps;
    let hi = frames[firstCritIdx].targetRps;
    if (firstCritIdx === 0) {
      const checkLow = runStressTest(topology, { ...scenario, targetRps: 1 });
      if (checkLow.overallStatus === "critical") {
        breakingPointRps = 0;
        firstBottleneckAtBreak = checkLow.firstBottleneck;
      }
    }
    if (breakingPointRps === null) {
      for (let step = 0; step < 5; step++) {
        const mid = Math.round((lo + hi) / 2);
        const probe = runStressTest(topology, { ...scenario, targetRps: mid });
        if (probe.overallStatus === "critical") {
          hi = mid;
          firstBottleneckAtBreak = probe.firstBottleneck;
        } else {
          lo = mid;
        }
      }
      breakingPointRps = hi;
      if (!firstBottleneckAtBreak) {
        firstBottleneckAtBreak = frames[firstCritIdx].report.firstBottleneck;
      }
    }
  }

  return {
    scenarioId: scenario.id,
    frames,
    breakingPointRps,
    firstBottleneckAtBreak,
  };
}

/**
 * Computes the estimated Breaking Point RPS for a topology/board using the default Entry-point Spike scenario.
 * Returns null if the topology is empty or does not break within the ceiling.
 */
export function computeBreakingPointRps(
  topology: Topology,
  board?: DraftOverlay | null
): number | null {
  if (topology.services.length === 0 && topology.containers.length === 0) {
    return null;
  }
  const profileOverrides = extractBoardSimProfiles(board);
  const edgeMetaOverrides = extractBoardEdgeMeta(board);
  const nodeMetaOverrides = extractBoardNodeMeta(board);
  const nodes = indexTopologyNodes(topology, profileOverrides, nodeMetaOverrides);
  const directedEdges = resolveDirectedEdges(topology, nodes, edgeMetaOverrides);
  const entryNodeIds = detectEntryNodeIds(nodes, directedEdges);
  const maxCap = Math.max(
    1200,
    ...Array.from(nodes.values()).map((n) => n.effectiveCapacityRps * 3)
  );
  const scenario: StressScenario = {
    id: "diff:breaking-point",
    name: "Baseline Entry Spike",
    description: "Automatic breaking-point benchmark for diff comparison",
    kind: "entry_spike",
    entryNodeIds,
    targetRps: Math.round(maxCap * 0.5),
    readWriteRatio: 0.8,
    coldStart: false,
    retryStormEnabled: true,
    chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
    profileOverrides,
    edgeMetaOverrides,
    nodeMetaOverrides,
  };
  return runStressRampUp(topology, scenario, { frames: 12, maxRps: Math.min(20000, maxCap) })
    .breakingPointRps;
}

export interface StressBreakingPointInfo {
  breakingRps: number | null;
  bottleneckName: string | null;
  bottleneckId: string | null;
  maxTestedRps: number;
}

/**
 * Deterministic binary search for the lowest RPS where the active stress scenario
 * enters "critical" overall status, returning the top bottleneck node.
 */
export function findStressBreakingPoint(
  topology: Topology,
  scenario: StressScenario
): StressBreakingPointInfo {
  if (topology.services.length === 0 && topology.containers.length === 0) {
    return { breakingRps: null, bottleneckName: null, bottleneckId: null, maxTestedRps: 0 };
  }
  const highStart = Math.max(5000, Math.round(Math.max(100, scenario.targetRps) * 10));
  const atHigh = runStressTest(topology, { ...scenario, targetRps: highStart });
  if (atHigh.overallStatus !== "critical") {
    return { breakingRps: null, bottleneckName: null, bottleneckId: null, maxTestedRps: highStart };
  }
  let low = 10;
  let high = highStart;
  let bestReport = atHigh;
  for (let i = 0; i < 10; i++) {
    const mid = Math.round((low + high) / 2);
    const r = runStressTest(topology, { ...scenario, targetRps: mid });
    if (r.overallStatus === "critical") {
      high = mid;
      bestReport = r;
    } else {
      low = mid;
    }
    if (high - low <= 10) break;
  }
  const top = bestReport.bottlenecks[0];
  return {
    breakingRps: high,
    bottleneckName: top?.nodeName ?? null,
    bottleneckId: top?.nodeId ?? null,
    maxTestedRps: highStart,
  };
}

function findLongestSyncChain(
  nodes: Map<string, NodeInfo>,
  directedEdges: DirectedEdge[]
): DirectedEdge[] {
  const syncOut = new Map<string, DirectedEdge[]>();
  for (const de of directedEdges) {
    if (!de.sync) continue;
    let list = syncOut.get(de.from);
    if (!list) {
      list = [];
      syncOut.set(de.from, list);
    }
    list.push(de);
  }

  let best: DirectedEdge[] = [];
  const dfs = (curr: string, visited: Set<string>, path: DirectedEdge[]) => {
    if (path.length > best.length) {
      best = [...path];
    }
    if (path.length >= 8) return;
    for (const de of syncOut.get(curr) ?? []) {
      if (visited.has(de.to)) continue;
      visited.add(de.to);
      path.push(de);
      dfs(de.to, visited, path);
      path.pop();
      visited.delete(de.to);
    }
  };

  for (const nodeId of nodes.keys()) {
    dfs(nodeId, new Set([nodeId]), []);
  }
  return best;
}

/**
 * Zero-AI deterministic scenario generator inspecting graph structure, heuristics,
 * sync chain depth, and blast radius.
 */
export function generateStressScenarios(
  topology: Topology,
  board?: DraftOverlay | null
): StressScenario[] {
  const profileOverrides = extractBoardSimProfiles(board);
  const edgeMetaOverrides = extractBoardEdgeMeta(board);
  const nodeMetaOverrides = extractBoardNodeMeta(board);
  const nodes = indexTopologyNodes(topology, profileOverrides, nodeMetaOverrides);
  const directedEdges = resolveDirectedEdges(topology, nodes, edgeMetaOverrides);
  const entryNodeIds = detectEntryNodeIds(nodes, directedEdges);

  if (nodes.size === 0) return [];

  const capacities = Array.from(nodes.values()).map((n) => n.effectiveCapacityRps);
  const minCap = Math.min(...capacities);
  const baseTargetRps = Math.max(400, Math.round(minCap * 1.4));

  const scenarios: StressScenario[] = [
    {
      id: "auto:entry-spike",
      name: "Entry-point Spike",
      description: "Traffic surge on entry services (80% reads / 20% writes).",
      kind: "entry_spike",
      entryNodeIds,
      targetRps: baseTargetRps,
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: true,
      chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
      profileOverrides,
      edgeMetaOverrides,
      nodeMetaOverrides,
    },
  ];

  // 2. Shared DB Contention (write-heavy!)
  const heuristics = analyzeClientHeuristics(topology);
  const sharedDbFinding = heuristics.find((f) => f.kind === "shared_db_table");
  if (sharedDbFinding) {
    const sharingServices = sharedDbFinding.nodeIds.filter((id) => nodes.get(id)?.isService);
    if (sharingServices.length >= 2) {
      scenarios.push({
        id: "auto:shared-db-contention",
        name: "Shared DB Contention",
        description: `Concurrent write-heavy load on services sharing a table (${sharedDbFinding.title}).`,
        kind: "shared_db_contention",
        entryNodeIds: sharingServices,
        targetRps: Math.max(350, Math.round(minCap * 1.2)),
        readWriteRatio: 0.3,
        coldStart: false,
        retryStormEnabled: true,
        chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
        profileOverrides,
        edgeMetaOverrides,
        nodeMetaOverrides,
      });
    }
  } else {
    // Fallback: any DB node with >= 2 incoming service edges
    const dbCallers = new Map<string, string[]>();
    for (const de of directedEdges) {
      if (nodes.get(de.to)?.isDb && nodes.get(de.from)?.isService) {
        const list = dbCallers.get(de.to) ?? [];
        if (!list.includes(de.from)) list.push(de.from);
        dbCallers.set(de.to, list);
      }
    }
    const contended = Array.from(dbCallers.entries()).find(([, callers]) => callers.length >= 2);
    if (contended) {
      scenarios.push({
        id: "auto:shared-db-contention",
        name: "Shared DB Contention",
        description: `Write-heavy load on shared DB ${nodes.get(contended[0])?.name ?? contended[0]}.`,
        kind: "shared_db_contention",
        entryNodeIds: contended[1],
        targetRps: Math.max(350, Math.round(minCap * 1.2)),
        readWriteRatio: 0.3,
        coldStart: false,
        retryStormEnabled: true,
        chaos: { killedNodeIds: [], latencySpikeNodeIds: {} },
        profileOverrides,
        edgeMetaOverrides,
        nodeMetaOverrides,
      });
    }
  }

  // 3. Deep Sync Chain
  const longestChain = findLongestSyncChain(nodes, directedEdges);
  if (longestChain.length >= 2) {
    const chainHead = longestChain[0].from;
    const chainLeaf = longestChain[longestChain.length - 1].to;
    scenarios.push({
      id: "auto:deep-sync-chain",
      name: `Deep Sync Chain (${longestChain.length} hops)`,
      description: `Cumulative P95 latency and timeout check along ${nodes.get(chainHead)?.name ?? chainHead} -> ${nodes.get(chainLeaf)?.name ?? chainLeaf}.`,
      kind: "deep_sync_chain",
      entryNodeIds: [chainHead],
      targetRps: Math.max(300, Math.round(minCap * 0.85)),
      readWriteRatio: 0.7,
      coldStart: false,
      retryStormEnabled: true,
      chaos: {
        killedNodeIds: [],
        latencySpikeNodeIds: { [chainLeaf]: 280 },
      },
      profileOverrides,
      edgeMetaOverrides,
      nodeMetaOverrides,
    });
  }

  // 4. Single Point of Failure (max blastRadius)
  let bestSpofId: string | null = null;
  let bestBlast = 0;
  for (const node of nodes.values()) {
    const count = computeBlastRadius(topology, node.id).totalImpactedCount;
    if (count > bestBlast) {
      bestBlast = count;
      bestSpofId = node.id;
    }
  }
  if (bestSpofId && bestBlast > 0) {
    const spofNode = nodes.get(bestSpofId)!;
    scenarios.push({
      id: "auto:spof-chaos",
      name: `SPOF Chaos: Kill ${spofNode.name}`,
      description: `Disable the node with the largest blast radius (${bestBlast} impacted nodes).`,
      kind: "spof_chaos",
      entryNodeIds,
      targetRps: Math.max(250, Math.round(minCap * 0.6)),
      readWriteRatio: 0.8,
      coldStart: false,
      retryStormEnabled: true,
      chaos: {
        killedNodeIds: [bestSpofId],
        latencySpikeNodeIds: {},
      },
      profileOverrides,
      edgeMetaOverrides,
      nodeMetaOverrides,
    });
  }

  return scenarios;
}
