import assert from "node:assert/strict";
import test from "node:test";
import { getServiceActivityStatus } from "./serviceStatus.ts";

test("marks recently seen service as Active", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const res = getServiceActivityStatus(
    { lastSeen: "2026-12-16T11:30:00Z", source: "otlp" },
    now
  );
  assert.equal(res.isActive, true);
  assert.equal(res.label, "Active");
});

test("marks service seen outside active window as Idle", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const res = getServiceActivityStatus(
    { lastSeen: "2026-12-10T11:30:00Z", source: "otlp" },
    now
  );
  assert.equal(res.isActive, false);
  assert.equal(res.label, "Idle");
});
