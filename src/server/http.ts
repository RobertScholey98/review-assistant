import { agent, health } from "../core/http/agent";
import { local, type HostAttach, type HostIdentity, type HostShutdown } from "../core/http/local";
import { matcher, type Auth, type Captures, type RequestFor, type Route } from "../core/http/route";
import { ui, uiEvents } from "../core/http/ui";
import { EFFORT, MODEL as adviceModel } from "../core/bridge/models";
import { DESKTOP, type Origin } from "../core/sync/client";
import { CAPABILITIES } from "../core/devices/protocol";
import type { DeviceAccess } from "./deviceAccess";
import { OPERATION_HEADER, OPERATION_ID } from "../core/sync/operations";
import { missingExpected } from "../core/sync/stale";
import { CHAT_BYTES, CHAT_FILES } from "../core/learning/chat";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { readV1Archive } from "./v1";
import { eventStreams } from "./eventStream";
import { whenGone } from "./whenGone";
import type { AppAbout } from "../core/about";
import type { AppUpdates } from "../core/appUpdate";
import { inspectPlan, planChoiceSchema, planInputSchema } from "../core/planning";
import { agentOptionsShape, sessionControlShape } from "../core/bridge/session";
import { REPLY_OUTCOMES } from "../core/coordination/types";
import { localAuthor, type MutationGrant } from "../core/review/authority";
import type { AgentRuntime } from "../core/agentRuntime";
import { handoffMessage } from "../core/handoff";
import { packageRoot } from "../core/packageRoot";
import { PANE_PAGE } from "../core/panes/window";
import type { OpenEditor } from "./editor";
import { runWrite } from "./operations";
import { zBranded } from "../core/parse";
import { saveProject } from "../core/verification/projects";
import { suggestSetup } from "../core/verification/suggest";
import { uiPrefsPatch } from "../core/prefs";
import type { Reviews } from "../core/reviews";
import type { VerificationAction } from "../core/verification/types";
import { parseMove } from "../core/sync/place";
import {
  parseBlobHash,
  parseChainN,
  parseRoundN,
  parseDiveN,
  parseItemId,
  parseReviewId,
  parseSectionId,
  parseThreadId,
  parseThreadN,
  type ChainAnchor,
  type ChainFrom,
  type Failure,
  type FailureCode,
  type ItemId,
  type Result,
  type ReviewId,
  type ThreadN,
  type UserAction,
  type WorkspaceMark,
} from "../core/types";

/** JSON bodies: a commit is text and hashes, and an import is a whole review's text. */
const MAX_BODY_BYTES = 48 * 1024 * 1024;
/** One image, sent as its bytes. */
const MAX_BLOB_BYTES = 33 * 1024 * 1024;
/** A local route's body names a host and holds a flag at most, and it is read before its signature can be checked. */
const MAX_LOCAL_BYTES = 4 * 1024;
/** How long a stop waits for its own answer to leave before it goes ahead without that. */
const STOP_ANSWER_MS = 1000;

/** The window shows images as object URLs made from fetched bytes, hence `blob:`. */
const RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
/** What a window of panes loads. The main window's page draws everything in it, so it holds nothing and runs nothing. */
const PANE_DOCUMENT = '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>revdoc</title></head>\n<body></body>\n</html>\n';
/** An image answered on its own can do nothing: an SVG opened directly runs no script and loads nothing. */
const BLOB_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const ASSET_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
};

export const STATUS: Record<FailureCode, number> = {
  usage: 400,
  unauthorized: 401,
  not_found: 404,
  invalid_action: 409,
  git_unavailable: 409,
  stale: 409,
  // The write was made. Only its answer is missing, and the same request sent again reads it.
  applied: 503,
  validation_failed: 422,
  unavailable: 503,
  internal: 500,
};

const threadId = zBranded(z.string(), parseThreadId, "T3 thread id");
const itemId = zBranded(z.string(), parseItemId, "item id");
const sourcePath = z.string().min(1).max(4096);
const historyRevision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const sourceVersion = z.string().regex(/^[a-f0-9]{64}$/);
const planRun = { plan: z.string().min(1).max(240), token: z.string().min(1).max(240) };
const run = z.string().min(1).max(100);
const verificationRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("check") }),
  z.strictObject({ kind: z.literal("require_tests"), plan: planRun.plan, required: z.boolean() }),
  z.strictObject({
    kind: z.literal("check_route"), run, route: z.string().min(1).max(4096),
    params: z.record(z.string().regex(/^\w+$/).max(240), z.string().max(4096)).optional(),
  }),
  // `previous` is the command's last run as the user saw it. Null says they saw none, and leaving it out says nothing.
  z.strictObject({ kind: z.literal("run_tests"), ...planRun, previous: run.nullable().optional() }),
  z.strictObject({ kind: z.literal("stop_tests"), run }),
  z.strictObject({ kind: z.literal("start_service"), ...planRun }),
  z.strictObject({ kind: z.literal("stop_service"), run }),
  z.strictObject({ kind: z.literal("restart_service"), ...planRun, run }),
]);
const chainN = zBranded(z.number(), parseChainN, "chain number");
const reminder = z.strictObject({
  reason: z.enum(["ask", "waiting", "later", "feedback"]), text: z.string().trim().max(2000), chain: chainN.optional(),
  seq: z.number().int().positive().optional(),
}).refine(value => value.seq === undefined || value.chain !== undefined, "Select a conversation for this message.").refine((value) => value.chain === undefined || value.reason === "feedback" || value.reason === "waiting", "Only feedback or a wait can reference a conversation.");
const blobHash = zBranded(z.string(), parseBlobHash, "image hash");
const threadN = zBranded(z.number(), parseThreadN, "thread number");
const diveN = zBranded(z.number(), parseDiveN, "dive number");
const assignment = z.number().int().positive();
const resolutionText = z.string().trim().min(1).max(8000);
const assignmentVersion = z.string().min(1);
const coordinationAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("release_session"), operation: assignment, confirmedStopped: z.literal(true) }),
  z.strictObject({ kind: z.literal("check"), assignment }),
  z.strictObject({ kind: z.literal("cancel"), assignment, expected: assignmentVersion }),
  z.strictObject({ kind: z.enum(["retry", "restart"]), assignment, expected: assignmentVersion,
    destination: z.strictObject({ branch: z.string().min(1), checkout: z.string().min(1) }).optional(), attempt: assignment.optional(), scopeToken: z.string().optional(), confirmedStopped: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("account_for_edits"), hold: assignment, note: resolutionText }),
  z.strictObject({ kind: z.literal("acknowledge"), assignment, expected: assignmentVersion, note: resolutionText }),
  z.strictObject({ kind: z.literal("resolve_conflict"), hold: assignment, resolution: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("both"), guidance: resolutionText }),
    z.strictObject({ kind: z.literal("keep"), request: z.strictObject({ review: zBranded(z.string(), parseReviewId, "review id"), chain: chainN, seq: assignment }) }),
  ]) }),
]);
const roundN = zBranded(z.number(), parseRoundN, "round number");
const sectionId = zBranded(z.string(), parseSectionId, "section of an item page");
const chainExpectation = z.strictObject({
  comparison: z.string().length(64).optional(),
  seq: z.number().int().positive(), version: z.string().length(64),
  requests: z.array(z.number().int().positive()), pending: z.array(z.number().int().positive()),
});
const callingThread = threadId.nullable().default(null);
const wireFiles = z.record(z.string(), z.union([z.strictObject({ text: z.string() }), z.strictObject({ blob: blobHash })]));

