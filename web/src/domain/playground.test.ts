import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PLAYGROUND_DEFAULT_WORKSPACE,
  PLAYGROUND_DOCKER_COMMAND,
  PLAYGROUND_SHOWCASES,
  shouldRedirectToPlaygroundDefault,
} from "./playground.ts";

describe("playground showcase configuration", () => {
  it("lists all four showcase workspaces in display order", () => {
    assert.deepEqual(
      PLAYGROUND_SHOWCASES.map((s) => s.id),
      ["ecommerce-outbox", "fintech-k8s", "monolith-migration", "ai-streaming"]
    );
    assert.deepEqual(
      PLAYGROUND_SHOWCASES.map((s) => s.label),
      ["E-Commerce", "FinTech K8s", "Monolith", "AI / RAG"]
    );
  });

  it("uses the expected default workspace and self-host Docker command", () => {
    assert.equal(PLAYGROUND_DEFAULT_WORKSPACE, "ecommerce-outbox");
    assert.equal(
      PLAYGROUND_DOCKER_COMMAND,
      "docker run --rm -p 8080:8080 -e AINE_DB=:memory: ghcr.io/honestarchitector/aine:latest -playground"
    );
  });

  it("redirects default workspace to ecommerce-outbox only in playground mode without deep link", () => {
    const available = ["default", "ecommerce-outbox", "fintech-k8s"];
    assert.equal(shouldRedirectToPlaygroundDefault(true, undefined, "default", available), true);
    assert.equal(shouldRedirectToPlaygroundDefault(false, undefined, "default", available), false);
    assert.equal(shouldRedirectToPlaygroundDefault(true, "fintech-k8s", "default", available), false);
    assert.equal(shouldRedirectToPlaygroundDefault(true, undefined, "monolith-migration", available), false);
    assert.equal(shouldRedirectToPlaygroundDefault(true, undefined, "default", ["default"]), false);
  });
});
