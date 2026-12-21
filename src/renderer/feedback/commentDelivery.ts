import type { ReviewId, UserAction } from "../../core/types";
import { commentDraftsOf, submissions, type Attempt } from "../chainDrafts";

type Retry = Extract<UserAction, { kind: "retry_round" | "retry_ask" }>;
export type RetryTarget = Retry & { review: ReviewId };
const retryKey = (action: Retry) => action.kind === "retry_round" ? "round/" + action.round : "ask/" + action.chain;

export type Refusal = { readonly title: string; readonly why: string; readonly rejected?: boolean };
type Sent = { readonly kind: "sending" } | { readonly kind: "refused"; readonly refusal: Refusal };

/** A draft can move between surfaces while a send is pending. Always check the live
 * draft and receipt together, even when a second event arrives before React redraws. */
class CommentDelivery {
  readonly drafts: Map<string, string>;
  readonly #attempts:Map<string,Attempt>;
  readonly #listeners = new Set<() => void>();
  readonly #boxes = new Map<string, number>();
  readonly #retries = new Set<string>();
  #sent: ReadonlyMap<string, Sent> = new Map();

  constructor(id: ReviewId) {
    this.drafts = commentDraftsOf(id);
    this.#attempts=submissions.of(id);
  }

  snapshot = () => this.#sent;
  subscribe = (redraw: () => void) => {
    this.#listeners.add(redraw);
    return () => { this.#listeners.delete(redraw); };
  };

  draw(key: string) {
    this.#boxes.set(key, (this.#boxes.get(key) ?? 0) + 1);
    return () => {
      const left = (this.#boxes.get(key) ?? 1) - 1;
      if (left > 0) this.#boxes.set(key, left);
      else this.#boxes.delete(key);
    };
  }

  drawn(key: string) {
    return this.#boxes.has(key);
  }

  #update(key: string, status: Sent | null) {
    const next = new Map(this.#sent);
    if (status === null) next.delete(key);
    else next.set(key, status);
    this.#sent = next;
    this.#notify();
  }

  #notify() {
    for (const redraw of this.#listeners) redraw();
  }

  // A response may be lost after the transaction commits. Reuse the
  // operation and its displayed source across pane changes and restarts.
  attempt(key:string, intent:Omit<Attempt,"operation">) {
    const previous=this.#attempts.get(key);
    if(previous?.action===intent.action) return previous;
    const next={...intent,operation:crypto.randomUUID()};
    this.#attempts.set(key,next);
    return next;
  }
  write(key: string, text: string) {
    if(this.drafts.get(key)!==text) this.#attempts.delete(key);
    if (text) this.drafts.set(key, text);
    else this.drafts.delete(key);
    if (this.#sent.get(key)?.kind === "refused") this.#update(key, null);
  }

  async submit(
    key: string, text: string, confirm: (words: string) => Promise<Refusal | null>,
    unseen: (refusal: Refusal) => void,
  ): Promise<boolean> {
    if (this.#sent.get(key)?.kind === "sending" || this.drafts.get(key) !== text || !text.trim()) return false;
    this.#update(key, { kind: "sending" });
    let refusal: Refusal | null = null;
    try {
      refusal = await confirm(text.trim());
      if (refusal) {
        if (refusal.rejected) this.#attempts.delete(key);
        if (!this.drawn(key) || this.drafts.get(key) !== text) unseen(refusal);
        return false;
      }
      if (this.drafts.get(key) !== text) return false;
      this.#attempts.delete(key);
      this.drafts.delete(key);
      return true;
    } finally {
      this.#update(key, refusal && this.drafts.get(key) === text ? { kind: "refused", refusal } : null);
    }
  }

  retrying(action: Retry) {
    return this.#retries.has(retryKey(action));
  }

  // Take the lock before moving focus or dispatching from any placement.
  async retry(action: Retry, run: () => Promise<unknown>) {
    const key = retryKey(action);
    if (this.#retries.has(key)) return;
    this.#retries.add(key);
    this.#notify();
    try {
      await run();
    } finally {
      this.#retries.delete(key);
      this.#notify();
    }
  }
}

const deliveries = new Map<ReviewId, CommentDelivery>();

export function deliveryFor(review: ReviewId) {
  let delivery = deliveries.get(review);
  if (!delivery) {
    delivery = new CommentDelivery(review);
    deliveries.set(review, delivery);
  }
  return delivery;
}