const newReviewBody = z.strictObject({ title: z.string(), base: z.string(), tip: z.string(), thread: callingThread, path: z.string().trim().min(1) });
/**
 * A handoff names no thread and gives no instructions, so a caller can't make itself the author or word the start. An
 * unknown field is refused, and the context reaches the author only as quoted claims.
 */
const handoffBody = z.strictObject({
  path: z.string().trim().refine(isAbsolute, "must be an absolute path"),
  title: z.string(),
  base: z.string(),
  tip: z.string(),
  context: z.string().default(""),
});
const basis = z.strictObject({ nonce: z.string().regex(/^[a-f0-9]{32}$/), selected: z.array(itemId), version: sourceVersion });
const commitBody = z.strictObject({ basis, thread: callingThread, files: wireFiles, note: z.string().nullable().default(null) });
const removeBody = z.strictObject({ basis, thread: callingThread, items: z.array(itemId).min(1) });
/** The service checks a question's and an option's length, so its own sentence is the one the agent reads. */
/** The service checks a reply's length, so its own sentence is the one the agent reads. */
const replyBody = z.strictObject({
  thread: callingThread, chain: chainN, text: z.string(),
  assignment: z.number().int().positive().optional(),
  outcome: z.enum(REPLY_OUTCOMES).optional(),
  report:z.string().min(1).max(64000).optional(),
});
const missingBody = z.strictObject({ hashes: z.array(z.string()).max(10_000) });
const importBody = z.strictObject({
  path: z.string().trim().min(1),
  title: z.string(),
  base: z.string(),
  tip: z.string(),
  describedAt: z.string().nullable().default(null),
  files: wireFiles,
  verdicts: z.array(z.strictObject({ item: itemId, state: z.enum(["approved", "changes", "none"]), note: z.string().default("") })).default([]),
});
const hostIdentity = { pid: z.number(), startedAt: z.string() };
/** What the computer's user asks of phone access, from Settings or from `review device`. */
const deviceCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("enable") }),
  z.strictObject({ kind: z.literal("disable") }),
  z.strictObject({ kind: z.literal("pair"), capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).optional() }),
  z.strictObject({ kind: z.literal("answer"), allow: z.boolean(), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ kind: z.literal("cancel") }),
  z.strictObject({ kind: z.literal("revoke"), device: z.string().regex(/^d_[A-Za-z0-9_-]{22}$/) }),
]);
const localDevicesBody = z.strictObject({ ...hostIdentity, command: z.union([z.strictObject({ kind: z.literal("status") }), deviceCommand]) });
const attachBody = z.strictObject(hostIdentity);
const shutdownBody = z.strictObject({ ...hostIdentity, force: z.boolean().optional() });
const uiNewReviewBody = z.strictObject({
  path: z.string().trim().min(1),
  title: z.string(),
  base: z.string(),
  tip: z.string(),
  instructions: z.string().default(""),
});

const diveSpot = z.strictObject({
  file: z.string().min(1).max(4096),
  lines: z.strictObject({ side: z.enum(["before", "after"]), from: z.number().int().positive(), to: z.number().int().positive() }).nullable(),
});
/** A selection in one of an item's sections, which a dive or a chain can start from. */
const inSection = z.strictObject({ kind: z.literal("section"), item: itemId, section: sectionId, quote: z.string() });
/** A selection in an item's diff, which a dive or a chain can start from. */
const inDiff = z.strictObject({ kind: z.literal("diff"), item: itemId, diff: diveSpot, quote: z.string() });
const chainAnchor: z.ZodType<ChainAnchor> = z.discriminatedUnion("kind", [
  inSection,
  inDiff,
  z.strictObject({ kind: z.literal("item"), item: itemId }),
  z.strictObject({ kind: z.literal("review") }),
]);
const seen = z.strictObject({ tip: historyRevision, base: historyRevision.nullable() }).optional();
const fileSelection = z.union([z.literal("all"), z.array(z.number().int().nonnegative()).max(50000)]);
const privateNotes = z.array(z.strictObject({
  about: z.discriminatedUnion("kind", [inSection, inDiff, z.strictObject({ kind: z.literal("item"), item: itemId })]),
  text: z.string().min(1).max(16000), seen,
})).max(250);
const workspaceMark = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read"), item: itemId, value: z.boolean() }),
  z.strictObject({ kind: z.literal("park"), item: itemId, value: z.boolean(), reminder: reminder.optional(), previous: z.union([reminder, z.null(), z.literal(false)]).optional() }),
  z.strictObject({
    kind: z.literal("note"), item: itemId, value: z.string().max(16000), previous: z.string().max(16000).optional(),
    notes: privateNotes.optional(), previousNotes: privateNotes.optional(),
  }),
  z.strictObject({
    kind: z.literal("file"), path: z.string().min(1).max(4096), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    value: fileSelection, previous: fileSelection.optional(), block: z.number().int().nonnegative().optional(),
  }),
]);
const chainFrom: z.ZodType<ChainFrom> = z.strictObject({ about: chainAnchor, text: z.string(), seen });
const operation = z.string().regex(OPERATION_ID);
const words = { shared:z.array(z.number().int().positive()).optional(), surface:z.enum(["item","review","activity"]).optional(),revision:z.number().int().positive().optional(), operation:operation.optional(), now:z.boolean().optional(), text: z.string(), access: z.enum(["auto", "read-only", "change"]) };
export const conversation = z.union([
  z.strictObject({ ...words, about: chainAnchor, seen }),
  z.strictObject({ ...words, chain: chainN, seen }),
]);
const chatPart = z.union([z.strictObject({ text: z.string().max(32000) }), z.strictObject({
  source: z.enum(["review","diff","chat"]), quote: z.string().min(1).max(8000), note: z.string().max(4000),
  file: z.string().min(1).max(4096).optional(), line: z.number().int().positive().optional(),
  turn: z.number().int().positive().optional(), tip: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
})]);
const chatAction: z.ZodType<import("../core/learning/chat").ChatAction> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attach"), item: itemId.nullable(), file: z.strictObject({
    id: z.uuid(), name: z.string().trim().min(1).max(255).regex(/^[^/\\\x00-\x1f]+$/),
    mimeType: z.string().max(100).regex(/^[\w.+-]+\/[\w.+-]+$/), type: z.enum(["image","file"]),
    sizeBytes: z.number().int().positive().max(CHAT_BYTES), data: z.base64().max(Math.ceil(CHAT_BYTES / 3) * 4),
  }) }),
  z.strictObject({ kind: z.literal("detach"), item: itemId.nullable(), id: z.uuid() }),
  z.strictObject({ kind: z.literal("send"), item: itemId.nullable(), key: z.string().min(1).max(128), parts: z.array(chatPart).max(100),
    model: z.strictObject({ provider: z.enum(["codex", "claudeAgent"]), model: z.string().regex(adviceModel), effort: z.string().regex(EFFORT) }).optional(),
    files: z.array(z.uuid()).max(CHAT_FILES).optional(),
  }),
  z.strictObject({ kind: z.enum(["retry", "stop"]), item: itemId.nullable(), turn: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("comment"), expected:z.string().regex(/^[0-9a-f]{64}$/),revision:z.number().int().positive(), item: itemId.nullable(), turn: z.number().int().positive(), target: itemId, text: z.string().trim().min(1).max(4000) }),
]);
const learnStart = z.union([z.strictObject({ about: chainAnchor, seen }), z.strictObject({ dive: diveN })]);
const learnAction: z.ZodType<import("../core/learning/types").LearnAction> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ask"), text: z.string(), on: z.number().int().positive().optional(), quotes: z.array(z.strictObject({
    passage: z.custom<import("../core/learning/types").PassageId>((p) => typeof p === "string" && /^p\d+$/.test(p)), quote: z.string(), comment: z.string(),
  })).optional() }),
  z.strictObject({ kind: z.literal("rebuild") }),
  z.strictObject({ kind: z.literal("retry"), question: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("stop"), question: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("undo") }),
  z.strictObject({ kind: z.literal("restore"), revision: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("suggest") }),
]);
/** The window makes one key for each click, so a click posted twice is one turn. */

