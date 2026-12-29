import { extractBoardEdgeMeta } from "./stressSimulator.ts";
import type {
  Container,
  CrossTeamCouplingFinding,
  CrossTeamSharedDbFinding,
  DraftOverlay,
  Edge,
  HeuristicFinding,
  Resource,
  Service,
  Team,
  TeamCognitiveLoad,
  TeamInteraction,
  TeamInteractionKind,
  TeamKind,
  TeamTopologiesFindings,
  Topology,
} from "./types.ts";

export interface TeamKindMeta {
  label: string;
  shortLabel: string;
  color: string;
  textColorLight: string;
  textColorDark: string;
  bg: string;
  border: string;
}

export const TEAM_KIND_META: Record<TeamKind, TeamKindMeta> = {
  "stream-aligned": {
    label: "Stream-Aligned",
    shortLabel: "Stream",
    color: "#2563eb",
    textColorLight: "#1d4ed8",
    textColorDark: "#93c5fd",
    bg: "rgba(37, 99, 235, 0.09)",
    border: "rgba(37, 99, 235, 0.65)",
  },
  platform: {
    label: "Platform",
    shortLabel: "Platform",
    color: "#059669",
    textColorLight: "#047857",
    textColorDark: "#6ee7b7",
    bg: "rgba(5, 150, 105, 0.09)",
    border: "rgba(5, 150, 105, 0.65)",
  },
  enabling: {
    label: "Enabling",
    shortLabel: "Enabling",
    color: "#7c3aed",
    textColorLight: "#6d28d9",
    textColorDark: "#c4b5fd",
    bg: "rgba(124, 58, 237, 0.09)",
    border: "rgba(124, 58, 237, 0.65)",
  },
  "complicated-subsystem": {
    label: "Complicated Subsystem",
    shortLabel: "Subsystem",
    color: "#b45309",
    textColorLight: "#92400e",
    textColorDark: "#fcd34d",
    bg: "rgba(180, 83, 9, 0.09)",
    border: "rgba(180, 83, 9, 0.65)",
  },
};

export interface TeamInteractionMeta {
  label: string;
  shortLabel: string;
  color: string;
  textColorLight: string;
  textColorDark: string;
  dashArray?: string;
}

export const TEAM_INTERACTION_META: Record<TeamInteractionKind, TeamInteractionMeta> = {
  collaboration: {
    label: "Collaboration",
    shortLabel: "Collab",
    color: "#b45309",
    textColorLight: "#92400e",
    textColorDark: "#fcd34d",
    dashArray: "6 4",
  },
  "x-as-a-service": {
    label: "X-as-a-Service",
    shortLabel: "XaaS",
    color: "#059669",
    textColorLight: "#047857",
    textColorDark: "#6ee7b7",
    dashArray: undefined,
  },
  facilitating: {
    label: "Facilitating",
    shortLabel: "Facilitating",
    color: "#7c3aed",
    textColorLight: "#6d28d9",
    textColorDark: "#c4b5fd",
    dashArray: "2 4",
  },
};

function slugifyOwner(owner: string): string {
  return owner
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unnamed";
}

/**
 * Derives Team Topologies entities from Service.owner metadata (populated by CODEOWNERS,
 * Backstage catalog-info.yaml, or K8s annotations) without mutating Service.owner or
 * duplicating teams that already exist by name or service assignment.
 */
export function deriveTeamsFromServiceOwners(
  topology: Topology,
  existingTeams: Team[] = []
): Team[] {
  const existingByName = new Set(existingTeams.map((t) => t.name.trim().toLowerCase()));
  const ownedServiceIds = new Set<string>();
  for (const t of existingTeams) {
    for (const sid of t.serviceIds) ownedServiceIds.add(sid);
  }

  const grouped = new Map<string, { displayName: string; serviceIds: string[] }>();
  for (const svc of topology.services) {
    const rawOwner = svc.owner?.trim();
    if (!rawOwner) continue;
    const key = rawOwner.toLowerCase();
    if (existingByName.has(key)) continue;
    if (ownedServiceIds.has(svc.id)) continue;

    const bucket = grouped.get(key) ?? { displayName: rawOwner, serviceIds: [] };
    if (!bucket.serviceIds.includes(svc.id)) {
      bucket.serviceIds.push(svc.id);
    }
    grouped.set(key, bucket);
  }

  const existingIds = new Set(existingTeams.map((t) => t.id));
  const derived: Team[] = [];
  for (const [key, bucket] of grouped) {
    let id = `team:owner:${slugifyOwner(key)}`;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `team:owner:${slugifyOwner(key)}-${suffix}`;
      suffix += 1;
    }
    existingIds.add(id);
    derived.push({
      id,
      name: bucket.displayName,
      description: "Derived from Service.owner metadata",
      kind: "stream-aligned",
      serviceIds: bucket.serviceIds.sort((a, b) => a.localeCompare(b)),
    });
  }

  return [...existingTeams, ...derived];
}

