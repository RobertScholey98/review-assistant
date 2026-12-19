/**
 * Deliver rounds in order per review and questions in order per chain.
 * A slow provider blocks only the lane waiting for its response.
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
