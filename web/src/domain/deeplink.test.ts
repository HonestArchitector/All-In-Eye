import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDeepLink, parseDeepLink } from "./deeplink.ts";

describe("deep link parsing and serialization", () => {
  it("parses service architecture deep link with module highlight", () => {
    const parsed = parseDeepLink("?service=svc:service-a&view=architecture&module=internal/orders");
    assert.deepEqual(parsed, {
      service: "svc:service-a",
      view: "architecture",
      module: "internal/orders",
      focus: undefined,
      share: undefined,
      workspace: undefined,
      diffFrom: undefined,
      diffTo: undefined,
    });
  });

  it("ignores unknown view values and empty params", () => {
    const parsed = parseDeepLink("?service=&view=invalid&focus=svc:service-b&share=tok123&workspace=payments");
    assert.deepEqual(parsed, {
      service: undefined,
      view: undefined,
      module: undefined,
      focus: "svc:service-b",
      share: "tok123",
      workspace: "payments",
      diffFrom: undefined,
      diffTo: undefined,
    });
  });

  it("parses valid diffFrom, diffTo, and workspace identifiers", () => {
    const maxLenId = "a".repeat(128);
    const parsed = parseDeepLink(
      `?workspace=org/team:prod-1&diffFrom=snap_2026-01-01@v1.0&diffTo=${maxLenId}`
    );
    assert.equal(parsed.workspace, "org/team:prod-1");
    assert.equal(parsed.diffFrom, "snap_2026-01-01@v1.0");
    assert.equal(parsed.diffTo, maxLenId);
  });

  it("rejects malicious workspace, diffFrom, and diffTo identifiers", () => {
    const tooLong = "x".repeat(129);
    const payloads = [
      "foo%0d%0aInjected:1",
      "ws%0aheader",
      "has space",
      "emoji-\u{1F600}",
      tooLong,
      "<script>alert(1)</script>",
      "bad;value",
    ];
    for (const payload of payloads) {
      const parsed = parseDeepLink(
        `?workspace=${payload}&diffFrom=${payload}&diffTo=${payload}`
      );
      assert.equal(parsed.workspace, undefined, `workspace should reject ${payload}`);
      assert.equal(parsed.diffFrom, undefined, `diffFrom should reject ${payload}`);
      assert.equal(parsed.diffTo, undefined, `diffTo should reject ${payload}`);
    }
  });

  it("serializes deep links cleanly and omits default map view and live diffTo", () => {
    assert.equal(buildDeepLink({ view: "map" }), "");
    assert.equal(buildDeepLink({ share: "abc", workspace: "payments" }), "?workspace=payments&share=abc");
    assert.equal(
      buildDeepLink({ service: "svc:a", view: "architecture", module: "core/api" }),
      "?service=svc%3Aa&view=architecture&module=core%2Fapi"
    );
    assert.equal(buildDeepLink({ diffFrom: "snap-1" }), "?diffFrom=snap-1");
    assert.equal(buildDeepLink({ diffFrom: "snap-1", diffTo: "live" }), "?diffFrom=snap-1");
    assert.equal(buildDeepLink({ diffFrom: "snap-1", diffTo: "snap-2" }), "?diffFrom=snap-1&diffTo=snap-2");
    assert.equal(buildDeepLink({ dropzone: true }), "?dropzone=1");
    assert.equal(buildDeepLink({ dropzoneDisabled: true }), "?dropzone=0");
  });

  it("parses dropzone and kill-switch query parameters", () => {
    assert.equal(parseDeepLink("?dropzone=1").dropzone, true);
    assert.equal(parseDeepLink("?dropzone=true").dropzone, true);
    assert.equal(parseDeepLink("?mode=dropzone").dropzone, true);
    assert.equal(parseDeepLink("?dropzone=0").dropzoneDisabled, true);
    assert.equal(parseDeepLink("?dropzone=0").dropzone, undefined);
    assert.equal(parseDeepLink("?dropzone=false").dropzoneDisabled, true);
    assert.equal(parseDeepLink("?dropzone=1&dropzone=0").dropzoneDisabled, true);
    assert.equal(parseDeepLink("?dropzone=0&dropzone=1").dropzoneDisabled, true);
  });
});
