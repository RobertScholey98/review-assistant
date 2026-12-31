import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostIdleMs, watchIdle } from "../src/server/hostIdle";

const TEN_MINUTES = 600_000;

describe("REVIEW_HOST_IDLE_MS", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is ten minutes when unset", () => {
    expect(hostIdleMs({})).toBe(TEN_MINUTES);
  });

  it("takes a non-negative whole number, where 0 is never", () => {
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: "0" })).toBe(0);
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: "1" })).toBe(1);
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: "90000" })).toBe(90_000);
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: "007" })).toBe(7);
  });

  it("takes the number with the space a Windows prompt leaves around it", () => {
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: "0 " })).toBe(0);
    expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: " 250 " })).toBe(250);
  });

  it("reads anything else as unset", () => {
    for (const value of ["", " ", "-1", "-0", "+5", "1.5", "5.0", "1e3", "0x10", "5m", "ten", "1 000", "1,000", "Infinity", "NaN", "9".repeat(20)])
      expect(hostIdleMs({ REVIEW_HOST_IDLE_MS: value }), JSON.stringify(value)).toBe(TEN_MINUTES);
  });

  it("reads the process's own environment when given none", () => {
    vi.stubEnv("REVIEW_HOST_IDLE_MS", "1234");
    expect(hostIdleMs()).toBe(1234);
  });
});

describe("watching for an idle host", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    for (const watcher of open.splice(0)) watcher.close();
    vi.useRealTimers();
  });

  const IDLE = 1000;
  /** Longer than the watcher may take past the limit to see that it has passed. */
  const SLACK = IDLE / 2;
  const open: { close(): void }[] = [];
  /** A watcher whose work the test turns on and off. */
  const watch = (idleMs = IDLE, working = false) => {
    const state = { working, asked: 0 };
    const stop = vi.fn<() => void>();
    const watcher = watchIdle({ idleMs, busy: () => (state.asked++, state.working), stop });
    open.push(watcher);
    return { state, stop, watcher };
  };
  const pass = (ms: number) => { vi.advanceTimersByTime(ms); };

  it("stops a host that has done nothing for the whole limit, and not before", () => {
    const { stop } = watch();
    pass(IDLE - 1);
    expect(stop).not.toHaveBeenCalled();
    pass(1 + SLACK);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("never stops while there is work", () => {
    const { stop } = watch(IDLE, true);
    pass(IDLE * 100);
    expect(stop).not.toHaveBeenCalled();
  });

  it("waits the whole limit again after work it saw", () => {
    const { state, stop } = watch(IDLE, true);
    pass(IDLE * 3);
    // The work ends here, so no later look can have found any.
    state.working = false;
    pass(IDLE - 1);
    expect(stop).not.toHaveBeenCalled();
    pass(1 + SLACK);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("starts over when work turns up just before the limit", () => {
    const { state, stop } = watch();
    pass(IDLE - 1);
    state.working = true;
    pass(IDLE * 3);
    expect(stop).not.toHaveBeenCalled();
    state.working = false;
    pass(IDLE - 1);
    expect(stop).not.toHaveBeenCalled();
    pass(1 + SLACK);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("waits the whole limit again after a touch", () => {
    const { stop, watcher } = watch();
    pass(IDLE - 100);
    watcher.touch();
    pass(IDLE - 1);
    expect(stop).not.toHaveBeenCalled();
    pass(1 + SLACK);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("never stops a host that keeps being touched", () => {
    const { stop, watcher } = watch();
    for (let i = 0; i < 50; i++) {
      pass(IDLE - 1);
      watcher.touch();
    }
    expect(stop).not.toHaveBeenCalled();
  });

  it("sees work much shorter than a long limit", () => {
    const { state, stop } = watch(TEN_MINUTES);
    pass(TEN_MINUTES / 2);
    state.working = true;
    pass(20_000);
    state.working = false;
    // Without the work, the limit would have passed in here.
    pass(TEN_MINUTES - 20_000 - 1);
    expect(stop).not.toHaveBeenCalled();
    pass(TEN_MINUTES);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("stops once, whatever happens afterwards", () => {
    const { state, stop, watcher } = watch();
    pass(IDLE * 2);
    expect(stop).toHaveBeenCalledTimes(1);
    const asked = state.asked;
    watcher.touch();
    pass(IDLE * 5);
    state.working = true;
    pass(IDLE * 5);
    state.working = false;
    pass(IDLE * 5);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(state.asked).toBe(asked);
  });

  it("ends when it is closed, and may be closed again", () => {
    const { state, stop, watcher } = watch();
    pass(IDLE - 1);
    const asked = state.asked;
    watcher.close();
    watcher.close();
    watcher.touch();
    pass(IDLE * 10);
    expect(stop).not.toHaveBeenCalled();
    expect(state.asked).toBe(asked);
  });

  it("leaves a limit of 0 to the caller, who starts no watcher for it", () => {
    // 0 means never, but a watcher given it stops at its first quiet look.
    const { stop } = watch(0);
    pass(100);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("doesn't keep the process alive", () => {
    vi.useRealTimers();
    const made = vi.spyOn(globalThis, "setInterval");
    try {
      watch(TEN_MINUTES);
      expect(made.mock.results.map((result) => (result.value as NodeJS.Timeout).hasRef())).toEqual([false]);
    } finally {
      made.mockRestore();
    }
  });
});
