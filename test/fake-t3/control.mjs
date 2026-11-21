// Reads and sets the fake T3's state file, for the verify scripts and the demo seed.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** A new state file for the fake: no threads, every folder a project. */
export function initFakeT3(statePath, fields = {}) {
  writeFileSync(statePath, JSON.stringify({ threads: {}, started: [], ...fields }, null, 2));
  return fakeT3(statePath);
}

export function fakeT3(statePath) {
  const load = () => JSON.parse(readFileSync(statePath, "utf8"));
  const save = (state) => {
    writeFileSync(`${statePath}.control.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${statePath}.control.tmp`, statePath);
  };

  return {
    /** Every thread the fake has started, newest last. */
    started: () => load().started ?? [],
    /** Every message a thread got after its first, newest last. */
    sent: () => load().sent ?? [],
    /** `true` fails every command, a list fails the commands it names, `false` fails none. */
    setFail: (fail) => save({ ...load(), fail }),
    /** The commands that wait until they are let go, by a call with an empty list. */
    setHold: (hold) => save({ ...load(), hold }),
  };
}
