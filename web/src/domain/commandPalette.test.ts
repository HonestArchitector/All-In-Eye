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

test("filterCommandItems ranks exact > label prefix > exact keyword > word prefix > label substring > subtitle", () => {
  const result = filterCommandItems(SAMPLE_ITEMS, "ORDERS");
  assert.deepEqual(
    result.map((i) => i.id),
    ["exact", "prefix", "kw", "word", "substr", "sub"]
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

test("filterCommandItems boosts preset badge and keyword aliases above unrelated substrings", () => {
  const items: CommandPaletteItem[] = [
    { id: "noise-lb", group: "service", label: "callback-service", subtitle: "handles webhooks" },
    { id: "preset-lb", group: "preset", label: "Add Load Balancer", badge: "LB", keywords: ["lb", "routing", "nginx"] },
    { id: "noise-cdn", group: "service", label: "acdn-proxy" },
    { id: "preset-cdn", group: "preset", label: "Add CDN / Edge Cache", badge: "CDN", keywords: ["cdn", "edge"] },
    { id: "noise-s3", group: "service", label: "payments3-api" },
    { id: "preset-s3", group: "preset", label: "Add Object Storage (S3)", badge: "S3", keywords: ["s3", "storage", "blob"] },
    { id: "noise-dlq", group: "service", label: "my-dlq-inspector" },
    { id: "preset-dlq", group: "preset", label: "Add Dead Letter Queue (DLQ)", badge: "DLQ", keywords: ["dlq", "async", "queue"] },
    { id: "noise-ch", group: "service", label: "legacy-clickhouse-exporter" },
    { id: "preset-ch", group: "preset", label: "Add OLAP / ClickHouse", badge: "OLAP", keywords: ["olap", "storage", "clickhouse"] },
  ];

  assert.equal(filterCommandItems(items, "lb")[0]?.id, "preset-lb");
  assert.equal(filterCommandItems(items, "cdn")[0]?.id, "preset-cdn");
  assert.equal(filterCommandItems(items, "s3")[0]?.id, "preset-s3");
  assert.equal(filterCommandItems(items, "dlq")[0]?.id, "preset-dlq");
  assert.equal(filterCommandItems(items, "clickhouse")[0]?.id, "preset-ch");
});
