import { useCallback, useSyncExternalStore } from "react";
import { refreshedCatalog, type ModelCatalog, type ReadModels } from "./modelCatalog";

const CHECK_INTERVAL = 5 * 60_000;
type Snapshot = { catalog?: ModelCatalog; checking: boolean; failed: boolean };
const empty: Snapshot = { checking: false, failed: false };

/** One discovery request per window, independent of the lifetimes of its menus. */
export function createProviderCache(read: ReadModels) {
  let snapshot = empty;
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  function publish(change: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  }

  async function check() {
    publish({ checking: true, failed: false });
    let probe: ReturnType<typeof setTimeout> | undefined;
    // On first launch the two clients finish independently. Re-read only the
    // local snapshots while waiting so one slow client cannot hide the other.
    async function showFirstLists() {
      const result = await read().catch(() => undefined);
      if (probe === undefined || !result?.ok) return;
      const newList = result.data.providers.some(p => p.models.length &&
        !snapshot.catalog?.providers.some(old => old.provider === p.provider && old.models.length));
      if (newList) {
        publish({ catalog: refreshedCatalog(snapshot.catalog, result.data) });
      }
      if (result.data.providers.some(p => p.source === "none")) probe = setTimeout(showFirstLists, 1000);
    }
    try {
      if (!snapshot.catalog) {
        // Paint the runtime's on-disk list before waiting for either CLI.
        const saved = await read().catch(() => undefined);
        if (saved?.ok) {
          publish({ catalog: saved.data });
          if (saved.data.providers.some(p => p.source === "none")) probe = setTimeout(showFirstLists, 1000);
        }
      }
      const live = await read(true);
      if (live.ok) publish({ catalog: refreshedCatalog(snapshot.catalog, live.data), checking: false });
      else publish({ failed: true, checking: false });
    } catch {
      publish({ failed: true, checking: false });
    } finally {
      clearTimeout(probe);
      probe = undefined;
    }
  }
  function refresh() {
    return pending ??= check().finally(() => { pending = undefined; });
  }
  return {
    refresh,
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      void refresh();
      const timer = setInterval(refresh, CHECK_INTERVAL);
      return () => clearInterval(timer);
    },
  };
}

// The API reader is bound to one authenticated server. Keep each profile's
// catalogue separate, including across restarts on different local ports.
const caches = new WeakMap<ReadModels, ReturnType<typeof createProviderCache>>();
export function providerCache(read: ReadModels) {
  let cache = caches.get(read);
  if (!cache) {
    cache = createProviderCache(read);
    caches.set(read, cache);
  }
  return cache;
}

const noModels = () => empty;
export function useProviders(read?: ReadModels, beforeUpdate?: () => void) {
  const cache = read && providerCache(read);
  const subscribe = useCallback((notify: () => void) => {
    if (!cache) return () => {};
    return cache.subscribe(() => { beforeUpdate?.(); notify(); });
  }, [cache, beforeUpdate]);
  const state = useSyncExternalStore(subscribe, cache?.snapshot ?? noModels, noModels);
  return { ...state, refresh: cache?.refresh };
}
