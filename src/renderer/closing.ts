import { useLayoutEffect } from "react";
import { PREPARE_CLOSE, type Failure, type Result } from "../core/types";

/**
 * What the desktop app would lose if it quit now, or loaded the page again on a new address. It asks the page first, and
 * asks the user when the page answers no. Ordinary browser reloads still use pagehide. No token or document content
 * leaves the page: the answer is yes or no.
 *
 * Nothing here is ever sent again. A write with no answer may have been applied, so only the user can repeat it.
 */
const drains = new Set<() => Promise<boolean>>();
const working = new Set<Promise<void>>();
/** One write whose fate can be read later. `shown` says that the page has read what became of it. */
export type Watched = { readonly shown: boolean };
/** The writes the server never answered, by what they asked for. Two can have asked for the same. */
const unanswered = new Map<string, Set<Watched>>();
/** One entry for each field whose words are nowhere but on the page. */
const unsaved = new Set<symbol>();
/** How often a store has been given words, or a field has stopped counting and may have given it some. They are still to save then. */
let handed = 0;
/** How many pieces of work have ended without being done. A close compares it with what it was when it began. */
let undone = 0;

/** How long a field gets to clear once the send that took its words has succeeded. */
const CLEAR_MS = 300;

const turn = (ms = 0) => new Promise<void>((done) => setTimeout(done, ms));

/** What a request gives back when the server didn't answer it. Told apart by identity, since the server uses the same code for other things. */
export const NO_ANSWER: Extract<Result<never>, { ok: false }> = {
  ok: false,
  error: { code: "unavailable", message: "revdoc's server didn't answer. If it happens again, restart the app." },
};

/** Whether the server never answered, so that nobody knows if the write was applied. A token it refused is no answer either. */
export const noAnswer = (result: Result<unknown>): boolean => !result.ok && (result === NO_ANSWER || result.error.code === "unauthorized");

/**
 * Whether the write was made. The server says `applied` for one it made and could not answer with what it changed,
 * which is a failure only of the answer.
 */
export const made = (result: Result<unknown>): boolean => result.ok || result.error.code === "applied";

/** Why a write was not made, or null for one that was. A caller that gets null and no data has an `applied` answer. */
export const notMade = (result: Result<unknown>): Failure | null => (result.ok || result.error.code === "applied" ? null : result.error);

async function safe(): Promise<boolean> {
  const before = undone;
  let drained: boolean;
  let handedThen: number;
  // Every listener of the event runs first, so that a draft captured by one of them is part of what is drained.
  await turn();
  do {
    // The answer to one write can start the next, so look again after each.
    while (working.size > 0) {
      await Promise.all(working);
      await turn();
    }
    const until = performance.now() + CLEAR_MS;
    while (unsaved.size > 0 && working.size === 0 && performance.now() < until) await turn(20);
    // A field can clear by giving its words to a store, so the stores are drained after it. They are drained again when
    // one is given words meanwhile: a review drained a moment ago can be typed in while another is still saving.
    handedThen = handed;
    await turn();
    // A drain that throws before it has a promise to give has saved nothing either.
    const saved = await Promise.all([...drains].map((drain) => new Promise<boolean>((answer) => answer(drain())).catch(() => false)));
    drained = saved.every((all) => all === true);
  } while (working.size > 0 || handed !== handedThen);
  return drained && undone === before && unanswered.size === 0 && unsaved.size === 0;
}

let heard: unknown;
function listen() {
  if (typeof window === "undefined" || heard === window) return;
  heard = window;
  window.addEventListener(PREPARE_CLOSE, (event) => {
    const answers = (event as CustomEvent<unknown>).detail;
    if (Array.isArray(answers)) answers.push(safe());
  });
}

/** Words that are kept by a store of their own. `drain` saves what is left and answers whether all of it was saved. A store says `wordsHanded` whenever they change. */
export function onDesktopClose(drain: () => Promise<boolean>): () => void {
  listen();
  drains.add(drain);
  return () => { drains.delete(drain); };
}

/** Tells a close that is draining the stores that one has new words, so it drains them again. */
export function wordsHanded(): void {
  handed++;
}

/**
 * Holds a close back until `work` ends. Work that ends undone while the close waits makes it ask, since the user hasn't
 * seen that yet. For a step of several requests, from the click to the last answer. Gives `work` back.
 */
export function finishing<T>(work: Promise<T>, done: (result: T) => boolean): Promise<T> {
  listen();
  // A `done` that throws counts as undone too. Otherwise its work would hold every later close for good.
  const ended = work.then(done).catch(() => false).then((ok) => {
    if (!ok) undone++;
    working.delete(ended);
  });
  working.add(ended);
  return work;
}

/**
 * The same for one write the user made. One the server never answered goes on counting until the same request succeeds:
 * nobody knows whether it was applied, and the notice that says so goes with the page. `key` is what it asked for.
 *
 * Some writes can be answered for by what the page reads afterwards: a Sync names the last sync round its user saw,
 * and a review read later that shows a round after it says what became of the Sync. `watched` says whether the page
 * has read that by the time the write ends with no answer. Such a write is not counted, and is not undone either.
 */
export function confirming<R extends Result<unknown>>(key: string, write: Promise<R>, watched: Watched = { shown: false }): Promise<R> {
  // A write that threw had no answer either.
  void finishing(write.catch((): Result<unknown> => NO_ANSWER), (result) => {
    // One that succeeds answers for each earlier one that asked for the same.
    if (made(result)) unanswered.delete(key);
    else if (noAnswer(result) && !watched.shown) unanswered.set(key, (unanswered.get(key) ?? new Set()).add(watched));
    return made(result) || (noAnswer(result) && watched.shown);
  });
  return write;
}

/**
 * The page has read what became of one write the server never answered, so a close stops asking about it. Another that
 * asked for the same is still unknown.
 */
export function answeredByReading(key: string, watched: Watched): void {
  const left = unanswered.get(key);
  if (left?.delete(watched) && left.size === 0) unanswered.delete(key);
}

/**
 * Asks before the app closes over words that are nowhere but on the page. `dirty` says that they differ from what is
 * saved or sent, not that the field was touched. Belongs where the words are held, so it covers a dialog that is closed
 * but keeps them.
 */
export function useUnsaved(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    listen();
    const field = Symbol();
    unsaved.add(field);
    return () => {
      unsaved.delete(field);
      wordsHanded();
    };
  }, [dirty]);
}
