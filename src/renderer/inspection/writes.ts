import { useSyncExternalStore } from "react";

// A tab, layout or panel can disappear before a write returns. Keep the guard with the
// review, outside those component lifetimes, and acquire it before calling the API.
const pending = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function writeOnce(review: string, write: () => Promise<void>) {
  if (pending.has(review)) return;
  pending.add(review);
  listeners.forEach((notify) => notify());
  try {
    await write();
  } finally {
    pending.delete(review);
    listeners.forEach((notify) => notify());
  }
}

export function useWriting(review: string) {
  return useSyncExternalStore(subscribe, () => pending.has(review), () => false);
}
