import type {
  BulkheadPolicy,
  CircuitBreakerFallback,
  CircuitBreakerPolicy,
  EdgeResiliencePolicy,
  RateLimitPolicy,
  RetryPolicy,
} from "./types.ts";

export const RESILIENCE_BOUNDS = {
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
} as const;

const VALID_CB_FALLBACKS = new Set<CircuitBreakerFallback>(["fail_fast", "degraded_ok"]);

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
}

function isPlainSubPolicy<T extends object>(raw: T | undefined): raw is T {
  return isPlainObject(raw);
}

function isFiniteNumber(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isFinite(raw);
}

function sanitizeCircuitBreaker(raw: unknown): CircuitBreakerPolicy | undefined {
  if (!isPlainObject(raw) || typeof raw.enabled !== "boolean") return undefined;
  const out: CircuitBreakerPolicy = { enabled: raw.enabled };
  if (
    isFiniteNumber(raw.errorThresholdPercent) &&
    raw.errorThresholdPercent >= RESILIENCE_BOUNDS.cbErrorThresholdMin &&
    raw.errorThresholdPercent <= RESILIENCE_BOUNDS.cbErrorThresholdMax
  ) {
    out.errorThresholdPercent = raw.errorThresholdPercent;
  }
  if (
    typeof raw.fallback === "string" &&
    VALID_CB_FALLBACKS.has(raw.fallback as CircuitBreakerFallback)
  ) {
    out.fallback = raw.fallback as CircuitBreakerFallback;
  }
  return out;
}

function sanitizeRateLimit(raw: unknown): RateLimitPolicy | undefined {
  if (!isPlainObject(raw) || typeof raw.enabled !== "boolean") return undefined;
  if (!isFiniteNumber(raw.maxRps) || raw.maxRps < RESILIENCE_BOUNDS.rateLimitMaxRpsMin) {
    return undefined;
  }
  return {
    enabled: raw.enabled,
    maxRps: Math.min(RESILIENCE_BOUNDS.rateLimitMaxRpsMax, raw.maxRps),
  };
}

function sanitizeRetry(raw: unknown): RetryPolicy | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (
    !isFiniteNumber(raw.maxAttempts) ||
    raw.maxAttempts < RESILIENCE_BOUNDS.retryMaxAttemptsMin
  ) {
    return undefined;
  }
  const normalized = Math.min(
    RESILIENCE_BOUNDS.retryMaxAttemptsMax,
    Math.floor(raw.maxAttempts)
  );
  const out: RetryPolicy = {
    // Normalize -0 to +0 so JSON/deepStrictEqual assertions stay consistent.
    maxAttempts: normalized === 0 ? 0 : normalized,
  };
  if (
    isFiniteNumber(raw.budgetFraction) &&
    raw.budgetFraction >= RESILIENCE_BOUNDS.retryBudgetMin &&
    raw.budgetFraction <= RESILIENCE_BOUNDS.retryBudgetMax
  ) {
    out.budgetFraction = raw.budgetFraction;
  }
  return out;
}

function sanitizeBulkhead(raw: unknown): BulkheadPolicy | undefined {
  if (!isPlainObject(raw) || typeof raw.enabled !== "boolean") return undefined;
  if (
    !isFiniteNumber(raw.maxConcurrent) ||
    raw.maxConcurrent < RESILIENCE_BOUNDS.bulkheadMaxConcurrentMin
  ) {
    return undefined;
  }
  return {
    enabled: raw.enabled,
    maxConcurrent: Math.min(
      RESILIENCE_BOUNDS.bulkheadMaxConcurrentMax,
      Math.floor(raw.maxConcurrent)
    ),
  };
}

/**
 * Validates and normalizes an untrusted edge resilience policy object.
 * Drops malformed sub-policies while keeping valid sibling ones.
 * Returns undefined when input is not a plain object or no valid sub-policies remain.
 */
