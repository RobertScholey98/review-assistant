/**
 * How many requests one caller may make: `burst` at once, and `perMinute` from then on. A caller is whatever key the
 * listener gives, such as a device's ID, or one key for everyone who has not yet proved who they are.
 */
export type Limit = { readonly burst: number; readonly perMinute: number };

/** Callers remembered at once. Past this the one that asked longest ago is forgotten, and starts again with a full allowance. */
const KEYS = 1024;

/**
 * Counts requests against a limit, each key by itself. `take` answers whether the request may go ahead, and when it
 * may not, how many seconds to wait before the next one would.
 */
export function rateLimiter(limit: Limit, now: () => number = Date.now) {
  const buckets = new Map<string, { left: number; at: number }>();
  const perMs = limit.perMinute / 60_000;
  return {
    take(key: string): { readonly ok: true } | { readonly ok: false; readonly retryAfter: number } {
      const time = now();
      const held = buckets.get(key);
      // A clock that went back refills nothing.
      const left = held === undefined ? limit.burst : Math.min(limit.burst, held.left + Math.max(0, time - held.at) * perMs);
      buckets.delete(key);
      if (left < 1) {
        buckets.set(key, { left, at: time });
        return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - left) / perMs / 1000)) };
      }
      buckets.set(key, { left: left - 1, at: time });
      if (buckets.size > KEYS) buckets.delete(buckets.keys().next().value!);
      return { ok: true };
    },
  };
}
