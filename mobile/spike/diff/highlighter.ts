/**
 * Colours only what is drawn. A row subscribes to its chunk when it mounts; the first subscriber puts the chunk in a
 * queue; the queue is worked through in idle time, one chunk at a time; and when a chunk is ready only its own
 * subscribers are told. This module imports nothing from React Native, so Node can run it.
 */
import type { Chunk } from "./rows.ts";
import { diffTokens, type Token } from "./syntax.ts";

/** A slice stops taking chunks once it has used this much time. One chunk can still run past it: a parse cannot be interrupted. */
export const SLICE_BUDGET_MS = 6;
/** How long a queued chunk may wait for idle time before it is tokenised anyway. */
const IDLE_TIMEOUT_MS = 200;

const IDLE = 0;
const QUEUED = 1;
const READY = 2;

export type ChunkTime = { readonly chunk: number; readonly rows: number; readonly ms: number };

export type HighlightStats = {
  readonly enabled: boolean;
  /** Chunks in the diff. */
  readonly chunks: number;
  readonly tokenised: number;
  /** Chunks that left the queue untokenised because every row of theirs had scrolled away. */
  readonly skipped: number;
  readonly queued: number;
  readonly slices: number;
  readonly totalMs: number;
  readonly worstMs: number;
  readonly worstRows: number;
  readonly worstSliceMs: number;
};

type Deadline = { timeRemaining(): number; readonly didTimeout: boolean };
type IdleGlobals = {
  requestIdleCallback?: (callback: (deadline: Deadline) => void, options?: { timeout: number }) => unknown;
};

const now = (): number => globalThis.performance.now();

export type Highlighter = ReturnType<typeof createHighlighter>;

export function createHighlighter(chunks: readonly Chunk[], startEnabled: boolean) {
  const state = new Uint8Array(chunks.length);
  const tokens = new Array<(readonly Token[] | undefined)[] | undefined>(chunks.length).fill(undefined);
  const listeners = new Map<number, Set<() => void>>();
  // Newest request last. The queue is read from the end, so what the user is looking at now is coloured first.
  const queue: number[] = [];
  /** How long each chunk took, in the order they were tokenised. */
  const times: ChunkTime[] = [];
  /** When each chunk became ready, on the `performance.now()` clock. Zero until then. */
  const readyAt = new Float64Array(chunks.length);
  let waiting: { left: Set<number>; done: () => void }[] = [];
  let enabled = startEnabled;
  let scheduled = false;
  let settled: (() => void) | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let skipped = 0;
  let slices = 0;
  let totalMs = 0;
  let worstMs = 0;
  let worstRows = 0;
  let worstSliceMs = 0;

  function request(chunk: number): void {
    if (state[chunk] !== IDLE) return;
    state[chunk] = QUEUED;
    queue.push(chunk);
    schedule();
  }

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    const idle = (globalThis as IdleGlobals).requestIdleCallback;
    if (typeof idle === "function") idle(slice, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(slice, 0);
  }

  function slice(deadline?: Deadline): void {
    scheduled = false;
    const started = now();
    let done = 0;
    while (queue.length > 0) {
      const chunk = queue.pop()!;
      if (!enabled || !listeners.has(chunk)) {
        // Nobody is looking at it any more. It is asked for again if it comes back into view.
        state[chunk] = IDLE;
        skipped += 1;
        continue;
      }
      tokenise(chunk);
      done += 1;
      // One chunk is always done, so the queue cannot starve. More are taken only while this slice is within its
      // budget and the engine still calls the time idle.
      if (now() - started >= SLICE_BUDGET_MS || (deadline !== undefined && !deadline.didTimeout && deadline.timeRemaining() <= 0)) break;
    }
    if (done > 0) {
      slices += 1;
      worstSliceMs = Math.max(worstSliceMs, now() - started);
    }
    if (queue.length > 0) schedule();
    else settleSoon();
  }

  function tokenise(chunk: number): void {
    const source = chunks[chunk]!;
    const started = now();
    const found = diffTokens(source.path, source.rows);
    tokens[chunk] = source.rows.map((row) => found.get(row));
    const ms = now() - started;
    state[chunk] = READY;
    readyAt[chunk] = now();
    times.push({ chunk, rows: source.rows.length, ms: Math.round(ms * 100) / 100 });
    totalMs += ms;
    if (ms > worstMs) {
      worstMs = ms;
      worstRows = source.rows.length;
    }
    const set = listeners.get(chunk);
    if (set) for (const listener of set) listener();
    waiting = waiting.filter((waiter) => {
      waiter.left.delete(chunk);
      if (waiter.left.size > 0) return true;
      waiter.done();
      return false;
    });
  }

  function settleSoon(): void {
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (queue.length === 0) settled?.();
    }, 500);
  }

  return {
    times,

    /** Called when the queue has been empty for half a second, so a screen can refresh its numbers without doing so mid-scroll. */
    onSettled(listener: (() => void) | null): void {
      settled = listener;
    },

    /** For `useSyncExternalStore`. Subscribing is also what asks for the chunk to be tokenised. */
    subscribe(chunk: number, listener: () => void): () => void {
      let set = listeners.get(chunk);
      if (!set) {
        set = new Set();
        listeners.set(chunk, set);
      }
      const mine = set;
      mine.add(listener);
      if (enabled) request(chunk);
      return () => {
        mine.delete(listener);
        if (mine.size === 0 && listeners.get(chunk) === mine) listeners.delete(chunk);
      };
    },

    /** A row's colours, or undefined while colour is off or its chunk is not ready. The array is the same one on every call. */
    tokensFor(chunk: number, slot: number): readonly Token[] | undefined {
      return enabled ? tokens[chunk]?.[slot] : undefined;
    },

    isEnabled: (): boolean => enabled,

    /**
     * Resolves with the time the last of these chunks became ready, once they all are. A chunk nobody is subscribed
     * to is never tokenised, so the caller passes only chunks that have rows on screen and races this with a limit.
     */
    whenReady(wanted: Iterable<number>): Promise<number> {
      const all = [...wanted];
      const latest = (): number => all.reduce((latest, chunk) => Math.max(latest, readyAt[chunk] ?? 0), 0);
      const left = new Set(all.filter((chunk) => state[chunk] !== READY));
      if (left.size === 0) return Promise.resolve(latest());
      return new Promise((resolve) => waiting.push({ left, done: () => resolve(latest()) }));
    },

    setEnabled(next: boolean): void {
      if (next === enabled) return;
      enabled = next;
      for (const [chunk, set] of listeners) {
        if (enabled) request(chunk);
        // Rows whose chunk is ready gain or lose their colours now. The others have nothing to change yet.
        if (state[chunk] === READY) for (const listener of set) listener();
      }
    },

    stats(): HighlightStats {
      return {
        enabled,
        chunks: chunks.length,
        tokenised: times.length,
        skipped,
        queued: queue.length,
        slices,
        totalMs: Math.round(totalMs * 10) / 10,
        worstMs: Math.round(worstMs * 10) / 10,
        worstRows,
        worstSliceMs: Math.round(worstSliceMs * 10) / 10,
      };
    },

    /** Stop telling anyone anything. The list this belonged to has been replaced. */
    dispose(): void {
      settled = null;
      listeners.clear();
      waiting = [];
      queue.length = 0;
      if (settleTimer !== null) clearTimeout(settleTimer);
    },
  };
}
