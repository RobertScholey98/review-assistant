import type { Project, ProjectInput } from "../core/verification/projects";
import type { SetupModel, SetupRun } from "../core/verification/suggest";
import type { LearnAction, LearnN, LearnStart, LearnView, Words, Route } from "../core/learning/types";
import type { AppAbout, SkillInstall } from "../core/about";
import type { AppUpdateState } from "../core/appUpdate";
import type { UiPrefs, UiPrefsPatch } from "../core/prefs";
import type {
  BlobHash,
  ChainFrom,
  ChainN,
  DiveFrom,
  DiveN,
  FileDiff,
  WorkspaceMark,
  ItemId,
  ItemView,
  NewReviewInput,
  RepoInfo,
  Result,
  ReviewId,
  ReviewView,
  UserAction,
  ThreadN,
  SessionActivity,
  UnaskedThread,
} from "../core/types";

/**
 * Everything the window asks the server. docs/design.md lists the routes; this file and `src/server/http.ts` are the
 * two ends of them.
 */
export type Api = {
  settleV1(id: ReviewId): Promise<Result<null>>;
  home(): Promise<Result<import("../core/home").HomeReviews>>;
  /** Makes an empty review and starts the T3 thread that writes it. */
  session(id: ReviewId, key: string): Promise<Result<SessionActivity>>;
  control(id: ReviewId, key: string | ThreadN, action: import("../core/bridge/session").SessionControl): Promise<Result<import("../core/bridge/session").ControlAck>>;
  journal(id: ReviewId, before?: number): Promise<Result<{ older?: number; effects: import("../core/coordination/types").FileEffect[]; events: import("../core/coordination/types").JournalEntry[] }>>;
  activity(id: ReviewId, thread: ThreadN): Promise<Result<SessionActivity>>;
  chat(id: ReviewId, input: import("../core/learning/chat").ChatAction): Promise<Result<null>>;
  chatFile(id: ReviewId, key: string): Promise<Result<string>>;
  converse(id: ReviewId, input: Words & (ChainFrom | { chain: ChainN })): Promise<Result<{ chain: ChainN; route: Route }>>;
  openLearn(id: ReviewId, input: LearnStart): Promise<Result<{ learn: LearnN }>>;
  learn(id: ReviewId, n: LearnN, action?: LearnAction): Promise<Result<LearnView>>;
  learnList(id: ReviewId): Promise<Result<LearnView[]>>;
  changeAgent(id: ReviewId, change: import("../core/types").AgentChange): Promise<Result<null>>;
  agentDefaults(): Promise<Result<import("../core/types").AgentChoice>>;
  models?(start?: boolean): Promise<Result<import("../core/bridge/models").ModelCatalog>>;
  verify(id: ReviewId, action?: import("../core/verification/types").VerificationAction): Promise<Result<import("../core/verification/types").Completion>>;
  adaptWriting?(id: ReviewId, insight: number, open: ItemId | null): Promise<Result<import("../core/adaptation/types").AdaptStand>>;
  dismissAdaptation?(id: ReviewId, item: ItemId): Promise<Result<null>>;
  fixPreview(id: ReviewId, chain: ChainN): Promise<Result<import("../core/decisions/fixTypes").FixPreview>>;
  advice?(id: ReviewId, job: import("../core/reading").Advice | {key:string}): Promise<Result<import("../core/reading").AdviceResult>>;
  suggestDraft(id: ReviewId, token: string): Promise<Result<import("../core/verification/types").Completion>>;
  finish(id: ReviewId, token: string): Promise<Result<import("../core/verification/types").Completion>>;
  inspectPlan(input: import("../core/planning/types").PlanInput): Promise<Result<import("../core/planning/types").Plan>>;
  createPlan(input: import("../core/types").PlannedReview): Promise<Result<{ readonly review: ReviewId }>>;
  history(id: ReviewId, query: import("../core/history/types").HistoryQuery): Promise<Result<import("../core/history/types").ChangeHistory>>;
  revert(id: ReviewId, input: { path: string; commit: string; token: string }): Promise<Result<{ sha: string }>>;
  reassess(id: ReviewId, token: string, reopen: readonly ItemId[]): Promise<Result<null>>;
  newReview(input: NewReviewInput): Promise<Result<{ readonly review: ReviewId }>>;
  view(id: ReviewId): Promise<Result<ReviewView>>;
  item(id: ReviewId, item: ItemId): Promise<Result<ItemView>>;
  /** One file's diff: the review's own, or with `thread` what that worktree thread's branch changes against the tip. */
  workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>>;
  coordinate(id: ReviewId, action: import("../core/coordination/types").CoordinationAction): Promise<Result<null>>;
  source(id: ReviewId, path: string, fingerprint: string): Promise<Result<{ text: string; revision: string; tip?: string }>>;
  saveSource(id: ReviewId, path: string, revision: string, text: string, subject?: string): Promise<Result<{ sha: string }>>;
  navigation(id: ReviewId): Promise<Result<Record<string, unknown>>>;
  saveNavigation(id: ReviewId, patch: Record<string, unknown>): Promise<Result<null>>;
  mark(id: ReviewId, mark: WorkspaceMark): Promise<Result<WorkspaceMark>>;
  diff(id: ReviewId, path: string, thread?: ThreadN, full?: boolean): Promise<Result<FileDiff>>;
  imports(id: ReviewId, path: string, revision: string): Promise<Result<import("../core/history/types").ImportIndex>>;
  /** Opens the item's files in VS Code, from the checkout that has the tip out. */
  openEditor(id: ReviewId, item: ItemId): Promise<Result<null>>;
  act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>>;
  /** Starts a dive from a selection, or asks a stale one again. The window sends one for each click and never retries it. */
  startDive(id: ReviewId, from: DiveFrom): Promise<Result<{ readonly dive: DiveN }>>;
  /** Starts a comment chain with the user's first words as a request. The window sends one for each click and never retries it. */
  startChain(id: ReviewId, from: ChainFrom): Promise<Result<{ readonly chain: ChainN }>>;
  /** A new chain whose first words are an Ask, which the chain's own T3 thread answers. */
  startAsk(id: ReviewId, from: ChainFrom): Promise<Result<{ readonly chain: ChainN }>>;
  /** A new chain whose first words are a plain comment, which a disposable T3 thread then discusses with the user. */
  startDiscuss(id: ReviewId, from: ChainFrom): Promise<Result<{ readonly chain: ChainN }>>;
  /** Deletes a settled review for good. */
  deleteReview(id: ReviewId): Promise<Result<{ readonly deleted: ReviewId }>>;
  /** An image as an object URL, cached by hash for the life of the window. Null when it can't be fetched. */
  blobUrl(hash: BlobHash): Promise<string | null>;
  projects(): Promise<Result<Project[]>>;
  saveProject(input: ProjectInput): Promise<Result<Project>>;
  /** The model that would suggest a project's setup, or why none can. */
  setupModel(): Promise<Result<SetupModel>>;
  /** Asks it about the repository at `path`, or joins the run at work there. Read its answer by the key until it isn't working. */
  suggestSetup(path: string): Promise<Result<SetupRun>>;
  readSetup(key: string): Promise<Result<SetupRun>>;
  cancelSetup(key: string): Promise<Result<null>>;
  /** What the New review dialog needs to know about a folder. */
  repo(path: string): Promise<Result<RepoInfo>>;
  /** Opens the app's native folder dialog; `path` is null when the user cancels it. */
  pickFolder(): Promise<Result<{ readonly path: string | null }>>;
  prefs(): Promise<Result<UiPrefs>>;
  setPrefs(patch: UiPrefsPatch): Promise<Result<UiPrefs>>;
  about(): Promise<Result<AppAbout>>;
  /** Copies the bundled /use-review skill to ~/.claude now. */
  installSkill(): Promise<Result<SkillInstall>>;
  /** Where the installed app is in updating itself. */
  update(): Promise<Result<AppUpdateState>>;
  /** Looks for a newer release now. */
  checkUpdate(): Promise<Result<AppUpdateState>>;
  /** Downloads the update a check offered while automatic downloads are off. */
  downloadUpdate(): Promise<Result<AppUpdateState>>;
  /** Quits into the downloaded update, which reopens the app. */
  installUpdate(): Promise<Result<AppUpdateState>>;
  /**
   * Calls `onReview` with each review that changed, `onReviews` when the list did, `onUpdate` with each update state,
   * and `onWorktree` once in a run of the app when T3 gave a thread a worktree it did not ask for, until `signal` aborts,
   * reconnecting after a drop. `onOpen` runs on each connection, since changes may have been missed before it.
   */
  events(
    on: { onReview: (id: ReviewId) => void; onReviews: () => void; onUpdate: (state: AppUpdateState) => void; onWorktree: (thread: UnaskedThread) => void; onOpen: () => void },
    signal: AbortSignal,
  ): Promise<void>;
};

