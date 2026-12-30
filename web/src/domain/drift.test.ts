import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDeltaChips,
  formatChangeFeedOrigin,
  formatRelativeTime,
} from "./drift.ts";

describe("drift helpers", () => {
  it("formats change feed origins cleanly", () => {
    assert.equal(formatChangeFeedOrigin("live_drift"), "Live Drift");
    assert.equal(formatChangeFeedOrigin("weekly_digest"), "Weekly Digest");
    assert.equal(formatChangeFeedOrigin("release_snapshot"), "Release Snapshot");
  });

  it("formats relative timestamps across all time buckets", () => {
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const isoOffset = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();

    assert.equal(formatRelativeTime("not-a-date", now), "");
    assert.equal(formatRelativeTime(isoOffset(0), now), "just now");
    assert.equal(formatRelativeTime(isoOffset(45), now), "just now");
    assert.equal(formatRelativeTime(isoOffset(-120), now), "just now"); // future clamped
    assert.equal(formatRelativeTime(isoOffset(5 * 60), now), "5m ago");
    assert.equal(formatRelativeTime(isoOffset(3 * 3600), now), "3h ago");
    assert.equal(formatRelativeTime(isoOffset(4 * 86400), now), "4d ago");
    assert.equal(formatRelativeTime(isoOffset(65 * 86400), now), "2mo ago");

    const oldDate = formatRelativeTime(isoOffset(400 * 86400), now);
    assert.ok(oldDate.length > 0 && !oldDate.includes("ago"), `expected formatted date, got ${oldDate}`);
  });

  it("builds sorted structural and heuristic delta chips while omitting zero counts", () => {
    const chips = buildDeltaChips(
      {
        addedServices: 2,
        removedServices: 1,
        addedContainers: 1,
        removedContainers: 0,
        addedResources: 3,
        removedResources: 2,
        addedEdges: 4,
        removedEdges: 1,
      },
      {
        addedCount: 0,
        resolvedCount: 0,
        addedByKind: {
          unowned_service: 2,
          shared_db_table: 1,
          orphan_resource: 0,
          custom_rule: 1,
        },
        resolvedByKind: {
          high_blast_radius: 1,
          distributed_cycle: 2,
          orphan_resource: 1,
        },
      }
    );

    assert.deepEqual(chips, [
      { key: "add-svc", label: "+2 svc", tone: "added" },
      { key: "rem-svc", label: "-1 svc", tone: "removed" },
      { key: "add-ctr", label: "+1 ctr", tone: "added" },
      { key: "add-res", label: "+3 res", tone: "added" },
      { key: "rem-res", label: "-2 res", tone: "removed" },
      { key: "add-edge", label: "+4 links", tone: "added" },
      { key: "rem-edge", label: "-1 links", tone: "removed" },
      { key: "add-h-custom_rule", label: "+1 custom rule", tone: "added" },
      { key: "add-h-shared_db_table", label: "+1 Shared DB Table", tone: "added" },
      { key: "add-h-unowned_service", label: "+2 unowned", tone: "added" },
      { key: "rem-h-distributed_cycle", label: "-2 Cycle", tone: "removed" },
      { key: "rem-h-high_blast_radius", label: "-1 Blast Radius", tone: "removed" },
      { key: "rem-h-orphan_resource", label: "-1 Orphan Topic", tone: "removed" },
    ]);
  });
});
