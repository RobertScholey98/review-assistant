import type { ControlAck, DisplayedControl } from "../bridge/session";
import type { FixPreview } from "../decisions/fixTypes";
import type { Capability, Challenge, ChallengeRequest, PairReply, PairRequest, SignInReply, SignInRequest } from "../devices/protocol";
import type { ChangeHistory, HistoryQuery } from "../history/types";
import type { Route as ConversationRoute, Words } from "../learning/types";
import type { TopicPage, TopicQuery } from "../requests/topics";
import type { Receipt } from "../requests/types";
import type { PlaceWrite, ReadingPosition } from "../sync/place";
import type {
  ChainFrom, ChainN, FileDiff, ItemId, ItemView, ReviewListing, ReviewView, SessionActivity, UserAction, WorkspaceMark,
} from "../types";
import type { Completion, VerificationAction } from "../verification/types";
import { routesFor } from "./route";

/**
 * The routes of the listener for paired phones, and nothing else is served there. docs/v2/devices.md says how a phone
 * pairs and proves itself. Each route here stands for the UI route of the same name and answers what that one answers,
 * with these differences:
 *
 * - The list of reviews holds no folder of this computer.
 * - `diff` answers for the review's own comparison only, never for a writer's branch.
 * - `topics` reads, and does not rename.
 * - `act` and `verify` take only the kinds named below, and `converse` sends at once only for a device that may direct.
 * - Every write carries an operation ID, and says what its user read, as sync.md describes for a strict caller.
 *
 * Every other route of the app is absent on purpose: a phone edits no source, deletes no review, changes no agent,
 * setting or writer access, and reads no layout or draft of the desktop. `test/fixtures/deviceRoutes.txt` holds the
 * list, so a route can't be added without that file changing.
 *
 * Nothing in this file uses Node, so the phone app builds its requests with it.
 */

type Chain = { readonly chain: ChainN };
type Token = { readonly token: string };

/** What a phone shows for one host. */
export type DeviceAbout = {
  readonly host: { readonly id: string; readonly name: string; readonly platform: string; readonly version: string };
  readonly device: { readonly id: string; readonly name: string; readonly capabilities: readonly Capability[] };
};

/** A review in the list, without the folder it is checked out in. */
export type DeviceListing = Omit<ReviewListing, "checkoutPath">;

/** The actions a device can take on a review, by what each needs. Every other action is the desktop's alone. */
export const DEVICE_ACTIONS = {
  review: ["approve", "unapprove", "check", "part", "treatment", "approve_chain", "withdraw_chain", "retry_ask"],
  direct: ["send_round", "retry_round"],
} as const satisfies Record<string, readonly UserAction["kind"][]>;
export type DeviceActionKind = (typeof DEVICE_ACTIONS)["review" | "direct"][number];
export type DeviceAction = Extract<UserAction, { kind: DeviceActionKind }>;

/** What a device can ask of the checks: read them, and run or stop the tests of a plan. It names a plan, never a command. */
export const DEVICE_VERIFY = { review: ["check"], direct: ["run_tests", "stop_tests"] } as const;
export type DeviceVerification = { readonly kind: "check" } | Extract<VerificationAction, { kind: "run_tests" | "stop_tests" }>;

/** The kinds of `topics` that read. */
export const DEVICE_TOPICS = ["list", "history", "revision"] as const;
export type DeviceTopicQuery = Extract<TopicQuery, { kind: (typeof DEVICE_TOPICS)[number] }>;

const { get, query, post, bytes, events } = routesFor("device");

/** The way in, which no session token opens: pairing, and signing in for a token. */
export const deviceDoor = {
  pair: post<PairReply, PairRequest>()("/pair"),
  challenge: post<Challenge, ChallengeRequest>()("/session/challenge"),
  signIn: post<SignInReply, SignInRequest>()("/session"),
};

/** What a signed-in device can call. */
export const device = {
  about: get<DeviceAbout>()("/about"),
  /** Where Apple or Google reach this device, or null to forget it. */
  pushToken: post<null, { token: string | null }>()("/push-token"),

  list: get<DeviceListing[]>()("/reviews"),
  view: get<ReviewView>()("/reviews/:review"),
  item: get<ItemView>()("/reviews/:review/items/:item"),
  diff: query<FileDiff, { path: string; context?: "file" }>()("/reviews/:review/diff"),
  history: post<ChangeHistory, HistoryQuery>()("/reviews/:review/history"),
  workspace: get<WorkspaceMark[]>()("/reviews/:review/workspace"),
  topics: post<TopicPage, DeviceTopicQuery>()("/reviews/:review/topics"),
  session: get<SessionActivity>()("/reviews/:review/session/:session"),
  fixPreview: post<FixPreview, Chain>()("/reviews/:review/fix-preview"),
  blob: bytes("/blobs/:hash"),
  positions: get<ReadingPosition[]>()("/reviews/:review/positions"),
  savePosition: post<ReadingPosition[], PlaceWrite & { readonly order: number }>()("/reviews/:review/positions"),

  mark: post<WorkspaceMark, WorkspaceMark>()("/reviews/:review/workspace"),
  converse: post<Chain & { route: ConversationRoute; receipt?: Receipt }, Words & (ChainFrom | Chain)>()("/reviews/:review/conversation"),
  reassess: post<null, Token & { reopen: readonly ItemId[] }>()("/reviews/:review/impacts"),
  act: post<ReviewView, DeviceAction>()("/reviews/:review/actions"),
  verify: post<Completion, DeviceVerification>()("/reviews/:review/verify"),

  control: post<ControlAck, DisplayedControl>()("/reviews/:review/session/:control/control"),
  finish: post<Completion, Token>()("/reviews/:review/finish"),
};

export const deviceEvents = events("/events");

export type DeviceRoute = keyof typeof device;

const kindOf = (body: unknown): unknown => (typeof body === "object" && body !== null ? (body as { kind?: unknown }).kind : undefined);
const among = (kinds: readonly string[], kind: unknown): boolean => typeof kind === "string" && kinds.includes(kind);

/**
 * What a device needs to call a route with this body, or null when no device may make that request at all. The body is
 * as it came, before anything has checked it, so only its `kind` and `now` are read here.
 *
 * A request that directs the writer needs `direct`, and the listener also asks such a request for the phone's signature.
 */
export function capabilityFor(route: DeviceRoute, body: unknown): Capability | null {
  switch (route) {
    case "about":
    case "pushToken":
    case "list":
    case "view":
    case "item":
    case "diff":
    case "history":
    case "workspace":
    case "session":
    case "fixPreview":
    case "blob":
    case "positions":
    case "savePosition":
      return "read";
    case "topics":
      return among(DEVICE_TOPICS, kindOf(body)) ? "read" : null;
    case "mark":
    case "reassess":
      return "review";
    case "converse":
      return typeof body === "object" && body !== null && (body as { now?: unknown }).now !== undefined && (body as { now?: unknown }).now !== false ? "direct" : "review";
    case "act":
      return among(DEVICE_ACTIONS.review, kindOf(body)) ? "review" : among(DEVICE_ACTIONS.direct, kindOf(body)) ? "direct" : null;
    case "verify":
      return among(DEVICE_VERIFY.review, kindOf(body)) ? "review" : among(DEVICE_VERIFY.direct, kindOf(body)) ? "direct" : null;
    case "control":
    case "finish":
      return "direct";
  }
}