function isDbContainerKind(kind: Container["kind"]): boolean {
  return kind === "postgres" || kind === "mysql" || kind === "mongodb";
}

function isWriteLikeEdge(
  edge: Edge,
  svcId: string,
  resId: string
): boolean {
  const ops = edge.operations ?? [];
  for (const op of ops) {
    const u = op.toUpperCase();
    if (
      u.includes("INSERT") ||
      u.includes("UPDATE") ||
      u.includes("DELETE") ||
      u.includes("WRITE") ||
      u.includes("UPSERT") ||
      u.includes("SAVE")
    ) {
      return true;
    }
  }
  if (ops.length === 0) {
    if (edge.from === svcId && edge.to === resId && (edge.direction === "out" || edge.direction === "both")) {
      return true;
    }
    if (edge.to === svcId && edge.from === resId && (edge.direction === "in" || edge.direction === "both")) {
      return true;
    }
  }
  return false;
}

function isSyncEdge(edge: Edge, explicitSync?: boolean): boolean {
  if (explicitSync !== undefined) return explicitSync;
  return edge.kind !== "queue";
}

function findDeclaredInteraction(
  fromTeamId: string,
  toTeamId: string,
  interactions: TeamInteraction[]
): TeamInteraction | undefined {
  const directed = interactions.find(
    (ti) => ti.fromTeamId === fromTeamId && ti.toTeamId === toTeamId
  );
  if (directed) return directed;
  // Collaboration is symmetric by nature in Team Topologies.
  return interactions.find(
    (ti) =>
      ti.kind === "collaboration" &&
      ti.fromTeamId === toTeamId &&
      ti.toTeamId === fromTeamId
  );
}

/**
 * Deterministic Conway's Law and Team Topologies analyzer (Zero-AI).
 * Produces objective findings for:
 * - Cross-Team Shared Databases
 * - High Cross-Team Synchronous Coupling & Interaction Mode Mismatches
 * - Per-Team Cognitive Load counts (no subjective scores)
 */