const partRef = { key: z.string().regex(/^[1-9]\d*\.[1-9]\d*\.[1-9]\d*$/), expected: sourceVersion };
const partBase = { kind: z.literal("part"), operation, comparison: sourceVersion, ...partRef };
const fragment = z.strictObject({label:z.string().trim().min(1).max(100),quote:z.string().min(1).max(4000)});
const ACTIONS: { readonly [K in UserAction["kind"]]: z.ZodType<Extract<UserAction, { kind: K }>> } = {
  treatment:z.strictObject({kind:z.literal("treatment"),operation,expected:sourceVersion,path:z.string().min(1).max(4096),
    decision:z.enum(["direct","support","accepted","limited","undo"]),reason:z.string().trim().min(1).max(1200)}),
  approve: z.strictObject({ kind: z.literal("approve"), item: itemId, expected: z.string().regex(/^[a-f0-9]{64}$/).optional(), confirmed: z.string().regex(/^[a-f0-9]{64}$/).optional(), advance: z.literal(true).optional() }),
  unapprove: z.strictObject({ kind: z.literal("unapprove"), item: itemId, expected: z.string().regex(/^[a-f0-9]{64}$/).optional(), restore: z.literal(true).optional() }),
  retry_start: z.strictObject({ kind: z.literal("retry_start"), thread: threadN }),
  close_thread: z.strictObject({ kind: z.literal("close_thread"), thread: threadN }),
  reopen_thread: z.strictObject({ kind: z.literal("reopen_thread"), thread: threadN }),
  check: z.strictObject({ kind: z.literal("check") }),
  set_refs: z.strictObject({ kind: z.literal("set_refs"), base: z.string(), tip: z.string() }),
  rename: z.strictObject({ kind: z.literal("rename"), title: z.string() }),
  settle: z.strictObject({ kind: z.literal("settle"), settled: z.boolean() }),
  part: z.union([
    z.strictObject({...partBase,action:z.enum(["resolve","reopen","withdraw","undo"]),reason:z.string().trim().max(1000).optional()}),
    z.strictObject({...partBase,action:z.literal("follow_up"),text:z.string().trim().min(1).max(4000),item:itemId.optional(),seen}),
    z.strictObject({...partBase,action:z.literal("target"),items:z.array(z.strictObject({item:itemId,revision:z.number().int().positive()})).max(100)}),
    z.strictObject({...partBase,action:z.literal("split"),parts:z.array(fragment).min(2).max(16)}),
    z.strictObject({...partBase,action:z.literal("merge"),others:z.array(z.strictObject(partRef)).min(1).max(16)}),
  ]),
  request_chain: z.strictObject({ kind: z.literal("request_chain"), chain: chainN, text: z.string() }),
  approve_chain: z.union([
    z.strictObject({ kind: z.literal("approve_chain"), chain: chainN, expected: chainExpectation }),
    z.strictObject({ kind: z.literal("approve_chain"), chain: chainN, fix: sourceVersion }),
  ]),
  withdraw_chain: z.strictObject({ kind: z.literal("withdraw_chain"), chain: chainN, expected: chainExpectation }),
  send_round: z.strictObject({ kind: z.literal("send_round"), operation:operation.optional(), plan: z.string().trim().min(1).max(8000).optional(), batchToken: z.string().regex(/^[0-9a-f]{64}$/).optional(), only: z.strictObject({ chain: chainN, seq: z.number().int().positive() }).optional() }),
  retry_round: z.strictObject({ kind: z.literal("retry_round"), round: roundN, expected: z.array(assignmentVersion).optional() }),
  // `previous` is the review's last round of that kind as the user saw it. Null says they saw none, and leaving it out says nothing.
  send_sync: z.strictObject({ kind: z.literal("send_sync"), previous: roundN.nullable().optional() }),
  send_tighten: z.strictObject({ kind: z.literal("send_tighten"), previous: roundN.nullable().optional() }),
  ask_chain: z.strictObject({ kind: z.literal("ask_chain"), chain: chainN, text: z.string() }),
  retry_ask: z.strictObject({ kind: z.literal("retry_ask"), chain: chainN }),
};

const isActionKind = (k: unknown): k is UserAction["kind"] => typeof k === "string" && Object.hasOwn(ACTIONS, k);

/** With `strict`, a decision that doesn't say what the caller read is refused here. A device's listener asks for that. */
export function parseAction(raw: unknown, strict = false): Result<UserAction> {
  const kind = typeof raw === "object" && raw !== null ? (raw as { kind?: unknown }).kind : undefined;
  if (!isActionKind(kind)) return usage(`kind must be one of ${Object.keys(ACTIONS).join(", ")}`);
  const schema: z.ZodType<UserAction> = ACTIONS[kind];
  return said(parseBody(schema, raw), strict);
}

export function parseMark(raw: unknown, strict = false): Result<WorkspaceMark> {
  return said(parseBody(workspaceMark, raw), strict);
}

/** A request about the review's checks. A `check` only reads them, so it has nothing to say it read. */
export function parseVerification(raw: unknown, strict = false): Result<z.infer<typeof verificationRequest>> {
  const parsed = parseBody(verificationRequest, raw);
  return parsed.ok && parsed.data.kind !== "check" ? (said<VerificationAction>({ ok: true, data: parsed.data }, strict) as typeof parsed) : parsed;
}

const said = <T extends UserAction | WorkspaceMark | VerificationAction>(parsed: Result<T>, strict: boolean): Result<T> =>
  (strict && parsed.ok ? missingExpected(parsed.data) : null) ?? parsed;

export const usage = (message: string): { ok: false; error: Failure } => ({ ok: false, error: { code: "usage", message } });

export function parseBody<T>(schema: z.ZodType<T>, raw: unknown): Result<T> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  return usage(parsed.error.issues.map((i) => `${i.path.length > 0 ? `${i.path.join(".")}: ` : ""}${i.message}`).join("; "));
}

