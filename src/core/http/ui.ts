import type { AppAbout } from "../about";
import type { AdaptStand } from "../adaptation/types";
import type { AppUpdateState } from "../appUpdate";
import type { ModelCatalog } from "../bridge/models";
import type { ControlAck, SessionControl } from "../bridge/session";
import type { CoordinationAction, FileEffect, JournalEntry } from "../coordination/types";
import type { FixPreview } from "../decisions/fixTypes";
import type { ChangeHistory, HistoryQuery, ImportIndex } from "../history/types";
import type { HomeReviews } from "../home";
import type { ChatAction } from "../learning/chat";
import type { LearnAction, LearnN, LearnStart, LearnView, Route, Words } from "../learning/types";
import type { Plan, PlanInput } from "../planning/types";
import type { UiPrefs, UiPrefsPatch } from "../prefs";
import type { Advice, AdviceResult } from "../reading";
import type {
  AgentChange, AgentChoice, ChainFrom, ChainN, FileDiff, ItemId, ItemView, NewReviewInput, PlannedReview,
  RepoInfo, ReviewId, ReviewListing, ReviewView, SessionActivity, ThreadN, UserAction, WorkspaceMark,
} from "../types";
import type { Project, ProjectInput } from "../verification/projects";
import type { SetupModel, SetupRun } from "../verification/suggest";
import type { Completion, VerificationAction } from "../verification/types";
import { routesFor } from "./route";

type Created = { readonly review: ReviewId };
type Chain = { readonly chain: ChainN };
type Token = { token: string };
type Path = { path: string };
type Revision = Path & { revision: string };
type Journal = { older?: number; effects: FileEffect[]; events: JournalEntry[] };

const { get, post, remove, bytes, events } = routesFor("ui");
export const ui = {
  home: get<HomeReviews>()("/home"),
  list: get<ReviewListing[]>()("/reviews"),
  settleV1: post<null, Record<string, never>>()("/legacy/:review/settle"),
  inspectPlan: post<Plan, PlanInput>()("/plans"),
  createPlan: post<Created, PlannedReview>()("/plans/create"),
  newReview: post<Created, NewReviewInput>()("/reviews"),
  view: get<ReviewView>()("/reviews/:review"),
  item: get<ItemView>()("/reviews/:review/items/:item"),
  openEditor: post<null>()("/reviews/:review/items/:item/open-editor"),
  act: post<ReviewView, UserAction>()("/reviews/:review/actions"),
  deleteReview: remove<{ readonly deleted: ReviewId }>()("/reviews/:review"),
  blob: bytes("/blobs/:hash"),

  agentDefaults: get<AgentChoice>()("/agent-defaults"),
  models: get<ModelCatalog>()("/models"),
  startModels: post<ModelCatalog, { start: true }>()("/models"),
  changeAgent: post<null, AgentChange>()("/reviews/:review/agent"),
  activity: get<SessionActivity>()("/reviews/:review/threads/:thread/activity"),
  session: get<SessionActivity>()("/reviews/:review/session/:session"),
  control: post<ControlAck, SessionControl>()("/reviews/:review/session/:control/control"),
  journal: get<Journal, { before?: number }>()("/reviews/:review/journal"),
  coordinate: post<null, CoordinationAction>()("/reviews/:review/assignments"),

  chatFile: get<string>()("/reviews/:review/chat-files/:chatFile"),
  chat: post<null, ChatAction>()("/reviews/:review/chat"),
  converse: post<Chain & { route: Route }, Words & (ChainFrom | Chain)>()("/reviews/:review/conversation"),
  openLearn: post<{ learn: LearnN }, LearnStart>()("/reviews/:review/learn"),
  learnList: get<LearnView[]>()("/reviews/:review/learn"),
  learn: get<LearnView>()("/reviews/:review/learn/:learn"),
  learnAction: post<LearnView, LearnAction>()("/reviews/:review/learn/:learn"),
  adaptWriting: post<AdaptStand, { insight: number; open: ItemId | null }>()("/reviews/:review/adapt"),
  dismissAdaptation: post<null, { item: ItemId }>()("/reviews/:review/adapt/dismiss"),
  startChain: post<Chain, ChainFrom>()("/reviews/:review/chains"),
  startAsk: post<Chain, ChainFrom>()("/reviews/:review/asks"),
  fixPreview: post<FixPreview, Chain>()("/reviews/:review/fix-preview"),
  advice: post<AdviceResult, Advice | { key: string }>()("/reviews/:review/advice"),
  verify: post<Completion, VerificationAction | { kind: "check" }>()("/reviews/:review/verify"),
  suggestDraft: post<Completion, Token>()("/reviews/:review/draft"),
  finish: post<Completion, Token>()("/reviews/:review/finish"),

  history: post<ChangeHistory, HistoryQuery>()("/reviews/:review/history"),
  revert: post<{ sha: string }, Path & Token & { commit: string }>()("/reviews/:review/history/revert"),
  reassess: post<null, Token & { reopen: readonly ItemId[] }>()("/reviews/:review/impacts"),
  imports: post<ImportIndex, Revision>()("/reviews/:review/imports"),
  source: post<{ text: string; revision: string; tip?: string }, Path & { fingerprint: string }>()("/reviews/:review/source"),
  saveSource: post<{ sha: string }, Revision & { text: string; subject?: string }>()("/reviews/:review/source/commit"),
  diff: get<FileDiff, Path & { thread?: ThreadN; context?: "file" }>()("/reviews/:review/diff"),
  navigation: get<Record<string, unknown>>()("/reviews/:review/navigation"),
  saveNavigation: post<null, Record<string, unknown>>()("/reviews/:review/navigation"),
  workspace: get<WorkspaceMark[]>()("/reviews/:review/workspace"),
  mark: post<WorkspaceMark, WorkspaceMark>()("/reviews/:review/workspace"),

  repo: get<RepoInfo, Path>()("/repo"),
  pickFolder: post<{ readonly path: string | null }>()("/pick-folder"),
  projects: get<Project[]>()("/projects"),
  saveProject: post<Project, ProjectInput>()("/projects"),
  setupModel: get<SetupModel>()("/projects/setup"),
  suggestSetup: post<SetupRun, Path>()("/projects/setup"),
  readSetup: get<SetupRun>()("/projects/setup/:setup"),
  cancelSetup: remove<null>()("/projects/setup/:setup"),
  prefs: get<UiPrefs>()("/prefs"),
  setPrefs: post<UiPrefs, UiPrefsPatch>()("/prefs"),
  about: get<AppAbout>()("/about"),
  update: get<AppUpdateState>()("/update"),
  checkUpdate: post<AppUpdateState>()("/update/check"),
  downloadUpdate: post<AppUpdateState>()("/update/download"),
  installUpdate: post<AppUpdateState>()("/update/install"),
};

export const uiEvents = events("/events");
