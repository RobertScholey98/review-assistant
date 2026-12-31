import type { ReviewId } from "../../core/types";

/** Events come in bursts, so a review that changed is read this long after the first of them. */
const GATHER_MS = 500;

/**
 * Reads again, one at a time, the reviews that changed and aren't open. The page of an open review reads it, but the
 * user can leave before that read is made or answered. So an open review that changed stays due, and is read here once
 * it has been left.
 */
export class BackgroundReads {
  readonly #read: (id: ReviewId) => Promise<() => void>;
  readonly #failed: () => void;
  readonly #busy: (busy: boolean) => void;
  readonly #due = new Set<ReviewId>();
  /** The reviews worth reading, once that is known. */
  #live: ReadonlySet<ReviewId> | null = null;
  #open: ReviewId | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #started = false;

  /** `read` answers how to take in what it read, which isn't done when the review changed or was opened meanwhile. */
  constructor(read: (id: ReviewId) => Promise<() => void>, failed: () => void, busy: (busy: boolean) => void) {
    this.#read = read;
    this.#failed = failed;
    this.#busy = busy;
  }

  /** Nothing is read before this, or after the function it gives back is called. */
  start(): () => void {
    this.#started = true;
    this.#soon();
    return () => {
      this.#started = false;
      clearTimeout(this.#timer);
      this.#timer = undefined;
    };
  }

  /** The user opened this review, or left the last one for none. */
  opened(id: ReviewId | null): void {
    this.#open = id;
    this.#soon();
  }

  changed(id: ReviewId): void {
    this.#due.add(id);
    this.#soon();
  }

  /** Forgets each review that isn't one of these, such as one that was archived or deleted. */
  keep(live: ReadonlySet<ReviewId>): void {
    this.#live = live;
    for (const id of this.#due) if (!live.has(id)) this.#due.delete(id);
  }

  /** Reads these and all that is due, without waiting for more. */
  async now(ids: Iterable<ReviewId> = []): Promise<void> {
    for (const id of ids) this.#due.add(id);
    if (this.#running) return;
    this.#running = true;
    this.#busy(true);
    for (let id = this.#next(); this.#started && id !== null; id = this.#next()) {
      this.#due.delete(id);
      const end = await this.#read(id).catch(() => this.#failed);
      if (this.#live?.has(id) === false) continue;
      // Its page reads it now, and can be left before it has.
      if (id === this.#open) this.#due.add(id);
      if (this.#started && !this.#due.has(id)) end();
    }
    this.#running = false;
    if (this.#started) this.#busy(false);
  }

  #next(): ReviewId | null {
    for (const id of this.#due) if (id !== this.#open) return id;
    return null;
  }

  #soon(): void {
    if (!this.#started || this.#next() === null) return;
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      void this.now();
    }, GATHER_MS);
  }
}
