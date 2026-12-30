import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  ApiError,
  atlasApi,
  BoardLockedError,
  getApiWorkspace,
  RevisionConflictError,
  setApiWorkspace,
} from "./client.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setApiWorkspace("default");
});

describe("api client", () => {
  it("trims workspace id and falls back to default", () => {
    setApiWorkspace("  payments  ");
    assert.equal(getApiWorkspace(), "payments");
    setApiWorkspace("   ");
    assert.equal(getApiWorkspace(), "default");
  });

  it("sends credentials and omits CSRF/default workspace headers on GET", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify({ services: [], containers: [], resources: [], edges: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const topo = await atlasApi.getTopology();
    assert.deepEqual(topo, { services: [], containers: [], resources: [], edges: [] });
    assert.equal(seenUrl, "/api/topology");
    assert.equal(seenInit?.method, "GET");
    assert.equal(seenInit?.credentials, "same-origin");
    const headers = new Headers(seenInit?.headers);
    assert.equal(headers.get("X-AINE-CSRF"), null);
    assert.equal(headers.get("X-Atlas-Workspace"), null);
  });

  it("sets X-Atlas-Workspace on non-default workspace and X-AINE-CSRF on POST", async () => {
    let seenHeaders = new Headers();
    let seenMethod = "";
    globalThis.fetch = async (_input, init) => {
      seenMethod = String(init?.method ?? "");
      seenHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ services: [], containers: [], resources: [], edges: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    setApiWorkspace("billing");
    await atlasApi.seedDemo();
    assert.equal(seenMethod, "POST");
    assert.equal(seenHeaders.get("X-AINE-CSRF"), "1");
    assert.equal(seenHeaders.get("X-Atlas-Workspace"), "billing");
  });

  it("throws ApiError with status, code, and message on non-OK JSON response", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "boom", code: "internal_failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });

    await assert.rejects(
      () => atlasApi.getTopology(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 500);
        assert.equal(err.code, "internal_failure");
        assert.equal(err.message, "boom");
        return true;
      }
    );
  });

  it("throws RevisionConflictError on 409 revision_conflict", async () => {
    const latestDraft = { id: "d1", name: "Board", revision: 7 };
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: "stale revision",
          code: "revision_conflict",
          currentRevision: 7,
          draft: latestDraft,
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );

    await assert.rejects(
      () => atlasApi.getTopology(),
      (err: unknown) => {
        assert.ok(err instanceof RevisionConflictError);
        assert.equal(err.status, 409);
        assert.equal(err.code, "revision_conflict");
        assert.equal(err.currentRevision, 7);
        assert.deepEqual(err.latestDraft, latestDraft);
        return true;
      }
    );
  });

  it("throws BoardLockedError on 409 board_locked", async () => {
    const lock = { clientId: "c1", userId: "u1", displayName: "Alice", expiresAt: "2026-12-30T13:00:00Z" };
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: "locked by Alice",
          code: "board_locked",
          lock,
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );

    await assert.rejects(
      () => atlasApi.getTopology(),
      (err: unknown) => {
        assert.ok(err instanceof BoardLockedError);
        assert.equal(err.status, 409);
        assert.equal(err.code, "board_locked");
        assert.deepEqual(err.lock, lock);
        return true;
      }
    );
  });

  it("parses Retry-After header on 429 responses", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "too many requests", code: "rate_limited" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "45",
        },
      });

    await assert.rejects(
      () => atlasApi.getTopology(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 429);
        assert.equal(err.data?.retryAfterSeconds, 45);
        return true;
      }
    );
  });
});
