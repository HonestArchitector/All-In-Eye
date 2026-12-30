import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DraftEdge, StressEdgeMetrics } from "../../domain/types.ts";
import {
  formatDraftEdgePill,
  getDraftEdgePillColors,
  isCircuitBreakerOpen,
  shouldShowStressParticles,
  TRIPPED_BREAKER_DASH,
} from "./edgeResilienceVisuals.ts";

function makeSimEdge(overrides: Partial<StressEdgeMetrics> = {}): StressEdgeMetrics {
  return {
    edgeId: "e1",
    from: "a",
    to: "b",
    kind: "http",
    sync: true,
    rps: 0,
    p95LatencyMs: 0,
    errorRate: 0,
    timeoutBreached: false,
    status: "healthy",
    ...overrides,
  };
}

describe("edgeResilienceVisuals", () => {
  it("handles legacy edge with no label, policy, or stress data", () => {
    const edge: DraftEdge = { id: "e1", from: "a", to: "b" };
    const pill = formatDraftEdgePill(edge);

    assert.equal(pill.pillLabel, "double-click");
    assert.equal(pill.suffix, null);
    assert.equal(pill.tone, "neutral");
    assert.equal(pill.showPill, false);
    assert.equal(pill.priority, 0);
    assert.equal(pill.isBoldAlert, false);
    assert.ok(pill.pillW >= 44 && pill.pillW <= 204);
    assert.ok(pill.tooltip.includes("Edge (sync)"));
    assert.ok(pill.tooltip.includes("Double-click to label"));
  });

  it("handles legacy edge with label only and timeout", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      label: "GET /orders",
      sync: false,
      timeoutMs: 250,
    };
    const pill = formatDraftEdgePill(edge);

    assert.equal(pill.pillLabel, "GET /orders");
    assert.equal(pill.suffix, null);
    assert.equal(pill.tone, "neutral");
    assert.equal(pill.showPill, true);
    assert.ok(pill.tooltip.includes("GET /orders (async, timeout 250ms)"));
    assert.ok(pill.tooltip.includes("Double-click to label"));
  });

  it("formats static policy pills cleanly without double-click fallback", () => {
    assert.equal(
      formatDraftEdgePill({
        id: "e1",
        from: "a",
        to: "b",
        resilience: {
          circuitBreaker: { enabled: true },
          rateLimit: { enabled: true, maxRps: 500 },
        },
      }).pillLabel,
      "CB · RL"
    );

    const rt0 = formatDraftEdgePill({
      id: "e2",
      from: "a",
      to: "b",
      resilience: { retry: { maxAttempts: 0 } },
    });
    assert.equal(rt0.pillLabel, "RT0");
    assert.equal(rt0.tone, "policy");
    assert.equal(rt0.showPill, true);
    assert.ok(!rt0.tooltip.includes("Double-click to label"));

    const bh = formatDraftEdgePill({
      id: "e3",
      from: "a",
      to: "b",
      resilience: { bulkhead: { enabled: true, maxConcurrent: 40 } },
    });
    assert.equal(bh.pillLabel, "BH");

    const all4 = formatDraftEdgePill({
      id: "e4",
      from: "a",
      to: "b",
      label: "POST /pay",
      resilience: {
        circuitBreaker: { enabled: true, errorThresholdPercent: 30, fallback: "degraded_ok" },
        rateLimit: { enabled: true, maxRps: 120 },
        retry: { maxAttempts: 2, budgetFraction: 0.2 },
        bulkhead: { enabled: true, maxConcurrent: 16 },
      },
    });
    assert.equal(all4.suffix, "CB · RL · RT · BH");
    assert.equal(all4.tone, "policy");
    assert.ok(all4.tooltip.includes("Circuit Breaker (trip >= 30%, degraded OK)"));
    assert.ok(all4.tooltip.includes("Rate Limit (120 RPS)"));
    assert.ok(all4.tooltip.includes("Retry (2x, 20% budget)"));
    assert.ok(all4.tooltip.includes("Bulkhead (16 concurrent)"));
  });

  it("enforces deterministic stress suffix priority order", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      label: "pay",
      resilience: { circuitBreaker: { enabled: true } },
    };

    const cb = formatDraftEdgePill(
      edge,
      makeSimEdge({
        circuitBreakerOpen: true,
        timeoutBreached: true,
        shedRps: 50,
        bulkheadSaturated: true,
        rps: 100,
        p95LatencyMs: 900,
        status: "critical",
      })
    );
    assert.equal(cb.suffix, "CB OPEN");
    assert.equal(cb.tone, "cb_open");
    assert.equal(cb.priority, 20);
    assert.equal(cb.isBoldAlert, true);

    const to = formatDraftEdgePill(
      edge,
      makeSimEdge({
        timeoutBreached: true,
        shedRps: 50,
        bulkheadSaturated: true,
        rps: 100,
        p95LatencyMs: 900,
        status: "critical",
      })
    );
    assert.equal(to.suffix, "TIMEOUT");
    assert.equal(to.tone, "timeout");
    assert.equal(to.priority, 12);
    assert.equal(to.isBoldAlert, false);

    const shed = formatDraftEdgePill(
      edge,
      makeSimEdge({
        shedRps: 24.6,
        bulkheadSaturated: true,
        rps: 100,
        p95LatencyMs: 120,
        status: "degraded",
      })
    );
    assert.equal(shed.suffix, "SHED -25/s");
    assert.equal(shed.tone, "shed");
    assert.equal(shed.priority, 8);

    const bh = formatDraftEdgePill(
      edge,
      makeSimEdge({
        bulkheadSaturated: true,
        rps: 100,
        p95LatencyMs: 80,
        status: "degraded",
      })
    );
    assert.equal(bh.suffix, "BH FULL");
    assert.equal(bh.tone, "bulkhead");
    assert.equal(bh.priority, 12);

    const healthyTraffic = formatDraftEdgePill(
      edge,
      makeSimEdge({ rps: 142.4, p95LatencyMs: 18.7, status: "healthy" })
    );
    assert.equal(healthyTraffic.suffix, "142/s 19ms");
    assert.equal(healthyTraffic.tone, "healthy");
    assert.equal(healthyTraffic.priority, 0);

    const critTraffic = formatDraftEdgePill(
      edge,
      makeSimEdge({ rps: 500, p95LatencyMs: 420, status: "critical" })
    );
    assert.equal(critTraffic.suffix, "500/s 420ms");
    assert.equal(critTraffic.tone, "timeout");
    assert.equal(critTraffic.priority, 12);

    const degTraffic = formatDraftEdgePill(
      edge,
      makeSimEdge({ rps: 200, p95LatencyMs: 150, status: "degraded" })
    );
    assert.equal(degTraffic.suffix, "200/s 150ms");
    assert.equal(degTraffic.tone, "shed");
    assert.equal(degTraffic.priority, 0);
  });

  it("ignores fractional shedRps below 1", () => {
    const edge: DraftEdge = { id: "e1", from: "a", to: "b", label: "api" };
    const pill = formatDraftEdgePill(
      edge,
      makeSimEdge({ shedRps: 0.75, rps: 100, p95LatencyMs: 40, status: "degraded" })
    );
    assert.equal(pill.suffix, "100/s 40ms");
    assert.equal(pill.tone, "shed");
    assert.ok(!pill.tooltip.includes("Shedding"));
  });

  it("falls back to static policy pill when simEdge has rps <= 0 and no alert flags", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      resilience: { rateLimit: { enabled: true, maxRps: 300 } },
    };
    const pill = formatDraftEdgePill(edge, makeSimEdge({ rps: 0 }));
    assert.equal(pill.suffix, "RL");
    assert.equal(pill.pillLabel, "RL");
    assert.equal(pill.tone, "policy");
    assert.equal(pill.priority, 0);
  });

  it("truncates long baseLabel while preserving full suffix within 28 chars and max width 204", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      label: "POST /v1/payments/authorize-and-capture",
      resilience: {
        circuitBreaker: { enabled: true },
        rateLimit: { enabled: true, maxRps: 100 },
        retry: { maxAttempts: 2 },
        bulkhead: { enabled: true, maxConcurrent: 20 },
      },
    };
    const pill = formatDraftEdgePill(edge);

    assert.equal(pill.suffix, "CB · RL · RT · BH");
    assert.ok(pill.pillLabel.endsWith(" · CB · RL · RT · BH"));
    assert.ok(pill.pillLabel.includes("…"));
    assert.ok(pill.pillLabel.length <= 28);
    assert.ok(pill.pillW <= 204);
  });

  it("truncates long plain labels without suffix to 28 chars with ellipsis and max width 204", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      label: "POST /v1/checkout/authorize-and-capture-order",
    };
    const pill = formatDraftEdgePill(edge);

    assert.equal(pill.suffix, null);
    assert.ok(pill.pillLabel.endsWith("…"));
    assert.equal(pill.pillLabel.length, 28);
    assert.ok(pill.pillW <= 204);
  });

  it("controls stress particles and circuit breaker state helpers", () => {
    assert.equal(TRIPPED_BREAKER_DASH, "8 6");
    assert.equal(isCircuitBreakerOpen(undefined), false);
    assert.equal(isCircuitBreakerOpen({ circuitBreakerOpen: false }), false);
    assert.equal(isCircuitBreakerOpen({ circuitBreakerOpen: true }), true);

    assert.equal(shouldShowStressParticles(undefined), false);
    assert.equal(shouldShowStressParticles({ rps: 0, circuitBreakerOpen: false }), false);
    assert.equal(shouldShowStressParticles({ rps: 150, circuitBreakerOpen: true }), false);
    assert.equal(shouldShowStressParticles({ rps: 150, circuitBreakerOpen: false }), true);
  });

  it("preserves CB OPEN critical fill and white text when selected", () => {
    for (const theme of ["light", "dark"] as const) {
      const selectedCb = getDraftEdgePillColors("cb_open", theme, true);
      assert.equal(selectedCb.fill, "#991b1b");
      assert.equal(selectedCb.text, "#ffffff");
      assert.equal(selectedCb.stroke, theme === "dark" ? "#3b82f6" : "#2563eb");

      const selectedPolicy = getDraftEdgePillColors("policy", theme, true);
      assert.equal(selectedPolicy.stroke, theme === "dark" ? "#3b82f6" : "#2563eb");
      assert.equal(selectedPolicy.text, theme === "dark" ? "#60a5fa" : "#1d4ed8");
    }
  });

  it("includes all policy descriptions and stress flags in tooltip", () => {
    const edge: DraftEdge = {
      id: "e1",
      from: "a",
      to: "b",
      label: "checkout",
      resilience: {
        circuitBreaker: { enabled: true, errorThresholdPercent: 40, fallback: "fail_fast" },
      },
    };
    const pill = formatDraftEdgePill(
      edge,
      makeSimEdge({
        rps: 320,
        p95LatencyMs: 640,
        errorRate: 48,
        circuitBreakerOpen: true,
        timeoutBreached: true,
        shedRps: 75,
        retryExtraRps: 45,
        bulkheadSaturated: true,
        status: "critical",
      })
    );

    assert.ok(pill.tooltip.includes("Circuit Breaker (trip >= 40%, fail-fast)"));
    assert.ok(pill.tooltip.includes("Stress: 320 RPS · p95 640ms · err 48%"));
    assert.ok(pill.tooltip.includes("Circuit breaker open"));
    assert.ok(pill.tooltip.includes("Timeout breached"));
    assert.ok(pill.tooltip.includes("Shedding 75/s"));
    assert.ok(pill.tooltip.includes("Retry +45/s"));
    assert.ok(pill.tooltip.includes("Bulkhead saturated"));
  });
});