export function sanitizeEdgeResiliencePolicy(raw: unknown): EdgeResiliencePolicy | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: EdgeResiliencePolicy = {};
  const circuitBreaker = sanitizeCircuitBreaker(raw.circuitBreaker);
  const rateLimit = sanitizeRateLimit(raw.rateLimit);
  const retry = sanitizeRetry(raw.retry);
  const bulkhead = sanitizeBulkhead(raw.bulkhead);
  if (circuitBreaker) out.circuitBreaker = circuitBreaker;
  if (rateLimit) out.rateLimit = rateLimit;
  if (retry) out.retry = retry;
  if (bulkhead) out.bulkhead = bulkhead;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Deep-clones an EdgeResiliencePolicy so callers never share mutable nested references.
 */
export function cloneEdgeResiliencePolicy(
  policy?: EdgeResiliencePolicy
): EdgeResiliencePolicy | undefined {
  if (!isPlainSubPolicy(policy)) return undefined;
  const out: EdgeResiliencePolicy = {};
  if (isPlainSubPolicy(policy.circuitBreaker)) {
    out.circuitBreaker = { ...policy.circuitBreaker };
  }
  if (isPlainSubPolicy(policy.rateLimit)) {
    out.rateLimit = { ...policy.rateLimit };
  }
  if (isPlainSubPolicy(policy.retry)) {
    out.retry = { ...policy.retry };
  }
  if (isPlainSubPolicy(policy.bulkhead)) {
    out.bulkhead = { ...policy.bulkhead };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Returns true if at least one resilience mechanism is active on the edge.
 * Note: retry with maxAttempts === 0 is still active (explicit override disabling retries).
 */
export function hasActiveResiliencePolicy(policy?: EdgeResiliencePolicy): boolean {
  if (!policy) return false;
  return (
    policy.circuitBreaker?.enabled === true ||
    policy.rateLimit?.enabled === true ||
    policy.retry !== undefined ||
    policy.bulkhead?.enabled === true
  );
}

/**
 * Formats active resilience policies as a compact badge pill in fixed deterministic order.
 */
export function formatEdgeResiliencePill(policy?: EdgeResiliencePolicy): string | null {
  if (!policy) return null;
  const tokens: string[] = [];
  if (policy.circuitBreaker?.enabled) {
    tokens.push("CB");
  }
  if (policy.rateLimit?.enabled) {
    tokens.push("RL");
  }
  if (policy.retry !== undefined) {
    tokens.push(policy.retry.maxAttempts > 0 ? "RT" : "RT0");
  }
  if (policy.bulkhead?.enabled) {
    tokens.push("BH");
  }
  return tokens.length > 0 ? tokens.join(" · ") : null;
}

/**
 * Returns deterministic human-readable summary lines for active resilience policies.
 */
export function describeEdgeResiliencePolicy(policy?: EdgeResiliencePolicy): string[] {
  if (!policy) return [];
  const lines: string[] = [];
  if (policy.circuitBreaker?.enabled) {
    const threshold =
      policy.circuitBreaker.errorThresholdPercent ?? RESILIENCE_BOUNDS.cbErrorThresholdDefault;
    const fallbackLabel =
      policy.circuitBreaker.fallback === "degraded_ok" ? "degraded OK" : "fail-fast";
    lines.push(`Circuit Breaker (trip >= ${threshold}%, ${fallbackLabel})`);
  }
  if (policy.rateLimit?.enabled) {
    lines.push(`Rate Limit (${policy.rateLimit.maxRps} RPS)`);
  }
  if (policy.retry !== undefined) {
    if (policy.retry.maxAttempts === 0) {
      lines.push("Retry disabled (0x)");
    } else if (policy.retry.budgetFraction !== undefined) {
      const pct = Number((policy.retry.budgetFraction * 100).toFixed(2));
      lines.push(`Retry (${policy.retry.maxAttempts}x, ${pct}% budget)`);
    } else {
      lines.push(`Retry (${policy.retry.maxAttempts}x)`);
    }
  }
  if (policy.bulkhead?.enabled) {
    lines.push(`Bulkhead (${policy.bulkhead.maxConcurrent} concurrent)`);
  }
  return lines;
}
