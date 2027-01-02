import { ui } from "../core/http/ui";
import type { RequestFor } from "../core/http/route";
import type { LearnAction, LearnN } from "../core/learning/types";
import type { Completion, TestStanding, VerificationAction } from "../core/verification/types";
import type { BlobHash, ChainN, ItemId, Result, ReviewId, ReviewView, ThreadN, UserAction } from "../core/types";
import type { TopicQuery } from "../core/requests/topics";
import { answeredByReading, confirming, noAnswer, NO_ANSWER } from "./closing";
import { eventReader } from "./eventReader";

type Client = ReturnType<typeof createApi>;
type Optional = "positions" | "savePosition" | "models" | "adaptWriting" | "dismissAdaptation" | "advice" | "advisory" | "devices" | "deviceCommand";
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
 * after it. A batch's token stays, because it is all that says which requests were sent. `previous` is the last round
 * or run the user saw when they sent a Sync, a Tighten or a run of the tests.
 */
const ANEW = new Set(["expected", "token", "comparison", "seen", "advance", "previous"]);

/** What the page reads of a review that can say what became of a write: the review itself, or its checks. */
type Seen = { readonly lastRound?: ReviewView["lastRound"]; readonly tests?: readonly TestStanding[] };

/**
 * For a write that names the last round or run its user saw, whether something asked for after it shows one that came
 * after it. That is the round or run the write asked for, or one that came instead of it, and either way the page now
 * shows how things stand. Null for any other write, which nothing read later answers for.
 */
function laterThan(action: UserAction | VerificationAction): ((seen: Seen) => boolean) | null {
  if (action.kind === "send_sync" || action.kind === "send_tighten") {
    const { previous } = action;
    if (previous === undefined) return null;
    const kind = action.kind === "send_sync" ? "sync" : "tighten";
    return ({ lastRound }) => (lastRound?.[kind] ?? 0) > (previous ?? 0);
  }
  if (action.kind !== "run_tests" || action.previous === undefined) return null;
  const { previous } = action;
  return ({ tests }) => {
    const standing = tests?.find((test) => test.plan === action.plan);
    return standing?.last !== undefined && standing.last !== previous;
  };
}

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
 * `token` is read for every request, so one that changes under an open page is used from the next request on. Nothing
 * else in the renderer can read it.
 */
