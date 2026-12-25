import assert from "node:assert/strict";
import test from "node:test";
import { safeExternalUrl } from "./url.ts";

test("safeExternalUrl accepts http and https URLs", () => {
  assert.equal(safeExternalUrl("https://github.com/acme/repo"), "https://github.com/acme/repo");
  assert.equal(safeExternalUrl("http://internal.example/runbook"), "http://internal.example/runbook");
  assert.equal(
    safeExternalUrl("  https://grafana.example/d/abc?var=1  "),
    "https://grafana.example/d/abc?var=1"
  );
});

test("safeExternalUrl rejects unsafe schemes and malformed values", () => {
  const rejected = [
    undefined,
    "",
    "   ",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "//evil.example/path",
    "https://example.com/\nfoo",
    "https://example.com/\tfoo",
    "https://example.com/\x00foo",
    "not-a-url",
    "http://",
  ];
  for (const input of rejected) {
    assert.equal(safeExternalUrl(input), null, `expected null for ${JSON.stringify(input)}`);
  }
});