export function analyzeTeamTopologies(
  topology: Topology,
  teams: Team[],
  interactions: TeamInteraction[] = [],
  board?: DraftOverlay
): TeamTopologiesFindings {
  const teamById = new Map<string, Team>();
  const serviceToTeamIds = new Map<string, string[]>();
  const resourceToTeamIds = new Map<string, string[]>();

  for (const team of teams) {
    teamById.set(team.id, team);
    for (const sid of team.serviceIds ?? []) {
      const list = serviceToTeamIds.get(sid) ?? [];
      if (!list.includes(team.id)) list.push(team.id);
      serviceToTeamIds.set(sid, list);
    }
    for (const rid of team.resourceIds ?? []) {
      const list = resourceToTeamIds.get(rid) ?? [];
      if (!list.includes(team.id)) list.push(team.id);
      resourceToTeamIds.set(rid, list);
    }
  }

  const serviceMap = new Map<string, Service>();
  for (const svc of topology.services) {
    serviceMap.set(svc.id, svc);
  }

  const resourceMap = new Map<string, Resource>();
  const containerByResource = new Map<string, Container>();
  for (const cont of topology.containers) {
    for (const res of cont.resources) {
      resourceMap.set(res.id, res);
      containerByResource.set(res.id, cont);
    }
  }

  const edgeMeta = extractBoardEdgeMeta(board);

  // -------------------------------------------------------------------------
  // 1. Cross-Team Shared Database detection
  // -------------------------------------------------------------------------
  interface DbAccessEntry {
    serviceIds: Set<string>;
    writerTeamIds: Set<string>;
    edgeIds: Set<string>;
  }
  const dbAccessByRes = new Map<string, DbAccessEntry>();

  for (const e of topology.edges) {
    let svcId = "";
    let resId = "";
    if (serviceMap.has(e.from) && resourceMap.has(e.to)) {
      svcId = e.from;
      resId = e.to;
    } else if (serviceMap.has(e.to) && resourceMap.has(e.from)) {
      svcId = e.to;
      resId = e.from;
    }
    if (!resId) continue;

    const res = resourceMap.get(resId)!;
    const cont = containerByResource.get(resId)!;
    const isDbRes = res.kind === "table" || res.kind === "database" || isDbContainerKind(cont.kind);
    if (!isDbRes) continue;

    const entry = dbAccessByRes.get(resId) ?? {
      serviceIds: new Set<string>(),
      writerTeamIds: new Set<string>(),
      edgeIds: new Set<string>(),
    };
    entry.serviceIds.add(svcId);
    entry.edgeIds.add(e.id);
    if (isWriteLikeEdge(e, svcId, resId)) {
      for (const tid of serviceToTeamIds.get(svcId) ?? []) {
        entry.writerTeamIds.add(tid);
      }
    }
    dbAccessByRes.set(resId, entry);
  }

  // Also include DB resources explicitly claimed by multiple teams even without edges.
  for (const [resId, ownerTeams] of resourceToTeamIds) {
    if (ownerTeams.length < 2) continue;
    const res = resourceMap.get(resId);
    const cont = containerByResource.get(resId);
    if (!res || !cont) continue;
    const isDbRes = res.kind === "table" || res.kind === "database" || isDbContainerKind(cont.kind);
    if (!isDbRes) continue;
    if (!dbAccessByRes.has(resId)) {
      dbAccessByRes.set(resId, {
        serviceIds: new Set<string>(),
        writerTeamIds: new Set<string>(),
        edgeIds: new Set<string>(),
      });
    }
  }

  const crossTeamSharedDbs: CrossTeamSharedDbFinding[] = [];
  const heuristicFindings: HeuristicFinding[] = [];

  for (const [resId, entry] of dbAccessByRes) {
    const res = resourceMap.get(resId)!;
    const cont = containerByResource.get(resId)!;
    const explicitOwnerTeams = resourceToTeamIds.get(resId) ?? [];

    // For container-level `database` nodes, only flag when accessed directly by >=2 services or dual-owned.
    if (res.kind === "database" && entry.serviceIds.size < 2 && explicitOwnerTeams.length < 2) continue;

    const distinctTeamIds = new Set<string>(explicitOwnerTeams);
    for (const sid of entry.serviceIds) {
      for (const tid of serviceToTeamIds.get(sid) ?? []) {
        distinctTeamIds.add(tid);
      }
    }

    if (distinctTeamIds.size < 2) continue;
    // Require genuine cross-team write contention or conflicting ownership (ignore pure read-only cross-team consumers).
    const writerOutsideSoleOwner =
      explicitOwnerTeams.length === 1 &&
      Array.from(entry.writerTeamIds).some((tid) => tid !== explicitOwnerTeams[0]);
    const hasCrossTeamWrite =
      entry.writerTeamIds.size >= 2 ||
      explicitOwnerTeams.length >= 2 ||
      writerOutsideSoleOwner;
    if (!hasCrossTeamWrite) continue;

    const teamIds = Array.from(distinctTeamIds).sort((a, b) => a.localeCompare(b));
    const teamNames = teamIds.map((id) => teamById.get(id)?.name ?? id);
    const serviceIds = Array.from(entry.serviceIds).sort((a, b) => a.localeCompare(b));
    const serviceNames = serviceIds.map((id) => serviceMap.get(id)?.name ?? id);
    const edgeIds = Array.from(entry.edgeIds);

    crossTeamSharedDbs.push({
      resourceId: resId,
      resourceName: res.name,
      containerName: cont.name,
      teamIds,
      teamNames,
      serviceIds,
      serviceNames,
      edgeIds,
    });

    heuristicFindings.push({
      id: `finding:cross_team_shared_db:${resId}`,
      kind: "cross_team_shared_db",
      title: `Cross-Team Shared DB: ${res.name}`,
      fact: `Resource "${res.name}" in ${cont.name} is shared across ${teamIds.length} teams (${teamNames.join(", ")}).`,
      confidence: 0.9,
      confidenceLevel: "high",
      evidence: [
        `Teams: ${teamNames.join(", ")}`,
        ...(serviceNames.length > 0 ? [`Services: ${serviceNames.join(", ")}`] : []),
      ],
      nodeIds: [resId, ...serviceIds],
      edgeIds,
    });
  }

  crossTeamSharedDbs.sort((a, b) => a.resourceName.localeCompare(b.resourceName));

  // -------------------------------------------------------------------------
  // 2. High Cross-Team Coupling & Interaction Mode Mismatch detection
  // -------------------------------------------------------------------------
  interface PairStats {
    fromTeamId: string;
    toTeamId: string;
    syncEdgeCount: number;
    totalEdgeCount: number;
    edgeIds: Set<string>;
  }
  const pairStats = new Map<string, PairStats>();

  // Track directional cross-team edge counts per team for Cognitive Load
  const outgoingDepsByTeam = new Map<string, number>();
  const incomingDepsByTeam = new Map<string, number>();
  const interactingTeamsByTeam = new Map<string, Set<string>>();

  const addInteracting = (a: string, b: string) => {
    const sA = interactingTeamsByTeam.get(a) ?? new Set<string>();
    sA.add(b);
    interactingTeamsByTeam.set(a, sA);
    const sB = interactingTeamsByTeam.get(b) ?? new Set<string>();
    sB.add(a);
    interactingTeamsByTeam.set(b, sB);
  };

  for (const e of topology.edges) {
    if (!serviceMap.has(e.from) || !serviceMap.has(e.to)) continue;
    const fromTeams = serviceToTeamIds.get(e.from) ?? [];
    const toTeams = serviceToTeamIds.get(e.to) ?? [];
    if (fromTeams.length === 0 || toTeams.length === 0) continue;

    const sync = isSyncEdge(e, edgeMeta[e.id]?.sync);

    for (const ft of fromTeams) {
      for (const tt of toTeams) {
        if (ft === tt) continue;
        const key = `${ft}->${tt}`;
        const stats = pairStats.get(key) ?? {
          fromTeamId: ft,
          toTeamId: tt,
          syncEdgeCount: 0,
          totalEdgeCount: 0,
          edgeIds: new Set<string>(),
        };
        if (!stats.edgeIds.has(e.id)) {
          stats.edgeIds.add(e.id);
          stats.totalEdgeCount += 1;
          if (sync) stats.syncEdgeCount += 1;
          outgoingDepsByTeam.set(ft, (outgoingDepsByTeam.get(ft) ?? 0) + 1);
          incomingDepsByTeam.set(tt, (incomingDepsByTeam.get(tt) ?? 0) + 1);
        }
        addInteracting(ft, tt);
        pairStats.set(key, stats);
      }
    }
  }

  for (const ti of interactions) {
    if (teamById.has(ti.fromTeamId) && teamById.has(ti.toTeamId) && ti.fromTeamId !== ti.toTeamId) {
      addInteracting(ti.fromTeamId, ti.toTeamId);
    }
  }

  const highCrossTeamCoupling: CrossTeamCouplingFinding[] = [];
  for (const stats of pairStats.values()) {
    const declared = findDeclaredInteraction(stats.fromTeamId, stats.toTeamId, interactions);
    let mismatchReason: string | undefined;

    if (stats.syncEdgeCount >= 1 && declared?.kind === "facilitating") {
      mismatchReason = "Facilitating interaction should not rely on runtime sync dependencies";
    } else if (stats.syncEdgeCount >= 3) {
      mismatchReason = `High synchronous coupling (${stats.syncEdgeCount} sync edges)`;
    } else if (stats.syncEdgeCount >= 2 && !declared) {
      mismatchReason = `Undeclared cross-team sync dependency (${stats.syncEdgeCount} edges)`;
    }

    if (!mismatchReason) continue;

    const fromTeamName = teamById.get(stats.fromTeamId)?.name ?? stats.fromTeamId;
    const toTeamName = teamById.get(stats.toTeamId)?.name ?? stats.toTeamId;
    const edgeIds = Array.from(stats.edgeIds);

    highCrossTeamCoupling.push({
      fromTeamId: stats.fromTeamId,
      toTeamId: stats.toTeamId,
      fromTeamName,
      toTeamName,
      syncEdgeCount: stats.syncEdgeCount,
      totalEdgeCount: stats.totalEdgeCount,
      declaredInteraction: declared?.kind,
      mismatchReason,
      edgeIds,
    });

    const nodeIds = Array.from(
      new Set([
        ...(teamById.get(stats.fromTeamId)?.serviceIds ?? []),
        ...(teamById.get(stats.toTeamId)?.serviceIds ?? []),
      ])
    );

    heuristicFindings.push({
      id: `finding:high_cross_team_coupling:${stats.fromTeamId}:${stats.toTeamId}`,
      kind: "high_cross_team_coupling",
      title: `Cross-Team Coupling: ${fromTeamName} → ${toTeamName}`,
      fact: `${mismatchReason}. (${stats.syncEdgeCount} sync / ${stats.totalEdgeCount} total edges).`,
      confidence: declared?.kind === "facilitating" ? 0.92 : 0.78,
      confidenceLevel: declared?.kind === "facilitating" ? "high" : "medium",
      evidence: [
        `Direction: ${fromTeamName} -> ${toTeamName}`,
        `Declared mode: ${declared?.kind ?? "none"}`,
        `Sync edges: ${stats.syncEdgeCount}, Total edges: ${stats.totalEdgeCount}`,
      ],
      nodeIds,
      edgeIds,
    });
  }

  highCrossTeamCoupling.sort((a, b) =>
    `${a.fromTeamName}->${a.toTeamName}`.localeCompare(`${b.fromTeamName}->${b.toTeamName}`)
  );

  // -------------------------------------------------------------------------
  // 3. Objective Cognitive Load counts per team
  // -------------------------------------------------------------------------
  const resourcesBySoleTeam = new Map<string, Set<string>>();
  for (const team of teams) {
    resourcesBySoleTeam.set(team.id, new Set<string>(team.resourceIds ?? []));
  }

  const resConnectedTeams = new Map<string, Set<string>>();
  for (const e of topology.edges) {
    let svcId = "";
    let resId = "";
    if (serviceMap.has(e.from) && resourceMap.has(e.to)) {
      svcId = e.from;
      resId = e.to;
    } else if (serviceMap.has(e.to) && resourceMap.has(e.from)) {
      svcId = e.to;
      resId = e.from;
    }
    if (!resId) continue;
    const tIds = serviceToTeamIds.get(svcId) ?? [];
    if (tIds.length === 0) continue;
    const set = resConnectedTeams.get(resId) ?? new Set<string>();
    for (const tid of tIds) set.add(tid);
    resConnectedTeams.set(resId, set);
  }

  for (const [resId, teamSet] of resConnectedTeams) {
    if (teamSet.size === 1) {
      const [onlyTeamId] = teamSet;
      resourcesBySoleTeam.get(onlyTeamId)?.add(resId);
    }
  }

  const cognitiveLoad: TeamCognitiveLoad[] = teams
    .map((team) => {
      const serviceCount = new Set((team.serviceIds ?? []).filter((sid) => serviceMap.has(sid))).size;
      const resourceCount = resourcesBySoleTeam.get(team.id)?.size ?? 0;
      const outgoingCrossTeamDeps = outgoingDepsByTeam.get(team.id) ?? 0;
      const incomingCrossTeamDeps = incomingDepsByTeam.get(team.id) ?? 0;
      const interactingTeamIds = Array.from(interactingTeamsByTeam.get(team.id) ?? []).sort((a, b) =>
        a.localeCompare(b)
      );
      return {
        teamId: team.id,
        teamName: team.name,
        kind: team.kind,
        serviceCount,
        resourceCount,
        outgoingCrossTeamDeps,
        incomingCrossTeamDeps,
        activeCrossTeamDeps: outgoingCrossTeamDeps + incomingCrossTeamDeps,
        interactingTeamIds,
      };
    })
    .sort((a, b) => a.teamName.localeCompare(b.teamName));

  const summary =
    teams.length === 0
      ? "No teams defined yet."
      : `${teams.length} team(s), ${crossTeamSharedDbs.length} cross-team shared DB(s), ${highCrossTeamCoupling.length} coupling issue(s).`;

  return {
    crossTeamSharedDbs,
    highCrossTeamCoupling,
    cognitiveLoad,
    heuristicFindings,
    summary,
  };
}

