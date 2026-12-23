import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { foldContainerResources } from "./folding.ts";
import type { Container } from "./types.ts";

describe("foldContainerResources", () => {
  it("keeps all resources visible when count is at or below threshold", () => {
    const container: Container = {
      id: "container:postgres",
      name: "PostgreSQL",
      kind: "postgres",
      resources: [
        { id: "r1", containerId: "container:postgres", name: "outbox", kind: "table", ownerServices: ["svc:a"] },
        { id: "r2", containerId: "container:postgres", name: "inbox", kind: "table", ownerServices: ["svc:b"] },
      ],
    };

    const res = foldContainerResources(container, new Set());
    assert.equal(res.visibleResources.length, 2);
    assert.equal(res.foldedGroups.length, 0);
  });

  it("folds private single-service resources above threshold while keeping shared resources visible", () => {
    const resources = [
      { id: "shared", containerId: "c1", name: "users", kind: "table" as const, ownerServices: ["svc:a", "svc:b"] },
      ...Array.from({ length: 14 }, (_, i) => ({
        id: `priv-${i}`,
        containerId: "c1",
        name: `table_${i}`,
        kind: "table" as const,
        ownerServices: ["svc:a"],
      })),
    ];

    const container: Container = {
      id: "c1",
      name: "PostgreSQL",
      kind: "postgres",
      resources,
    };

    const view = foldContainerResources(container, new Set(), 12);
    assert.equal(view.visibleResources.length, 1);
    assert.equal(view.visibleResources[0].id, "shared");
    assert.equal(view.foldedGroups.length, 1);
    assert.equal(view.foldedGroups[0].count, 14);
    assert.equal(view.redirectMap.get("priv-0"), view.foldedGroups[0].id);

    // Expanding the group reveals all 14 resources again
    const expanded = foldContainerResources(container, new Set([view.foldedGroups[0].id]), 12);
    assert.equal(expanded.visibleResources.length, 15);
    assert.equal(expanded.foldedGroups.length, 0);
  });
});
