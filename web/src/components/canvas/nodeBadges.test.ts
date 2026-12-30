import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DraftOverlay } from "../../domain/types.ts";
import {
  badgePillColors,
  collectAvailableZones,
  formatNodeSystemBadges,
  isZoneKilled,
  measureBadgeWidth,
} from "./nodeBadges.ts";

describe("nodeBadges", () => {
  it("matches killed zones trimmed and case-insensitively", () => {
    assert.equal(isZoneKilled("eu-west-1a", ["EU-WEST-1A"]), true);
    assert.equal(isZoneKilled("  us-east-1b ", ["us-east-1b"]), true);
    assert.equal(isZoneKilled("us-east-1a", ["us-east-1b"]), false);
    assert.equal(isZoneKilled(undefined, ["us-east-1a"]), false);
    assert.equal(isZoneKilled("   ", ["us-east-1a"]), false);
    assert.equal(isZoneKilled("us-east-1a", []), false);
    assert.equal(isZoneKilled("us-east-1a", undefined), false);
  });

  it("collects unique sorted normalized zones from addedNodes and addedContainers", () => {
    const board: DraftOverlay = {
      id: "b1",
      name: "Test",
      removedEdges: [],
      addedContainers: [
        { id: "c1", name: "PG", kind: "postgres", x: 0, y: 0, w: 200, h: 100, zone: " eu-central-1b " },
        { id: "c2", name: "Empty", kind: "domain", x: 0, y: 0, w: 200, h: 100, zone: "   " },
      ],
      addedNodes: [
        { id: "n1", name: "API", kind: "service", x: 0, y: 0, zone: "us-east-1a" },
        { id: "n2", name: "Worker", kind: "service", x: 0, y: 0, zone: "EU-CENTRAL-1B" },
        { id: "n3", name: "Cache", kind: "cache", x: 0, y: 0, zone: "ap-south-1a" },
        { id: "n4", name: "NoZone", kind: "service", x: 0, y: 0 },
      ],
      addedEdges: [],
      notes: [],
    };
    assert.deepEqual(collectAvailableZones(board), ["AP-SOUTH-1A", "EU-CENTRAL-1B", "US-EAST-1A"]);
    assert.deepEqual(collectAvailableZones(null), []);
    assert.deepEqual(collectAvailableZones(undefined), []);
  });

  it("formats and prioritizes badges with +N overflow capped at 3", () => {
    // All 4 badges: killed AZ (0) > warn shards (1) > RO (2) > replicas (4)
    const badges = formatNodeSystemBadges({
      zone: "az-a",
      isKilledAz: true,
      kind: "database",
      simProfile: { replicas: 3, shards: 4, hotShardSkew: 0.75, role: "replica" },
    });
    assert.equal(badges.length, 3);
    assert.deepEqual(badges[0], {
      text: "AZ-A",
      tone: "danger",
      title: "Offline: Availability Zone AZ-A outage",
    });
    assert.deepEqual(badges[1], {
      text: "4sh",
      tone: "warn",
      title: "4 shards · hot skew 75%",
    });
    assert.deepEqual(badges[2], {
      text: "+2",
      tone: "neutral",
      title: "Read replica (role: replica) · 3 replicas",
    });
  });

  it("orders non-killed badges as RO > zone > replicas > neutral shards", () => {
    const badges = formatNodeSystemBadges({
      zone: "us-1a",
      kind: "table",
      containerKind: "postgres",
      simProfile: { replicas: 2, shards: 8, hotShardSkew: 0.2, role: "replica" },
    });
    assert.equal(badges.length, 3);
    assert.equal(badges[0].text, "RO");
    assert.equal(badges[0].tone, "info");
    assert.equal(badges[1].text, "US-1A");
    assert.equal(badges[1].tone, "neutral");
    assert.equal(badges[2].text, "+2");
    assert.equal(badges[2].title, "2 replicas · 8 shards · hot skew 20%");
  });

  it("clamps long zone names to 8 characters with ellipsis", () => {
    const badges = formatNodeSystemBadges({ zone: "eu-central-1a" });
    assert.deepEqual(badges, [
      {
        text: "EU-CENT…",
        tone: "neutral",
        title: "Availability Zone: EU-CENTRAL-1A",
      },
    ]);
  });

  it("respects maxBadges cap for zoom-aware strips", () => {
    const badges = formatNodeSystemBadges({
      zone: "az-1",
      kind: "database",
      simProfile: { replicas: 3, role: "replica" },
      maxBadges: 2,
    });
    assert.equal(badges.length, 2);
    assert.equal(badges[0].text, "RO");
    assert.equal(badges[1].text, "+2");
    assert.equal(badges[1].title, "Availability Zone: AZ-1 · 3 replicas");
  });

  it("filters shards and role badges for non-datastore nodes when kind/containerKind provided", () => {
    const nonDatastore = formatNodeSystemBadges({
      kind: "service",
      containerKind: "other",
      simProfile: { replicas: 2, shards: 4, hotShardSkew: 0.9, role: "replica" },
    });
    assert.deepEqual(nonDatastore, [{ text: "×2", tone: "neutral", title: "2 replicas" }]);

    const serviceNoContainer = formatNodeSystemBadges({
      kind: "service",
      simProfile: { replicas: 2, shards: 4, role: "replica" },
    });
    assert.deepEqual(serviceNoContainer, [{ text: "×2", tone: "neutral", title: "2 replicas" }]);

    const omittedKind = formatNodeSystemBadges({
      simProfile: { shards: 3, role: "replica" },
    });
    assert.deepEqual(omittedKind, [
      { text: "RO", tone: "info", title: "Read replica (role: replica)" },
      { text: "3sh", tone: "neutral", title: "3 shards" },
    ]);
  });

  it("omits replicas <= 1 and shards <= 1 and hot skew == 0 suffix", () => {
    assert.deepEqual(
      formatNodeSystemBadges({
        kind: "database",
        simProfile: { replicas: 1, shards: 1, role: "primary" },
      }),
      []
    );
    const shardsOnly = formatNodeSystemBadges({
      kind: "database",
      simProfile: { shards: 2, hotShardSkew: 0 },
    });
    assert.deepEqual(shardsOnly, [{ text: "2sh", tone: "neutral", title: "2 shards" }]);
  });

  it("returns exact WCAG badge colors for light and dark themes", () => {
    assert.deepEqual(badgePillColors("neutral", "light"), {
      bg: "#f1f5f9",
      fg: "#334155",
      border: "#cbd5e1",
    });
    assert.deepEqual(badgePillColors("neutral", "dark"), {
      bg: "#1e293b",
      fg: "#cbd5e1",
      border: "#475569",
    });
    assert.deepEqual(badgePillColors("info", "light"), {
      bg: "#eff6ff",
      fg: "#1d4ed8",
      border: "#93c5fd",
    });
    assert.deepEqual(badgePillColors("info", "dark"), {
      bg: "#172554",
      fg: "#93c5fd",
      border: "#3b82f6",
    });
    assert.deepEqual(badgePillColors("warn", "light"), {
      bg: "#fffbeb",
      fg: "#92400e",
      border: "#f59e0b",
    });
    assert.deepEqual(badgePillColors("warn", "dark"), {
      bg: "#36250b",
      fg: "#fcd34d",
      border: "#d97706",
    });
    assert.deepEqual(badgePillColors("danger", "light"), {
      bg: "#fef2f2",
      fg: "#b91c1c",
      border: "#ef4444",
    });
    assert.deepEqual(badgePillColors("danger", "dark"), {
      bg: "#3b1219",
      fg: "#fca5a5",
      border: "#ef4444",
    });
  });

  it("measures badge widths with minimum floor of 24px", () => {
    assert.equal(measureBadgeWidth("RO"), 24);
    assert.equal(measureBadgeWidth("×3"), 24);
    assert.equal(measureBadgeWidth("EU-CENT…"), Math.round(8 * 5.6 + 8));
    assert.equal(measureBadgeWidth("EU-CENT…", 9.5), Math.round(8 * 6.0 + 8));
  });

  it("keeps the highest-priority badge when maxBadges is 1 with multiple candidates", () => {
    const badges = formatNodeSystemBadges({
      zone: "az-a",
      isKilledAz: true,
      kind: "database",
      simProfile: { replicas: 3, shards: 4, hotShardSkew: 0.75, role: "replica" },
      maxBadges: 1,
    });
    assert.deepEqual(badges, [
      {
        text: "AZ-A",
        tone: "danger",
        title: "Offline: Availability Zone AZ-A outage",
      },
    ]);
  });
});
