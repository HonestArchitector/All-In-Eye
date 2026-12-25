import assert from "node:assert/strict";
import test from "node:test";
import { filterCommandItems, type CommandPaletteItem } from "./commandPalette.ts";

const SAMPLE_ITEMS: CommandPaletteItem[] = [
  { id: "kw", group: "action", label: "Reset Workspace", keywords: ["clear", "orders"] },
  { id: "sub", group: "resource", label: "db_table", subtitle: "orders-postgres" },
  { id: "substr", group: "service", label: "reorders-api" },
  { id: "word", group: "service", label: "Billing Orders" },
  { id: "prefix", group: "service", label: "orders-gateway" },
  { id: "exact", group: "domain", label: "orders" },
];

test("filterCommandItems returns stable order up to limit for empty or whitespace query", () => {
  const all = filterCommandItems(SAMPLE_ITEMS, "   ");
  assert.deepEqual(
    all.map((i) => i.id),
    SAMPLE_ITEMS.map((i) => i.id)
  );

  const limited = filterCommandItems(SAMPLE_ITEMS, "", 3);
  assert.deepEqual(
    limited.map((i) => i.id),
    ["kw", "sub", "substr"]
  );

  assert.deepEqual(filterCommandItems(SAMPLE_ITEMS, "orders", 0), []);
});

test("filterCommandItems ranks exact > label prefix > word prefix > label substring > subtitle/keywords", () => {
  const result = filterCommandItems(SAMPLE_ITEMS, "ORDERS");
  assert.deepEqual(
    result.map((i) => i.id),
    ["exact", "prefix", "word", "substr", "kw", "sub"]
  );
});

test("filterCommandItems excludes non-matching items and preserves tie ordering", () => {
  const ties: CommandPaletteItem[] = [
    { id: "a", group: "service", label: "auth-service" },
    { id: "b", group: "service", label: "auth-worker" },
    { id: "c", group: "service", label: "payment-service" },
    { id: "d", group: "action", label: "Toggle Theme", keywords: ["auth"] },
  ];
  const result = filterCommandItems(ties, "auth");
  assert.deepEqual(
    result.map((i) => i.id),
    ["a", "b", "d"]
  );
});

test("filterCommandItems handles hyphen and slash word prefixes", () => {
  const items: CommandPaletteItem[] = [
    { id: "sub", group: "service", label: "xkafka-bridge" },
    { id: "word", group: "resource", label: "events/kafka-orders" },
  ];
  const result = filterCommandItems(items, "kafka");
  assert.deepEqual(
    result.map((i) => i.id),
    ["word", "sub"]
  );
});
