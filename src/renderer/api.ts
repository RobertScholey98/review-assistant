import { ui } from "../core/http/ui";
import type { RequestFor } from "../core/http/route";
import type { LearnAction, LearnN } from "../core/learning/types";
import type { VerificationAction } from "../core/verification/types";
import type { BlobHash, ChainN, ItemId, Result, ReviewId, ThreadN, UserAction } from "../core/types";
import type { TopicQuery } from "../core/requests/topics";
import { confirming, NO_ANSWER, noAnswer } from "./closing";
import { eventReader } from "./eventReader";

type Client = ReturnType<typeof createApi>;
type Optional = "positions" | "savePosition" | "models" | "adaptWriting" | "dismissAdaptation" | "advice" | "advisory";
export type Api = Omit<Client, Optional> & Partial<Pick<Client, Optional>>;

const RECONNECT_MS = 1000;
/** How long a request may take before it counts as never answered. Git can be slow in a large repository, and this is well past that. */
const LIMIT_MS = 120_000;
/** The most that grows to while requests go on taking longer. */
const LIMIT_MAX_MS = 3_600_000;

/**
 * What a read answers, asked again every second until it does. The page stays open over a server that stops and starts
 * again, so a first read that fell in between would otherwise never be made. `failed` hears of the first failure only.
 * Null once `live` says that nobody wants it.
 */
export async function answered<T>(read: () => Promise<Result<T>>, live: () => boolean, failed: (message: string) => void): Promise<T | null> {
  for (let first = true; live(); first = false) {
    const result = await read();
    if (!live()) break;
    if (result.ok) return result.data;
    if (first) failed(result.error.message);
    await new Promise((r) => setTimeout(r, RECONNECT_MS));
  }
  return null;
}

/** What the Electron preload gives the page. Absent in a plain browser. */
type Desktop = { pickFolder(): Promise<string | null> };

/** The parts of the window the token arrives through. A test stands in for them without a DOM. */
type Address = {
  readonly location: { readonly hash: string; readonly pathname: string };
  readonly history: { replaceState(data: null, unused: string, url: string): void };
  addEventListener(type: "hashchange", listener: () => void): void;
};
export type Asked = { readonly kind: "token"; readonly token: () => string } | { readonly kind: "fixture"; readonly variant: string };

/**
 * Starts the page with what its address asks for, and answers false when that is nothing yet. The window's own address
 * carries the UI token as `#ui=`, which is wiped from the address and history and held in this closure only. `#fixture`
 * asks for the in-memory server instead, for looking at the window without one.
 *
 * The token can arrive late: a page that loaded again without it gets it back from the window as a change of hash alone.
 * It can also arrive again: a server that started again has a new one, and the page carries on with it rather than
 * load again and lose what is on it. Any other hash is left alone.
 */
export function followAddress(page: Address, start: (asked: Asked) => void): boolean {
  const asks = (name: string) => new URLSearchParams(page.location.hash.slice(1)).get(name);
  const fixture = asks("fixture");
  if (fixture !== null) {
    start({ kind: "fixture", variant: fixture });
    return true;
  }
  let token = "";
  const take = () => {
    const next = asks("ui");
    if (!next) return;
    page.history.replaceState(null, "", page.location.pathname);
    const late = token === "";
    token = next;
    if (late) start({ kind: "token", token: () => token });
  };
  take();
  page.addEventListener("hashchange", take);
  return token !== "";
}

/**
 * What a request made again carries anew: what the user was looking at when they made it, and whether the page moves on
 * after it. A batch's token stays, because it is all that says which requests were sent.
 */
const ANEW = new Set(["expected", "token", "comparison", "seen", "advance"]);

/**
 * What a write asked for, by which a close tells the write that succeeded from the one that had no answer. It leaves out
 * what the same request carries anew when it is made again, so that a second attempt answers for the first even after
 * the review has moved on. Only the body's own fields are left out, never one inside another. Never asked of an
 * attachment, whose data would be kept in it.
 */
