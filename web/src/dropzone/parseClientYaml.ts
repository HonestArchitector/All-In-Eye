import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseAllDocuments,
  type Document,
  type Node,
  type YAMLMap,
} from "yaml";
import type {
  Container,
  ContainerKind,
  Edge,
  EdgeKind,
  Service,
  ServiceCatalog,
  Topology,
} from "../domain/types.ts";
import { safeExternalUrl } from "../domain/url.ts";

export const MAX_YAML_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_YAML_DEPTH = 32;
export const MAX_YAML_NODES = 25_000;
export const MAX_YAML_ALIASES = 32;
export const MAX_YAML_EXPANDED_NODES = 50_000;
export const MAX_COMPOSE_DOCUMENTS = 1;
export const MAX_K8S_DOCUMENTS = 200;

const MAX_ERROR_MESSAGE_LEN = 300;
const DOC_MARKER_RE = /^---(?:\s|$)/gm;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TEXT_ENCODER = new TextEncoder();

const MANAGEMENT_UI_PATTERNS = [
  "kafka-ui",
  "kafdrop",
  "akhq",
  "redis-commander",
  "redisinsight",
  "pgadmin",
  "adminer",
  "mongo-express",
  "rabbitmq-management",
];

export interface DropzoneFileInput {
  name: string;
  content: string;
}

export interface DropzoneParseResult {
  topology: Topology;
  format: "compose" | "kubernetes" | "mixed";
  fileCount: number;
  parseMs: number;
}

interface GuardState {
  nodes: number;
  aliases: number;
  expandedNodes: number;
  totalDocs: number;
}

type AnchorMap = Map<string, Node>;

export function slugifyId(...parts: string[]): string {
  const cleaned: string[] = [];
  for (const p of parts) {
    const s = p.trim().toLowerCase().replaceAll(" ", "-");
    if (s) cleaned.push(s);
  }
  return cleaned.join(":");
}

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

function utf8ByteLength(input: string): number {
  return TEXT_ENCODER.encode(input).length;
}

function truncateError(msg: string): string {
  const firstLine = msg.split("\n")[0]?.trim() ?? "Invalid YAML";
  if (firstLine.length > MAX_ERROR_MESSAGE_LEN) {
    return `${firstLine.slice(0, MAX_ERROR_MESSAGE_LEN - 3)}...`;
  }
  return firstLine;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const v of values) {
    if (v && v.trim() !== "") return v.trim();
  }
  return "";
}

function stripBackstageUrlPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("url:")) {
    return trimmed.slice(4).trim();
  }
  return trimmed;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isManagementUi(needle: string): boolean {
  return MANAGEMENT_UI_PATTERNS.some((p) => needle.includes(p));
}

function envValueMatchesHost(rawValue: string, candidate: string): boolean {
  const val = rawValue.trim().toLowerCase();
  const cand = candidate.trim().toLowerCase();
  if (!val || !cand || cand.length < 2) return false;
  if (val === cand) return true;
  const escaped = escapeRegExp(cand);
  const dnsSuffix = "(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*";
  // Match URL authority (scheme://host or @host) or explicit host:port bounded by delimiters,
  // allowing optional DNS suffix labels (e.g. .svc, .svc.cluster.local).
  const urlAuthRe = new RegExp(`(?::\\/\\/|@)${escaped}${dnsSuffix}(?::\\d+)?(?:[/?#,;\\s]|$)`);
  if (urlAuthRe.test(val)) return true;
  const hostPortRe = new RegExp(`(?:^|[\\s,;=@/("'])${escaped}${dnsSuffix}:\\d+(?:[/?#,;\\s)"']|$)`);
  if (hostPortRe.test(val)) return true;
  return false;
}

function getNodeAnchor(node: unknown): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  if ("anchor" in node && typeof (node as { anchor?: unknown }).anchor === "string") {
    const anchor = (node as { anchor: string }).anchor;
    return anchor !== "" ? anchor : undefined;
  }
  return undefined;
}

/**
 * Walks a parsed YAML document AST without expanding aliases and enforces strict
 * depth, cumulative node, alias, expanded-node, cycle, nested-alias, and O(N) duplicate-key limits.
 * Returns a cached anchor map for safe O(1) alias lookups during field extraction.
 */
