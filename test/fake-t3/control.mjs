// Reads and sets the fake T3's state file, for the verify scripts and the demo seed.
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";

/**
 * Puts `from` in place of `to`. Windows refuses a rename over a file another process has open, as a reader of the state
 * file may have it for a moment, so a refused rename is tried again for up to a second.
 */
export function replaceFile(from, to) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let tries = 1; ; tries++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (tries === 50 || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e;
      Atomics.wait(pause, 0, 0, 20);
    }
  }
}

/** A new state file for the fake: no threads, every folder a project. */
export function initFakeT3(statePath, fields = {}) {
  writeFileSync(statePath, JSON.stringify({ threads: {}, started: [], ...fields }, null, 2));
  return fakeT3(statePath);
}

/** The run a thread's run id names, counted from 1. */
const ordinalOf = (runId) => Number(String(runId).split(":").at(-1));
const runId = (thread, ordinal) => `run:${thread}:ordinal:${ordinal}`;

export function fakeT3(statePath) {
  const load = () => JSON.parse(readFileSync(statePath, "utf8"));
  const save = (state) => {
    writeFileSync(`${statePath}.control.tmp`, JSON.stringify(state, null, 2));
    replaceFile(`${statePath}.control.tmp`, statePath);
  };
  /**
   * Runs a read and its save under the lock the fake's own commands take, so a helper never saves over a start or a
   * send that ran meanwhile. A lock left behind by a process that died is taken over after ten seconds.
   */
  const locked = (work) => {
    const lock = `${statePath}.lock`;
    const giveUp = Date.now() + 10_000;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      try {
        mkdirSync(lock);
        break;
      } catch {
        if (Date.now() > giveUp) break;
        Atomics.wait(pause, 0, 0, 15);
      }
    }
    try {
      work();
    } finally {
      try {
        rmdirSync(lock);
      } catch {
        // A command took it over.
      }
    }
  };
  /** Changes one thread the fake has, and fails loudly for one it lacks, since a script that names one is wrong. */
  const change = (thread, edit) =>
    locked(() => {
      const state = load();
      const t = state.threads?.[thread];
      if (t === undefined) throw new Error(`the fake T3 has no thread ${thread}`);
      edit(t, state);
      save(state);
    });

  return {
    /** Every thread the fake has started, newest last. */
    started: () => load().started ?? [],
    /** Every message a thread got after its first, newest last. With a thread, that thread's alone. */
    sent: (thread) => (load().sent ?? []).filter((message) => thread === undefined || message.thread === thread),
    /** Each start or send a failure refused, newest last: `{ command, thread, message }`. */
    refused: () => load().refused ?? [],
    /** `true` fails every command, a list fails the commands it names, `false` fails none. */
    setFail: (fail) => locked(() => save({ ...load(), fail })),
    /** The commands that wait until they are let go, by a call with an empty list. */
    setHold: (hold) => locked(() => save({ ...load(), hold })),
    /** Whether a start with no worktree gets one anyway, as it does in a T3 project whose default makes one for every thread. */
    setEveryThreadWorktree: (everyThreadWorktree) => locked(() => save({ ...load(), everyThreadWorktree })),
    /** The active run reads `running`, as a prepared run does. */
    run: (thread) => change(thread, (t) => (t.status = "running")),
    /**
     * The active run ends. A run queued behind it becomes active and reads `running`. With none queued the thread is
     * idle: no active run, and the status given.
     */
    finish: (thread, status = "completed") =>
      change(thread, (t) => {
        const next = ordinalOf(t.activeRunId) + 1;
        const queued = t.activeRunId != null && ordinalOf(t.latestRunId) >= next;
        t.activeRunId = queued ? runId(thread, next) : null;
        t.status = queued ? "running" : status;
      }),
    /** How many requests of the agent's own wait on the user in T3. */
    request: (thread, count) => change(thread, (t) => (t.pendingRequestCount = count)),
    /** Removes the thread, so `show` says it is gone and `send` says it was not found. */
    forget: (thread) => change(thread, (_t, state) => delete state.threads[thread]),
    /** Any other field of a thread, such as a status the app has never seen. */
    setThread: (thread, patch) => change(thread, (t) => Object.assign(t, patch)),
  };
}
