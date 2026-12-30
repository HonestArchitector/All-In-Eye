import { cloneEdgeResiliencePolicy } from "./edgeResilience.ts";
import type {
  DraftContainer,
  DraftEdge,
  DraftNode,
  DraftOverlay,
  Team,
  TeamInteraction,
  TeamInteractionKind,
  TeamKind,
  Topology,
} from "./types.ts";

export interface UserObjectTemplate {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  containers: DraftContainer[];
  nodes: DraftNode[];
  edges: DraftEdge[];
}

export interface UserTeamTemplateMember {
  name: string;
  kind: TeamKind;
  description?: string;
  colorToken?: string;
  serviceNames: string[];
  resourceNames: string[];
}

export interface UserTeamTemplateInteraction {
  fromTeamName: string;
  toTeamName: string;
  kind: TeamInteractionKind;
  notes?: string;
}

export interface UserTeamTemplate {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  teams: UserTeamTemplateMember[];
  interactions: UserTeamTemplateInteraction[];
}

export const USER_OBJECT_TEMPLATES_KEY = "aie_user_object_templates_v1";
export const USER_TEAM_TEMPLATES_KEY = "aie_user_team_templates_v1";

function safeReadList<T>(key: string): T[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function safeWriteList<T>(key: string, list: T[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function makeTemplateId(prefix: string): string {
  return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function loadUserObjectTemplates(): UserObjectTemplate[] {
  return safeReadList<UserObjectTemplate>(USER_OBJECT_TEMPLATES_KEY);
}

export function saveUserObjectTemplate(tpl: UserObjectTemplate): UserObjectTemplate[] {
  const current = loadUserObjectTemplates();
  const next = [tpl, ...current.filter((item) => item.id !== tpl.id)];
  safeWriteList(USER_OBJECT_TEMPLATES_KEY, next);
  return next;
}

export function deleteUserObjectTemplate(id: string): UserObjectTemplate[] {
  const current = loadUserObjectTemplates();
  const next = current.filter((item) => item.id !== id);
  safeWriteList(USER_OBJECT_TEMPLATES_KEY, next);
  return next;
}

export function loadUserTeamTemplates(): UserTeamTemplate[] {
  return safeReadList<UserTeamTemplate>(USER_TEAM_TEMPLATES_KEY);
}

export function saveUserTeamTemplate(tpl: UserTeamTemplate): UserTeamTemplate[] {
  const current = loadUserTeamTemplates();
  const next = [tpl, ...current.filter((item) => item.id !== tpl.id)];
  safeWriteList(USER_TEAM_TEMPLATES_KEY, next);
  return next;
}

export function deleteUserTeamTemplate(id: string): UserTeamTemplate[] {
  const current = loadUserTeamTemplates();
  const next = current.filter((item) => item.id !== id);
  safeWriteList(USER_TEAM_TEMPLATES_KEY, next);
  return next;
}

function cloneDraftContainer(
  c: DraftContainer,
  overrides: Partial<DraftContainer>
): DraftContainer {
  const next: DraftContainer = { ...c, ...overrides };
  if (c.simProfile) {
    next.simProfile = { ...c.simProfile };
  }
  return next;
}

function cloneDraftNode(n: DraftNode, overrides: Partial<DraftNode>): DraftNode {
  const next: DraftNode = { ...n, ...overrides };
  if (n.simProfile) {
    next.simProfile = { ...n.simProfile };
  }
  return next;
}

function cloneDraftEdge(e: DraftEdge, overrides?: Partial<DraftEdge>): DraftEdge {
  const next: DraftEdge = { ...e, ...overrides };
  const sourceResilience =
    overrides && "resilience" in overrides ? overrides.resilience : e.resilience;
  const resilience = cloneEdgeResiliencePolicy(sourceResilience);
  if (resilience) {
    next.resilience = resilience;
  } else {
    delete next.resilience;
  }
  return next;
}

/**
 * Captures all manual draft containers, nodes, and internal edges from a board
 * as a reusable object template with coordinates normalized to (0, 0).
 */
export function captureObjectTemplateFromBoard(
  board: DraftOverlay,
  name: string,
  description?: string
): UserObjectTemplate | null {
  const trimmedName = name.trim();
  const rawContainers = board.addedContainers ?? [];
  const rawNodes = board.addedNodes ?? [];
  if (!trimmedName || (rawContainers.length === 0 && rawNodes.length === 0)) {
    return null;
  }

  let minX = Infinity;
  let minY = Infinity;
  for (const c of rawContainers) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
  }
  for (const n of rawNodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const validIds = new Set<string>([
    ...rawContainers.map((c) => c.id),
    ...rawNodes.map((n) => n.id),
  ]);

  const containers: DraftContainer[] = rawContainers.map((c) =>
    cloneDraftContainer(c, {
      x: Math.round(c.x - minX),
      y: Math.round(c.y - minY),
    })
  );
  const nodes: DraftNode[] = rawNodes.map((n) =>
    cloneDraftNode(n, {
      x: Math.round(n.x - minX),
      y: Math.round(n.y - minY),
    })
  );
  const edges: DraftEdge[] = (board.addedEdges ?? [])
    .filter((e) => validIds.has(e.from) && validIds.has(e.to))
    .map((e) => cloneDraftEdge(e));

  return {
    id: makeTemplateId("utpl-obj"),
    name: trimmedName,
    description:
      description?.trim() ||
      `${nodes.length} node${nodes.length === 1 ? "" : "s"}, ${containers.length} container${containers.length === 1 ? "" : "s"}, ${edges.length} edge${edges.length === 1 ? "" : "s"}`,
    createdAt: new Date().toISOString(),
    containers,
    nodes,
    edges,
  };
}

/**
 * Captures only the selected draft containers, selected draft nodes (plus any nodes
 * belonging to selected containers), and internal edges between them, normalized to (0, 0).
 */
export function captureObjectTemplateFromSelection(
  board: DraftOverlay,
  selectedNodeIds: Set<string>,
  selectedContainerIds: Set<string>,
  name: string,
  description?: string
): UserObjectTemplate | null {
  const trimmedName = name.trim();
  if (!trimmedName || (selectedNodeIds.size === 0 && selectedContainerIds.size === 0)) {
    return null;
  }

  const rawContainers = (board.addedContainers ?? []).filter((c) =>
    selectedContainerIds.has(c.id)
  );
  const rawNodes = (board.addedNodes ?? []).filter(
    (n) =>
      selectedNodeIds.has(n.id) ||
      Boolean(n.containerId && selectedContainerIds.has(n.containerId))
  );

  if (rawContainers.length === 0 && rawNodes.length === 0) {
    return null;
  }

  const validIds = new Set<string>([
    ...rawContainers.map((c) => c.id),
    ...rawNodes.map((n) => n.id),
  ]);

  let minX = Infinity;
  let minY = Infinity;
  for (const c of rawContainers) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
  }
  for (const n of rawNodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const containers: DraftContainer[] = rawContainers.map((c) =>
    cloneDraftContainer(c, {
      x: Math.round(c.x - minX),
      y: Math.round(c.y - minY),
    })
  );
  const nodes: DraftNode[] = rawNodes.map((n) =>
    cloneDraftNode(n, {
      containerId: n.containerId && selectedContainerIds.has(n.containerId) ? n.containerId : undefined,
      x: Math.round(n.x - minX),
      y: Math.round(n.y - minY),
    })
  );
  const edges: DraftEdge[] = (board.addedEdges ?? [])
    .filter((e) => validIds.has(e.from) && validIds.has(e.to))
    .map((e) => cloneDraftEdge(e));

  return {
    id: makeTemplateId("utpl-obj"),
    name: trimmedName,
    description:
      description?.trim() ||
      `${nodes.length} node${nodes.length === 1 ? "" : "s"}, ${containers.length} container${containers.length === 1 ? "" : "s"}, ${edges.length} edge${edges.length === 1 ? "" : "s"}`,
    createdAt: new Date().toISOString(),
    containers,
    nodes,
    edges,
  };
}

/**
 * Instantiates a saved object template at (originX, originY) with fresh remapped IDs
 * so multiple copies can coexist on the same board without collisions.
 */
export function instantiateObjectTemplate(
  tpl: UserObjectTemplate,
  originX: number,
  originY: number,
  suffix: string
): { containers: DraftContainer[]; nodes: DraftNode[]; edges: DraftEdge[] } {
  const idMap = new Map<string, string>();
  tpl.containers.forEach((c, idx) => {
    idMap.set(c.id, `draft:cont:tpl-${suffix}-${idx}`);
  });
  tpl.nodes.forEach((n, idx) => {
    idMap.set(n.id, `draft:node:tpl-${suffix}-${idx}`);
  });

  const containers: DraftContainer[] = tpl.containers.map((c) =>
    cloneDraftContainer(c, {
      id: idMap.get(c.id)!,
      x: Math.round(originX + c.x),
      y: Math.round(originY + c.y),
    })
  );

  const nodes: DraftNode[] = tpl.nodes.map((n) =>
    cloneDraftNode(n, {
      id: idMap.get(n.id)!,
      containerId: n.containerId ? idMap.get(n.containerId) : undefined,
      x: Math.round(originX + n.x),
      y: Math.round(originY + n.y),
    })
  );

  const edges: DraftEdge[] = tpl.edges
    .filter((e) => idMap.has(e.from) && idMap.has(e.to))
    .map((e, idx) =>
      cloneDraftEdge(e, {
        id: `draft:edge:tpl-${suffix}-${idx}`,
        from: idMap.get(e.from)!,
        to: idMap.get(e.to)!,
      })
    );

  return { containers, nodes, edges };
}

/**
 * Captures Team Topologies teams and interactions as a portable preset,
 * storing service & resource names (instead of board-specific IDs).
 */
export function captureTeamTemplateFromBoard(
  teams: Team[],
  interactions: TeamInteraction[],
  topology: Topology,
  name: string,
  description?: string
): UserTeamTemplate | null {
  const trimmedName = name.trim();
  if (!trimmedName || teams.length === 0) return null;

  const svcNameById = new Map<string, string>();
  for (const s of topology.services) {
    svcNameById.set(s.id, s.name);
  }
  const resNameById = new Map<string, string>();
  for (const c of topology.containers) {
    resNameById.set(c.id, c.name);
    for (const r of c.resources) {
      resNameById.set(r.id, r.name);
    }
  }
  const teamNameById = new Map<string, string>();
  for (const t of teams) {
    teamNameById.set(t.id, t.name);
  }

  const capturedTeams: UserTeamTemplateMember[] = teams.map((t) => ({
    name: t.name,
    kind: t.kind,
    description: t.description,
    colorToken: t.colorToken,
    serviceNames: (t.serviceIds ?? [])
      .map((id) => svcNameById.get(id))
      .filter((v): v is string => Boolean(v)),
    resourceNames: (t.resourceIds ?? [])
      .map((id) => resNameById.get(id))
      .filter((v): v is string => Boolean(v)),
  }));

  const capturedInteractions: UserTeamTemplateInteraction[] = [];
  for (const ti of interactions) {
    const fromTeamName = teamNameById.get(ti.fromTeamId);
    const toTeamName = teamNameById.get(ti.toTeamId);
    if (!fromTeamName || !toTeamName) continue;
    capturedInteractions.push({
      fromTeamName,
      toTeamName,
      kind: ti.kind,
      ...(ti.notes !== undefined ? { notes: ti.notes } : {}),
    });
  }

  return {
    id: makeTemplateId("utpl-team"),
    name: trimmedName,
    description:
      description?.trim() ||
      `${capturedTeams.length} team${capturedTeams.length === 1 ? "" : "s"}, ${capturedInteractions.length} interaction${capturedInteractions.length === 1 ? "" : "s"}`,
    createdAt: new Date().toISOString(),
    teams: capturedTeams,
    interactions: capturedInteractions,
  };
}

/**
 * Applies a saved Team Topologies preset onto a board, matching services and resources
 * by case-insensitive name, skipping teams that already exist by name, and remapping interactions.
 */
export function applyTeamTemplateToBoard(
  tpl: UserTeamTemplate,
  existingTeams: Team[],
  existingInteractions: TeamInteraction[],
  topology: Topology
): {
  teams: Team[];
  interactions: TeamInteraction[];
  addedTeams: number;
  matchedMembers: number;
} {
  const svcIdByName = new Map<string, string>();
  for (const s of topology.services) {
    const k = s.name.trim().toLowerCase();
    if (!svcIdByName.has(k)) svcIdByName.set(k, s.id);
  }
  const resIdByName = new Map<string, string>();
  for (const c of topology.containers) {
    const ck = c.name.trim().toLowerCase();
    if (!resIdByName.has(ck)) resIdByName.set(ck, c.id);
    for (const r of c.resources) {
      const rk = r.name.trim().toLowerCase();
      if (!resIdByName.has(rk)) resIdByName.set(rk, r.id);
    }
  }

  const nextTeams = [...existingTeams];
  const teamIdByName = new Map<string, string>();
  for (const t of nextTeams) {
    teamIdByName.set(t.name.trim().toLowerCase(), t.id);
  }

  let addedTeams = 0;
  let matchedMembers = 0;
  const nowSuffix = Date.now().toString(36);

  tpl.teams.forEach((member, idx) => {
    const key = member.name.trim().toLowerCase();
    if (!key) return;
    if (teamIdByName.has(key)) return;

    const serviceIds: string[] = [];
    for (const sn of member.serviceNames) {
      const matched = svcIdByName.get(sn.trim().toLowerCase());
      if (matched && !serviceIds.includes(matched)) {
        serviceIds.push(matched);
        matchedMembers += 1;
      }
    }
    const resourceIds: string[] = [];
    for (const rn of member.resourceNames) {
      const matched = resIdByName.get(rn.trim().toLowerCase());
      if (matched && !resourceIds.includes(matched)) {
        resourceIds.push(matched);
        matchedMembers += 1;
      }
    }

    const newId = `team:tpl-${nowSuffix}-${idx}`;
    nextTeams.push({
      id: newId,
      name: member.name,
      kind: member.kind,
      description: member.description,
      colorToken: member.colorToken,
      serviceIds,
      resourceIds: resourceIds.length > 0 ? resourceIds : undefined,
    });
    teamIdByName.set(key, newId);
    addedTeams += 1;
  });

  const existingIntKeys = new Set(
    existingInteractions.map((i) => `${i.fromTeamId}|${i.toTeamId}|${i.kind}`)
  );
  const nextInteractions = [...existingInteractions];
  tpl.interactions.forEach((ti, idx) => {
    const fromId = teamIdByName.get(ti.fromTeamName.trim().toLowerCase());
    const toId = teamIdByName.get(ti.toTeamName.trim().toLowerCase());
    if (!fromId || !toId || fromId === toId) return;
    const key = `${fromId}|${toId}|${ti.kind}`;
    if (existingIntKeys.has(key)) return;
    existingIntKeys.add(key);
    nextInteractions.push({
      id: `ti:tpl-${nowSuffix}-${idx}`,
      fromTeamId: fromId,
      toTeamId: toId,
      kind: ti.kind,
      notes: ti.notes,
    });
  });

  return {
    teams: nextTeams,
    interactions: nextInteractions,
    addedTeams,
    matchedMembers,
  };
}