export function writeKey({ method, path, body }: Pick<RequestFor<"ui", unknown>, "method" | "path" | "body">): string {
  const fields = (body ?? {}) as Record<string, unknown>;
  const anew = (name: string, value: unknown) =>
    ANEW.has(name) ||
    // A string is the id of one attempt. A number names a session, which is what is written.
    (name === "operation" && typeof value === "string") ||
    // A chat send's key is random. Every other key names what is written.
    (name === "key" && fields.kind === "send") ||
    // The revision the user was reading, except the one a Learn document is put back to.
    (name === "revision" && fields.kind !== "restore");
  const asked = Object.entries(fields).filter(([name, value]) => !anew(name, value));
  return `${method} ${path} ${JSON.stringify(Object.fromEntries(asked))}`;
}

/** The header that carries a write's operation ID. The host applies a write with an ID once, however often it arrives. */
const OPERATION = "x-review-operation";
/**
 * The header in which the host names the writes of this client that it was still running when it took a request: their
 * operation IDs with commas between, or `*` for more than it lists. Without the header it was running none.
 */
const RUNNING = "x-review-running";
/** How many paths keep the ID of their last write at a time. Past that the one written to longest ago loses it. */
const KEPT = 200;

/**
 * The last write sent to a path. `exact` is its method, path and whole body, and `out` how many requests carry its ID
 * and have not ended. `lapsed` is null until the last of them ends unanswered, and then says when, in the order of
 * `lapses`.
 */
type LastWrite = { readonly exact: string; readonly operation: string; out: number; lapsed: number | null };

/**
 * `token` is read for every request, so one that changes under an open page is used from the next request on. Nothing
 * else in the renderer can read it.
 */
