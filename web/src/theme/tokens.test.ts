import assert from "node:assert/strict";
import test from "node:test";
import type { ContainerKind } from "../domain/types.ts";
import { ATLAS_THEME_TOKENS } from "./tokens.ts";

const ALL_KINDS: ContainerKind[] = [
  "postgres",
  "mysql",
  "mongodb",
  "redis",
  "kafka",
  "rabbitmq",
  "http",
  "other",
];

test("theme tokens define complete light and dark palettes for all container kinds", () => {
  for (const mode of ["light", "dark"] as const) {
    const t = ATLAS_THEME_TOKENS[mode];
    assert.ok(t.canvasBg && t.serviceFill && t.accent && t.activeStatus);
    for (const kind of ALL_KINDS) {
      const c = t.containers[kind];
      assert.ok(c, `missing ${kind} in ${mode} theme`);
      assert.ok(c.fill && c.stroke && c.accent && c.title);
    }
  }
});
