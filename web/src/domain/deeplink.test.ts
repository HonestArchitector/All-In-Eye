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
    });
  });

  it("serializes deep links cleanly and omits default map view", () => {
    assert.equal(buildDeepLink({ view: "map" }), "");
    assert.equal(buildDeepLink({ share: "abc", workspace: "payments" }), "?workspace=payments&share=abc");
    assert.equal(
      buildDeepLink({ service: "svc:a", view: "architecture", module: "core/api" }),
      "?service=svc%3Aa&view=architecture&module=core%2Fapi"
    );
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
