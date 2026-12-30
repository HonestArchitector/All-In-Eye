import { resolveNodeArchetype } from "../../domain/architecturePresets.ts";
import type { ContainerKind, DraftOverlay, NodeSimProfile } from "../../domain/types.ts";

export type NodeSystemBadgeTone = "neutral" | "info" | "warn" | "danger";

export interface NodeSystemBadge {
  text: string;
  tone: NodeSystemBadgeTone;
  title: string;
}

export interface FormatNodeSystemBadgesOptions {
  simProfile?: NodeSimProfile;
  zone?: string;
  kind?: string;
  containerKind?: ContainerKind;
  presetId?: string;
  isKilledAz?: boolean;
  maxBadges?: number;
}

function normalizeZone(zone: string | undefined): string {
  return (zone ?? "").trim().toUpperCase();
}

function clampZoneLabel(zone: string): string {
  return zone.length > 8 ? `${zone.slice(0, 7)}…` : zone;
}

export function isZoneKilled(zone: string | undefined, killedZones?: string[]): boolean {
  const target = normalizeZone(zone);
  if (!target || !killedZones || killedZones.length === 0) return false;
  return killedZones.some((z) => normalizeZone(z) === target);
}

export function collectAvailableZones(board?: DraftOverlay | null): string[] {
  if (!board) return [];
  const zones = new Set<string>();
  for (const dc of board.addedContainers ?? []) {
    const z = normalizeZone(dc.zone);
    if (z) zones.add(z);
  }
  for (const dn of board.addedNodes ?? []) {
    const z = normalizeZone(dn.zone);
    if (z) zones.add(z);
  }
  return Array.from(zones).sort();
}

export function formatNodeSystemBadges(opts: FormatNodeSystemBadgesOptions): NodeSystemBadge[] {
  const { simProfile, kind, containerKind, presetId, isKilledAz = false } = opts;
  const maxBadges = Math.max(1, Math.floor(Number.isFinite(opts.maxBadges) ? opts.maxBadges! : 3));

  const zone = normalizeZone(opts.zone);
  const candidates: Array<{ priority: number; badge: NodeSystemBadge }> = [];

  if (zone) {
    candidates.push({
      priority: isKilledAz ? 0 : 3,
      badge: {
        text: clampZoneLabel(zone),
        tone: isKilledAz ? "danger" : "neutral",
        title: isKilledAz
          ? `Offline: Availability Zone ${zone} outage`
          : `Availability Zone: ${zone}`,
      },
    });
  }

  const replicas = simProfile?.replicas;
  if (typeof replicas === "number" && Number.isFinite(replicas) && replicas > 1) {
    const rounded = Math.floor(replicas);
    if (rounded > 1) {
      candidates.push({
        priority: 4,
        badge: {
          text: `×${rounded}`,
          tone: "neutral",
          title: `${rounded} replicas`,
        },
      });
    }
  }

  const allowDatastoreBadges =
    kind !== undefined || containerKind !== undefined
      ? resolveNodeArchetype(kind ?? "", containerKind, presetId) === "datastore"
      : true;

  if (allowDatastoreBadges && simProfile) {
    const shards = simProfile.shards;
    if (typeof shards === "number" && Number.isFinite(shards) && shards > 1) {
      const rounded = Math.floor(shards);
      if (rounded > 1) {
        const skew =
          typeof simProfile.hotShardSkew === "number" && Number.isFinite(simProfile.hotShardSkew)
            ? Math.max(0, Math.min(1, simProfile.hotShardSkew))
            : 0;
        const isHot = skew >= 0.5;
        const pct = Math.round(skew * 100);
        candidates.push({
          priority: isHot ? 1 : 5,
          badge: {
            text: `${rounded}sh`,
            tone: isHot ? "warn" : "neutral",
            title: `${rounded} shards${skew > 0 ? ` · hot skew ${pct}%` : ""}`,
          },
        });
      }
    }

    if (simProfile.role === "replica") {
      candidates.push({
        priority: 2,
        badge: {
          text: "RO",
          tone: "info",
          title: "Read replica (role: replica)",
        },
      });
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => a.priority - b.priority);
  const ordered = candidates.map((c) => c.badge);

  if (ordered.length <= maxBadges) {
    return ordered;
  }

  if (maxBadges === 1) {
    return [ordered[0]];
  }

  const visible = ordered.slice(0, maxBadges - 1);
  const hidden = ordered.slice(maxBadges - 1);
  return [
    ...visible,
    {
      text: `+${hidden.length}`,
      tone: "neutral",
      title: hidden.map((b) => b.title).join(" · "),
    },
  ];
}

export function badgePillColors(
  tone: NodeSystemBadgeTone,
  theme: "light" | "dark"
): { bg: string; fg: string; border: string } {
  const isDark = theme === "dark";
  switch (tone) {
    case "info":
      return isDark
        ? { bg: "#172554", fg: "#93c5fd", border: "#3b82f6" }
        : { bg: "#eff6ff", fg: "#1d4ed8", border: "#93c5fd" };
    case "warn":
      return isDark
        ? { bg: "#36250b", fg: "#fcd34d", border: "#d97706" }
        : { bg: "#fffbeb", fg: "#92400e", border: "#f59e0b" };
    case "danger":
      return isDark
        ? { bg: "#3b1219", fg: "#fca5a5", border: "#ef4444" }
        : { bg: "#fef2f2", fg: "#b91c1c", border: "#ef4444" };
    case "neutral":
    default:
      return isDark
        ? { bg: "#1e293b", fg: "#cbd5e1", border: "#475569" }
        : { bg: "#f1f5f9", fg: "#334155", border: "#cbd5e1" };
  }
}

export function measureBadgeWidth(text: string, fontSize = 9): number {
  return Math.max(24, Math.round(text.length * (fontSize >= 9.5 ? 6.0 : 5.6) + 8));
}
