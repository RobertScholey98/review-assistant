import { expect, vi } from "vitest";
import { PREPARE_CLOSE, type ChainN, type ItemId, type Result, type ReviewId, type ReviewView, type WorkspaceMark } from "../src/core/types";
import type { Ctx } from "./httpHarness";

/**
 * The desktop page over a real host, for a test that loses an answer on its way back to the page.
 *
 * The page's modules are named here in a way the check does not follow. The tests beside this file are checked without
 * the DOM's types, which those modules need, so each is loaded by its path and typed by what the tests use of it.
 */
const PAGE = {
  api: "../src/renderer/api",
  marks: "../src/renderer/workspace/marks",
  drawn: "./renderer/drawn",
  promotion: "../src/renderer/feedback/Promotion",
  story: "../src/renderer/document/Story",
  reminder: "../src/renderer/Reminder",
  reading: "../src/renderer/readingState",
};

/** What a part of the page drew: React elements, which a test reads by their props. */
export type Tree = unknown;
type Props = Record<string, unknown>;
type Notice = { readonly title: string; readonly detail: string; readonly tone?: string };

export type PageApi = {
  view(id: ReviewId): Promise<Result<ReviewView>>;
  workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>>;
  mark(id: ReviewId, mark: WorkspaceMark): Promise<Result<WorkspaceMark>>;
  converse(id: ReviewId, words: Record<string, unknown>): Promise<Result<{ readonly chain: ChainN }>>;
};
export type PageMarks = {
  open(): () => void;
  reload(): void;
  state(): { readonly ready: boolean; readonly marks: ReadonlyMap<string, WorkspaceMark> };
  save(mark: WorkspaceMark): Promise<boolean>;
  ownSave(kind: "note" | "park", item: ItemId): boolean;
};
type Drawing<F> = { readonly send: F; readonly again: () => F | undefined; readonly showNotice: ReturnType<typeof vi.fn>; readonly leave: () => void };
type Modules = {
  readonly api: { createApi(token: () => string): PageApi };
  readonly marks: { readonly ReviewMarks: new (api: Pick<PageApi, "workspace" | "mark">, id: ReviewId, notify: (notice: Notice) => void) => PageMarks };
  readonly drawn: {
    drawn<T, F>(load: () => Promise<T>, find: (part: T, showNotice: (notice: Notice) => void) => F | undefined): Promise<Drawing<F>>;
    undrawn(): void;
  };
  readonly promotion: { NoteDialog(props: Props): Tree };
  readonly story: { StoryBlocks(props: Props): Tree };
  readonly reminder: { ReminderBar(props: Props): Tree };
  readonly reading: { readonly ReadingContext: unknown };
};

export const load = async <K extends keyof Modules>(name: K) => (await import(PAGE[name])) as Modules[K];

type Element = { readonly type: unknown; readonly props: Props };

/** The first element in what a part drew that `is` the one looked for. */
export function elementOf(node: Tree, is: (props: Props) => boolean): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = elementOf(child, is);
      if (found) return found;
    }
    return undefined;
  }
  const element = node as Element | null;
  const props = element?.props;
  if (!props || typeof props !== "object") return undefined;
  return is(props) ? element : elementOf(props["children"], is);
}

/** What a part that is an element in another's drawing draws in its turn. The page's own parts are functions. */
export const drawnBy = (element: Element | undefined): Tree => (element === undefined ? undefined : (element.type as (props: Props) => Tree)(element.props));

export const press = (element: Element | undefined): void => (element!.props["onClick"] as () => void)();
export const type = (element: Element | undefined, value: string): void => (element!.props["onChange"] as (event: unknown) => void)({ target: { value } });
/** What the part says went wrong, where it says so itself. */
export const alertIn = (tree: Tree): unknown => elementOf(tree, (props) => props["role"] === "alert")?.props["children"];

/**
 * The page's own requests, sent to the host of `ctx`. `lose` has the answer to the page's next write lost on the way
 * back, once the host has given it. `answers` holds what the host answered each write, in order, and `close` asks the
 * page what the app asks before it quits.
 */
export async function pageOver(ctx: Ctx) {
  // The page keeps what a close asks about, and what it sent unanswered, for as long as it lives. Each test has its own.
  vi.resetModules();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { document: new EventTarget() }));
  const send = fetch;
  const answers: Promise<Result<unknown>>[] = [];
  const bodies: Record<string, unknown>[] = [];
  let losing = false;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const sent = send(path.startsWith("/") ? ctx.url + path : path, init);
    if (init.method === "GET") return sent;
    const answer = sent.then((res) => res.clone().json() as Promise<Result<unknown>>);
    // A test that fails before it reads an answer closes the host under it.
    answer.catch(() => {});
    answers.push(answer);
    bodies.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
    if (!losing) return sent;
    losing = false;
    await answer;
    throw new TypeError("The connection dropped.");
  });
  const { createApi } = await load("api");
  const api = createApi(() => ctx.server.uiToken);
  return {
    api, answers, bodies,
    lose: () => void (losing = true),
    /** The host's answer to the write the page sent last. */
    last: () => answers.at(-1)!,
    close: async (): Promise<boolean> => {
      const waits: Promise<boolean>[] = [];
      // The window as it is now: drawing a part of the page gives the test another.
      (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(new CustomEvent(PREPARE_CLOSE, { detail: waits }));
      return (await Promise.all(waits)).every((safe) => safe);
    },
    /** The review's marks as the page holds them, once read, and the notices they raised. */
    marks: async (id: ReviewId) => {
      const { ReviewMarks } = await load("marks");
      const notices: Notice[] = [];
      const held = new ReviewMarks(api, id, (notice) => void notices.push(notice));
      held.open();
      await vi.waitFor(() => expect(held.state().ready).toBe(true));
      return Object.assign(held, { notices });
    },
  };
}
