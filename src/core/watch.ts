/**
 * The poller's memory of T3: the last reading of each thread it watches, kept in memory. Dives and rounds each keep one.
 * What a reading means is theirs to say, and what to read and when is the same for both. What it saw of a thread's runs
 * since it last forgot it is handed to the thing watched, which may store it and give it back after a restart.
 */
import type { AgentRuntime } from "./agentRuntime";
import { runState } from "./machines";
import { reason, type Shown, type ShownThread, type StatusResult, type T3Reading, type ThreadId } from "./types";

/** How many status calls a poll makes at once. */
const POLLS_AT_ONCE = 4;

/** One thing a watch reads T3 for: a dive, or a review's author. */
export type Watched<P extends { readonly kind: string }> = {
  /** Names its memory. Two things one watch reads never share one. */
  readonly key: string;
  readonly thread: ThreadId;
  /** Which kind of thread it is, for the check of a worktree T3 gave it. */
  readonly kind: ShownThread;
  /** How the log names it. */
  readonly name: string;
  /**
   * Reads its rows again once T3 answers, and gives what a reading makes it. Null when they no longer have the thread
   * that was read, and the answer is thrown away.
   */
  readonly now: () => ((reading: T3Reading | null) => P) | null;
  /** Stores a link from an answer that has one, and says whether it changed anything. */
  readonly link: (link: string) => boolean;
  /** Tells the window. */
  readonly changed: () => void;
  /** What was stored of the thread's runs, for a memory the watch starts with no forget before it, as after a restart. */
  readonly since?: () => Since | null;
  /** Hears each change in what the watch saw of the thread's runs since it last forgot it. */
  readonly saw?: (since: Since) => void;
};

export type WatchHost<Phase> = {
  readonly bridge: Pick<AgentRuntime, "status">;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  readonly log: (line: string) => void;
  /** Whether a phase waits on the user, so that the readings in a row that give it count toward rest. */
  readonly rests: (phase: Phase) => boolean;
  /** How many interval readings in a row in one such phase put a watched thing at rest. */
  readonly restPolls: number;
  /** Hears where each thread T3 answered for is, whatever becomes of the reading. */
  readonly shown: (thread: ShownThread, shown: Shown) => void;
};

/**
 * What the watch saw of a thread since it last forgot it: the newest run it knew of then, undefined until a reading
 * says, and whether a reading since showed a run at work or a newer run.
 */
export type Since = { readonly known: string | null | undefined; readonly ran: boolean };

/** The memory of one watched thing. The watch stores none of it, and a thing watched may store `since` through `saw`. */
type Memory = {
  /** Taken from one counter for the watch, so no two memories ever share one. A reading made under another epoch is thrown away. */
  epoch: number;
  reading: T3Reading | null;
  /** The interval readings in a row that gave this phase kind while it waits on the user. */
  rest: { readonly kind: string; readonly polls: number } | null;
  since: Since;
};

/**
 * What a forget keeps of the memory it drops: the newest run its last reading knew, or the run it already knew when no
 * reading came since the forget before, as when a second send lands before the first is read. A thread just started
 * had no run.
 */
export const sinceOf = (before: T3Reading | null, known: Since["known"], started: boolean): Since => ({
  known: started ? null : before?.kind === "ok" ? before.status.latestRunId : known,
  ran: false,
});

/**
 * What a status call's answer makes the reading. An interval reading that is idle counts one more than the reading
 * before when both are idle on the same run, and 1 otherwise. A reading at once never adds to the count. A run at work,
 * or a run newer than the one known when the thread was forgotten, is evidence it ran since.
 */
export function readingOf(result: StatusResult, before: T3Reading | null, interval: boolean, since: Since): { readonly reading: T3Reading; readonly since: Since } {
  if (result.kind !== "ok") return { reading: { kind: result.kind }, since };
  const status = result.status;
  const known = since.known === undefined ? status.latestRunId : since.known;
  const idle = runState(status) === "idle";
  const ran = since.ran || !idle || status.latestRunId !== known;
  const next = { known, ran };
  if (!idle) return { reading: { kind: "ok", status, idlePolls: 0, ranSince: ran }, since: next };
  const sofar = before?.kind === "ok" && runState(before.status) === "idle" && before.status.latestRunId === status.latestRunId ? before.idlePolls : 0;
  return { reading: { kind: "ok", status, idlePolls: interval ? sofar + 1 : sofar, ranSince: ran }, since: next };
}

export class T3Watch<Phase extends { readonly kind: string }> {
  readonly #host: WatchHost<Phase>;
  readonly #memory = new Map<string, Memory>();
  #epochs = 0;
  #polling = false;

