import { useSyncExternalStore } from "react";
import type { ReviewId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { finishing } from "../closing";
import { batchBlocked, batchKey, batchProblem } from "./model";

// The checkpoint can close while the request is in flight. The header and Status
// must still agree on whether this exact view can send.
const sending = new Set<ReviewId>();
const sent = new WeakSet<ReviewView>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function notify() { for (const listener of listeners) listener(); }

export async function checkBatch(api: Api, id: ReviewId, key: string) {
  try {
    const fresh = await api.view(id);
    return fresh.ok ? batchProblem(key, fresh.data) : fresh.error.message;
  } catch {
    return "Couldn’t check pending requests. Refresh before sending.";
  }
}

export function useBatch(review: ReviewView) {
  const id = review.review.id;
  const underway = () => sending.has(id) || sent.has(review);
  const busy = useSyncExternalStore(subscribe, underway, underway);
  const blocked = batchBlocked(review);
  /** Resolves to whether the batch was accepted. */
  function send(action: (key: string) => Promise<boolean>): Promise<boolean> {
    if (blocked || sending.has(id) || sent.has(review)) return Promise.resolve(false);
    sending.add(id);
    notify();
    const run = async () => {
      try {
        const accepted = await action(batchKey(review));
        if (accepted) sent.add(review);
        return accepted;
      } finally {
        sending.delete(id);
        notify();
      }
    };
    // Held from the click: the batch is checked over the network first, and a close in between would find nothing sent yet.
    return finishing(run(), Boolean);
  }
  return { busy, blocked, send };
}