/** The bodies of routes that the listener for paired phones serves too, so both listeners read them the same way. */
export const historyBody = z.strictObject({
  path: sourcePath, file: sourcePath.optional(), since: historyRevision.optional(), commit: historyRevision.optional(),
  reverse: z.boolean().optional(), full: z.boolean().optional(),
});
export const reassessBody = z.strictObject({ token: sourceVersion, reopen: z.array(itemId).max(20000) });
export const fixPreviewBody = z.strictObject({ chain: chainN });
export const finishBody = z.strictObject({ token: sourceVersion });
const topicsBefore = z.strictObject({ at: z.string().max(80), id: z.string().max(80), priority: z.number().int().min(0).max(3).optional() }).optional();
const topicReads = [
  z.strictObject({ kind: z.literal("list"), recent: z.boolean().optional(), search: z.string().max(200).optional(), focus: chainN.optional(), before: topicsBefore }),
  z.strictObject({ kind: z.literal("history"), chain: chainN, before: topicsBefore }),
  z.strictObject({ kind: z.literal("revision"), item: itemId, revision: z.number().int().positive() }),
] as const;
const topicsBody = z.discriminatedUnion("kind", [
  ...topicReads,
  z.strictObject({ kind: z.literal("rename"), chain: chainN, expected: z.string().max(90), title: z.string().trim().min(1).max(90).regex(/^[^<>\r\n]+$/) }),
]);
/** The kinds of `topics` that read. A phone gets these and no rename. */
export const deviceTopics = z.discriminatedUnion("kind", [...topicReads]);
/** Where Apple or Google reach a phone: the token they gave it, or null to forget it. */
export const pushTokenBody = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9+/=_:.-]{16,4096}$/).nullable() });

/**
 * What a session control asks: which session, and the answer to what it showed. Everything but an interrupt has to name
 * the prompt it answers in `expected`, so an answer can't land on a prompt its sender never saw.
 */
export function controlOf(control: string, body: unknown): Result<{ readonly key: string | ThreadN; readonly action: import("../core/bridge/session").DisplayedControl }> {
  const key = control.length === 64 ? control : parseThreadN(Number(control));
  if (key === null) return usage("Invalid session.");
  const parsed = parseBody(z.object({ expected: sourceVersion.optional() }).passthrough(), body);
  if (!parsed.ok) return parsed;
  const { expected, ...input } = parsed.data;
  const action = parseBody(sessionControlShape, input);
  if (!action.ok) return action;
  if (action.data.action === "interrupt") return { ok: true, data: { key, action: action.data } };
  if (!expected) return usage("Check the current prompt before responding.");
  return { ok: true, data: { key, action: { ...action.data, expected } } };
}

export const decodeSegment = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};

/** An answer that is a file's bytes, not JSON. */
export type Bytes = { readonly bytes: Buffer; readonly mime: string };
const isBytes = (v: Result<unknown> | Bytes): v is Bytes => "bytes" in v;

type Input<P> = { readonly grant?: MutationGrant; readonly origin?: Origin; readonly params: P; readonly query: URLSearchParams; readonly body: unknown; readonly contentType: string };
type Endpoint = Route & ((...args: never[]) => RequestFor<Auth, unknown, Route["format"]>);
type ResponseOf<E extends Endpoint> = E["format"] extends "bytes"
  ? Bytes | Result<never>
  : ReturnType<E> extends RequestFor<Auth, infer T, Route["format"]> ? Result<T> : never;
type Handler = (input: Input<Record<string, string>>) => Promise<Result<unknown> | Bytes>;

/** Require exactly one handler per named route. Bodies remain untrusted until parsed. */
function register<R extends Record<string, Endpoint>>(
  routes: R,
  handlers: { [K in keyof R]: (input: Input<Captures<R[K]["template"]>>) => Promise<ResponseOf<R[K]>> },
) {
  return Object.keys(routes).map(key => {
    const route = routes[key]!;
    const handler = handlers[key]!;
    // The matcher creates one named group for every parameter in this template.
    const handle: Handler = input => handler({ ...input, params: input.params as Captures<R[string]["template"]> });
    return { name: key, route, path: matcher(route), handle };
  });
}

const digest = (s: string) => createHash("sha256").update(s).digest();
const sameToken = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));

export type HttpOptions = {
  readonly service: Reviews;
  readonly agentToken: string;
  readonly local: (signature: string, path: string, body: unknown) => boolean;
  readonly bridge: AgentRuntime;
  readonly uiToken: string;
  readonly version: string;
  /** When this server started, as its `api.json` gives it. With the process ID it tells this server from the one before it. */
  readonly startedAt: string;
  /** The window's native folder dialog, or null where there's no window to show one. */
  readonly pickFolder: (() => Promise<string | null>) | null;
  /** The app's home folder, which Settings shows. */
  readonly home: string;
  /** The `review` command's launcher in this install. */
  readonly cli: string;
  /** The build that is running, which a desktop compares with its own. */
  readonly build: string;
  /** Stops the process this server runs in, or null where the server isn't the one that decides that. */
  readonly stop: (() => void) | null;
  /** Called each time an accepted request finishes or an event stream closes. */
  readonly onUse?: () => void;
  /** Opens an item's files in VS Code. */
  readonly openEditor: OpenEditor;
  /** The installed app's updater, or one that says why there's none. */
  readonly updates: AppUpdates;
  /** Phone access: the paired phones and the listener for them. */
  readonly devices: DeviceAccess;
};

