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

  constructor(read: (what: "review" | "marks") => void) {
    this.#read = read;
  }

  /** An event about the open review. */
  heard(only: "marks" | null): void {
    if (only === null) this.#due = "review";
    this.#timer ??= setTimeout(() => {
      const what = this.#due;
      this.#timer = undefined;
      this.#due = "marks";
      this.#read(what);
    }, GATHER_MS);
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