/**
 * Compact (~120-token) deterministic Markdown brief for optional AI/MCP workflows.
 */
export function formatTeamTopologiesBriefForAI(findings: TeamTopologiesFindings): string {
  const lines: string[] = [
    `# Team Topologies & Conway's Law Brief`,
    findings.summary,
  ];

  if (findings.crossTeamSharedDbs.length > 0) {
    lines.push("Cross-Team Shared DBs:");
    for (const db of findings.crossTeamSharedDbs) {
      lines.push(`- ${db.resourceName} (${db.containerName}): shared by [${db.teamNames.join(", ")}]`);
    }
  }

  if (findings.highCrossTeamCoupling.length > 0) {
    lines.push("High Cross-Team Coupling:");
    for (const c of findings.highCrossTeamCoupling) {
      lines.push(
        `- ${c.fromTeamName} -> ${c.toTeamName}: ${c.syncEdgeCount} sync / ${c.totalEdgeCount} total (mode=${c.declaredInteraction ?? "none"}) — ${c.mismatchReason}`
      );
    }
  }

  if (findings.cognitiveLoad.length > 0) {
    lines.push("Cognitive Load (objective counts):");
    for (const cl of findings.cognitiveLoad) {
      lines.push(
        `- ${cl.teamName} (${cl.kind}): ${cl.serviceCount} svcs, ${cl.resourceCount} res, ${cl.activeCrossTeamDeps} x-team deps`
      );
    }
  }

  return lines.join("\n");
}