export function createApi(token: () => string) {
  const headers = () => ({ authorization: `Bearer ${token()}`, "content-type": "application/json" });
  const blobs = new Map<BlobHash, Promise<string | null>>();
  const { events, watched } = eventReader(headers);

  async function call<T>({ method, path, body }: RequestFor<"ui", T>, keepalive = false, operation?: string, signal?: AbortSignal): Promise<Result<T>> {
    try {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const sent = operation === undefined ? headers() : { ...headers(), [OPERATION]: operation };
      const res = await fetch(path, { method, headers: sent, body: data, keepalive: keepalive && data !== undefined && new Blob([data]).size < 60_000, signal });
      return (await res.json()) as Result<T>;
    } catch {
      return NO_ANSWER;
    }
  }

  /**
   * Sends a write with an operation ID of its own. Every write the user makes gets a new one, so a click made again is
   * a new write. The page cannot know what the user has seen, so it never decides that a click repeats an earlier
   * request. Each rule that did was wrong somewhere: it had a new Sync or a Rerun answered with the one before it, and
   * nothing started.
   *
   * The ID names the write in the host's records, and lets the host answer `applied` for this one request. It also
   * makes one request that arrives twice apply once. A request under way when the host dies is believed to be sent
   * again by Chromium, with the same headers.
   *
   * What keeps a write made twice from counting twice is in its body, as it was before there were IDs. A decision says
   * what the user saw, and the host refuses it once that has moved. A note, a reminder and a park that stand as asked
   * are answered as saved. A comment, a part, a batch and a treatment name their own `operation`, which their caller
   * can keep with the draft, and such a body is sent as it is, with no header. Any other write made again runs again.
   */
  function once<T>(request: RequestFor<"ui", T>, signal?: AbortSignal): Promise<Result<T>> {
    const named = typeof (request.body as { operation?: unknown } | undefined)?.operation === "string";
    return call(request, false, named ? undefined : crypto.randomUUID(), signal);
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

  /**
   * The writes that named the last round or run their user saw, each until it is answered or something read shows
   * what became of it. A close asks about one the server never answered. Once the page has read a round or run after
   * the one it named, nothing about it is unknown, and the close stops asking. Only what was asked for after the write
   * can say so. An answer that was on its way when the click was made shows the review from before it.
   */
  const naming = new Set<{ readonly key: string; readonly review: ReviewId; readonly sent: number; readonly later: (seen: Seen) => boolean; shown: boolean; over: boolean }>();
  /** Counts what is asked of the server, to say which of two was asked first. */
  let asked = 0;

  /** Hears everything read of a review, and settles the writes it answers for. `since` is when it was asked for. */
  function saw(review: ReviewId, seen: Seen, since: number): void {
    for (const write of naming) {
      if (write.review !== review || write.shown || write.sent > since || !write.later(seen)) continue;
      write.shown = true;
      answeredByReading(write.key);
      if (write.over) naming.delete(write);
    }
  }
  // An answer is read for what it says and for no more: one with no review or no checks in it settles nothing.
  // Each is made in the turn its request is sent in, and notes when that was.
  const sawView = (id: ReviewId) => {
    const since = ++asked;
    return (result: Result<ReviewView>) => {
      const shown: ReviewView | null = result.ok ? result.data : null;
      if (shown) saw(id, shown, since);
      return result;
    };
  };
  const sawChecks = (id: ReviewId) => {
    const since = ++asked;
    return (result: Result<Completion>) => {
      const shown: Completion | null = result.ok ? result.data : null;
      if (shown?.verification) saw(id, shown.verification, since);
      return result;
    };
  };

  /** A write the user made on a review, which a close counts. One that names what its user saw is watched for in what is read. */
  function named<T>(id: ReviewId, request: RequestFor<"ui", T>, action: UserAction | VerificationAction): Promise<Result<T>> {
    const later = laterThan(action);
    if (later === null) return confirming(writeKey(request), once(request));
    const write = { key: writeKey(request), review: id, sent: ++asked, later, shown: false, over: false };
    naming.add(write);
    const sent = confirming(write.key, once(request), () => write.shown);
    void sent.then((result) => {
      write.over = true;
      if (write.shown || !noAnswer(result)) naming.delete(write);
    });
    return sent;
  }

  function bind<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, keepalive = false) {
    return (...args: Args) => call(build(...args), keepalive);
  }

  /**
   * A request that others wait behind. One that is never answered would hold them up for good, so it fails in the end.
   * The next one to the same route then gets twice as long, or one that is only slow would be given up each time.
   * `mine` says which of them is a write the user made. That one goes out with an operation ID, and one that was given
   * up is a new write when it is made again, like any other.
   */
  function limited<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => false) {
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
        return await (mine(...args) ? once(request, end.signal) : call(request, false, undefined, end.signal));
      } finally {
        clearTimeout(timer);
      }
    };
  }

  /** A read that an event makes the page do. The stream reader hears when it fails, and has everything read again. */
  function read<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>) {
    return watched(limited(build));
  }

  /**
   * A write the user made. A close waits for its answer, and asks when the write failed meanwhile or was never answered.
   * `mine` leaves out what shares the route and isn't one: a read, or what the app sends by itself.
   */
  function own<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => true) {
    return (...args: Args) => {
      const request = build(...args);
      return mine(...args) ? confirming(writeKey(request), once(request)) : call(request);
    };
  }

  /**
   * A write the user made that a close doesn't count here. A mark and a preference are counted where they are queued,
   * when they are counted at all. It gets an operation ID like the rest.
   */
  function write<Args extends unknown[], T>(build: (...args: Args) => RequestFor<"ui", T>, mine: (...args: NoInfer<Args>) => boolean = () => true) {
    return (...args: Args) => {
      const request = build(...args);
      return mine(...args) ? once(request) : call(request);
    };
  }

  const view = read(ui.view);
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
    verify: (id: ReviewId, action?: VerificationAction) =>
      (action === undefined || action.kind === "check_route" ? call(ui.verify(id, action ?? { kind: "check" })) : named(id, ui.verify(id, action), action)).then(sawChecks(id)),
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
    view: (id: ReviewId) => view(id).then(sawView(id)),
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
    act: (id: ReviewId, action: UserAction) => (action.kind === "check" ? call(ui.act(id, action)) : named(id, ui.act(id, action), action)).then(sawView(id)),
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
    // Read while the Phones page of Settings shows, and on each `devices` event. docs/v2/devices.md.
    devices: read(ui.devices),
    // A close never waits for it: what the page shows of phone access is read from the host again, so nothing is lost
    // with the page. A command's answer can hold a pairing link, so nothing here keeps or logs an answer.
    deviceCommand: write(ui.deviceCommand),
    update: bind(ui.update),
    checkUpdate: bind(ui.checkUpdate),
    downloadUpdate: bind(ui.downloadUpdate),
    installUpdate: bind(ui.installUpdate),
    events,
  };
}

/** Resolves to whether the server accepted the action. */
export type Act = (action: UserAction) => Promise<boolean>;
