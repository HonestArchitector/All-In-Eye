import type { ConnectKind } from "./types.ts";

export interface ParsedConnectInput {
  kind: ConnectKind;
  name?: string;
  host?: string;
  port?: number;
  managementUrl?: string;
  database?: string;
  username?: string;
  password?: string;
  sslMode?: string;
  vhost?: string;
  brokers?: string[];
  tls?: boolean;
  detectedHint?: string;
  error?: string;
}

const BLOCKED_SCHEMES = ["unix:", "file:", "gopher:", "ftp:", "javascript:", "data:"];

function detectKindByPort(port: number): ConnectKind | null {
  switch (port) {
    case 5432:
      return "postgres";
    case 9092:
    case 9093:
    case 29092:
      return "kafka";
    case 15672:
    case 5672:
      return "rabbitmq";
    case 6379:
    case 6380:
      return "redis";
    default:
      return null;
  }
}

function defaultPortForKind(kind: ConnectKind): number {
  switch (kind) {
    case "postgres":
      return 5432;
    case "kafka":
      return 9092;
    case "rabbitmq":
      return 15672;
    case "redis":
      return 6379;
  }
}

function decodeSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function splitHostPort(raw: string): { host: string; port?: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { host: "" };
  // Handle IPv6 bracket notation [::1]:6379
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx > 0) {
      const host = trimmed.slice(1, closeIdx);
      const rest = trimmed.slice(closeIdx + 1);
      if (rest.startsWith(":")) {
        const p = Number(rest.slice(1));
        if (Number.isInteger(p) && p >= 1 && p <= 65535) {
          return { host, port: p };
        }
      }
      return { host };
    }
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > 0 && trimmed.indexOf(":") === lastColon) {
    const host = trimmed.slice(0, lastColon).trim();
    const portStr = trimmed.slice(lastColon + 1).trim();
    const p = Number(portStr);
    if (portStr && Number.isInteger(p) && p >= 1 && p <= 65535) {
      return { host, port: p };
    }
  }
  return { host: trimmed };
}

/**
 * Parses a pasted connection URI or bare host:port string into structured form fields
 * for the + Connect wizard. Rejects dangerous non-network schemes explicitly.
 */
