/** What can be learnt about the JavaScript engine and its memory with no native module. */

type Hermes = {
  getRuntimeProperties?: () => Record<string, unknown>;
  getInstrumentedStats?: () => Record<string, unknown>;
};
type Memory = { usedJSHeapSize?: number | null; totalJSHeapSize?: number | null; jsHeapSizeLimit?: number | null };

const hermes = (): Hermes | undefined => (globalThis as { HermesInternal?: Hermes }).HermesInternal;

export type Engine = {
  readonly engine: "hermes" | "other";
  /** True in a development build, where React and Hermes both run slower than in a release build. */
  readonly dev: boolean;
  /** Whatever Hermes says about itself: its version, its bytecode version and how it was built. */
  readonly properties: Record<string, string | number | boolean>;
};

export function engineInfo(): Engine {
  const internal = hermes();
  const properties: Record<string, string | number | boolean> = {};
  try {
    for (const [key, value] of Object.entries(internal?.getRuntimeProperties?.() ?? {})) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") properties[key] = value;
    }
  } catch {
    // The properties are a courtesy. Without them the engine's name is still known.
  }
  return { engine: internal ? "hermes" : "other", dev: __DEV__, properties };
}

/** The JavaScript heap only. Views, text layouts and images live in native memory, which cannot be read from here. */
export type HeapInfo = {
  readonly source: "performance.memory" | "HermesInternal" | "none";
  readonly usedBytes: number | null;
  readonly totalBytes: number | null;
  readonly collections: number | null;
  /** Whether garbage was collected just before the reading. */
  readonly collected: boolean;
};

const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * With `collectFirst`, Hermes is asked to collect garbage before the heap is read, when it offers that. Without it the
 * figure includes whatever the old generation has not got round to freeing, which after a few loads of the diff is
 * most of it.
 */
export function heapInfo(collectFirst: boolean = false): HeapInfo {
  if (collectFirst) {
    try {
      (globalThis as { gc?: () => void }).gc?.();
    } catch {
      // The reading is still worth having.
    }
  }
  const collected = collectFirst && typeof (globalThis as { gc?: unknown }).gc === "function";
  let collections: number | null = null;
  let stats: Record<string, unknown> = {};
  try {
    stats = hermes()?.getInstrumentedStats?.() ?? {};
    collections = finite(stats.js_numGCs);
  } catch {
    // Not every build of Hermes exposes these.
  }
  try {
    const memory = (globalThis.performance as { memory?: Memory } | undefined)?.memory;
    const used = finite(memory?.usedJSHeapSize);
    if (used !== null) return { source: "performance.memory", usedBytes: used, totalBytes: finite(memory?.totalJSHeapSize), collections, collected };
  } catch {
    // Fall through to what Hermes reports itself.
  }
  const allocated = finite(stats.js_allocatedBytes);
  if (allocated !== null) return { source: "HermesInternal", usedBytes: allocated, totalBytes: finite(stats.js_heapSize), collections, collected };
  return { source: "none", usedBytes: null, totalBytes: null, collections, collected };
}

/** Bytes as megabytes with one decimal. */
export const megabytes = (bytes: number | null): string => (bytes === null ? "–" : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);
