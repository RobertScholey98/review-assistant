/**
 * How messages reach T3: in the order they were written, one lane for each thing that sends them, a dive, a review's
 * rounds or a chain's Asks. A step starts once the one before it in its lane is over, and a slow T3 keeps no other lane
 * and none of the user's actions waiting. `Tells` sends the news that a thread's work is over, and the notes say what
 * an app that closed mid-send left behind.
 */
import { reason } from "./types";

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
