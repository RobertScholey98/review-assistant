import type { AppAbout } from "../about";
import type { AdaptStand } from "../adaptation/types";
import type { AppUpdateState } from "../appUpdate";
import type { ModelCatalog } from "../bridge/models";
import type { ControlAck, DisplayedControl } from "../bridge/session";
import type { CoordinationAction, FileEffect, JournalEntry } from "../coordination/types";
import type { FixPreview } from "../decisions/fixTypes";
import type { DeviceCommand, DevicesView } from "../devices/types";
import type { ChangeHistory, HistoryQuery, ImportIndex } from "../history/types";
import type { HomeReviews } from "../home";
import type { ChatAction } from "../learning/chat";
import type { LearnAction, LearnN, LearnStart, LearnView, Route as ConversationRoute, Words } from "../learning/types";
import type { Plan, PlanInput } from "../planning/types";
import type { UiPrefs, UiPrefsPatch } from "../prefs";
import type { Advice, AdviceResult } from "../reading";
import type { PlaceWrite, ReadingPosition } from "../sync/place";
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
type PathInput = { path: string };
type Revision = PathInput & { revision: string };
type Journal = { older?: number; effects: FileEffect[]; events: JournalEntry[] };

const { get, query, post, emptyPost, remove, bytes, events } = routesFor("ui");
export const ui = {
  home: get<HomeReviews>()("/home"),
  list: get<ReviewListing[]>()("/reviews"),
  settleV1: post<null, Record<string, never>>()("/legacy/:review/settle"),
  inspectPlan: post<Plan, PlanInput>()("/plans"),
  createPlan: post<Created, PlannedReview>()("/plans/create"),
  newReview: post<Created, NewReviewInput>()("/reviews"),
  view: get<ReviewView>()("/reviews/:review"),
  item: get<ItemView>()("/reviews/:review/items/:item"),
  openEditor: emptyPost<null>()("/reviews/:review/items/:item/open-editor"),
  act: post<ReviewView, UserAction>()("/reviews/:review/actions"),
  deleteReview: remove<{ readonly deleted: ReviewId }>()("/reviews/:review"),
  blob: bytes("/blobs/:hash"),

  agentDefaults: get<AgentChoice>()("/agent-defaults"),
  models: get<ModelCatalog>()("/models"),
  startModels: post<ModelCatalog, { start: true }>()("/models"),
  writerApprovals: post<null, import("../types").WriterApprovalChange>()("/reviews/:review/writer-approvals"),
  changeAgent: post<null, AgentChange>()("/reviews/:review/agent"),
  activity: get<SessionActivity>()("/reviews/:review/threads/:thread/activity"),
  session: get<SessionActivity>()("/reviews/:review/session/:session"),
  control: post<ControlAck, DisplayedControl>()("/reviews/:review/session/:control/control"),
  topics: post<import("../requests/topics").TopicPage,import("../requests/topics").TopicQuery>()("/reviews/:review/topics"),
  journal: query<Journal, { before?: number }>()("/reviews/:review/journal"),
  coordinate: post<null, CoordinationAction>()("/reviews/:review/assignments"),

  chatFile: get<string>()("/reviews/:review/chat-files/:chatFile"),
  chat: post<null, ChatAction>()("/reviews/:review/chat"),
  converse: post<Chain & { route: ConversationRoute; receipt?:import("../requests/types").Receipt }, Words & (ChainFrom | Chain)>()("/reviews/:review/conversation"),
  openLearn: post<{ learn: LearnN }, LearnStart>()("/reviews/:review/learn"),
  learnList: get<LearnView[]>()("/reviews/:review/learn"),
  learn: get<LearnView>()("/reviews/:review/learn/:learn"),
  learnAction: post<LearnView, LearnAction>()("/reviews/:review/learn/:learn"),
  adaptWriting: post<AdaptStand, { insight: number; open: ItemId | null }>()("/reviews/:review/adapt"),
  dismissAdaptation: post<null, { item: ItemId }>()("/reviews/:review/adapt/dismiss"),
  startChain: post<Chain, ChainFrom>()("/reviews/:review/chains"),
  startAsk: post<Chain, ChainFrom>()("/reviews/:review/asks"),
  fixPreview: post<FixPreview, Chain>()("/reviews/:review/fix-preview"),
  advisory: post<import("../assessment/advisoryTypes").AdvisoryView, import("../assessment/advisoryTypes").AdvisoryAction>()("/reviews/:review/advisory"),
  advice: post<AdviceResult, Advice | { key: string }>()("/reviews/:review/advice"),
  verify: post<Completion, VerificationAction | { kind: "check" }>()("/reviews/:review/verify"),
  suggestDraft: post<Completion, Token>()("/reviews/:review/draft"),
  finish: post<Completion, Token>()("/reviews/:review/finish"),

  history: post<ChangeHistory, HistoryQuery>()("/reviews/:review/history"),
  revert: post<{ sha: string }, PathInput & Token & { commit: string }>()("/reviews/:review/history/revert"),
  reassess: post<null, Token & { reopen: readonly ItemId[] }>()("/reviews/:review/impacts"),
  imports: post<ImportIndex, Revision>()("/reviews/:review/imports"),
  source: post<{ text: string; revision: string; tip?: string; fingerprint: string; comparison: NonNullable<FileDiff["comparison"]> }, PathInput & { fingerprint: string }>()("/reviews/:review/source"),
  saveSource: post<{ sha: string }, Revision & { text: string; subject?: string }>()("/reviews/:review/source/commit"),
  diff: query<FileDiff, PathInput & { thread?: ThreadN; context?: "file" }>()("/reviews/:review/diff"),
  navigation: get<Record<string, unknown>>()("/reviews/:review/navigation"),
  saveNavigation: post<null, Record<string, unknown>>()("/reviews/:review/navigation"),
  workspace: get<WorkspaceMark[]>()("/reviews/:review/workspace"),
  mark: post<WorkspaceMark, WorkspaceMark>()("/reviews/:review/workspace"),
  /** Where each client was last reading. A save writes the caller's own place and answers with all of them. */
  positions: get<ReadingPosition[]>()("/reviews/:review/positions"),
  savePosition: post<ReadingPosition[], PlaceWrite>()("/reviews/:review/positions"),

  repo: query<RepoInfo, PathInput>()("/repo"),
  pickFolder: emptyPost<{ readonly path: string | null }>()("/pick-folder"),
  projects: get<Project[]>()("/projects"),
  saveProject: post<Project, ProjectInput>()("/projects"),
  setupModel: get<SetupModel>()("/projects/setup"),
  suggestSetup: post<SetupRun, PathInput>()("/projects/setup"),
  readSetup: get<SetupRun>()("/projects/setup/:setup"),
  cancelSetup: remove<null>()("/projects/setup/:setup"),
  prefs: get<UiPrefs>()("/prefs"),
  setPrefs: post<UiPrefs, UiPrefsPatch>()("/prefs"),
  about: get<AppAbout>()("/about"),
  /** Phone access: whether it is on, the paired phones, and a pairing in progress. docs/v2/devices.md. */
  devices: get<DevicesView>()("/devices"),
  deviceCommand: post<DevicesView, DeviceCommand>()("/devices"),
  update: get<AppUpdateState>()("/update"),
  checkUpdate: emptyPost<AppUpdateState>()("/update/check"),
  downloadUpdate: emptyPost<AppUpdateState>()("/update/download"),
  installUpdate: emptyPost<AppUpdateState>()("/update/install"),
};

export const uiEvents = events("/events");
