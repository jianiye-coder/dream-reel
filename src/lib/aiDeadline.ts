// One time budget per AI request, shared across the provider fallback chain.
//
// Each attempt gets min(perAttemptMs, what is left), so a slow first provider still leaves the
// fallback a real chance, and the reader never waits longer than totalMs for an answer or an error.
// The attempt's signal stays armed until done() is called, so it also covers reading the body,
// not just the response headers.

/** Below this, a new attempt cannot plausibly finish; give up instead of starting it. */
const MIN_ATTEMPT_MS = 3_000;

export type AiAttempt = {
  signal: AbortSignal;
  /** Disarm the timer once the response body has been read (or the attempt was abandoned). */
  done: () => void;
};

export type AiDeadline = {
  /** Milliseconds left in the whole budget. */
  remaining: () => number;
  /** Start an attempt, or null when too little time is left for one. */
  attempt: () => AiAttempt | null;
};

export function createAiDeadline(
  totalMs: number,
  perAttemptMs: number,
  now: () => number = Date.now,
): AiDeadline {
  const endsAt = now() + totalMs;
  const remaining = () => Math.max(0, endsAt - now());
  return {
    remaining,
    attempt() {
      const budget = Math.min(perAttemptMs, remaining());
      if (budget < MIN_ATTEMPT_MS) return null;
      const controller = new AbortController();
      // abort() with no reason, so fetch and body reads fail with name "AbortError", which the
      // routes check for; AbortSignal.timeout() or a reason would turn it into "TimeoutError".
      const timer = setTimeout(() => controller.abort(), budget);
      return { signal: controller.signal, done: () => clearTimeout(timer) };
    },
  };
}

/**
 * Budgets per route. The clock starts after sign-in and quota checks, so each route's maxDuration
 * sits well above its total: a slow database before or after the AI call must not get the function
 * killed before the refund runs.
 */
export const AI_BUDGETS = {
  // follow-up conversation: eval P95 was 17 s on Groq; 30 s per try leaves OpenAI at least 25 s
  chat: { totalMs: 55_000, perAttemptMs: 30_000 },
  // full analysis writes up to 3,000 tokens: 40 s each for both providers
  analysis: { totalMs: 80_000, perAttemptMs: 40_000 },
  // a 40-token title
  title: { totalMs: 15_000, perAttemptMs: 15_000 },
} as const;