const RECONNECT_MS = 1000;

/** The UI token stays in this closure; nothing else in the renderer can read it. */
export function createApi(token: string): Api {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const blobs = new Map<BlobHash, Promise<string | null>>();

  async function call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, keepalive = false): Promise<Result<T>> {
    try {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const res = await fetch(path, { method, headers, body: data, keepalive: keepalive && data !== undefined && new Blob([data]).size < 60_000 });
      return (await res.json()) as Result<T>;
    } catch {
      return { ok: false, error: { code: "unavailable", message: "Review Assistant's server didn't answer. If it happens again, restart the app." } };
    }
  }

  /** An image can't carry the bearer header from an <img>, so it is fetched here and handed over as an object URL. */
  function blobUrl(hash: BlobHash): Promise<string | null> {
    const cached = blobs.get(hash);
    if (cached !== undefined) return cached;
    const loading = fetch(`/v1/ui/blobs/${hash}`, { headers: { authorization: headers.authorization } })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null)
      .then((url) => {
        if (url === null) blobs.delete(hash);
        return url;
      });
    blobs.set(hash, loading);
    return loading;
  }

  async function events({ onReview, onReviews, onUpdate, onWorktree, onOpen }: Parameters<Api["events"]>[0], signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        // EventSource can't send the bearer header, so the stream is read with fetch.
        const res = await fetch("/v1/ui/events", { headers, signal });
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

  return {
    home: () => call("GET", "/v1/ui/home"),
    session: (id, key) => call("GET", `/v1/ui/reviews/${id}/session/${key}`),
    control: (id, key, action) => call("POST", `/v1/ui/reviews/${id}/session/${key}/control`, action),
    journal: (id, before) => call("GET", `/v1/ui/reviews/${id}/journal` + (before === undefined ? "" : "?before=" + before)),
    activity: (id, thread) => call("GET", `/v1/ui/reviews/${id}/threads/${thread}/activity`),
    chat: (id, input) => call("POST", `/v1/ui/reviews/${id}/chat`, input),
    chatFile: (id, key) => call("GET", `/v1/ui/reviews/${id}/chat-files/${key}`),
    converse: (id, input) => call("POST", `/v1/ui/reviews/${id}/conversation`, input),
    openLearn: (id, input) => call("POST", `/v1/ui/reviews/${id}/learn`, input),
    learn: (id, n, action) => action === undefined ? call("GET", `/v1/ui/reviews/${id}/learn/${n}`) : call("POST", `/v1/ui/reviews/${id}/learn/${n}`, action),
    learnList: (id) => call("GET", `/v1/ui/reviews/${id}/learn`),
    changeAgent: (id, change) => call("POST", `/v1/ui/reviews/${id}/agent`, change),
    agentDefaults: () => call("GET", "/v1/ui/agent-defaults"),
    models: (start) => start ? call("POST", "/v1/ui/models", { start: true }) : call("GET", "/v1/ui/models"),
    verify: (id, action) => call("POST", `/v1/ui/reviews/${id}/verify`, action ?? { kind: "check" }),
    adaptWriting: (id, insight, open) => call("POST", `/v1/ui/reviews/${id}/adapt`, { insight, open }),
    dismissAdaptation: (id, item) => call("POST", `/v1/ui/reviews/${id}/adapt/dismiss`, { item }),
    fixPreview: (id, chain) => call("POST", `/v1/ui/reviews/${id}/fix-preview`, {chain}),
    advice: (id, job) => call("POST", `/v1/ui/reviews/${id}/advice`, job),
    suggestDraft: (id, token) => call("POST", `/v1/ui/reviews/${id}/draft`, { token }),
    finish: (id, token) => call("POST", `/v1/ui/reviews/${id}/finish`, { token }),
    inspectPlan: (input) => call("POST", "/v1/ui/plans", input),
    createPlan: (input) => call("POST", "/v1/ui/plans/create", input),
    history: (id, query) => call("POST", `/v1/ui/reviews/${id}/history`, query),
    revert: (id, input) => call("POST", `/v1/ui/reviews/${id}/history/revert`, input),
    reassess: (id, token, reopen) => call("POST", `/v1/ui/reviews/${id}/impacts`, { token, reopen }),
    newReview: (input) => call("POST", "/v1/ui/reviews", input),
    view: (id) => call("GET", `/v1/ui/reviews/${id}`),
    item: (id, item) => call("GET", `/v1/ui/reviews/${id}/items/${item}`),
    workspace: (id) => call("GET", `/v1/ui/reviews/${id}/workspace`),
    coordinate: (id, action) => call("POST", `/v1/ui/reviews/${id}/assignments`, action),
    source: (id, path, fingerprint) => call("POST", `/v1/ui/reviews/${id}/source`, { path, fingerprint }),
    saveSource: (id, path, revision, text, subject) => call("POST", `/v1/ui/reviews/${id}/source/commit`, { path, revision, text, subject }),
    navigation: (id) => call("GET", `/v1/ui/reviews/${id}/navigation`),
    saveNavigation: (id, patch) => call("POST", `/v1/ui/reviews/${id}/navigation`, patch, true),
    mark: (id, mark) => call("POST", `/v1/ui/reviews/${id}/workspace`, mark),
    imports: (id, path, revision) => call("POST", `/v1/ui/reviews/${id}/imports`, { path, revision }),
    diff: (id, path, thread, full) => {
      const query = new URLSearchParams({ path });
      if (thread !== undefined) query.set("thread", String(thread));
      if (full) query.set("context", "file");
      return call("GET", `/v1/ui/reviews/${id}/diff?${query.toString()}`);
    },
    openEditor: (id, item) => call("POST", `/v1/ui/reviews/${id}/items/${item}/open-editor`),
    act: (id, action) => call("POST", `/v1/ui/reviews/${id}/actions`, action),
    startDive: (id, from) => call("POST", `/v1/ui/reviews/${id}/dives`, from),
    startChain: (id, from) => call("POST", `/v1/ui/reviews/${id}/chains`, from),
    startAsk: (id, from) => call("POST", `/v1/ui/reviews/${id}/asks`, from),
    startDiscuss: (id, from) => call("POST", `/v1/ui/reviews/${id}/discuss`, from),
    deleteReview: (id) => call("DELETE", `/v1/ui/reviews/${id}`),
    blobUrl,
    projects: () => call("GET", "/v1/ui/projects"),
    saveProject: input => call("POST", "/v1/ui/projects", input),
    setupModel: () => call("GET", "/v1/ui/projects/setup"),
    suggestSetup: path => call("POST", "/v1/ui/projects/setup", { path }),
    readSetup: key => call("GET", "/v1/ui/projects/setup/" + key),
    cancelSetup: key => call("DELETE", "/v1/ui/projects/setup/" + key),
    repo: (path) => call("GET", `/v1/ui/repo?${new URLSearchParams({ path }).toString()}`),
    pickFolder: () => call("POST", "/v1/ui/pick-folder"),
    prefs: () => call("GET", "/v1/ui/prefs"),
    setPrefs: (patch) => call("POST", "/v1/ui/prefs", patch),
    settleV1: id => call("POST", `/v1/ui/legacy/${id}/settle`, {}),
    about: () => call("GET", "/v1/ui/about"),
    installSkill: () => call("POST", "/v1/ui/skill/install"),
    update: () => call("GET", "/v1/ui/update"),
    checkUpdate: () => call("POST", "/v1/ui/update/check"),
    downloadUpdate: () => call("POST", "/v1/ui/update/download"),
    installUpdate: () => call("POST", "/v1/ui/update/install"),
    events,
  };
}