export function createApi(token: () => string) {
  const headers = () => ({ authorization: `Bearer ${token()}`, "content-type": "application/json" });
  const blobs = new Map<BlobHash, Promise<string | null>>();
  /**
   * The last write sent to each path and the ID it went out with, until the host answers it or the page has read its
   * review afresh. Nothing else in the renderer can read an ID.
   */
  const operations = new Map<string, LastWrite>();
  /** How many times a write has gone unanswered. A read notes it as it begins, to tell which writes went before it. */
  let lapses = 0;
  const { events, watched } = eventReader(headers);

  /** One request and what the host answered. `running` is what its answer said of the writes it was still running, or null. */
  async function exchange<T>(
    { method, path, body }: RequestFor<"ui", T>, keepalive = false, operation?: string, signal?: AbortSignal,
  ): Promise<{ readonly result: Result<T>; readonly running: string | null }> {
    try {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const sent = operation === undefined ? headers() : { ...headers(), [OPERATION]: operation };
      const res = await fetch(path, { method, headers: sent, body: data, keepalive: keepalive && data !== undefined && new Blob([data]).size < 60_000, signal });
      const running = res.headers.get(RUNNING);
      return { result: (await res.json()) as Result<T>, running };
    } catch {
      return { result: NO_ANSWER, running: null };
    }
  }

  async function call<T>(request: RequestFor<"ui", T>, keepalive = false, operation?: string, signal?: AbortSignal): Promise<Result<T>> {
    return (await exchange(request, keepalive, operation, signal)).result;
  }

  /**
   * A read that answers a whole review: its view, or the look at git, which answers with the view. Once the host has
   * answered one, the page shows what the host holds of that review. So it ends the wait of every write under the
   * review that had gone unanswered before the read began: see `once`. A read already under way when a write went
   * unanswered may have been taken by the host before the write reached it, and ends nothing.
   *
   * It leaves a write the host says it is still running, which may be made after this read. It leaves a mark too. A
   * mark's body says what the user saw, so one decided on what the page shows now is another request already. The same
   * mark made again is the user's own words, and under a new ID the host would refuse them as a conflict with themselves.
   */
  async function whole<T>(id: ReviewId, request: RequestFor<"ui", T>, signal?: AbortSignal): Promise<Result<T>> {
    const began = lapses;
    const { result, running } = await exchange(request, false, undefined, signal);
    // An answer that is no result at all is not the host's.
    if ((result as Result<T> | null)?.ok !== true || running?.trim() === "*") return result;
    const named = new Set(running?.split(",").map((one) => one.trim()));
    const root = ui.view(id).path;
    const marks = ui.workspace(id).path;
    for (const [path, held] of operations) {
      if (held.lapsed === null || held.lapsed > began || named.has(held.operation)) continue;
      if (path === root || (path.startsWith(root + "/") && path !== marks)) operations.delete(path);
    }
    return result;
  }

  /**
   * Sends a write with an operation ID, so that one which arrives twice is applied once. A request under way when the
   * host dies is believed to be sent again by Chromium, with the same headers, and the ID is what makes that harmless.
   *
   * A request carries the ID of the one before it when it is the same request, made again before the host answered it
   * and before any other write to that path. It is the same request when its method, path and whole body are. Nobody
   * knows whether the first was applied, and the host can tell from the ID.
   *
   * Every other write gets a new ID. Once the host answers, with a refusal as much as a success, the next request like
   * it is a new write. No answer and `unauthorized` are the two that `confirming` counts as unanswered. A stale token
   * ran nothing. Another write to the same path, answered or not, also ends it: an approval made again after it was
   * undone is a write the user means, and the first one's ID would have the host apply nothing.
   *
   * An unanswered write under a review keeps its ID only until the page has read that review afresh, which `whole`
   * says when. Until then the user cannot have seen what became of it, so the same request is a retry. After that the
   * page shows what the host holds, and the same request is something the user asks for anew on what they see: a Sync
   * whose round has ended asks for another round, and the old ID would have the host answer the old one and start
   * nothing. A mark, and a write to a path under no review, keep the ID until an answer or another write.
   *
   * A body that names its own `operation` is sent as it is. Its ID is kept across attempts whose bodies differ, which
   * the host allows for an ID in the body and refuses for one in the header.
   */
  function once<T>(request: RequestFor<"ui", T>, signal?: AbortSignal): Promise<Result<T>> {
    const { method, path, body } = request;
    if (typeof (body as { operation?: unknown } | undefined)?.operation === "string") {
      // It is another write to its path all the same.
      operations.delete(path);
      return call(request, false, undefined, signal);
    }
    const exact = `${method} ${path} ${JSON.stringify(body)}`;
    const before = operations.get(path);
    const held: LastWrite = before?.exact === exact ? before : { exact, operation: crypto.randomUUID(), out: 0, lapsed: null };
    // Under way again, so no read says what became of it until this request ends too.
    held.out++;
    held.lapsed = null;
    // Put last again, so that the first in the map is the path written to longest ago.
    operations.delete(path);
    operations.set(path, held);
    for (const oldest of operations.keys()) {
      if (operations.size <= KEPT) break;
      operations.delete(oldest);
    }
    const answer = call(request, false, held.operation, signal);
    void answer.then((result) => {
      held.out--;
      let answered = false;
      // An answer that is no result at all is not the host's. Reading it throws, and it counts as none.
      try {
        answered = !noAnswer(result);
      } catch {}
      // The path may hold a later write by now, with an ID of its own.
      if (operations.get(path) !== held) return;
      if (answered) operations.delete(path);
      else if (held.out === 0) held.lapsed = ++lapses;
    });
    return answer;
  }

  /** An image can't carry the bearer header from an <img>, so it is fetched here and handed over as an object URL. */
  function blobUrl(hash: BlobHash): Promise<string | null> {
    const cached = blobs.get(hash);
    if (cached !== undefined) return cached;
    const { path, method } = ui.blob(hash);
    const loading = fetch(path, { method, headers: { authorization: headers().authorization } })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null)
      .then((url) => {
        if (url === null) blobs.delete(hash);
        return url;
      });
    blobs.set(hash, loading);
    return loading;
  }

  /** The desktop app opens the dialog itself, because the server runs in a process with no window. Without the app the server is still asked. */
  async function pickFolder(): Promise<Result<{ readonly path: string | null }>> {
    const desktop = (globalThis as { reviewDesktop?: Desktop }).reviewDesktop;
    if (typeof desktop?.pickFolder !== "function") return call(ui.pickFolder());
    try {
      return { ok: true, data: { path: await desktop.pickFolder() } };
    } catch {
      return { ok: false, error: { code: "unavailable", message: "The folder dialog couldn't be opened. Paste the folder's path instead." } };
    }
  }

  function bind<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, keepalive = false) {
    return (...args: Args) => call(build(...args), keepalive);
  }

  /**
   * A request that others wait behind. One that is never answered would hold them up for good, so it fails in the end.
   * The next one to the same route then gets twice as long, or one that is only slow would be given up each time.
   * `mine` says which of them is a write the user made. That one goes out with an operation ID, and one that was given
   * up keeps its ID, so the host applies it once when it is made again. `review` is given for a read that answers a
   * whole review, and names the review.
   */
  function limited<Args extends unknown[], T>(
    build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => false, review?: (...args: NoInfer<Args>) => ReviewId,
  ) {
    let limit = LIMIT_MS;
    return async (...args: Args): Promise<Result<T>> => {
      const ms = limit;
      const end = new AbortController();
      const timer = setTimeout(() => {
        limit = Math.min(Math.max(limit, ms * 2), LIMIT_MAX_MS);
        end.abort();
      }, ms);
      try {
        const request = build(...args);
        if (mine(...args)) return await once(request, end.signal);
        return await (review ? whole(review(...args), request, end.signal) : call(request, false, undefined, end.signal));
      } finally {
        clearTimeout(timer);
      }
    };
  }

  /** A read that an event makes the page do. The stream reader hears when it fails, and has everything read again. */
  function read<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, review?: (...args: NoInfer<Args>) => ReviewId) {
    return watched(limited(build, undefined, review));
  }

  /**
   * A write the user made. A close waits for its answer, and asks when the write failed meanwhile or was never answered.
   * `mine` leaves out what shares the route and isn't one: a read, or what the app sends by itself. `review` is given
   * when what is left out answers a whole review, and names the review.
   */
  function own<Args extends unknown[], T>(
    build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => true, review?: (...args: NoInfer<Args>) => ReviewId,
  ) {
    return (...args: Args) => {
      const request = build(...args);
      if (mine(...args)) return confirming(writeKey(request), once(request));
      return review ? whole(review(...args), request) : call(request);
    };
  }

  /**
   * A write the user made that a close doesn't count here. A mark and a preference are counted where they are queued,
   * when they are counted at all. It gets its operation ID by the same rule as the rest.
   */
  function write<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => true) {
    return (...args: Args) => {
      const request = build(...args);
      return mine(...args) ? once(request) : call(request);
    };
  }

  return {
    home: read(ui.home),
    session: bind(ui.session),
    control: own(ui.control),
    topics: own((id: ReviewId, input: TopicQuery) => ui.topics(id, input), (_id, input) => input.kind === "rename"),
    journal: (id: ReviewId, before?: number) => call(ui.journal(id, { before })),
    activity: bind(ui.activity),
    chat: own(ui.chat, (_id, action) => action.kind !== "attach" && action.kind !== "detach"),
    chatFile: bind(ui.chatFile),
    converse: own(ui.converse),
    openLearn: own(ui.openLearn),
    learn: own((id: ReviewId, n: LearnN, action?: LearnAction) => (action === undefined ? ui.learn(id, n) : ui.learnAction(id, n, action)), (_id, _n, action?) => action !== undefined),
    learnList: bind(ui.learnList),
    writerApprovals: own(ui.writerApprovals),
    changeAgent: own(ui.changeAgent),
    agentDefaults: bind(ui.agentDefaults),
    models: (start?: boolean) => call(start ? ui.startModels({ start: true }) : ui.models()),
    // Without an action it is the app's own look at the checks, and a route is only read.
    verify: own((id: ReviewId, action?: VerificationAction) => ui.verify(id, action ?? { kind: "check" }), (_id, action?) => action !== undefined && action.kind !== "check_route"),
    adaptWriting: (id: ReviewId, insight: number, open: ItemId | null) => call(ui.adaptWriting(id, { insight, open })),
    dismissAdaptation: own((id: ReviewId, item: ItemId) => ui.dismissAdaptation(id, { item })),
    fixPreview: (id: ReviewId, chain: ChainN) => call(ui.fixPreview(id, { chain })),
    advisory: own(ui.advisory, (_id, action) => action.kind === "start" || action.kind === "stop" || action.kind === "disagree"),
    // A second opinion is asked for with a click. The app asks for the rest itself, and for the answer by its key.
    advice: own(ui.advice, (_id, input) => "kind" in input && input.kind === "opinion"),
    suggestDraft: (id: ReviewId, token: string) => call(ui.suggestDraft(id, { token })),
    finish: own((id: ReviewId, token: string) => ui.finish(id, { token })),
    inspectPlan: bind(ui.inspectPlan),
    createPlan: own(ui.createPlan),
    history: bind(ui.history),
    revert: own(ui.revert),
    reassess: own((id: ReviewId, token: string, reopen: readonly ItemId[]) => ui.reassess(id, { token, reopen })),
    newReview: own(ui.newReview),
    view: read(ui.view, (id) => id),
    item: read(ui.item),
    workspace: read(ui.workspace),
    coordinate: own(ui.coordinate),
    source: (id: ReviewId, path: string, fingerprint: string) => call(ui.source(id, { path, fingerprint })),
    saveSource: own((id: ReviewId, path: string, revision: string, text: string, subject?: string) =>
      ui.saveSource(id, { path, revision, text, subject })),
    navigation: read(ui.navigation),
    saveNavigation: bind(ui.saveNavigation, true),
    // A mark is counted where it is queued, in workspace/marks, which is before its turn to be sent. The app marks an item
    // read by itself, so that mark carries no operation ID.
    mark: limited(ui.mark, (_id, mark) => mark.kind !== "read"),
    positions: read(ui.positions),
    // Where the user is reading is kept for their other devices. It is nothing they wrote, so a close never waits for it.
    savePosition: bind(ui.savePosition, true),
    imports: (id: ReviewId, path: string, revision: string) => call(ui.imports(id, { path, revision })),
    diff: (id: ReviewId, path: string, thread?: ThreadN, full?: boolean) =>
      call(ui.diff(id, { path, thread, context: full ? "file" : undefined })),
    openEditor: bind(ui.openEditor),
    // The app looks at git by itself, with the same action as the button that asks it to. It answers with the view.
    act: own(ui.act, (_id, action) => action.kind !== "check", (id, _action) => id),
    startChain: own(ui.startChain),
    startAsk: own(ui.startAsk),
    deleteReview: own(ui.deleteReview),
    blobUrl,
    projects: bind(ui.projects),
    saveProject: own(ui.saveProject),
    setupModel: bind(ui.setupModel),
    suggestSetup: (path: string) => call(ui.suggestSetup({ path })),
    readSetup: bind(ui.readSetup),
    cancelSetup: bind(ui.cancelSetup),
    repo: (path: string) => call(ui.repo({ path })),
    pickFolder,
    prefs: bind(ui.prefs),
    // What the user wrote in Settings is counted in App, where it is queued.
    setPrefs: write(ui.setPrefs),
    settleV1: own((id: ReviewId) => ui.settleV1(id, {})),
    about: bind(ui.about),
    update: bind(ui.update),
    checkUpdate: bind(ui.checkUpdate),
    downloadUpdate: bind(ui.downloadUpdate),
    installUpdate: bind(ui.installUpdate),
    events,
  };
}

/** Resolves to whether the server accepted the action. */
export type Act = (action: UserAction) => Promise<boolean>;
