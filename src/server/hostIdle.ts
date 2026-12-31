const DEFAULT_IDLE_MS = 10 * 60_000;
const MIN_SAMPLE_MS = 10;
const MAX_SAMPLE_MS = 15_000;

/** `REVIEW_HOST_IDLE_MS`: ten minutes when unset, 0 for never. Anything but a non-negative whole number reads as unset. */
export function hostIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  // `set REVIEW_HOST_IDLE_MS=0 && …` in a Windows prompt keeps the space before `&&` in the value.
  const text = env.REVIEW_HOST_IDLE_MS?.trim() ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(value) ? value : DEFAULT_IDLE_MS;
}

/**
 * Calls `stop` once, after `busy` has answered false and nothing was touched for `idleMs`.
 *
 * Expects a positive `idleMs`. 0 means never, and it is the caller that reads it so, by starting no watcher.
 */
export function watchIdle(options: { readonly idleMs: number; readonly busy: () => boolean; readonly stop: () => void }): { touch(): void; close(): void } {
  // Null until a sample finds nothing going on. Stopping early would cut off work, so anything seen in between clears it.
  let quietSince: number | null = null;
  const close = (): void => clearInterval(timer);
  const sample = (): void => {
    // Asked in the tick that decides, so a spell that only looks old, as after the machine slept, can't end work that is going on now.
    if (options.busy()) {
      quietSince = null;
      return;
    }
    // A clock the user or a time sync can set would let the spell jump ahead.
    const now = performance.now();
    quietSince ??= now;
    if (now - quietSince < options.idleMs) return;
    close();
    options.stop();
  };
  // The end of a writer or a test isn't announced to the HTTP layer, so the watcher asks, and often enough to see short work.
  const timer = setInterval(sample, Math.max(MIN_SAMPLE_MS, Math.min(options.idleMs / 4, MAX_SAMPLE_MS)));
  // A host with nothing else left to do must be free to exit.
  timer.unref();
  return {
    touch() {
      quietSince = null;
    },
    close,
  };
}