function validateDocumentAst(
  doc: Document,
  state: GuardState,
  fileName: string,
  docIndex: number
): AnchorMap {
  const visited = new Set<unknown>();
  const activeAnchors = new Set<string>();
  const anchorSizes = new Map<string, number>();
  const anchorMap: AnchorMap = new Map();

  const walk = (node: unknown, depth: number, insideAnchor: boolean): number => {
    if (node == null) return 0;
    if (typeof node === "object") {
      if (visited.has(node)) {
        throw new Error(`${fileName} (doc ${docIndex + 1}): YAML contains cyclic node reference`);
      }
      visited.add(node);
    }

    if (depth > MAX_YAML_DEPTH) {
      throw new Error(
        `${fileName} (doc ${docIndex + 1}): YAML exceeds maximum nesting depth of ${MAX_YAML_DEPTH}`
      );
    }

    state.nodes += 1;
    if (state.nodes > MAX_YAML_NODES) {
      throw new Error(
        `YAML payload exceeds maximum cumulative node count of ${MAX_YAML_NODES}`
      );
    }

    if (isAlias(node)) {
      state.aliases += 1;
      if (state.aliases > MAX_YAML_ALIASES) {
        throw new Error(
          `YAML payload exceeds maximum cumulative alias count of ${MAX_YAML_ALIASES}`
        );
      }
      if (insideAnchor) {
        throw new Error(
          `${fileName} (doc ${docIndex + 1}): YAML contains nested alias inside anchored subtree`
        );
      }
      const anchorName = node.source;
      if (!anchorName || activeAnchors.has(anchorName) || !anchorMap.has(anchorName)) {
        throw new Error(
          `${fileName} (doc ${docIndex + 1}): YAML contains circular or unresolved alias "*${anchorName ?? ""}"`
        );
      }
      const expanded = anchorSizes.get(anchorName) ?? 1;
      const safeExpanded = expanded > 0 ? expanded : 1;
      state.expandedNodes += safeExpanded;
      if (state.expandedNodes > MAX_YAML_EXPANDED_NODES) {
        throw new Error(
          `YAML payload exceeds maximum expanded node count of ${MAX_YAML_EXPANDED_NODES}`
        );
      }
      return safeExpanded;
    }

    state.expandedNodes += 1;
    if (state.expandedNodes > MAX_YAML_EXPANDED_NODES) {
      throw new Error(
        `YAML payload exceeds maximum expanded node count of ${MAX_YAML_EXPANDED_NODES}`
      );
    }

    const anchor = getNodeAnchor(node);
    const childInsideAnchor = insideAnchor || Boolean(anchor);
    if (anchor) {
      activeAnchors.add(anchor);
    }

    let subtreeNodes = 1;
    if (isMap(node)) {
      const seenKeys = new Set<string>();
      for (const pair of node.items) {
        if (isScalar(pair.key)) {
          const rawVal = pair.key.value;
          const sig = rawVal == null ? "null" : `${typeof rawVal}:${String(rawVal)}`;
          if (seenKeys.has(sig)) {
            throw new Error(
              `${fileName} (doc ${docIndex + 1}): duplicate YAML key "${rawVal == null ? "null" : String(rawVal)}"`
            );
          }
          seenKeys.add(sig);
        }
        subtreeNodes += walk(pair.key, depth + 1, childInsideAnchor);
        subtreeNodes += walk(pair.value, depth + 1, childInsideAnchor);
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        subtreeNodes += walk(item, depth + 1, childInsideAnchor);
      }
    }

    if (anchor) {
      activeAnchors.delete(anchor);
      anchorSizes.set(anchor, subtreeNodes);
      if (isMap(node) || isSeq(node) || isScalar(node)) {
        anchorMap.set(anchor, node);
      }
    }
    return subtreeNodes;
  };

  walk(doc.contents, 0, false);
  return anchorMap;
}

function resolveSafeNode(node: unknown, anchors: AnchorMap): Node | null {
  if (node == null) return null;
  if (isAlias(node)) {
    return anchors.get(node.source) ?? null;
  }
  if (isMap(node) || isSeq(node) || isScalar(node)) {
    return node;
  }
  return null;
}

function readScalarString(node: unknown, anchors: AnchorMap): string | undefined {
  const resolved = resolveSafeNode(node, anchors);
  if (!isScalar(resolved)) return undefined;
  const val = resolved.value;
  if (val == null) return undefined;
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean" || typeof val === "bigint") {
    return String(val);
  }
  return undefined;
}

