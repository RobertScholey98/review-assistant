import type { ReviewId } from "../../core/types";

/** Events come in bursts, so the open review waits this long and then reads once. */
const GATHER_MS = 80;

/**
 * What the stream says of the review that is open. A burst of events becomes one reading: of the whole review when any
 * of them was about more than the user's marks, and of the marks alone otherwise.
 */
export class OpenReviewEvents {
  readonly #read: (what: "review" | "marks") => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #due: "review" | "marks" = "marks";
  /** The reviews that changed as a whole while they were open, until they are left. */
  readonly #changed = new Set<ReviewId>();

  constructor(read: (what: "review" | "marks") => void) {
    this.#read = read;
  }

  /** An event for `id`, which is open. */
  heard(id: ReviewId, only: "marks" | null): void {
    if (only === null) {
      this.#changed.add(id);
      this.#due = "review";
    }
    this.#timer ??= setTimeout(() => {
      const what = this.#due;
      this.#timer = undefined;
      this.#due = "marks";
      this.#read(what);
    }, GATHER_MS);
  }

  /**
   * The reviews that changed while they were open and are open no more, each given once. The page may have left before
   * it read the change, so whoever else shows something of them reads them again.
   */
  left(open: ReviewId | null): ReviewId[] {
    const left = [...this.#changed].filter((id) => id !== open);
    for (const id of left) this.#changed.delete(id);
    return left;
  }

  /** A review that is gone has nothing to read. */
  forget(id: ReviewId): void {
    this.#changed.delete(id);
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
