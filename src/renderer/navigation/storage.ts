import type { Result, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { wordsHanded } from "../closing";

export type Fields = Record<string, unknown>;
export type NavigationApi = {
  navigation(id: ReviewId): Promise<Result<Fields>>;
  saveNavigation(id: ReviewId, patch: Fields): Promise<Result<null>>;
};

// A short burst (a drag, scroll or typing) shares a write, but continuous typing also gets saved.
const SAVE_MS = 160;
/** How long a close waits for saves that carry only places, which it asks nobody about. */
const PLACE_MS = 500;

/**
 * The fields that say where the user was and how the window was laid out: a page, a scroll place, a tab, a fold, a
 * width, a plain choice, a filter over a list. Losing one costs a click, so no close asks about it. Every other field
 * can hold the user's words, and so does one this list has never heard of.
 */
const PLACES = new Set([
  "page", "back", "tabs", "tab", "guide", "passages", "files", "chapter", "chapterItem", "chapterPlaces", "chapterLayouts",
  "treeFilter", "parkedViewer", "viewerWidth", "sourceOnly", "chatOpen", "browserOpen", "browserTabs", "paneWindows",
  "notificationReads", "commentAccess", "explainer", "explainerOffsets", "indexFiles", "indexOpen",
  "panes", "diff", "folds", "inOrder", "offerDismissed",
]);
const PLACE_GROUPS = /^(?:chatScroll\/|chatModel\/|chatSeen\/|panels\/|evidence:|fileIndex:|references:|story:|learn-\d+-position$)/;

/** Whether a field can hold words the user wrote, which a close must not lose without asking. */
export const holdsWords = (name: string) => !PLACES.has(name) && !PLACE_GROUPS.test(name);

/** One buffer for the life of a review in this window, including while its workspace is unmounted. */
export class ReviewMemory {
  readonly id: ReviewId;
  readonly fields: Fields;
  readonly #api: Partial<NavigationApi>;
  readonly #failed: () => void;
  #pending: Fields = {};
  #retry = new Map<number, Fields>();
  #edited = new Map<string, number>();
  #timer?: ReturnType<typeof setTimeout>;
  /** Each write on its way, with the fields it carries. */
  readonly #inFlight = new Map<Promise<void>, Fields>();
  #lastEdit = 0;
  /** The highest stamp the host is known to hold for the review. */
  #held = 0;
  #closed = false;
  #cleanups: (() => void)[] = [];

  /** `fields` is what the host answered. `_writtenAt` in it is no field of the review: see `follow`. */
  constructor(api: Partial<NavigationApi>, id: ReviewId, fields: Fields, failed: () => void) {
    const { _writtenAt: _held, ...saved } = fields;
    this.#api = api;
    this.id = id;
    this.fields = saved;
    this.#failed = failed;
    this.follow(fields);
  }

  /**
   * Takes the highest stamp the host holds for the review, which it answers as `_writtenAt` beside the fields. Every
   * edit from now on is stamped above it, so this page's saves are the newer ones whatever its clock says: the page
   * before it may have saved while the clock was ahead of where it is now.
   */
  follow(answered: Fields) {
    const held = answered._writtenAt;
    if (typeof held === "number" && Number.isFinite(held) && held > this.#held) this.#held = held;
  }

  onClose(cleanup: () => void) {
    this.#cleanups.push(cleanup);
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    for (const cleanup of this.#cleanups) cleanup();
  }

  patch(fields: Fields) {
    if (this.#closed) return;
    // Every edit gets a stamp above the last, and a save carries the stamp of its newest edit. So two saves that differ
    // never share a stamp, which the host relies on: it takes a field only from a stamp above the one it holds.
    const stamp = Math.max(Math.max(this.#lastEdit, this.#held) + 0.001, performance.timeOrigin + performance.now());
    for (const [name, value] of Object.entries(fields)) {
      if (this.fields[name] === value) continue;
      this.fields[name] = value;
      this.#pending[name] = value;
      this.#lastEdit = stamp;
      this.#edited.set(name, stamp);
      if (holdsWords(name)) wordsHanded();
    }
    if (!this.#timer && Object.keys(this.#pending).length) this.#timer = setTimeout(() => this.flush(), SAVE_MS);
  }

  // The last keepalive must start synchronously on pagehide, even when another save hasn't answered.
  // The service compares _writtenAt per field. A retry of an old value keeps its original stamp, so it changes nothing
  // where the host has it already or has a newer one.
  flush(final = false) {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#closed || !this.#api.saveNavigation || (!final && this.#inFlight.size)) return;
    if (Object.keys(this.#pending).length) this.#retry.set(this.#lastEdit, this.#pending);
    this.#pending = {};
    for (const [stamp, fields] of this.#retry) {
      this.#retry.delete(stamp);
      const patch = Object.fromEntries(Object.entries(fields).filter(([name]) => this.#edited.get(name)! <= stamp));
      if (!Object.keys(patch).length) continue;
      const done = (ok: boolean) => {
        this.#inFlight.delete(write);
        if (this.#closed) return;
        if (!ok && Object.keys(patch).some((name) => this.#edited.get(name)! <= stamp)) {
          // Retry on another edit, reconnect or shutdown. Never retry in a loop when offline.
          this.#retry.set(stamp, patch);
          this.#failed();
        }
        if (!this.#timer && Object.keys(this.#pending).length) this.flush();
      };
      const write = this.#api.saveNavigation(this.id, { ...patch, _writtenAt: stamp }).then((r) => done(r.ok), () => done(false));
      this.#inFlight.set(write, patch);
    }
  }

  /** On desktop quit the local HTTP server is still available. Wait for both the last
   * keystroke and earlier writes, retrying only fields that still need a receipt. Everything is tried, and the answer
   * is no only when a field that can hold the user's words is still unsent: nobody is asked about a scroll place, so
   * one that hangs doesn't hold the close either. */
  async drain(): Promise<boolean> {
    const late = new Promise<void>((done) => setTimeout(done, PLACE_MS));
    for (let attempt = 0; attempt < 2; ++attempt) {
      this.flush(true);
      const writes = [...this.#inFlight].map(([write, fields]) => (Object.keys(fields).some(holdsWords) ? write : Promise.race([write, late])));
      await Promise.all(writes);
      if (this.#closed || (!this.#inFlight.size && !this.#retry.size && !Object.keys(this.#pending).length)) return true;
    }
    const unsent = [this.#pending, ...this.#retry.values(), ...this.#inFlight.values()];
    return !unsent.some((fields) => Object.keys(fields).some(holdsWords));
  }
}

/** Coalesce hydration by id. A failed read must be retried before any defaults can overwrite a saved review. */
export function navigationStore(api: Api & Partial<NavigationApi>, failed: () => void) {
  const loaded = new Map<ReviewId, ReviewMemory>();
  const loading = new Map<ReviewId, Promise<ReviewMemory>>();
  const load = (id: ReviewId): Promise<ReviewMemory> => {
    const cached = loaded.get(id);
    if (cached) return Promise.resolve(cached);
    const reading = loading.get(id);
    if (reading) return reading;
    const request = Promise.resolve(api.navigation?.(id)).then((result) => {
      if (result && !result.ok) throw new Error(result.error.message);
      if (loading.get(id) !== request) throw new Error("This review has been removed.");
      const memory = new ReviewMemory(api, id, result?.data ?? {}, failed);
      loaded.set(id, memory);
      return memory;
    }).finally(() => {
      if (loading.get(id) === request) loading.delete(id);
    });
    loading.set(id, request);
    return request;
  };
  const forget = (id: ReviewId) => {
    loaded.get(id)?.close();
    loaded.delete(id);
    loading.delete(id);
  };
  return {
    load,
    forget,
    flush: (final = false) => { for (const memory of loaded.values()) memory.flush(final); },
    drain: async () => (await Promise.all([...loaded.values()].map(m => m.drain()))).every(Boolean),
    close: () => {
      loading.clear();
      for (const id of loaded.keys()) forget(id);
    },
  };
}

export type NavigationStore = ReturnType<typeof navigationStore>;