  constructor(host: WatchHost<Phase>) {
    this.#host = host;
  }

  /** The last reading under `key`, or null when there is none. */
  reading(key: string): T3Reading | null {
    return this.#memory.get(key)?.reading ?? null;
  }

  /**
   * Drops the reading under `key` and gives it a new epoch, so a status call still in flight for it is thrown away, and
   * a thing at rest is read again. The newest run the dropped reading knew stays, so a later reading can tell a run that
   * began after this from one that was there before. A thread just started had no run before, so `started` says so.
   */
  forget(key: string, started = false): Memory {
    const old = this.#memory.get(key);
    const memory: Memory = { epoch: (this.#epochs += 1), reading: null, rest: null, since: sinceOf(old?.reading ?? null, old?.since.known, started) };
    this.#memory.set(key, memory);
    return memory;
  }

  /** What the watch saw of a thread's runs since it last forgot it. */
  since(key: string): Since | null {
    return this.#memory.get(key)?.since ?? null;
  }

  /** A memory for a thing read with none, from what was stored of its runs. */
  #started(watched: Watched<Phase>): Memory {
    const memory = this.forget(watched.key);
    memory.since = watched.since?.() ?? memory.since;
    return memory;
  }

  /** Drops the memory under `key` with no new epoch, for a thing no longer watched. */
  drop(key: string): void {
    this.#memory.delete(key);
  }

  /** One status call at once, after a start answers and after each send T3 took. Nothing waits for it, and it never counts toward a run's end or toward rest. */
  readNow(watched: Watched<Phase>): void {
    this.#host.track(this.#read(watched, false).catch((e: unknown) => this.#host.log(`a reading of ${watched.name} was lost: ${reason(e)}`)));
  }

  /**
   * Asks T3 for a thread's status and takes the answer as the reading, unless the thing was written to while T3
   * answered. An answer about a thread it no longer has is thrown away too, since a poll takes its rows once. A link is
   * stored from any answer that has one, and the host hears where the thread is, thrown away or not, since neither says
   * anything about a run.
   */
  async #read(watched: Watched<Phase>, interval: boolean): Promise<void> {
    // A thing with no memory gets one here, so the first poll after the app starts counts, from what was stored.
    const epoch = (this.#memory.get(watched.key) ?? this.#started(watched)).epoch;
    const result = await this.#host.bridge.status(watched.thread).catch((e: unknown): StatusResult => ({ kind: "unreachable", error: reason(e) }));
    if (this.#host.closed()) return;
    if (result.kind === "ok") {
      this.#host.shown(watched.kind, result.status);
      if (result.status.link !== null && watched.link(result.status.link)) watched.changed();
    }
    const memory = this.#memory.get(watched.key);
    const phaseOf = watched.now();
    if (memory === undefined || memory.epoch !== epoch || phaseOf === null) return;
    const before = phaseOf(memory.reading);
    const read = readingOf(result, memory.reading, interval, memory.since);
    const saw = read.since.known !== memory.since.known || read.since.ran !== memory.since.ran;
    memory.reading = read.reading;
    memory.since = read.since;
    if (saw) watched.saw?.(read.since);
    const after = phaseOf(memory.reading);
    if (interval) memory.rest = !this.#host.rests(after) ? null : { kind: after.kind, polls: memory.rest?.kind === after.kind ? memory.rest.polls + 1 : 1 };
    if (JSON.stringify(before) !== JSON.stringify(after)) watched.changed();
  }

  /**
   * One interval reading of each thing `list` gives that is not at rest. Whatever has left the set has its memory
   * dropped. A thing is at rest once `restPolls` readings in a row gave it the same phase that waits on the user, and
   * stays so until it is forgotten. A poll that finds the last one still asking does nothing, and reads no rows.
   */
  async poll(list: () => readonly Watched<Phase>[]): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      const watched = list();
      const polled = new Set(watched.map((one) => one.key));
      for (const key of [...this.#memory.keys()]) if (!polled.has(key)) this.#memory.delete(key);
      const due = watched.filter((one) => (this.#memory.get(one.key)?.rest?.polls ?? 0) < this.#host.restPolls);
      let next = 0;
      const asker = async (): Promise<void> => {
        for (let one = due[next++]; one !== undefined; one = due[next++]) {
          const name = one.name;
          await this.#read(one, true).catch((e: unknown) => this.#host.log(`a reading of ${name} was lost: ${reason(e)}`));
        }
      };
      await Promise.all(Array.from({ length: Math.min(POLLS_AT_ONCE, due.length) }, asker));
    } finally {
      this.#polling = false;
    }
  }
}
