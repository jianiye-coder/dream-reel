import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiDeadline } from "@/lib/aiDeadline";

afterEach(() => vi.useRealTimers());

describe("AI time budget", () => {
  it("caps each attempt and leaves the fallback what remains", () => {
    vi.useFakeTimers();
    const deadline = createAiDeadline(55_000, 40_000);

    const first = deadline.attempt();
    expect(first).not.toBeNull();
    vi.advanceTimersByTime(39_999);
    expect(first!.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(first!.signal.aborted).toBe(true);

    expect(deadline.remaining()).toBe(15_000);
    const second = deadline.attempt();
    vi.advanceTimersByTime(14_999);
    expect(second!.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(second!.signal.aborted).toBe(true);
    expect(deadline.attempt()).toBeNull();
  });

  it("refuses to start an attempt with under 3 seconds left", () => {
    vi.useFakeTimers();
    const deadline = createAiDeadline(10_000, 10_000);
    vi.advanceTimersByTime(7_001);
    expect(deadline.attempt()).toBeNull();
  });

  it("done() disarms the timer", () => {
    vi.useFakeTimers();
    const attempt = createAiDeadline(10_000, 10_000).attempt()!;
    attempt.done();
    vi.advanceTimersByTime(20_000);
    expect(attempt.signal.aborted).toBe(false);
  });
});
