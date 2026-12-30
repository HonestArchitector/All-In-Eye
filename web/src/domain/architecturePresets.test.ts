import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ARCHITECTURE_LAYER_LABELS,
  ARCHITECTURE_PRESETS,
  createDraftNodeFromPreset,
  getArchitecturePreset,
  getPresetsByLayer,
  resolveNodeArchetype,
} from "./architecturePresets.ts";
import type { ArchitectureLayer, NodeArchetype } from "./types.ts";

const VALID_LAYERS = new Set<ArchitectureLayer>(["edge", "routing", "compute", "storage", "async"]);
const VALID_ARCHETYPES = new Set<NodeArchetype>([
  "entry",
  "edge_cache",
  "router",
  "compute",
  "datastore",
  "broker",
]);

describe("architecturePresets", () => {
  it("defines 13 unique, valid presets with bounded defaultSimProfile values", () => {
    assert.equal(ARCHITECTURE_PRESETS.length, 13);
    const ids = new Set<string>();
    for (const preset of ARCHITECTURE_PRESETS) {
      assert.equal(ids.has(preset.id), false, `duplicate preset id: ${preset.id}`);
      ids.add(preset.id);
      assert.ok(VALID_LAYERS.has(preset.layer), `invalid layer on ${preset.id}`);
      assert.ok(VALID_ARCHETYPES.has(preset.archetype), `invalid archetype on ${preset.id}`);
      assert.ok(preset.name.trim().length > 0);
      assert.ok(preset.shortLabel.trim().length > 0);
      assert.ok(preset.description.trim().length > 0);
      assert.ok(preset.keywords.length > 0, `missing keywords on ${preset.id}`);
      if (preset.targetType === "node") {
        assert.ok(preset.nodeKind, `nodeKind missing on ${preset.id}`);
      } else {
        assert.ok(preset.containerKind, `containerKind missing on ${preset.id}`);
      }
      const p = preset.defaultSimProfile;
      assert.ok((p.capacityRps ?? 0) > 0 && (p.capacityRps ?? 0) <= 1_000_000);
      assert.ok((p.baseLatencyMs ?? 0) >= 0 && (p.baseLatencyMs ?? 0) <= 60_000);
      assert.ok((p.replicas ?? 1) >= 1 && (p.replicas ?? 1) <= 1000);
      if (p.cacheHitRate !== undefined) {
        assert.ok(p.cacheHitRate >= 0 && p.cacheHitRate <= 1);
      }
      if (p.shards !== undefined) {
        assert.ok(p.shards >= 1 && p.shards <= 256);
      }
    }
  });

  it("looks up presets by id and groups all 5 layers", () => {
    assert.equal(getArchitecturePreset("cdn")?.archetype, "edge_cache");
    assert.equal(getArchitecturePreset("load-balancer")?.archetype, "router");
    assert.equal(getArchitecturePreset("does-not-exist"), undefined);
    assert.equal(getArchitecturePreset(undefined), undefined);

    const byLayer = getPresetsByLayer();
    let total = 0;
    for (const layer of Object.keys(ARCHITECTURE_LAYER_LABELS) as ArchitectureLayer[]) {
      assert.ok(byLayer[layer].length > 0, `layer ${layer} should have at least 1 preset`);
      total += byLayer[layer].length;
    }
    assert.equal(total, ARCHITECTURE_PRESETS.length);
  });

  it("resolves archetypes via presetId first and deterministically falls back to kind/containerKind", () => {
    assert.equal(resolveNodeArchetype("service", undefined, "client"), "entry");
    assert.equal(resolveNodeArchetype("service", undefined, "load-balancer"), "router");
    assert.equal(resolveNodeArchetype("cache", undefined, "cdn"), "edge_cache");
    assert.equal(resolveNodeArchetype("endpoint", undefined, "external-api"), "compute");

    // Fallback when presetId is absent or unknown
    assert.equal(resolveNodeArchetype("cache"), "edge_cache");
    assert.equal(resolveNodeArchetype("service", "redis"), "edge_cache");
    assert.equal(resolveNodeArchetype("table"), "datastore");
    assert.equal(resolveNodeArchetype("service", "postgres"), "datastore");
    assert.equal(resolveNodeArchetype("topic"), "broker");
    assert.equal(resolveNodeArchetype("service", "rabbitmq"), "broker");
    assert.equal(resolveNodeArchetype("endpoint"), "router");
    assert.equal(resolveNodeArchetype("service", undefined, "unknown-preset"), "compute");
  });

  it("creates independent DraftNode copies from presets and returns null for unknown ids", () => {
    assert.equal(createDraftNodeFromPreset("missing", { id: "n:0", x: 0, y: 0 }), null);

    const n1 = createDraftNodeFromPreset("search-index", {
      id: "n:search-1",
      x: 120,
      y: 240,
      name: "Catalog Search",
      containerId: "c:core",
      zone: "AZ-2",
    });
    assert.ok(n1);
    assert.equal(n1.id, "n:search-1");
    assert.equal(n1.name, "Catalog Search");
    assert.equal(n1.kind, "database");
    assert.equal(n1.containerId, "c:core");
    assert.equal(n1.presetId, "search-index");
    assert.equal(n1.zone, "AZ-2");
    assert.equal(n1.simProfile?.shards, 3);

    // Mutating returned simProfile must not mutate catalog defaults
    if (n1.simProfile) {
      n1.simProfile.shards = 99;
    }
    const n2 = createDraftNodeFromPreset("search-index", { id: "n:search-2", x: 0, y: 0 });
    assert.equal(n2?.simProfile?.shards, 3);
  });
});
