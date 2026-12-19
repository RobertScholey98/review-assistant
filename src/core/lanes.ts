/**
 * How messages reach T3: in the order they were written, one lane for each thing that sends them, a dive, a review's
 * rounds or a chain's Asks. A step starts once the one before it in its lane is over, and a slow T3 keeps no other lane
 * and none of the user's actions waiting. `Tells` sends the news that a thread's work is over, and the notes say what
 * an app that closed mid-send left behind.
 */
import { reason, type AgentBridge, type ReviewId, type SendResult, type ThreadId } from "./types";

/** The note on a start the app never heard back from. T3 may or may not have made the thread, and nothing here can tell. */
export const CLOSED_BEFORE_START = "Review Assistant closed before it could confirm the session started. Check Activity before retrying.";
/** The note on a send the app never heard back from. */
export const CLOSED_MID_SEND = "Review Assistant closed while sending this. The message may have arrived. Check Activity before retrying.";
/** The note on a send that threw before T3 answered. */
export const unfinished = (e: unknown): string => `Review Assistant couldn't finish sending this (${reason(e)}). The message may have arrived. Check Activity before retrying.`;

export class Lanes {
  readonly #lanes = new Map<string, Promise<void>>();
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly #track: (work: Promise<void>) => void;

  constructor(track: (work: Promise<void>) => void) {
    this.#track = track;
  }

  /** Puts `step` behind every step already in `key`'s lane. A step that throws is given to `lost`, and the lane goes on. */
  add(key: string, step: () => Promise<void>, lost: (e: unknown) => void): void {
    const next = (this.#lanes.get(key) ?? Promise.resolve()).then(step).catch(lost);
    this.#lanes.set(key, next);
    void next.then(() => {
      if (this.#lanes.get(key) === next) this.#lanes.delete(key);
    });
    this.#track(next);
  }
}

/** News for a thread: `to` names the thread and `news` what it is told, as the log says them. */
export type Tell = { readonly review: ReviewId; readonly to: string; readonly news: string };

/**
 * The news that a thread's work is over: a dive dropped, or a review settled. Each is a step for the lane the thread's
 * other messages take, and its send starts once the action that called for it has answered. Until then `cancel` can
 * take it back and `close` logs it. A send that fails is logged and dropped, and nothing sends it again.
 */
export class Tells {
  readonly #host: { readonly bridge: AgentBridge; readonly closed: () => boolean; readonly log: (line: string) => void };
  /** The news whose send has not started. */
  readonly #untold = new Set<Tell>();

  constructor(host: { readonly bridge: AgentBridge; readonly closed: () => boolean; readonly log: (line: string) => void }) {
    this.#host = host;
  }

  /** The step that tells `thread` the news. `still` looks again just before the send, and news it turns down is dropped unlogged. */
  step(tell: Tell, thread: ThreadId, message: string, still: () => boolean): () => Promise<void> {
    // Archive and drop only change local state in the managed runtime.
    if (this.#host.bridge.runtimeKind === "private") return async () => {};
    this.#untold.add(tell);
    return async () => {
      await new Promise<void>((answered) => setImmediate(answered));
      if (this.#host.closed() || !this.#untold.delete(tell) || !still()) return;
      const sent = await this.#host.bridge.send(thread, message).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
      if (sent.kind !== "sent") this.#told(tell, sent.error);
    };
  }

  /** Takes back a review's news that has not started to send, and logs each, since nothing else records that it never went. */
  cancel(review: ReviewId, why: string): void {
    for (const tell of [...this.#untold]) {
      if (tell.review !== review) continue;
      this.#untold.delete(tell);
      this.#told(tell, why);
    }
  }

  /** The app doesn't wait at quit for the news still to send, so the log says which threads never got theirs. */
  close(): void {
    for (const tell of this.#untold) this.#told(tell, "Review Assistant closed first");
    this.#untold.clear();
  }

  #told(tell: Tell, why: string): void {
    this.#host.log(`couldn't tell ${tell.to} ${tell.news}: ${why}`);
  }
}
