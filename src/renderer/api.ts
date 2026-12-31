import { ui, uiEvents } from "../core/http/ui";
import type { RequestFor } from "../core/http/route";
import type { AppUpdateState } from "../core/appUpdate";
import type { LearnAction, LearnN } from "../core/learning/types";
import type { VerificationAction } from "../core/verification/types";
import type { BlobHash, ChainN, ItemId, Result, ReviewId, ThreadN, UnaskedThread, UserAction } from "../core/types";

type EventListeners = {
  onReview: (id: ReviewId) => void;
  onReviews: () => void;
  onUpdate: (state: AppUpdateState) => void;
  onWorktree: (thread: UnaskedThread) => void;
  onOpen: () => void;
};

type Client = ReturnType<typeof createApi>;
type Optional = "models" | "adaptWriting" | "dismissAdaptation" | "advice" | "advisory";
export type Api = Omit<Client, Optional> & Partial<Pick<Client, Optional>>;

const RECONNECT_MS = 1000;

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
 * `token` is read for every request, so one that changes under an open page is used from the next request on. Nothing
 * else in the renderer can read it.
 */
export function createApi(token: () => string) {
  const headers = () => ({ authorization: `Bearer ${token()}`, "content-type": "application/json" });
  const blobs = new Map<BlobHash, Promise<string | null>>();

  async function call<T>({ method, path, body }: RequestFor<"ui", T>, keepalive = false): Promise<Result<T>> {
    try {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const res = await fetch(path, { method, headers: headers(), body: data, keepalive: keepalive && data !== undefined && new Blob([data]).size < 60_000 });
      return (await res.json()) as Result<T>;
    } catch {
      return { ok: false, error: { code: "unavailable", message: "revdoc's server didn't answer. If it happens again, restart the app." } };
    }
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

  /**
   * Reconnect after a dropped stream. Each open may need a refresh for events missed in between. Each attempt reads the
   * token, so the stream comes back by itself once a server that started again has handed over its own.
   */
  async function events({ onReview, onReviews, onUpdate, onWorktree, onOpen }: EventListeners, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        // EventSource can't send the bearer header, so the stream is read with fetch.
        const res = await fetch(uiEvents.template, { method: uiEvents.method, headers: headers(), signal });
        const reader = res.body?.getReader();
        if (!res.ok || reader === undefined) throw new Error(`events answered ${res.status}`);
        onOpen();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const event = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = /^data: (.*)$/m.exec(event)?.[1];
            if (data === undefined) continue;
            if (/^event: review$/m.test(event)) onReview((JSON.parse(data) as { review: ReviewId }).review);
            else if (/^event: reviews$/m.test(event)) onReviews();
            else if (/^event: update$/m.test(event)) onUpdate(JSON.parse(data) as AppUpdateState);
            else if (/^event: worktree$/m.test(event)) onWorktree((JSON.parse(data) as { thread: UnaskedThread }).thread);
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      await new Promise((r) => setTimeout(r, RECONNECT_MS));
    }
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

  return {
    home: bind(ui.home),
    session: bind(ui.session),
    control: bind(ui.control),
    topics: (id:ReviewId,input:import("../core/requests/topics").TopicQuery)=>call(ui.topics(id,input)),
    journal: (id: ReviewId, before?: number) => call(ui.journal(id, { before })),
    activity: bind(ui.activity),
    chat: bind(ui.chat),
    chatFile: bind(ui.chatFile),
    converse: bind(ui.converse),
    openLearn: bind(ui.openLearn),
    learn: (id: ReviewId, n: LearnN, action?: LearnAction) => call(action === undefined ? ui.learn(id, n) : ui.learnAction(id, n, action)),
    learnList: bind(ui.learnList),
    writerApprovals: bind(ui.writerApprovals),
    changeAgent: bind(ui.changeAgent),
    agentDefaults: bind(ui.agentDefaults),
    models: (start?: boolean) => call(start ? ui.startModels({ start: true }) : ui.models()),
    verify: (id: ReviewId, action?: VerificationAction) => call(ui.verify(id, action ?? { kind: "check" })),
    adaptWriting: (id: ReviewId, insight: number, open: ItemId | null) => call(ui.adaptWriting(id, { insight, open })),
    dismissAdaptation: (id: ReviewId, item: ItemId) => call(ui.dismissAdaptation(id, { item })),
    fixPreview: (id: ReviewId, chain: ChainN) => call(ui.fixPreview(id, { chain })),
    advisory: bind(ui.advisory),
    advice: bind(ui.advice),
    suggestDraft: (id: ReviewId, token: string) => call(ui.suggestDraft(id, { token })),
    finish: (id: ReviewId, token: string) => call(ui.finish(id, { token })),
    inspectPlan: bind(ui.inspectPlan),
    createPlan: bind(ui.createPlan),
    history: bind(ui.history),
    revert: bind(ui.revert),
    reassess: (id: ReviewId, token: string, reopen: readonly ItemId[]) => call(ui.reassess(id, { token, reopen })),
    newReview: bind(ui.newReview),
    view: bind(ui.view),
    item: bind(ui.item),
    workspace: bind(ui.workspace),
    coordinate: bind(ui.coordinate),
    source: (id: ReviewId, path: string, fingerprint: string) => call(ui.source(id, { path, fingerprint })),
    saveSource: (id: ReviewId, path: string, revision: string, text: string, subject?: string) =>
      call(ui.saveSource(id, { path, revision, text, subject })),
    navigation: bind(ui.navigation),
    saveNavigation: bind(ui.saveNavigation, true),
    mark: bind(ui.mark),
    imports: (id: ReviewId, path: string, revision: string) => call(ui.imports(id, { path, revision })),
    diff: (id: ReviewId, path: string, thread?: ThreadN, full?: boolean) =>
      call(ui.diff(id, { path, thread, context: full ? "file" : undefined })),
    openEditor: bind(ui.openEditor),
    act: bind(ui.act),
    startChain: bind(ui.startChain),
    startAsk: bind(ui.startAsk),
    deleteReview: bind(ui.deleteReview),
    blobUrl,
    projects: bind(ui.projects),
    saveProject: bind(ui.saveProject),
    setupModel: bind(ui.setupModel),
    suggestSetup: (path: string) => call(ui.suggestSetup({ path })),
    readSetup: bind(ui.readSetup),
    cancelSetup: bind(ui.cancelSetup),
    repo: (path: string) => call(ui.repo({ path })),
    pickFolder,
    prefs: bind(ui.prefs),
    setPrefs: bind(ui.setPrefs),
    settleV1: (id: ReviewId) => call(ui.settleV1(id, {})),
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