export function createHttpHandler(options: HttpOptions, port: () => number) {
  const { service, updates } = options;
  const archive = readV1Archive(options.home);
  const hasSource = (id: ReviewId) => archive?.reviews.some(review => review.id === id);
  const missingSource = { ok: false, error: { code: "invalid_action", message: "That v1 review is unavailable." } } as const;
  const streams = eventStreams(service, () => options.onUse?.());
  const unsubscribeUpdates = updates.subscribe((state) => streams.send("update", state));
  // The news is only that phone access changed. The window reads it again, and a pairing secret never travels in an event.
  const unsubscribeDevices = options.devices.subscribe(() => streams.send("devices", {}));
  let closing = false;
  /** Accepted requests whose handler hasn't settled or whose response hasn't closed. */
  let unfinished = 0;
  /** Handlers that can start work and haven't settled. */
  let working = 0;
  /** Local requests whose body is still arriving, which is before anything can say whether they are accepted. */
  let reading = 0;

  const withReview =
    <P extends { review: string }, T>(fn: (id: ReviewId, input: Input<P>) => Promise<Result<T>>) =>
    async (input: Input<P>): Promise<Result<T>> => {
      const decoded = decodeSegment(input.params.review);
      const id = decoded === null ? null : parseReviewId(decoded);
      return id === null ? ({ ok: false, error: { code: "not_found", message: `"${input.params.review}" is not a review id (r_…)` } } as const) : fn(id, input);
    };

  const queryThread = (query: URLSearchParams): Result<ReturnType<typeof parseThreadId>> => {
    const raw = query.get("thread");
    if (raw === null || raw === "") return { ok: true, data: null };
    const thread = parseThreadId(raw);
    return thread === null ? usage(`"${raw}" is not a T3 thread id`) : { ok: true, data: thread };
  };

  const queryItems = (query: URLSearchParams): Result<ItemId[]> => {
    const items: ItemId[] = [];
    for (const raw of query.getAll("item")) {
      const item = parseItemId(raw);
      if (item === null) return usage(`"${raw}" is not an item id`);
      items.push(item);
    }
    return { ok: true, data: items };
  };

  const hashParam = (raw: string | undefined) => parseBlobHash(decodeSegment(raw ?? "") ?? "");
  const readBlob = async ({ params }: Input<{ hash: string }>): Promise<Result<never> | Bytes> => {
    const hash = hashParam(params.hash);
    const blob = hash === null ? null : service.readBlob(hash);
    return blob ?? { ok: false, error: { code: "not_found", message: `there is no image ${params.hash}` } };
  };

  /**
   * The refusal for a local call that means another host, or null when it means this one. A port passes from one host
   * to the next, so a caller that read `api.json` before the last host went would otherwise attach to this one or stop it.
   */
  const meantForAnother = (named: HostIdentity): Result<never> | null =>
    named.pid === process.pid && named.startedAt === options.startedAt ? null : { ok: false, error: { code: "not_found", message: "That host is no longer running here." } };

  const routes = [
    ...register(agent, {
      newReview: async ({ body }) => {
        const b = parseBody(newReviewBody, body);
        return b.ok ? service.newReview(b.data) : b;
      },
      // Handoff starts an independent review writer through the same path as New Review.
      handoff: async ({ body }) => {
        const b = parseBody(handoffBody, body);
        if (!b.ok) return b;
        const { path, title, base, tip, context } = b.data;
        const repo = await service.repo(path);
        if (!repo.ok) return repo;
        const message = handoffMessage({ base, tip, folder: path, repo: repo.data, context });
        return message.ok ? service.createReview({ path, title, base, tip, instructions: message.data }) : message;
      },
      list: async ({ query }) => service.listReviews(query.get("path")),
      context: withReview(async (id, { query }) => {
        const thread = queryThread(query);
        const items = queryItems(query);
        if (!thread.ok) return thread;
        if (!items.ok) return items;
        return service.context(id, { thread: thread.data, item: items.data[0] ?? null });
      }),
      pull: withReview(async (id, { query }) => {
        const items = queryItems(query);
        return items.ok ? service.pull(id, items.data) : items;
      }),
      validate: withReview(async (id, { body, grant }) => {
        const b = parseBody(commitBody, body);
        return b.ok ? service.validate(id, b.data, grant) : b;
      }),
      commit: withReview(async (id, { body, grant }) => {
        const b = parseBody(commitBody, body);
        return b.ok ? service.commit(id, b.data, grant) : b;
      }),
      remove: withReview(async (id, { body, grant }) => {
        const b = parseBody(removeBody, body);
        return b.ok ? service.remove(id, b.data, grant) : b;
      }),
      reply: withReview(async (id, { body, grant }) => {
        const b = parseBody(replyBody, body);
        return b.ok ? service.reply(id, b.data, grant) : b;
      }),
      missing: async ({ body }) => {
        const b = parseBody(missingBody, body);
        return b.ok ? service.missingBlobs(b.data.hashes) : b;
      },
      upload: async ({ params, body, contentType }) => {
        const hash = hashParam(params.uploadHash);
        if (hash === null || !Buffer.isBuffer(body)) return usage("an image upload is its bytes, posted to its SHA-256");
        return service.putBlob(hash, contentType, body);
      },
      download: readBlob,
      importReview: async ({ body }) => {
        const b = parseBody(importBody, body);
        return b.ok ? service.importReview(b.data) : b;
      },
    }),
    ...register(ui, {
      chatFile: withReview(async (id, { params }) => service.chatFile(id, params.chatFile)),
      chat: withReview(async (id, { body }) => {
        const parsed = parseBody(chatAction, body);
        return parsed.ok ? service.chat(id, parsed.data) : parsed;
      }),
      converse: withReview(async (id, { body, origin }) => {
        const parsed = parseBody(conversation, body);
        return parsed.ok ? service.converse(id, parsed.data, origin) : parsed;
      }),
      openLearn: withReview(async (id, { body }) => {
        const parsed = parseBody(learnStart, body);
        return parsed.ok ? service.openLearn(id, parsed.data) : parsed;
      }),
      learnList: withReview((id) => service.learnList(id)),
      learn: withReview((id, { params }) => service.learn(id, Number(params.learn) as import("../core/learning/types").LearnN)),
      learnAction: withReview(async (id, { body, params }) => {
        const parsed = parseBody(learnAction, body);
        return parsed.ok ? service.learn(id, Number(params.learn) as import("../core/learning/types").LearnN, parsed.data) : parsed;
      }),
      inspectPlan: async ({ body }) => {
        const request = parseBody(planInputSchema, body);
        return request.ok ? inspectPlan(request.data) : request;
      },
      createPlan: async ({ body }) => {
        const request = parseBody(z.strictObject({
          input: planInputSchema, token: z.string().min(1).max(300), title: z.string().trim().min(1),
          regeneratedFrom: zBranded(z.string(), parseReviewId, "review id").optional(),
          autoApprove: z.enum(["default", "once"]).optional(),
          choice: planChoiceSchema, ownership: z.enum(["mine", "peer"]), agent: agentOptionsShape.optional(),
        }), body);
        if (!request.ok) return request;
        if (request.data.regeneratedFrom && !hasSource(request.data.regeneratedFrom)) return missingSource;
        return service.createPlan(request.data);
      },
      agentDefaults: async () => service.agentDefaults(),
      models: async () => service.models(),
      startModels: async ({ body }) => {
        const request = parseBody(z.strictObject({ start: z.literal(true) }), body);
        return request.ok ? service.models(true) : request;
      },
      writerApprovals: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ key: sourceVersion, token: sourceVersion, enabled: z.boolean() }), body);
        return parsed.ok ? service.writerApprovals(id, parsed.data) : parsed;
      }),
      changeAgent: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion, agent: agentOptionsShape, retry: z.boolean() }), body);
        return parsed.ok ? service.changeAgent(id, parsed.data) : parsed;
      }),
      verify: withReview(async (id, { body, origin }) => {
        const parsed = parseVerification(body);
        return parsed.ok ? service.verify(id, parsed.data.kind === "check" ? undefined : parsed.data, origin) : parsed;
      }),
      fixPreview: withReview(async (id, { body }) => {
        const parsed = parseBody(fixPreviewBody, body);
        return parsed.ok ? service.fixPreview(id,parsed.data.chain) : parsed;
      }),
      advisory: withReview(async (id, { body }) => {
        if (!service.advisory) return { ok: false, error: { code: "not_found", message: "Advisory is unavailable in this build." } };
        const model = z.enum(["sonnet", "opus"]);
        const parsed = parseBody(z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("status") }),
          z.strictObject({ kind: z.literal("preview"), model }),
          z.strictObject({ kind: z.literal("start"), model, token: z.uuid() }),
          z.strictObject({ kind: z.literal("stop"), run: z.uuid() }),
          z.strictObject({ kind: z.literal("disagree"), run: z.uuid(), slot: z.number().int().min(1).max(3), value: z.boolean() }),
        ]), body);
        return parsed.ok ? service.advisory.handle(id, parsed.data) : parsed;
      }),
      advice: withReview(async (id, { body }) => {
        const parsed = parseBody(z.union([
          z.strictObject({key:z.string().regex(/^[a-f0-9]{32}$/)}),
          z.strictObject({kind:z.literal("plan"),batch:sourceVersion}),
          z.strictObject({kind:z.literal("feedback"),item:itemId,text:z.string().trim().min(1).max(1800),vote:z.enum(["up","down"])}),
          z.strictObject({kind:z.literal("opinion"),text:z.string().trim().min(1).max(6000),provider:z.enum(["codex","claudeAgent"]).optional(),model:z.string().regex(adviceModel).optional(),effort:z.string().regex(EFFORT).optional(),file:z.string().max(500).optional()}),
        ]),body);
        return parsed.ok ? service.advice(id,parsed.data) : parsed;
      }),
      suggestDraft: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion }), body);
        return parsed.ok ? service.suggestDraft(id, parsed.data.token) : parsed;
      }),
      finish: withReview(async (id, { body }) => {
        const parsed = parseBody(finishBody, body);
        return parsed.ok ? service.finish(id, parsed.data.token) : parsed;
      }),
      settleV1: withReview(async id => hasSource(id) ? service.settleV1(id) : missingSource),
      home: () => service.home(archive),
      list: () => service.list({ includeCheckout: true }),
      newReview: async ({ body }) => {
        const b = parseBody(uiNewReviewBody, body);
        return b.ok ? service.createReview(b.data) : b;
      },
      view: withReview((id) => service.view(id)),
      navigation: withReview(async (id) => service.navigation(id)),
      coordinate: withReview(async (id, { body }) => {
        const parsed = parseBody(coordinationAction, body);
        return parsed.ok ? service.coordinate(id, parsed.data) : parsed;
      }),
      history: withReview(async (id, { body }) => {
        const parsed = parseBody(historyBody, body);
        return parsed.ok ? service.history(id, parsed.data) : parsed;
      }),
      revert: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, commit: historyRevision, token: sourceVersion }), body);
        return parsed.ok ? service.revert(id, parsed.data) : parsed;
      }),
      reassess: withReview(async (id, { body, origin }) => {
        const parsed = parseBody(reassessBody, body);
        return parsed.ok ? service.reassess(id, parsed.data.token, parsed.data.reopen, origin) : parsed;
      }),
      imports: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, revision: historyRevision }), body);
        return parsed.ok ? service.imports(id, parsed.data.path, parsed.data.revision) : parsed;
      }),
      source: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, fingerprint: sourceVersion }), body);
        return parsed.ok ? service.source(id, parsed.data.path, parsed.data.fingerprint) : parsed;
      }),
      saveSource: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({
          path: sourcePath, revision: sourceVersion, text: z.string().max(1024 * 1024), subject: z.string().trim().min(1).max(72).optional(),
        }), body);
        return parsed.ok ? service.saveSource(id, parsed.data.path, parsed.data.revision, parsed.data.text, parsed.data.subject) : parsed;
      }),
      saveNavigation: withReview(async (id, { body }) => {
        const patch = parseBody(z.record(z.string().min(1).max(256), z.unknown()), body);
        return patch.ok ? service.saveNavigation(id, patch.data) : patch;
      }),
      activity: withReview(async (id, { params }) => {
        const thread = parseThreadN(Number(params.thread));
        return thread === null ? usage("Invalid thread number.") : service.activity(id, thread);
      }),
      session: withReview((id, { params }) => service.session(id, params.session)),
      control: withReview(async (id, { params, body }) => {
        const control = controlOf(params.control, body);
        return control.ok ? service.control(id, control.data.key, control.data.action) : control;
      }),
      topics: withReview(async(id,{body})=>{
        const parsed=parseBody(topicsBody,body);
        return parsed.ok ? service.topics(id,parsed.data):parsed;
      }),
      journal: withReview(async (id, { query }) => {
        if (!query.has("before")) return service.journal(id);
        const [before, extra] = query.getAll("before");
        if (!before || extra !== undefined || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))) {
          return usage("Provide one valid event number.");
        }
        return service.journal(id, Number(before));
      }),
      deleteReview: withReview((id) => service.deleteReview(id)),
      item: withReview(async (id, { params }) => {
        const item = parseItemId(decodeSegment(params.item) ?? "");
        if (item === null) return usage(`"${params.item}" is not an item id`);
        const view = await service.item(id, item);
        // An item the window opened is never reworded in this session.
        if (view.ok) service.adaptSeen(id, item);
        return view;
      }),
      adaptWriting: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ insight: z.int().nonnegative(), open: itemId.nullable() }), body);
        return parsed.ok ? service.adaptWriting(id, parsed.data.insight, parsed.data.open) : parsed;
      }),
      dismissAdaptation: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ item: itemId }), body);
        return parsed.ok ? service.adaptDismiss(id, parsed.data.item) : parsed;
      }),
      openEditor: withReview(async (id, { params }) => {
        const item = parseItemId(decodeSegment(params.item) ?? "");
        if (item === null) return usage(`"${params.item}" is not an item id`);
        const target = await service.editorFiles(id, item);
        return target.ok ? options.openEditor(target.data.folder, target.data.files) : target;
      }),
      workspace: withReview(async (id) => service.workspace(id)),
      mark: withReview(async (id, { body, origin }) => {
        const parsed = parseMark(body);
        return parsed.ok ? service.mark(id, parsed.data, origin) : parsed;
      }),
      positions: withReview(async (id) => service.positions(id, DESKTOP)),
      // The window may leave out the number of its move. A listener for devices passes `true` here, and refuses that.
      savePosition: withReview(async (id, { body }) => {
        const move = parseMove(body);
        return move.ok ? service.savePosition(id, DESKTOP, move.data.place, move.data.order) : move;
      }),
      diff: withReview(async (id, { query }) => {
        const path = query.get("path");
        if (path === null || path === "") return usage("path is required");
        const rawThread = query.get("thread");
        const thread = rawThread === null ? null : parseThreadN(Number(rawThread));
        if (rawThread !== null && thread === null) return usage(`"${rawThread}" is not a thread number`);
        return service.diff(id, path, thread, query.get("context") === "file");
      }),
      act: withReview(async (id, { body, origin }) => {
        const action = parseAction(body);
        return action.ok ? service.act(id, action.data, origin) : action;
      }),
      startChain: withReview(async (id, { body }) => {
        const from = parseBody(chainFrom, body);
        return from.ok ? service.startChain(id, from.data, "request") : from;
      }),
      startAsk: withReview(async (id, { body }) => {
        const from = parseBody(chainFrom, body);
        return from.ok ? service.startChain(id, from.data, "ask") : from;
      }),
      blob: readBlob,
      repo: async ({ query }) => {
        const path = query.get("path");
        return path === null || path.trim() === "" ? usage("path is required") : service.repo(path.trim());
      },
      pickFolder: async () => {
        const pick = options.pickFolder;
        if (pick === null) return { ok: false, error: { code: "unavailable", message: "Only the app's window can open a folder dialog. Paste the folder's path instead." } };
        return { ok: true, data: { path: await pick() } };
      },
      projects: async () => service.projects(),
      saveProject: async ({ body }) => {
        const input = parseBody(saveProject, body);
        return input.ok ? service.saveProject(input.data) : input;
      },
      setupModel: async () => service.setupModel(),
      suggestSetup: async ({ body }) => {
        const input = parseBody(suggestSetup, body);
        return input.ok ? service.suggestSetup(input.data.path) : input;
      },
      readSetup: async ({ params }) => service.readSetup(params.setup),
      cancelSetup: async ({ params }) => service.cancelSetup(params.setup),
      prefs: async () => service.prefs(),
      setPrefs: async ({ body }) => {
        const patch = parseBody(uiPrefsPatch, body);
        if (!patch.ok) return patch;
        const saved = service.setPrefs(patch.data);
        if (saved.ok && patch.data.settings !== undefined) {
          // The desktop's main process follows the stream too, and takes the theme from here.
          streams.send("settings", saved.data.settings);
        }
        return saved;
      },
      about: async () => {
        const about: AppAbout = {
          privateRuntime: true,
          version: options.version,
          platform: process.platform,
          home: options.home,
          cli: options.cli,
        };
        return { ok: true, data: about };
      },
      devices: async () => ({ ok: true, data: options.devices.view() }),
      deviceCommand: async ({ body }) => {
        const command = parseBody(deviceCommand, body);
        return command.ok ? options.devices.handle(command.data) : command;
      },
      update: async () => ({ ok: true, data: updates.state() }),
      installUpdate: async () =>
        updates.install()
          ? { ok: true, data: updates.state() }
          : { ok: false, error: { code: "invalid_action", message: "There's no downloaded update to install." } },
      checkUpdate: async () => {
        if (updates.check()) return { ok: true, data: updates.state() };
        const state = updates.state();
        const message = state.kind === "off" ? state.reason : "revdoc is already checking for, downloading or installing an update.";
        return { ok: false, error: { code: "invalid_action", message } };
      },
      downloadUpdate: async () =>
        updates.download()
          ? { ok: true, data: updates.state() }
          : { ok: false, error: { code: "invalid_action", message: "There's no update waiting to download." } },
    }),
    ...register(local, {
      attach: async ({ body }) => {
        const b = parseBody(attachBody, body);
        if (!b.ok) return b;
        const other = meantForAnother(b.data);
        if (other !== null) return other;
        const attach: HostAttach = { url: `http://127.0.0.1:${port()}/#ui=${options.uiToken}`, uiToken: options.uiToken, port: port(), build: options.build };
        return { ok: true, data: attach };
      },
      // Nothing here waits, so no other handler can start between the checks and the mark. The service closes in the
      // same tick, though the stop itself waits for this answer to leave. Work that was read to its end in between
      // would otherwise start the next piece of work just before it was cut off.
      shutdown: async ({ body }): Promise<Result<HostShutdown>> => {
        const b = parseBody(shutdownBody, body);
        if (!b.ok) return b;
        // Before anything is said about this host, since none of it is the caller's to hear when it means another.
        const other = meantForAnother(b.data);
        if (other !== null) return other;
        if (options.stop === null) return { ok: false, error: { code: "unavailable", message: "This server stops with the app that runs it." } };
        if (b.data.force !== true && (service.active() || working > 0))
          return { ok: false, error: { code: "invalid_action", message: "An agent or a test run is still working. Wait for it to finish, or force the stop." } };
        closing = true;
        // The stop waits for this same close, and reports it if it fails.
        void service.close().catch(() => {});
        return { ok: true, data: { stopping: true } };
      },
      devices: async ({ body }) => {
        const b = parseBody(localDevicesBody, body);
        if (!b.ok) return b;
        const other = meantForAnother(b.data);
        if (other !== null) return other;
        const { command } = b.data;
        return command.kind === "status" ? { ok: true, data: options.devices.view() } : options.devices.handle(command);
      },
    }),
    ...register({ health }, {
      health: async () => ({ ok: true, data: { pid: process.pid, version: options.version, build: options.build, clients: streams.size } }),
    }),
  ];

  const send = (res: ServerResponse, result: Result<unknown>) => {
    res.writeHead(result.ok ? 200 : STATUS[result.error.code], { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(result));
  };

  const sendBytes = (res: ServerResponse, { bytes, mime }: Bytes) => {
    // An image is named by its hash, so what a URL answers never changes.
    res.writeHead(200, {
      "content-type": mime,
      "content-length": bytes.length,
      "content-security-policy": BLOB_CSP,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    });
    res.end(bytes);
  };

  const refuse = (res: ServerResponse, message: string) => send(res, { ok: false, error: { code: "unauthorized", message } });

  /** The answer to everything once a stop has begun. It ends the connection too, so a window that asks again at once starts a new one. */
  const refuseClosing = (res: ServerResponse) => {
    res.setHeader("connection", "close");
    send(res, { ok: false, error: { code: "unavailable", message: "revdoc is closing." } });
  };

  /**
   * Counts an accepted request as in use until its handler has settled and its response has closed. The listener
   * calls what this returns when the handler settles. A refused request is never counted, because an old window that
   * retries with a stale token would keep an idle host alive for ever.
   */
  const track = (res: ServerResponse): (() => void) => {
    unfinished += 1;
    let left = 2;
    const part = () => {
      left -= 1;
      if (left > 0) return;
      unfinished -= 1;
      options.onUse?.();
    };
    whenGone(res, part);
    return part;
  };

  /**
   * Stops the process once the answer that says so has left. An answer queued behind an open event stream on the
   * same connection never leaves, so the stop doesn't wait for it for long.
   */
  const stopAfter = (res: ServerResponse, stop: () => void) => {
    let asked = false;
    const ask = () => {
      if (asked) return;
      asked = true;
      clearTimeout(timer);
      stop();
    };
    const timer = setTimeout(ask, STOP_ANSWER_MS);
    whenGone(res, ask);
  };

  const allowedHosts = () => [`127.0.0.1:${port()}`, `localhost:${port()}`];

  const authorized = (req: IncomingMessage, auth: Exclude<Auth, "local">): boolean => {
    if (auth === "none") return true;
    // A device route is served by the listener for paired phones alone. No token of this listener opens one.
    if (auth === "device") return false;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    return sameToken(token, auth === "agent" ? options.agentToken : options.uiToken);
  };

  async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Set once the request is accepted, and called when its handler has settled.
    let settled: (() => void) | undefined;
    try {
      // Nothing new is taken on once a stop has begun. The window reopens its stream as soon as one ends, and a stream
      // that opened now would hold the server open.
      if (closing) return refuseClosing(res);
      if (req.headers.upgrade !== undefined) return refuse(res, "upgrades are refused");
      if (!allowedHosts().includes(req.headers.host ?? "")) return refuse(res, "unexpected Host header");
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedHosts().some((h) => origin === `http://${h}`)) return refuse(res, "cross-origin requests are refused");

      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (req.method === uiEvents.method && url.pathname === uiEvents.template) {
        // The desktop hears every kind of event.
        return authorized(req, uiEvents.auth) ? void streams.open(req, res, () => true) : refuse(res, "a UI token is required");
      }
      // A window loading its page is use of the server, though the page itself needs no token.
      if (req.method === "GET" && (url.pathname === "/" || url.pathname.startsWith("/assets/"))) {
        settled = track(res);
        return serveRenderer(res, url.pathname);
      }
      if (req.method === "GET" && url.pathname === PANE_PAGE) {
        settled = track(res);
        return sendPage(res, "text/html; charset=utf-8", Buffer.from(PANE_DOCUMENT), "no-store");
      }

      for (const { name, route, path, handle } of routes) {
        if (route.method !== req.method) continue;
        const match = path.exec(url.pathname);
        if (match === null) continue;
        let body: unknown;
        if (route.auth === "local") {
          // A bearer token opens no local route, and nothing is read from a caller that sends no signature.
          const proof = req.headers["x-review-grant"];
          if (typeof proof !== "string" || proof === "") return refuse(res, "a local signature is required");
          // The body can be slow to come, and the host mustn't idle out under a caller it would go on to accept. The
          // request counts as use only once it is accepted, so one with a stale signature still keeps nothing.
          reading += 1;
          try {
            body = await readJson(req, MAX_LOCAL_BYTES);
          } finally {
            reading -= 1;
          }
          // A stop accepted while the body came is the answer, whatever the body turned out to be.
          if (closing) return refuseClosing(res);
          if (body instanceof BodyError) return send(res, usage(body.message));
          // The signature covers the body, so a call with none can't have a good one.
          if (body === undefined || !options.local(proof, url.pathname, body)) return refuse(res, "a local signature is required");
          settled = track(res);
        } else {
          if (!authorized(req, route.auth)) return refuse(res, `${route.auth === "agent" ? "an agent" : "a UI"} token is required`);
          // Health counts too. A client that has just found this host is about to attach to it, so it mustn't idle out in between.
          settled = track(res);
          body = route.method !== "POST" ? undefined : route.format === "upload" ? await readBytes(req, MAX_BLOB_BYTES) : await readJson(req, MAX_BODY_BYTES);
          if (closing) return refuseClosing(res);
          if (body instanceof BodyError) return send(res, usage(body.message));
        }
        const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        let grant: MutationGrant | undefined;
        if (route.auth === "agent" && route.method === "POST" && route !== agent.missing) {
          const proof = String(req.headers["x-review-grant"] ?? "");
          if (options.local(proof, url.pathname, body)) grant = localAuthor;
          else {
            const writer = options.bridge.writerGrant?.(proof);
            if (!writer || route === agent.newReview || route === agent.importReview || route === agent.handoff)
              return refuse(res, "Use the updated bundled review CLI. This operation needs a local grant or an active writer.");
            const status = await options.bridge.status(writer.thread).catch(() => null);
            if (closing) return refuseClosing(res);
            if (status?.kind !== "ok" || status.status.activeRunId !== writer.run) return refuse(res, "The writer run is no longer active.");
            // Runtime status can lag a credential rotation. Check the live
            // binding again synchronously where the operation takes effect.
            grant = { ...writer, current: () => {
              const latest = options.bridge.writerGrant?.(proof);
              return latest?.thread === writer.thread && latest.run === writer.run;
            } };
            if (route === agent.upload) {
              const id = parseReviewId(String(req.headers["x-review-id"] ?? ""));
              if (!id || !service.mayUpload(id, grant)) return refuse(res, "This session cannot upload review images.");
            }
          }
          if ((route === agent.commit || route === agent.remove || route === agent.validate) &&
              (!body || typeof body !== "object" || !("basis" in body)))
            return send(res, usage("Update the bundled review CLI and pull a fresh copy into a new folder before writing."));
        }
        // A stop may have been accepted while the body or the writer's run was read. Nothing has run for this request
        // yet, so it is turned away here. From the next line on, a stop that isn't forced sees it and waits.
        if (closing) return refuseClosing(res);
        const startsWork = (route.method === "POST" || route.method === "DELETE") && route !== local.shutdown;
        if (startsWork) working += 1;
        let result: Result<unknown> | Bytes;
        try {
          const input = { grant, params: match.groups ?? {}, query: url.searchParams, body, contentType };
          // A write from the window is the desktop's. One that carries an ID is run once, however often it is sent.
          result = route.auth === "ui" && route.method !== "GET"
            ? await runWrite({ service, name, client: DESKTOP, header: req.headers[OPERATION_HEADER], required: false, method: route.method, path: url.pathname, input, handle })
            : await handle(input);
        } finally {
          if (startsWork) working -= 1;
        }
        if (isBytes(result)) return sendBytes(res, result);
        if (route === local.shutdown && result.ok && options.stop !== null) stopAfter(res, options.stop);
        return send(res, result);
      }
      send(res, usage(`no route ${req.method} ${url.pathname}`));
    } catch (e) {
      // A handler that was at work when a stop was forced finds the store closed, which says nothing to anyone.
      if (closing) return refuseClosing(res);
      send(res, { ok: false, error: { code: "internal", message: e instanceof Error ? e.message : String(e) } });
    } finally {
      settled?.();
    }
  }

  return {
    listener: (req: IncomingMessage, res: ServerResponse) => void listener(req, res),
    closeStreams: () => {
      closing = true;
      unsubscribeUpdates();
      unsubscribeDevices();
      streams.close();
    },
    /** True while an accepted request is unfinished, a local request's body is still arriving or an event stream is open. */
    busy: () => unfinished > 0 || reading > 0 || streams.size > 0,
  };
}

