import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RESILIENCE_BOUNDS,
  cloneEdgeResiliencePolicy,
  describeEdgeResiliencePolicy,
  formatEdgeResiliencePill,
  hasActiveResiliencePolicy,
  sanitizeEdgeResiliencePolicy,
} from "./edgeResilience.ts";
import { extractBoardEdgeMeta } from "./stressProfiles.ts";
import type { DraftOverlay, EdgeResiliencePolicy } from "./types.ts";

describe("edgeResilience", () => {
  it("exports expected RESILIENCE_BOUNDS constants", () => {
    assert.deepEqual(RESILIENCE_BOUNDS, {
      cbErrorThresholdMin: 1,
      cbErrorThresholdMax: 100,
      cbErrorThresholdDefault: 25,
      rateLimitMaxRpsMin: 1,
      rateLimitMaxRpsMax: 1_000_000,
      retryMaxAttemptsMin: 0,
      retryMaxAttemptsMax: 5,
      retryBudgetMin: 0.05,
      retryBudgetMax: 1,
      bulkheadMaxConcurrentMin: 1,
      bulkheadMaxConcurrentMax: 10_000,
    });
  });

  it("sanitizes valid full policies including retry.maxAttempts === 0 and boundary values", () => {
    const full = sanitizeEdgeResiliencePolicy({
      circuitBreaker: { enabled: true, errorThresholdPercent: 1, fallback: "fail_fast" },
      rateLimit: { enabled: true, maxRps: 2_500_000 },
      retry: { maxAttempts: 3.9, budgetFraction: 0.05 },
      bulkhead: { enabled: true, maxConcurrent: 20_000.7 },
    });
    assert.deepEqual(full, {
      circuitBreaker: { enabled: true, errorThresholdPercent: 1, fallback: "fail_fast" },
      rateLimit: { enabled: true, maxRps: 1_000_000 },
      retry: { maxAttempts: 3, budgetFraction: 0.05 },
      bulkhead: { enabled: true, maxConcurrent: 10_000 },
    });

    const upper = sanitizeEdgeResiliencePolicy({
      circuitBreaker: { enabled: false, errorThresholdPercent: 100, fallback: "degraded_ok" },
      retry: { maxAttempts: 0, budgetFraction: 1 },
    });
    assert.deepEqual(upper, {
      circuitBreaker: { enabled: false, errorThresholdPercent: 100, fallback: "degraded_ok" },
      retry: { maxAttempts: 0, budgetFraction: 1 },
    });

    const retryClamped = sanitizeEdgeResiliencePolicy({
      retry: { maxAttempts: 9 },
    });
    assert.deepEqual(retryClamped, {
      retry: { maxAttempts: 5 },
    });

    const negZero = sanitizeEdgeResiliencePolicy({
      retry: { maxAttempts: -0 },
    });
    assert.ok(negZero?.retry);
    assert.equal(Object.is(negZero.retry.maxAttempts, 0), true);
  });

  it("drops invalid sub-policies, out-of-range optional fields, NaN/Infinity, arrays, and primitives", () => {
    assert.equal(sanitizeEdgeResiliencePolicy(null), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy(undefined), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy("cb"), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy(42), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy(true), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy([]), undefined);
    assert.equal(sanitizeEdgeResiliencePolicy({}), undefined);

    const mixed = sanitizeEdgeResiliencePolicy({
      circuitBreaker: {
        enabled: true,
        errorThresholdPercent: 0,
        fallback: "open_always",
      },
      rateLimit: { enabled: true, maxRps: 0 },
      retry: { maxAttempts: 2, budgetFraction: 0.049 },
      bulkhead: { enabled: true, maxConcurrent: Number.POSITIVE_INFINITY },
    });
    assert.deepEqual(mixed, {
      circuitBreaker: { enabled: true },
      retry: { maxAttempts: 2 },
    });

    const allBad = sanitizeEdgeResiliencePolicy({
      circuitBreaker: { enabled: "yes" },
      rateLimit: { enabled: true, maxRps: Number.NaN },
      retry: { maxAttempts: -1 },
      bulkhead: { enabled: true, maxConcurrent: 0.5 },
    });
    assert.equal(allBad, undefined);

    const arraySubPolicies = sanitizeEdgeResiliencePolicy({
      circuitBreaker: [],
      rateLimit: [],
      retry: [],
      bulkhead: [],
    });
    assert.equal(arraySubPolicies, undefined);

    const nonFiniteOptionals = sanitizeEdgeResiliencePolicy({
      circuitBreaker: { enabled: true, errorThresholdPercent: Number.NaN },
      retry: { maxAttempts: 1, budgetFraction: Number.POSITIVE_INFINITY },
    });
    assert.deepEqual(nonFiniteOptionals, {
      circuitBreaker: { enabled: true },
      retry: { maxAttempts: 1 },
    });
  });

  it("deep-clones policies so mutating the clone never mutates the source", () => {
    assert.equal(cloneEdgeResiliencePolicy(undefined), undefined);
    assert.equal(cloneEdgeResiliencePolicy({}), undefined);

    const source: EdgeResiliencePolicy = {
      circuitBreaker: { enabled: true, errorThresholdPercent: 30, fallback: "fail_fast" },
      rateLimit: { enabled: true, maxRps: 500 },
      retry: { maxAttempts: 2, budgetFraction: 0.2 },
      bulkhead: { enabled: true, maxConcurrent: 64 },
    };
    const cloned = cloneEdgeResiliencePolicy(source);
    assert.ok(cloned);
    assert.deepEqual(cloned, source);
    assert.notEqual(cloned, source);
    assert.notEqual(cloned.circuitBreaker, source.circuitBreaker);
    assert.notEqual(cloned.rateLimit, source.rateLimit);
    assert.notEqual(cloned.retry, source.retry);
    assert.notEqual(cloned.bulkhead, source.bulkhead);

    cloned.circuitBreaker!.errorThresholdPercent = 80;
    cloned.rateLimit!.maxRps = 10;
    cloned.retry!.maxAttempts = 0;
    cloned.bulkhead!.maxConcurrent = 4;

    assert.equal(source.circuitBreaker?.errorThresholdPercent, 30);
    assert.equal(source.rateLimit?.maxRps, 500);
    assert.equal(source.retry?.maxAttempts, 2);
    assert.equal(source.bulkhead?.maxConcurrent, 64);

    const malformed = cloneEdgeResiliencePolicy({
      circuitBreaker: "bad",
      rateLimit: [],
      retry: { maxAttempts: 1 },
      bulkhead: null,
    } as unknown as EdgeResiliencePolicy);
    assert.deepEqual(malformed, { retry: { maxAttempts: 1 } });
  });

  it("computes hasActiveResiliencePolicy accurately", () => {
    assert.equal(hasActiveResiliencePolicy(undefined), false);
    assert.equal(hasActiveResiliencePolicy({}), false);
    assert.equal(
      hasActiveResiliencePolicy({
        circuitBreaker: { enabled: false },
        rateLimit: { enabled: false, maxRps: 100 },
        bulkhead: { enabled: false, maxConcurrent: 10 },
      }),
      false
    );
    assert.equal(hasActiveResiliencePolicy({ circuitBreaker: { enabled: true } }), true);
    assert.equal(hasActiveResiliencePolicy({ rateLimit: { enabled: true, maxRps: 100 } }), true);
    assert.equal(hasActiveResiliencePolicy({ retry: { maxAttempts: 0 } }), true);
    assert.equal(hasActiveResiliencePolicy({ retry: { maxAttempts: 2 } }), true);
    assert.equal(hasActiveResiliencePolicy({ bulkhead: { enabled: true, maxConcurrent: 8 } }), true);
  });

  it("formats compact pills in fixed CB -> RL -> RT/RT0 -> BH order", () => {
    assert.equal(formatEdgeResiliencePill(undefined), null);
    assert.equal(
      formatEdgeResiliencePill({
        circuitBreaker: { enabled: false },
        rateLimit: { enabled: false, maxRps: 200 },
        bulkhead: { enabled: false, maxConcurrent: 32 },
      }),
      null
    );
    assert.equal(
      formatEdgeResiliencePill({
        bulkhead: { enabled: true, maxConcurrent: 32 },
        retry: { maxAttempts: 2 },
        rateLimit: { enabled: true, maxRps: 200 },
        circuitBreaker: { enabled: true },
      }),
      "CB · RL · RT · BH"
    );
    assert.equal(
      formatEdgeResiliencePill({
        retry: { maxAttempts: 0 },
        bulkhead: { enabled: true, maxConcurrent: 16 },
      }),
      "RT0 · BH"
    );
  });

  it("describes active policies deterministically", () => {
    assert.deepEqual(describeEdgeResiliencePolicy(undefined), []);
    assert.deepEqual(
      describeEdgeResiliencePolicy({
        circuitBreaker: { enabled: false, errorThresholdPercent: 50 },
        rateLimit: { enabled: false, maxRps: 100 },
        bulkhead: { enabled: false, maxConcurrent: 10 },
      }),
      []
    );
    assert.deepEqual(
      describeEdgeResiliencePolicy({
        circuitBreaker: { enabled: true },
        rateLimit: { enabled: true, maxRps: 500 },
        retry: { maxAttempts: 2, budgetFraction: 0.2 },
        bulkhead: { enabled: true, maxConcurrent: 64 },
      }),
      [
        "Circuit Breaker (trip >= 25%, fail-fast)",
        "Rate Limit (500 RPS)",
        "Retry (2x, 20% budget)",
        "Bulkhead (64 concurrent)",
      ]
    );
    assert.deepEqual(
      describeEdgeResiliencePolicy({
        circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "degraded_ok" },
        retry: { maxAttempts: 3 },
      }),
      ["Circuit Breaker (trip >= 40%, degraded OK)", "Retry (3x)"]
    );
    assert.deepEqual(describeEdgeResiliencePolicy({ retry: { maxAttempts: 0 } }), [
      "Retry disabled (0x)",
    ]);
  });

  it("extractBoardEdgeMeta extracts resilience-only edges, guards timeoutMs, and isolates mutations", () => {
    const board: DraftOverlay = {
      id: "b-meta",
      name: "Meta Extraction",
      removedEdges: [],
      addedNodes: [],
      notes: [],
      addedEdges: [
        {
          id: "e:res-only",
          from: "a",
          to: "b",
          resilience: {
            circuitBreaker: { enabled: true, errorThresholdPercent: 35, fallback: "degraded_ok" },
            retry: { maxAttempts: 0 },
          },
        },
        {
          id: "e:bad-timeout",
          from: "a",
          to: "c",
          timeoutMs: Number.NaN,
          resilience: {
            rateLimit: { enabled: true, maxRps: 0 },
          },
        },
        {
          id: "e:sync-timeout",
          from: "b",
          to: "c",
          sync: true,
          timeoutMs: 250,
        },
        {
          id: "e:huge-timeout",
          from: "b",
          to: "d",
          timeoutMs: 999_999,
        },
      ],
    };

    const meta = extractBoardEdgeMeta(board);
    assert.deepEqual(Object.keys(meta).sort(), ["e:huge-timeout", "e:res-only", "e:sync-timeout"]);
    assert.deepEqual(meta["e:res-only"], {
      resilience: {
        circuitBreaker: { enabled: true, errorThresholdPercent: 35, fallback: "degraded_ok" },
        retry: { maxAttempts: 0 },
      },
    });
    assert.deepEqual(meta["e:sync-timeout"], { sync: true, timeoutMs: 250 });
    assert.deepEqual(meta["e:huge-timeout"], { timeoutMs: 300_000 });

    // Mutating extracted metadata must not mutate the source board edge
    meta["e:res-only"].resilience!.circuitBreaker!.errorThresholdPercent = 99;
    meta["e:res-only"].resilience!.retry!.maxAttempts = 4;
    assert.equal(board.addedEdges[0].resilience?.circuitBreaker?.errorThresholdPercent, 35);
    assert.equal(board.addedEdges[0].resilience?.retry?.maxAttempts, 0);
  });
});