function readScalarNumber(node: unknown, anchors: AnchorMap): number | undefined {
  const resolved = resolveSafeNode(node, anchors);
  if (!isScalar(resolved)) return undefined;
  const val = resolved.value;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function getMapValue(mapNode: YAMLMap | null, key: string, anchors: AnchorMap): Node | null {
  if (!mapNode || isForbiddenKey(key)) return null;
  for (const pair of mapNode.items) {
    const k = readScalarString(pair.key, anchors);
    if (k === key) {
      return resolveSafeNode(pair.value, anchors);
    }
  }
  return null;
}

function getMapEntries(mapNode: YAMLMap | null, anchors: AnchorMap): Array<[string, Node | null]> {
  if (!mapNode) return [];
  const entries: Array<[string, Node | null]> = [];
  for (const pair of mapNode.items) {
    const key = readScalarString(pair.key, anchors);
    if (!key || isForbiddenKey(key)) continue;
    entries.push([key, resolveSafeNode(pair.value, anchors)]);
  }
  return entries;
}

function readStringRecord(node: Node | null, anchors: AnchorMap): Map<string, string> {
  const map = new Map<string, string>();
  if (!node) return map;
  if (isMap(node)) {
    for (const [k, v] of getMapEntries(node, anchors)) {
      const s = readScalarString(v, anchors);
      if (s !== undefined) {
        map.set(k, s);
      }
    }
  } else if (isSeq(node)) {
    for (const item of node.items) {
      const s = readScalarString(item, anchors);
      if (!s) continue;
      const eqIdx = s.indexOf("=");
      if (eqIdx > 0) {
        const key = s.slice(0, eqIdx).trim();
        const val = s.slice(eqIdx + 1).trim();
        if (key && !isForbiddenKey(key)) {
          map.set(key, val);
        }
      }
    }
  }
  return map;
}

function readEnvValues(node: Node | null, anchors: AnchorMap): string[] {
  const values: string[] = [];
  if (!node) return values;
  if (isSeq(node)) {
    for (const item of node.items) {
      const s = readScalarString(item, anchors);
      if (!s) continue;
      const eqIdx = s.indexOf("=");
      if (eqIdx >= 0 && eqIdx + 1 < s.length) {
        values.push(s.slice(eqIdx + 1));
      }
    }
  } else if (isMap(node)) {
    for (const [, v] of getMapEntries(node, anchors)) {
      const s = readScalarString(v, anchors);
      if (s !== undefined) values.push(s);
    }
  }
  return values;
}

function detectComposeContainerKind(name: string, image: string): ContainerKind | null {
  const needle = `${image} ${name}`.toLowerCase();
  if (isManagementUi(needle)) return null;
  if (needle.includes("postgres") || needle.includes("postgis") || needle.includes("timescaledb")) {
    return "postgres";
  }
  if (needle.includes("mysql") || needle.includes("mariadb")) {
    return "mysql";
  }
  if (needle.includes("mongo")) {
    return "mongodb";
  }
  if (needle.includes("redis") || needle.includes("valkey") || needle.includes("keydb")) {
    return "redis";
  }
  if (needle.includes("kafka") || needle.includes("redpanda")) {
    return "kafka";
  }
  if (needle.includes("rabbit") || needle.includes("amqp")) {
    return "rabbitmq";
  }
  return null;
}

function detectK8sInfraKind(raw: string): ContainerKind | null {
  const lower = raw.toLowerCase();
  if (isManagementUi(lower)) return null;
  if (lower.includes("postgres")) return "postgres";
  if (lower.includes("mysql") || lower.includes("mariadb")) return "mysql";
  if (lower.includes("mongo")) return "mongodb";
  if (lower.includes("redis") || lower.includes("valkey")) return "redis";
  if (lower.includes("kafka") || lower.includes("redpanda")) return "kafka";
  if (lower.includes("rabbitmq")) return "rabbitmq";
  return null;
}

function isCanonicalContainerAlias(name: string, kind: ContainerKind): boolean {
  const lower = name.trim().toLowerCase();
  switch (kind) {
    case "postgres":
      return (
        lower === "postgres" ||
        lower === "postgresql" ||
        lower === "db" ||
        lower === "database" ||
        lower === "pg"
      );
    case "redis":
      return lower === "redis" || lower === "cache" || lower === "valkey" || lower === "keydb";
    case "kafka":
      return lower === "kafka" || lower === "redpanda" || lower === "broker";
    case "rabbitmq":
      return lower === "rabbitmq" || lower === "rabbit" || lower === "amqp";
    case "mysql":
      return lower === "mysql" || lower === "mariadb";
    case "mongodb":
      return lower === "mongo" || lower === "mongodb";
    default:
      return false;
  }
}

function canonicalContainerId(name: string, kind: ContainerKind, usedIds: Set<string>): string {
  const canonicalId = slugifyId("container", kind);
  if (isCanonicalContainerAlias(name, kind) && !usedIds.has(canonicalId)) {
    usedIds.add(canonicalId);
    return canonicalId;
  }
  return allocateUniqueId(slugifyId("container", name), usedIds);
}

function formatComposeContainerName(name: string, kind: ContainerKind): string {
  if (isCanonicalContainerAlias(name, kind)) {
    switch (kind) {
      case "postgres":
        return "PostgreSQL";
      case "redis":
        return "Redis";
      case "kafka":
        return "Kafka";
      case "rabbitmq":
        return "RabbitMQ";
      case "mysql":
        return "MySQL";
      case "mongodb":
        return "MongoDB";
      default:
        break;
    }
  }
  return name;
}

function displayK8sContainerName(kind: ContainerKind, fallback: string): string {
  switch (kind) {
    case "postgres":
      return "PostgreSQL";
    case "mysql":
      return "MySQL";
    case "mongodb":
      return "MongoDB";
    case "redis":
      return "Redis";
    case "kafka":
      return "Kafka";
    case "rabbitmq":
      return "RabbitMQ";
    default:
      return fallback;
  }
}

function edgeKindForContainer(kind: ContainerKind): EdgeKind {
  switch (kind) {
    case "postgres":
    case "mysql":
    case "mongodb":
      return "db";
    case "redis":
      return "cache";
    case "kafka":
    case "rabbitmq":
      return "queue";
    default:
      return "depends_on";
  }
}

function protocolForContainer(kind: ContainerKind): string {
  switch (kind) {
    case "postgres":
      return "PostgreSQL";
    case "mysql":
      return "MySQL";
    case "mongodb":
      return "MongoDB";
    case "redis":
      return "Redis";
    case "kafka":
      return "Kafka";
    case "rabbitmq":
      return "RabbitMQ";
    default:
      return "Dependency";
  }
}

interface ParsedBatch {
  services: Service[];
  containers: Container[];
  edges: Edge[];
}

function allocateUniqueId(baseId: string, usedIds: Set<string>, qualifier?: string): string {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  if (qualifier) {
    const qualified = slugifyId(baseId, qualifier);
    if (!usedIds.has(qualified)) {
      usedIds.add(qualified);
      return qualified;
    }
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${baseId}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

function addOrMergeEdge(
  edges: Map<string, Edge>,
  from: string,
  to: string,
  kind: EdgeKind,
  protocol: string,
  op: string,
  source: "compose" | "k8s"
): void {
  const id = slugifyId("edge", from, to);
  const existing = edges.get(id);
  if (existing) {
    existing.count += 1;
    if (op && (!existing.operations || !existing.operations.includes(op))) {
      existing.operations = [...(existing.operations ?? []), op];
    }
    return;
  }
  const edge: Edge = {
    id,
    from,
    to,
    kind,
    protocol,
    direction: "out",
    count: 1,
    source,
  };
  if (op) {
    edge.operations = [op];
  }
  edges.set(id, edge);
}

/**
 * Parses a validated single-document Docker Compose AST into services, containers, and edges.
 */
export function parseComposeClient(
  doc: Document,
  fallbackName = "docker-compose.yml",
  anchors: AnchorMap = new Map()
): ParsedBatch {
  const root = resolveSafeNode(doc.contents, anchors);
  if (!isMap(root)) {
    throw new Error(`${fallbackName}: Docker Compose file must be a YAML mapping`);
  }

  const servicesNode = getMapValue(root, "services", anchors);
  if (!isMap(servicesNode)) {
    throw new Error(`${fallbackName}: Docker Compose file contains no services mapping`);
  }

  const serviceEntries = getMapEntries(servicesNode, anchors);
  if (serviceEntries.length === 0) {
    throw new Error(`${fallbackName}: Docker Compose file contains no services`);
  }

  serviceEntries.sort((a, b) => a[0].localeCompare(b[0]));
  const allNames = serviceEntries.map(([name]) => name);
  const now = new Date().toISOString();

  const usedIds = new Set<string>();
  const containerByName = new Map<string, Container>();
  const serviceByName = new Map<string, Service>();
  const defByName = new Map<string, YAMLMap>();
  const services: Service[] = [];
  const containers: Container[] = [];
  const edges = new Map<string, Edge>();

  const pendingContainers: Array<{ name: string; kind: ContainerKind }> = [];

  for (const [name, rawDef] of serviceEntries) {
    const def = isMap(rawDef) ? rawDef : null;
    if (def) defByName.set(name, def);

    const image = def ? (readScalarString(getMapValue(def, "image", anchors), anchors) ?? "") : "";
    const labels = def
      ? readStringRecord(getMapValue(def, "labels", anchors), anchors)
      : new Map<string, string>();
    const kind = detectComposeContainerKind(name, image);

    if (kind) {
      pendingContainers.push({ name, kind });
    } else {
      const owner = firstNonEmpty(
        labels.get("aine.dev/owner"),
        labels.get("owner"),
        labels.get("team"),
        labels.get("com.aine.owner"),
        labels.get("org.opencontainers.image.authors"),
        labels.get("app.kubernetes.io/part-of")
      );
      const domain = firstNonEmpty(
        labels.get("aine.dev/domain"),
        labels.get("domain"),
        labels.get("app.kubernetes.io/part-of")
      );
      const svc: Service = {
        id: allocateUniqueId(slugifyId("svc", name), usedIds),
        name,
        owner: owner || undefined,
        domain: domain || undefined,
        health: "Healthy",
        source: "compose",
        hasSnapshot: false,
        lastSeen: now,
      };
      serviceByName.set(name, svc);
      services.push(svc);
    }
  }

  // Claim exact canonical kind matches first (e.g. "postgres" before "db").
  const resolvedContainerIds = new Map<string, string>();
  for (const pc of pendingContainers) {
    if (slugifyId("container", pc.name) === slugifyId("container", pc.kind)) {
      resolvedContainerIds.set(pc.name, canonicalContainerId(pc.name, pc.kind, usedIds));
    }
  }
  for (const pc of pendingContainers) {
    const id = resolvedContainerIds.get(pc.name) ?? canonicalContainerId(pc.name, pc.kind, usedIds);
    const container: Container = {
      id,
      name: formatComposeContainerName(pc.name, pc.kind),
      kind: pc.kind,
      resources: [],
    };
    containerByName.set(pc.name, container);
    containers.push(container);
  }

  for (const name of allNames) {
    const svc = serviceByName.get(name);
    if (!svc) continue;
    const def = defByName.get(name);
    if (!def) continue;

    const targets = new Set<string>();
    const dependsOn = getMapValue(def, "depends_on", anchors);
    if (isSeq(dependsOn)) {
      for (const item of dependsOn.items) {
        const s = readScalarString(item, anchors);
        if (s && s !== name && !isForbiddenKey(s)) targets.add(s);
      }
    } else if (isMap(dependsOn)) {
      for (const [k] of getMapEntries(dependsOn, anchors)) {
        if (k !== name) targets.add(k);
      }
    }

    const envValues = readEnvValues(getMapValue(def, "environment", anchors), anchors);
    for (const val of envValues) {
      for (const candidate of allNames) {
        if (candidate === name) continue;
        if (envValueMatchesHost(val, candidate)) {
          targets.add(candidate);
        }
      }
    }

    const sortedTargets = Array.from(targets).sort((a, b) => a.localeCompare(b));
    for (const targetName of sortedTargets) {
      const targetContainer = containerByName.get(targetName);
      if (targetContainer) {
        addOrMergeEdge(
          edges,
          svc.id,
          targetContainer.id,
          edgeKindForContainer(targetContainer.kind),
          protocolForContainer(targetContainer.kind),
          "",
          "compose"
        );
        continue;
      }
      const targetSvc = serviceByName.get(targetName);
      if (targetSvc) {
        addOrMergeEdge(edges, svc.id, targetSvc.id, "http", "HTTP/REST", "", "compose");
      }
    }
  }

  return {
    services,
    containers,
    edges: Array.from(edges.values()),
  };
}

interface K8sParsedEnv {
  name: string;
  value: string;
}

interface K8sManifest {
  kind: string;
  name: string;
  namespace: string;
  labels: Map<string, string>;
  annotations: Map<string, string>;
  replicas?: number;
  hasStatus: boolean;
  readyReplicas?: number;
  containers: Array<{ name: string; image: string; env: K8sParsedEnv[] }>;
  ingressRoutes: Array<{ host: string; path: string; serviceName: string }>;
}

function readSingleK8sObject(root: YAMLMap, anchors: AnchorMap, fallbackKind = ""): K8sManifest | null {
  const kind = firstNonEmpty(
    readScalarString(getMapValue(root, "kind", anchors), anchors),
    fallbackKind
  );
  const metadata = getMapValue(root, "metadata", anchors);
  if (!isMap(metadata)) return null;

  const rawName = readScalarString(getMapValue(metadata, "name", anchors), anchors)?.trim() ?? "";
  if (!kind || !rawName || isForbiddenKey(rawName)) return null;

  const rawNamespace =
    readScalarString(getMapValue(metadata, "namespace", anchors), anchors)?.trim() ?? "";
  const namespace = isForbiddenKey(rawNamespace) ? "" : rawNamespace;
  const labels = readStringRecord(getMapValue(metadata, "labels", anchors), anchors);
  const annotations = readStringRecord(getMapValue(metadata, "annotations", anchors), anchors);

  const specNode = getMapValue(root, "spec", anchors);
  const spec = isMap(specNode) ? specNode : null;
  const statusNode = getMapValue(root, "status", anchors);
  const status = isMap(statusNode) ? statusNode : null;

  const replicas = spec ? readScalarNumber(getMapValue(spec, "replicas", anchors), anchors) : undefined;
  const readyReplicas = status
    ? readScalarNumber(getMapValue(status, "readyReplicas", anchors), anchors)
    : undefined;

  const containers: K8sManifest["containers"] = [];
  if (spec) {
    const template = getMapValue(spec, "template", anchors);
    const templateSpec = isMap(template) ? getMapValue(template, "spec", anchors) : null;
    const containerSeq = isMap(templateSpec) ? getMapValue(templateSpec, "containers", anchors) : null;
    if (isSeq(containerSeq)) {
      for (const item of containerSeq.items) {
        const cMap = resolveSafeNode(item, anchors);
        if (!isMap(cMap)) continue;
        const cName = readScalarString(getMapValue(cMap, "name", anchors), anchors) ?? "";
        const cImage = readScalarString(getMapValue(cMap, "image", anchors), anchors) ?? "";
        const envSeq = getMapValue(cMap, "env", anchors);
        const env: K8sParsedEnv[] = [];
        if (isSeq(envSeq)) {
          for (const envItem of envSeq.items) {
            const eMap = resolveSafeNode(envItem, anchors);
            if (!isMap(eMap)) continue;
            const eName = readScalarString(getMapValue(eMap, "name", anchors), anchors)?.trim() ?? "";
            const eValue = readScalarString(getMapValue(eMap, "value", anchors), anchors) ?? "";
            if (eName && !isForbiddenKey(eName)) env.push({ name: eName, value: eValue });
          }
        }
        containers.push({ name: cName, image: cImage, env });
      }
    }
  }

  const ingressRoutes: K8sManifest["ingressRoutes"] = [];
  if (spec && kind.toLowerCase() === "ingress") {
    const rules = getMapValue(spec, "rules", anchors);
    if (isSeq(rules)) {
      for (const ruleItem of rules.items) {
        const ruleMap = resolveSafeNode(ruleItem, anchors);
        if (!isMap(ruleMap)) continue;
        const host = readScalarString(getMapValue(ruleMap, "host", anchors), anchors) ?? "";
        const httpMap = getMapValue(ruleMap, "http", anchors);
        const paths = isMap(httpMap) ? getMapValue(httpMap, "paths", anchors) : null;
        if (!isSeq(paths)) continue;
        for (const pathItem of paths.items) {
          const pMap = resolveSafeNode(pathItem, anchors);
          if (!isMap(pMap)) continue;
          const path = readScalarString(getMapValue(pMap, "path", anchors), anchors) ?? "/";
          const backend = getMapValue(pMap, "backend", anchors);
          const svcRef = isMap(backend) ? getMapValue(backend, "service", anchors) : null;
          const svcName = isMap(svcRef)
            ? (readScalarString(getMapValue(svcRef, "name", anchors), anchors)?.trim() ?? "")
            : "";
          if (svcName && !isForbiddenKey(svcName)) {
            ingressRoutes.push({ host, path, serviceName: svcName });
          }
        }
      }
    }
  }

  return {
    kind,
    name: rawName,
    namespace,
    labels,
    annotations,
    replicas,
    hasStatus: Boolean(status),
    readyReplicas,
    containers,
    ingressRoutes,
  };
}

function readK8sManifests(doc: Document, anchors: AnchorMap): K8sManifest[] {
  const root = resolveSafeNode(doc.contents, anchors);
  if (!isMap(root)) return [];

  const kind = readScalarString(getMapValue(root, "kind", anchors), anchors)?.trim() ?? "";
  if (kind.toLowerCase().endsWith("list")) {
    const itemKind = kind.slice(0, -4);
    const itemsNode = getMapValue(root, "items", anchors);
    if (!isSeq(itemsNode)) return [];
    const list: K8sManifest[] = [];
    for (const entry of itemsNode.items) {
      const entryMap = resolveSafeNode(entry, anchors);
      if (!isMap(entryMap)) continue;
      const manifest = readSingleK8sObject(entryMap, anchors, itemKind === "" ? "" : itemKind);
      if (manifest) list.push(manifest);
    }
    return list;
  }

  const single = readSingleK8sObject(root, anchors);
  return single ? [single] : [];
}

function lookupK8sNodeId(
  name: string,
  namespace: string,
  scopedNodeId: Map<string, string>,
  fallbackNodeId: Map<string, string>
): string | undefined {
  const lower = name.toLowerCase();
  const scopedKey = `${namespace.toLowerCase()}/${lower}`;
  return scopedNodeId.get(scopedKey) ?? fallbackNodeId.get(lower);
}

/**
 * Parses validated Kubernetes YAML documents (Deployments, StatefulSets, Services, Ingresses, and Lists)
 * into services, containers, and edges.
 */
export function parseK8sClient(docs: Document[], anchorMaps?: AnchorMap[]): ParsedBatch {
  const manifests: K8sManifest[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    const anchors = anchorMaps?.[i] ?? new Map();
    manifests.push(...readK8sManifests(docs[i], anchors));
  }
  if (manifests.length === 0) {
    throw new Error("No valid Kubernetes manifests found");
  }

  const now = new Date().toISOString();
  const usedIds = new Set<string>();
  const services = new Map<string, Service>();
  const containers = new Map<string, Container>();
  const edges = new Map<string, Edge>();
  const scopedNodeId = new Map<string, string>();
  const fallbackNodeId = new Map<string, string>();
  const nodeKind = new Map<string, ContainerKind>();
  const nameCandidates = new Set<string>();
  const workloadEnvs = new Map<string, { namespace: string; envs: K8sParsedEnv[] }>();

  // Pass 1: Deployments and StatefulSets
  for (const obj of manifests) {
    const kind = obj.kind.toLowerCase();
    if (kind !== "deployment" && kind !== "statefulset") continue;

    let infraKind: ContainerKind | null = null;
    const allEnv: K8sParsedEnv[] = [];
    for (const c of obj.containers) {
      const detected = detectK8sInfraKind(c.image);
      if (detected) infraKind = detected;
      allEnv.push(...c.env);
    }
    if (!infraKind) {
      infraKind = detectK8sInfraKind(obj.name);
    }

    const nsKey = `${obj.namespace.toLowerCase()}/${obj.name.toLowerCase()}`;
    if (infraKind) {
      const cId = slugifyId("container", infraKind);
      usedIds.add(cId);
      containers.set(cId, {
        id: cId,
        name: displayK8sContainerName(infraKind, obj.name),
        kind: infraKind,
        resources: [],
      });
      scopedNodeId.set(nsKey, cId);
      fallbackNodeId.set(obj.name.toLowerCase(), cId);
      nodeKind.set(cId, infraKind);
      nameCandidates.add(obj.name.toLowerCase());
      continue;
    }

    const svcId = allocateUniqueId(slugifyId("svc", obj.name), usedIds, obj.namespace || undefined);
    const owner = firstNonEmpty(
      obj.annotations.get("aine.dev/owner"),
      obj.labels.get("aine.dev/owner"),
      obj.labels.get("owner"),
      obj.labels.get("team"),
      obj.labels.get("app.kubernetes.io/part-of"),
      obj.namespace
    );
    const domain = firstNonEmpty(
      obj.annotations.get("aine.dev/domain"),
      obj.labels.get("aine.dev/domain"),
      obj.namespace
    );

    let health = "Healthy";
    if (
      obj.replicas !== undefined &&
      obj.replicas > 0 &&
      obj.hasStatus &&
      obj.readyReplicas !== undefined &&
      obj.readyReplicas < obj.replicas
    ) {
      health = "Degraded";
    }

    let catalog: ServiceCatalog | undefined;
    if (obj.annotations.size > 0) {
      const description = obj.annotations.get("aine.dev/description") || undefined;
      const tier = obj.annotations.get("aine.dev/tier") || undefined;
      const repoUrl =
        safeExternalUrl(
          stripBackstageUrlPrefix(
            firstNonEmpty(
              obj.annotations.get("aine.dev/repo"),
              obj.annotations.get("backstage.io/source-location")
            )
          )
        ) ?? undefined;
      const runbookUrl = safeExternalUrl(obj.annotations.get("aine.dev/runbook")) ?? undefined;
      const dashboardUrl = safeExternalUrl(obj.annotations.get("aine.dev/dashboard")) ?? undefined;
      const onCall = obj.annotations.get("aine.dev/oncall") || undefined;
      if (description || tier || repoUrl || runbookUrl || dashboardUrl || onCall) {
        catalog = {
          description,
          tier,
          repoUrl,
          runbookUrl,
          dashboardUrl,
          onCall,
        };
      }
    }

    services.set(svcId, {
      id: svcId,
      name: obj.name,
      owner: owner || undefined,
      domain: domain || undefined,
      health,
      catalog,
      source: "k8s",
      hasSnapshot: false,
      lastSeen: now,
    });
    scopedNodeId.set(nsKey, svcId);
    if (!fallbackNodeId.has(obj.name.toLowerCase())) {
      fallbackNodeId.set(obj.name.toLowerCase(), svcId);
    }
    nameCandidates.add(obj.name.toLowerCase());
    workloadEnvs.set(svcId, { namespace: obj.namespace, envs: allEnv });
  }

  // Pass 2: Standalone Services
  for (const obj of manifests) {
    if (obj.kind.toLowerCase() !== "service") continue;
    const lower = obj.name.toLowerCase();
    const nsKey = `${obj.namespace.toLowerCase()}/${lower}`;
    if (lower === "kubernetes" || scopedNodeId.has(nsKey)) continue;

    const infraKind = detectK8sInfraKind(obj.name);
    if (infraKind) {
      const cId = slugifyId("container", infraKind);
      usedIds.add(cId);
      containers.set(cId, {
        id: cId,
        name: displayK8sContainerName(infraKind, obj.name),
        kind: infraKind,
        resources: [],
      });
      scopedNodeId.set(nsKey, cId);
      fallbackNodeId.set(lower, cId);
      nodeKind.set(cId, infraKind);
      nameCandidates.add(lower);
    } else {
      const svcId = allocateUniqueId(slugifyId("svc", obj.name), usedIds, obj.namespace || undefined);
      const svcOwner = firstNonEmpty(
        obj.annotations.get("aine.dev/owner"),
        obj.labels.get("aine.dev/owner"),
        obj.labels.get("owner"),
        obj.labels.get("team"),
        obj.labels.get("com.aine.owner"),
        obj.labels.get("org.opencontainers.image.authors"),
        obj.labels.get("app.kubernetes.io/part-of"),
        obj.namespace
      );
      services.set(svcId, {
        id: svcId,
        name: obj.name,
        owner: svcOwner || undefined,
        domain: firstNonEmpty(
          obj.annotations.get("aine.dev/domain"),
          obj.labels.get("aine.dev/domain"),
          obj.namespace
        ) || undefined,
        health: "Healthy",
        source: "k8s",
        hasSnapshot: false,
        lastSeen: now,
      });
      scopedNodeId.set(nsKey, svcId);
      if (!fallbackNodeId.has(lower)) {
        fallbackNodeId.set(lower, svcId);
      }
      nameCandidates.add(lower);
    }
  }

  // Pass 3: Environment variable references (strict URL/delimiter boundary matching)
  const candidates = Array.from(nameCandidates);
  for (const [svcId, { namespace, envs }] of workloadEnvs) {
    for (const ev of envs) {
      if (!ev.value.trim()) continue;
      for (const targetName of candidates) {
        if (targetName.length < 3) continue;
        const targetId = lookupK8sNodeId(targetName, namespace, scopedNodeId, fallbackNodeId);
        if (!targetId || targetId === svcId) continue;
        if (!envValueMatchesHost(ev.value, targetName)) continue;

        const cKind = nodeKind.get(targetId);
        const edgeKind: EdgeKind = cKind ? edgeKindForContainer(cKind) : "http";
        const proto = cKind ? protocolForContainer(cKind) : "HTTP/REST";
        const opLabel = cKind ? "" : ev.name;
        addOrMergeEdge(edges, svcId, targetId, edgeKind, proto, opLabel, "k8s");
      }
    }
  }

  // Pass 4: Ingress routes -> backend services
  for (const obj of manifests) {
    if (obj.kind.toLowerCase() !== "ingress") continue;
    const ingId = allocateUniqueId(
      slugifyId("svc", `ingress-${obj.name}`),
      usedIds,
      obj.namespace || undefined
    );
    let hasTarget = false;
    for (const route of obj.ingressRoutes) {
      const targetLower = route.serviceName.toLowerCase();
      let targetId = lookupK8sNodeId(targetLower, obj.namespace, scopedNodeId, fallbackNodeId);
      if (!targetId) {
        targetId = allocateUniqueId(
          slugifyId("svc", route.serviceName),
          usedIds,
          obj.namespace || undefined
        );
        services.set(targetId, {
          id: targetId,
          name: route.serviceName,
          owner: obj.namespace || undefined,
          health: "Healthy",
          source: "k8s",
          hasSnapshot: false,
          lastSeen: now,
        });
        scopedNodeId.set(`${obj.namespace.toLowerCase()}/${targetLower}`, targetId);
        if (!fallbackNodeId.has(targetLower)) {
          fallbackNodeId.set(targetLower, targetId);
        }
      }
      hasTarget = true;
      const op = route.host ? `${route.host}${route.path || "/"}` : route.path || "/";
      addOrMergeEdge(edges, ingId, targetId, "http", "Ingress/HTTP", op, "k8s");
    }
    if (hasTarget) {
      services.set(ingId, {
        id: ingId,
        name: `Ingress: ${obj.name}`,
        owner: obj.namespace || undefined,
        domain: firstNonEmpty(
          obj.annotations.get("aine.dev/domain"),
          obj.labels.get("aine.dev/domain"),
          obj.namespace
        ) || undefined,
        health: "Healthy",
        source: "k8s",
        hasSnapshot: false,
        lastSeen: now,
      });
    }
  }

  return {
    services: Array.from(services.values()),
    containers: Array.from(containers.values()),
    edges: Array.from(edges.values()),
  };
}

function detectFileFormat(docs: Document[], anchorMaps: AnchorMap[]): "compose" | "kubernetes" {
  for (let i = 0; i < docs.length; i += 1) {
    const anchors = anchorMaps[i];
    const root = resolveSafeNode(docs[i].contents, anchors);
    if (!isMap(root)) continue;
    const kind = readScalarString(getMapValue(root, "kind", anchors), anchors)?.trim();
    const meta = getMapValue(root, "metadata", anchors);
    if (kind && (isMap(meta) || kind.toLowerCase().endsWith("list"))) {
      return "kubernetes";
    }
  }
  for (let i = 0; i < docs.length; i += 1) {
    const anchors = anchorMaps[i];
    const root = resolveSafeNode(docs[i].contents, anchors);
    if (!isMap(root)) continue;
    if (isMap(getMapValue(root, "services", anchors))) {
      return "compose";
    }
  }
  throw new Error(
    "Unrecognized YAML format. Expected Docker Compose (services:) or Kubernetes manifests (kind: + metadata:)."
  );
}

/**
 * Safely parses one or more Docker Compose or Kubernetes YAML files entirely client-side
 * with strict resource limits and zero prototype pollution.
 */
export function parseClientYamlFiles(files: DropzoneFileInput[]): DropzoneParseResult {
  const startedAt = performance.now();
  if (files.length === 0) {
    throw new Error("No YAML files provided.");
  }

  let totalBytes = 0;
  for (const file of files) {
    const bytes = utf8ByteLength(file.content);
    if (bytes > MAX_YAML_BYTES) {
      throw new Error(
        `${file.name}: exceeds maximum file size of ${MAX_YAML_BYTES} bytes (2 MiB).`
      );
    }
    totalBytes += bytes;
    if (totalBytes > MAX_YAML_BYTES) {
      throw new Error(
        `Combined YAML payload exceeds maximum size of ${MAX_YAML_BYTES} bytes (2 MiB).`
      );
    }
  }

  const guardState: GuardState = {
    nodes: 0,
    aliases: 0,
    expandedNodes: 0,
    totalDocs: 0,
  };

  const mergedServices = new Map<string, Service>();
  const mergedContainers = new Map<string, Container>();
  const mergedEdges = new Map<string, Edge>();
  const formats = new Set<"compose" | "kubernetes">();

  for (const file of files) {
    if (file.content.trim() === "") {
      throw new Error(`${file.name}: YAML file is empty.`);
    }

    const markerMatches = file.content.match(DOC_MARKER_RE);
    if (markerMatches && markerMatches.length > MAX_K8S_DOCUMENTS * 2) {
      throw new Error(
        `${file.name}: exceeds maximum document count of ${MAX_K8S_DOCUMENTS}.`
      );
    }

    const docs = parseAllDocuments(file.content, {
      merge: false,
      uniqueKeys: false,
      prettyErrors: false,
      logLevel: "silent",
    });

    const nonEmptyDocs = docs.filter((doc) => {
      if (doc.errors.length > 0) return true;
      if (doc.contents == null) return false;
      if (isScalar(doc.contents) && doc.contents.value == null) return false;
      return true;
    });
    if (nonEmptyDocs.length === 0) {
      throw new Error(`${file.name}: YAML file contains no documents.`);
    }

    for (let i = 0; i < nonEmptyDocs.length; i += 1) {
      const doc = nonEmptyDocs[i];
      if (doc.errors.length > 0) {
        const firstErr = truncateError(doc.errors[0].message);
        throw new Error(`${file.name} (doc ${i + 1}): ${firstErr}`);
      }
    }

    guardState.totalDocs += nonEmptyDocs.length;
    if (guardState.totalDocs > MAX_K8S_DOCUMENTS) {
      throw new Error(
        `YAML payload exceeds maximum cumulative document count of ${MAX_K8S_DOCUMENTS}.`
      );
    }

    // Validate AST of every document (and build anchor caches) BEFORE reading fields.
    const anchorMaps: AnchorMap[] = [];
    for (let i = 0; i < nonEmptyDocs.length; i += 1) {
      anchorMaps.push(validateDocumentAst(nonEmptyDocs[i], guardState, file.name, i));
    }

    const format = detectFileFormat(nonEmptyDocs, anchorMaps);
    if (format === "compose" && nonEmptyDocs.length > MAX_COMPOSE_DOCUMENTS) {
      throw new Error(
        `${file.name}: Docker Compose file must contain a single YAML document.`
      );
    }

    formats.add(format);
    const batch =
      format === "compose"
        ? parseComposeClient(nonEmptyDocs[0], file.name, anchorMaps[0])
        : parseK8sClient(nonEmptyDocs, anchorMaps);

    for (const svc of batch.services) {
      const prev = mergedServices.get(svc.id);
      if (prev) {
        mergedServices.set(svc.id, {
          ...prev,
          owner: prev.owner || svc.owner,
          domain: prev.domain || svc.domain,
          catalog: prev.catalog ?? svc.catalog,
        });
      } else {
        mergedServices.set(svc.id, svc);
      }
    }
    for (const cont of batch.containers) {
      if (!mergedContainers.has(cont.id)) {
        mergedContainers.set(cont.id, cont);
      }
    }
    for (const edge of batch.edges) {
      const prev = mergedEdges.get(edge.id);
      if (prev) {
        prev.count += edge.count;
        if (edge.operations && edge.operations.length > 0) {
          const ops = new Set([...(prev.operations ?? []), ...edge.operations]);
          prev.operations = Array.from(ops);
        }
      } else {
        mergedEdges.set(edge.id, edge);
      }
    }
  }

  const services = Array.from(mergedServices.values()).sort((a, b) => a.name.localeCompare(b.name));
  const containers = Array.from(mergedContainers.values()).sort((a, b) => a.name.localeCompare(b.name));
  const edges = Array.from(mergedEdges.values()).sort((a, b) => a.id.localeCompare(b.id));

  const format: DropzoneParseResult["format"] =
    formats.size === 2 ? "mixed" : formats.has("compose") ? "compose" : "kubernetes";

  return {
    topology: {
      schemaVersion: "1.0.0",
      services,
      containers,
      edges,
    },
    format,
    fileCount: files.length,
    parseMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

export const SAMPLE_COMPOSE_YAML = `services:
  api-gateway:
    image: ghcr.io/acme/api-gateway:1.8.0
    depends_on:
      - orders-service
      - payments-service
      - redis
    environment:
      ORDERS_URL: http://orders-service:8081
      PAYMENTS_URL: http://payments-service:8082
      REDIS_URL: redis://redis:6379/0
    labels:
      owner: platform-team
      aine.dev/domain: edge

  orders-service:
    image: ghcr.io/acme/orders-service:2.4.1
    depends_on:
      - postgres
      - redis
      - kafka
      - payments-service
    environment:
      DATABASE_URL: postgres://postgres:5432/commerce
      REDIS_URL: redis://redis:6379/1
      KAFKA_BROKERS: kafka:9092
      PAYMENTS_URL: http://payments-service:8082
    labels:
      owner: commerce-team
      aine.dev/domain: orders

  payments-service:
    image: ghcr.io/acme/payments-service:1.12.0
    depends_on:
      - postgres
      - kafka
    environment:
      DATABASE_URL: postgres://postgres:5432/commerce
      KAFKA_BROKERS: kafka:9092
    labels:
      owner: billing-team
      aine.dev/domain: payments

  notification-worker:
    image: ghcr.io/acme/notification-worker:1.3.0
    depends_on:
      - kafka
      - redis
    environment:
      KAFKA_BROKERS: kafka:9092
      REDIS_URL: redis://redis:6379/2
    labels:
      owner: comms-team
      aine.dev/domain: messaging

  postgres:
    image: postgres:16-alpine

  redis:
    image: redis:7-alpine

  kafka:
    image: redpandadata/redpanda:v24.1.0
`;

export const SAMPLE_K8S_YAML = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: public-edge
  namespace: production
  annotations:
    aine.dev/domain: edge
spec:
  rules:
    - host: api.acme.example
      http:
        paths:
          - path: /v1/orders
            backend:
              service:
                name: orders-api
          - path: /v1/billing
            backend:
              service:
                name: billing-api
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
  namespace: production
  labels:
    owner: commerce-team
    aine.dev/domain: orders
  annotations:
    aine.dev/description: Core order intake and lifecycle HTTP API
    aine.dev/tier: tier-1
    aine.dev/repo: https://github.com/acme/orders-api
    aine.dev/runbook: https://docs.acme.example/runbooks/orders
    aine.dev/oncall: "#oncall-commerce"
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: orders-api
          image: ghcr.io/acme/orders-api:2.4.0
          env:
            - name: DATABASE_URL
              value: postgres://postgres-primary:5432/commerce
            - name: CACHE_ADDR
              value: redis://redis-cache:6379
            - name: BILLING_URL
              value: http://billing-api:8080
            - name: EVENTS_BROKER
              value: kafka-broker:9092
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: billing-api
  namespace: production
  labels:
    owner: billing-team
    aine.dev/domain: payments
  annotations:
    aine.dev/description: Invoice capture, refunds, and ledger settlement
    aine.dev/tier: tier-0
    aine.dev/repo: https://github.com/acme/billing-api
    aine.dev/runbook: https://docs.acme.example/runbooks/billing
    aine.dev/oncall: "#oncall-payments"
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: billing-api
          image: ghcr.io/acme/billing-api:1.9.3
          env:
            - name: DATABASE_URL
              value: postgres://postgres-primary:5432/commerce
            - name: EVENTS_BROKER
              value: kafka-broker:9092
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: analytics-consumer
  namespace: data
  labels:
    owner: data-team
    aine.dev/domain: analytics
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: analytics-consumer
          image: ghcr.io/acme/analytics-consumer:0.14.0
          env:
            - name: EVENTS_BROKER
              value: kafka-broker:9092
            - name: CACHE_ADDR
              value: redis://redis-cache:6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres-primary
  namespace: infra
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: postgres
          image: postgres:16
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: redis-cache
  namespace: infra
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: redis
          image: redis:7
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: kafka-broker
  namespace: infra
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: kafka
          image: apache/kafka:3.7
---
apiVersion: v1
kind: Service
metadata:
  name: orders-api
  namespace: production
---
apiVersion: v1
kind: Service
metadata:
  name: billing-api
  namespace: production
`;