export function parseConnectInput(raw: string): ParsedConnectInput {
  const input = raw.trim();
  if (!input) {
    return { kind: "postgres" };
  }

  const lower = input.toLowerCase();
  for (const scheme of BLOCKED_SCHEMES) {
    if (lower.startsWith(scheme)) {
      return {
        kind: "postgres",
        error: `Scheme "${scheme}" is blocked by SSRF security policy. Use a TCP host:port or HTTP(S) management endpoint.`,
      };
    }
  }
  if (input.startsWith("/") && !input.includes(":")) {
    return {
      kind: "postgres",
      error: "Unix socket paths are blocked by SSRF security policy. Use a TCP host:port address.",
    };
  }

  // Handle comma-separated Kafka brokers (e.g. "broker-1:9092, broker-2:9092").
  if (!input.includes("://") && input.includes(",")) {
    const parts = input
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const brokers = parts.map((p) => {
      const parsed = splitHostPort(p);
      const port = parsed.port ?? 9092;
      return parsed.host.includes(":") ? `[${parsed.host}]:${port}` : `${parsed.host}:${port}`;
    });
    const first = splitHostPort(brokers[0] ?? "");
    return {
      kind: "kafka",
      name: first.host ? `Kafka · ${first.host}` : "Kafka",
      host: first.host,
      port: first.port ?? 9092,
      brokers,
      detectedHint: `Detected Kafka broker list (${brokers.length} brokers)`,
    };
  }

  // URI format
  if (input.includes("://")) {
    let u: URL;
    try {
      u = new URL(input);
    } catch {
      return {
        kind: "postgres",
        error: "Could not parse connection URI. Check syntax (e.g. postgres://user:pass@host:5432/db).",
      };
    }

    const scheme = u.protocol.replace(/:$/, "").toLowerCase();
    const host = u.hostname;
    const rawPort = u.port ? Number(u.port) : undefined;
    const username = u.username ? decodeSafe(u.username) : undefined;
    const password = u.password ? decodeSafe(u.password) : undefined;

    if (!host) {
      return { kind: "postgres", error: "Connection URI is missing a host." };
    }

    if (scheme === "postgres" || scheme === "postgresql") {
      const port = rawPort ?? 5432;
      const database = u.pathname.replace(/^\/+/, "") || "postgres";
      const sslMode = u.searchParams.get("sslmode") || "prefer";
      return {
        kind: "postgres",
        name: `PostgreSQL · ${database}`,
        host,
        port,
        database,
        username,
        password,
        sslMode,
        detectedHint: `Detected PostgreSQL URI (${host}:${port}/${database})`,
      };
    }

    if (scheme === "kafka") {
      const port = rawPort ?? 9092;
      const broker = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
      return {
        kind: "kafka",
        name: `Kafka · ${host}`,
        host,
        port,
        brokers: [broker],
        detectedHint: `Detected Kafka broker (${broker})`,
      };
    }

    if (scheme === "redis" || scheme === "rediss") {
      const port = rawPort ?? 6379;
      const tls = scheme === "rediss";
      return {
        kind: "redis",
        name: `Redis · ${host}`,
        host,
        port,
        username,
        password,
        tls,
        detectedHint: tls
          ? `Detected Redis TLS URI (${host}:${port})`
          : `Detected Redis URI (${host}:${port})`,
      };
    }

    if (scheme === "amqp" || scheme === "amqps") {
      const mgmtScheme = scheme === "amqps" ? "https" : "http";
      const mgmtPort = 15672;
      const mgmtHost = host.includes(":") ? `[${host}]` : host;
      const managementUrl = `${mgmtScheme}://${mgmtHost}:${mgmtPort}`;
      const rawVhost = u.pathname.replace(/^\/+/, "");
      const vhost = rawVhost ? decodeSafe(rawVhost) : undefined;
      return {
        kind: "rabbitmq",
        name: `RabbitMQ · ${host}`,
        host,
        port: mgmtPort,
        managementUrl,
        username,
        password,
        vhost,
        tls: scheme === "amqps",
        detectedHint: `Mapped ${scheme.toUpperCase()} URI to Management HTTP API (${managementUrl})`,
      };
    }

    if (scheme === "http" || scheme === "https") {
      const port = rawPort ?? 15672;
      const cleanPath = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
      const hostWithPort = u.port ? u.host : `${u.hostname}`;
      const managementUrl = `${scheme}://${hostWithPort}${cleanPath}`;
      return {
        kind: "rabbitmq",
        name: `RabbitMQ · ${host}`,
        host,
        port,
        managementUrl,
        username,
        password,
        tls: scheme === "https",
        detectedHint: `Detected RabbitMQ Management API (${managementUrl})`,
      };
    }

    return {
      kind: "postgres",
      error: `Unsupported scheme "${scheme}://". Use postgres://, kafka://, redis://, rediss://, amqp://, http://, or https://.`,
    };
  }

  // Bare host:port
  const { host, port } = splitHostPort(input);
  if (!host) {
    return { kind: "postgres", error: "Enter a valid host:port or connection URI." };
  }
  const detectedKind = (port ? detectKindByPort(port) : null) ?? "postgres";
  const resolvedPort = port ?? defaultPortForKind(detectedKind);

  if (detectedKind === "kafka") {
    const broker = host.includes(":") ? `[${host}]:${resolvedPort}` : `${host}:${resolvedPort}`;
    return {
      kind: "kafka",
      name: `Kafka · ${host}`,
      host,
      port: resolvedPort,
      brokers: [broker],
      detectedHint: `Auto-detected Kafka from port ${resolvedPort}`,
    };
  }

  if (detectedKind === "rabbitmq") {
    const mgmtPort = port === 5672 ? 15672 : resolvedPort;
    const mgmtHost = host.includes(":") ? `[${host}]` : host;
    const managementUrl = `http://${mgmtHost}:${mgmtPort}`;
    return {
      kind: "rabbitmq",
      name: `RabbitMQ · ${host}`,
      host,
      port: mgmtPort,
      managementUrl,
      detectedHint:
        port === 5672
          ? `Auto-detected RabbitMQ from AMQP port 5672 (mapped to Management port 15672)`
          : `Auto-detected RabbitMQ Management API from port ${mgmtPort}`,
    };
  }

  if (detectedKind === "redis") {
    const tls = port === 6380;
    return {
      kind: "redis",
      name: `Redis · ${host}`,
      host,
      port: resolvedPort,
      tls,
      detectedHint: `Auto-detected Redis${tls ? " (TLS)" : ""} from port ${resolvedPort}`,
    };
  }

  return {
    kind: "postgres",
    name: `PostgreSQL · ${host}`,
    host,
    port: resolvedPort,
    sslMode: "prefer",
    detectedHint: port === 5432 ? "Auto-detected PostgreSQL from port 5432" : `Parsed host ${host}:${resolvedPort}`,
  };
}