/** The built renderer: index.html at /, and Vite's hashed files under /assets/. Nothing else under dist/ is reachable. */
function serveRenderer(res: ServerResponse, pathname: string): void {
  const name = pathname === "/" ? "index.html" : /^\/assets\/([\w.-]+)$/.exec(pathname)?.[1];
  const type = name === "index.html" ? "text/html; charset=utf-8" : ASSET_TYPES[name?.split(".").pop() ?? ""];
  let body: Buffer;
  try {
    if (name === undefined || type === undefined) throw new Error("not a renderer file");
    body = readFileSync(new URL(`dist/renderer/${name === "index.html" ? "" : "assets/"}${name}`, packageRoot()));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(pathname === "/" ? "The renderer isn't built; run npm run build." : "Not found.");
    return;
  }
  sendPage(res, type, body, name === "index.html" ? "no-store" : "max-age=31536000, immutable");
}

/** Everything the app's windows load of the renderer goes out under the one policy. */
function sendPage(res: ServerResponse, type: string, body: Buffer, cache: string): void {
  res.writeHead(200, {
    "content-type": type,
    "content-security-policy": RENDERER_CSP,
    "x-content-type-options": "nosniff",
    "cache-control": cache,
  });
  res.end(body);
}

export class BodyError extends Error {}

export async function readBytes(req: IncomingMessage, max: number): Promise<Buffer | BodyError> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return new BodyError(`the request body is over ${max < 1024 * 1024 ? `${Math.floor(max / 1024)} KB` : `${Math.floor(max / 1024 / 1024)} MB`}`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const bytes = await readBytes(req, max);
  if (bytes instanceof BodyError) return bytes;
  const text = bytes.toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return new BodyError("the request body is not JSON");
  }
}
