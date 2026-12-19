import { EFFORT, MODEL as adviceModel } from "../core/bridge/models";
import { CHAT_BYTES, CHAT_FILES } from "../core/learning/chat";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { readV1Archive } from "./v1";
import type { AppAbout, SkillHost } from "../core/about";
import type { AppUpdates } from "../core/appUpdate";
import { inspectPlan, planChoiceSchema, planInputSchema } from "../core/planning";
import { agentOptionsShape, sessionControlShape } from "../core/bridge/session";
import { REPLY_OUTCOMES } from "../core/coordination/types";
import { handoffMessage } from "../core/handoff";
import { packageRoot } from "../core/packageRoot";
import { PANE_PAGE } from "../core/panes/window";
import type { OpenEditor } from "./editor";
import { zBranded } from "../core/parse";
import { saveProject } from "../core/verification/projects";
import { suggestSetup } from "../core/verification/suggest";
import { uiPrefsPatch, type AppSettings } from "../core/prefs";
import type { Reviews, ReviewsEvent } from "../core/reviews";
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
  type DiveFrom,
  type Failure,
  type FailureCode,
  type ItemId,
  type Result,
  type ReviewId,
  type UserAction,
} from "../core/types";

/** JSON bodies: a commit is text and hashes, and an import is a whole review's text. */
const MAX_BODY_BYTES = 48 * 1024 * 1024;
/** One image, sent as its bytes. */
const MAX_BLOB_BYTES = 33 * 1024 * 1024;

/** The window shows images as object URLs made from fetched bytes, hence `blob:`. */
const RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
/** What a window of panes loads. The main window's page draws everything in it, so it holds nothing and runs nothing. */
const PANE_DOCUMENT = '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Review Assistant</title></head>\n<body></body>\n</html>\n';
/** An image answered on its own can do nothing: an SVG opened directly runs no script and loads nothing. */
const BLOB_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const ASSET_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
};
const HEARTBEAT_MS = 15_000;

const STATUS: Record<FailureCode, number> = {
  usage: 400,
  unauthorized: 401,
  not_found: 404,
  invalid_action: 409,
  git_unavailable: 409,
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
  z.strictObject({ kind: z.literal("run_tests"), ...planRun }),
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
const coordinationAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("release_session"), operation: assignment, confirmedStopped: z.literal(true) }),
  z.strictObject({ kind: z.literal("check"), assignment }),
  z.strictObject({ kind: z.literal("cancel"), assignment }),
  z.strictObject({ kind: z.enum(["retry", "restart"]), assignment, attempt: assignment.optional(), confirmedStopped: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("account_for_edits"), hold: assignment, note: resolutionText }),
  z.strictObject({ kind: z.literal("acknowledge"), assignment, note: resolutionText }),
  z.strictObject({ kind: z.literal("resolve_conflict"), hold: assignment, resolution: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("both"), guidance: resolutionText }),
    z.strictObject({ kind: z.literal("keep"), request: z.strictObject({ review: zBranded(z.string(), parseReviewId, "review id"), chain: chainN, seq: assignment }) }),
  ]) }),
]);
const roundN = zBranded(z.number(), parseRoundN, "round number");
const sectionId = zBranded(z.string(), parseSectionId, "section of an item page");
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
const commitBody = z.strictObject({ thread: callingThread, files: wireFiles, note: z.string().nullable().default(null) });
const removeBody = z.strictObject({ thread: callingThread, items: z.array(itemId).min(1) });
/** The service checks a question's and an option's length, so its own sentence is the one the agent reads. */
const askBody = z.strictObject({ thread: callingThread, question: z.string(), options: z.array(z.string()).default([]) });
const diveBody = z.strictObject({ thread: callingThread, text: z.string() });
/** The service checks a reply's length, so its own sentence is the one the agent reads. */
const replyBody = z.strictObject({
  thread: callingThread, chain: chainN, text: z.string(),
  assignment: z.number().int().positive().optional(),
  outcome: z.enum(REPLY_OUTCOMES).optional(),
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
const diveFrom: z.ZodType<DiveFrom> = z.discriminatedUnion("kind", [
  inSection,
  z.strictObject({ kind: z.literal("dive"), parent: diveN, quote: z.string() }),
  inDiff,
  z.strictObject({ kind: z.literal("again"), dive: diveN }),
]);
const chainAnchor: z.ZodType<ChainAnchor> = z.discriminatedUnion("kind", [
  inSection,
  inDiff,
  z.strictObject({ kind: z.literal("item"), item: itemId }),
  z.strictObject({ kind: z.literal("review") }),
]);
const seen = z.strictObject({ tip: historyRevision, base: historyRevision.nullable() }).optional();
const fileSelection = z.union([z.literal("all"), z.array(z.number().int().nonnegative()).max(50000)]);
const workspaceMark = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read"), item: itemId, value: z.boolean() }),
  z.strictObject({ kind: z.literal("park"), item: itemId, value: z.boolean(), reminder: reminder.optional() }),
  z.strictObject({
    kind: z.literal("note"), item: itemId, value: z.string().max(16000), previous: z.string().max(16000).optional(),
    notes: z.array(z.strictObject({
      about: z.discriminatedUnion("kind", [inSection, inDiff, z.strictObject({ kind: z.literal("item"), item: itemId })]),
      text: z.string().min(1).max(16000), seen,
    })).max(250).optional(),
  }),
  z.strictObject({
    kind: z.literal("file"), path: z.string().min(1).max(4096), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    value: fileSelection, previous: fileSelection.optional(), block: z.number().int().nonnegative().optional(),
  }),
]);
const chainFrom: z.ZodType<ChainFrom> = z.strictObject({ about: chainAnchor, text: z.string(), seen });
const words = { text: z.string(), access: z.enum(["auto", "read-only", "change"]) };
const conversation = z.union([
  z.strictObject({ ...words, about: chainAnchor, seen }),
  z.strictObject({ ...words, chain: chainN }),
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
  z.strictObject({ kind: z.literal("comment"), item: itemId.nullable(), turn: z.number().int().positive(), target: itemId, text: z.string().trim().min(1).max(4000) }),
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
const clientKey = z.string().min(1).max(100);

const ACTIONS: { readonly [K in UserAction["kind"]]: z.ZodType<Extract<UserAction, { kind: K }>> } = {
  approve: z.strictObject({ kind: z.literal("approve"), item: itemId, expected: z.string().regex(/^[a-f0-9]{64}$/).optional(), confirmed: z.string().regex(/^[a-f0-9]{64}$/).optional(), advance: z.literal(true).optional() }),
  unapprove: z.strictObject({ kind: z.literal("unapprove"), item: itemId, expected: z.string().regex(/^[a-f0-9]{64}$/).optional(), restore: z.literal(true).optional() }),
  retry_start: z.strictObject({ kind: z.literal("retry_start"), thread: threadN }),
  close_thread: z.strictObject({ kind: z.literal("close_thread"), thread: threadN }),
  reopen_thread: z.strictObject({ kind: z.literal("reopen_thread"), thread: threadN }),
  check: z.strictObject({ kind: z.literal("check") }),
  set_refs: z.strictObject({ kind: z.literal("set_refs"), base: z.string(), tip: z.string() }),
  rename: z.strictObject({ kind: z.literal("rename"), title: z.string() }),
  settle: z.strictObject({ kind: z.literal("settle"), settled: z.boolean() }),
  answer_dive: z.strictObject({ kind: z.literal("answer_dive"), dive: diveN, key: clientKey, text: z.string(), replyTo: z.number().int().positive().nullable() }),
  retry_dive: z.strictObject({ kind: z.literal("retry_dive"), dive: diveN, key: clientKey }),
  drop_dive: z.strictObject({ kind: z.literal("drop_dive"), dive: diveN }),
  remove_dive: z.strictObject({ kind: z.literal("remove_dive"), dive: diveN }),
  restore_dive: z.strictObject({ kind: z.literal("restore_dive"), dive: diveN }),
  request_chain: z.strictObject({ kind: z.literal("request_chain"), chain: chainN, text: z.string() }),
  approve_chain: z.strictObject({ kind: z.literal("approve_chain"), chain: chainN, fix: sourceVersion.optional() }),
  withdraw_chain: z.strictObject({ kind: z.literal("withdraw_chain"), chain: chainN }),
  send_round: z.strictObject({ kind: z.literal("send_round"), plan: z.string().trim().min(1).max(8000).optional(), batchToken: z.string().regex(/^[0-9a-f]{64}$/).optional(), only: z.strictObject({ chain: chainN, seq: z.number().int().positive() }).optional() }),
  retry_round: z.strictObject({ kind: z.literal("retry_round"), round: roundN }),
  send_sync: z.strictObject({ kind: z.literal("send_sync") }),
  send_tighten: z.strictObject({ kind: z.literal("send_tighten") }),
  ask_chain: z.strictObject({ kind: z.literal("ask_chain"), chain: chainN, text: z.string() }),
  retry_ask: z.strictObject({ kind: z.literal("retry_ask"), chain: chainN }),
  discuss_chain: z.strictObject({ kind: z.literal("discuss_chain"), chain: chainN, text: z.string() }),
};

const isActionKind = (k: unknown): k is UserAction["kind"] => typeof k === "string" && Object.hasOwn(ACTIONS, k);

function parseAction(raw: unknown): Result<UserAction> {
  const kind = typeof raw === "object" && raw !== null ? (raw as { kind?: unknown }).kind : undefined;
  if (!isActionKind(kind)) return usage(`kind must be one of ${Object.keys(ACTIONS).join(", ")}`);
  const schema: z.ZodType<UserAction> = ACTIONS[kind];
  return parseBody(schema, raw);
}

const usage = (message: string): { ok: false; error: Failure } => ({ ok: false, error: { code: "usage", message } });

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): Result<T> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  return usage(parsed.error.issues.map((i) => `${i.path.length > 0 ? `${i.path.join(".")}: ` : ""}${i.message}`).join("; "));
}

const decodeSegment = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};

/** An answer that is a file's bytes, not JSON. */
type Bytes = { readonly bytes: Buffer; readonly mime: string };
const isBytes = (v: Result<unknown> | Bytes): v is Bytes => "bytes" in v;

type Auth = "agent" | "ui" | "none";
type Input = { readonly params: string[]; readonly query: URLSearchParams; readonly body: unknown; readonly contentType: string };
type Route = {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: RegExp;
  readonly auth: Auth;
  /** The body is one image's bytes, handed over as a Buffer; otherwise it is parsed as JSON. */
  readonly raw?: boolean;
  readonly handle: (input: Input) => Promise<Result<unknown> | Bytes>;
};

const digest = (s: string) => createHash("sha256").update(s).digest();
const sameToken = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));

export type HttpOptions = {
  readonly service: Reviews;
  readonly agentToken: string;
  readonly uiToken: string;
  readonly version: string;
  /** The window's native folder dialog, or null where there's no window to show one. */
  readonly pickFolder: (() => Promise<string | null>) | null;
  /** The app's home folder, which Settings shows. */
  readonly home: string;
  /** The `review` command's launcher in this install. */
  readonly cli: string;
  /** The agent skill the app keeps, or null where it leaves the user's skills alone. */
  readonly skill?: SkillHost | null;
  /** Told the settings each time a save changes any, so the main process can act on its own. */
  readonly onSettings?: (settings: AppSettings) => void;
  /** Opens an item's files in VS Code. */
  readonly openEditor: OpenEditor;
  /** The installed app's updater, or one that says why there's none. */
  readonly updates: AppUpdates;
};

export function createHttpHandler(options: HttpOptions, port: () => number) {
  const { service, updates } = options;
  const archive = service.privateRuntime ? readV1Archive(options.home) : undefined;
  const hasSource = (id: ReviewId) => archive?.reviews.some(review => review.id === id);
  const missingSource = { ok: false, error: { code: "invalid_action", message: "That v1 review is unavailable." } } as const;
  const streams = new Set<ServerResponse>();
  let closing = false;

  const withReview =
    (fn: (id: ReviewId, input: Input) => Promise<Result<unknown> | Bytes>) =>
    async (input: Input): Promise<Result<unknown> | Bytes> => {
      const decoded = decodeSegment(input.params[0] ?? "");
      const id = decoded === null ? null : parseReviewId(decoded);
      return id === null ? ({ ok: false, error: { code: "not_found", message: `"${input.params[0]}" is not a review id (r_…)` } } as const) : fn(id, input);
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
  const readBlob = async ({ params }: Input): Promise<Result<unknown> | Bytes> => {
    const hash = hashParam(params[0]);
    const blob = hash === null ? null : service.readBlob(hash);
    return blob ?? { ok: false, error: { code: "not_found", message: `there is no image ${params[0]}` } };
  };

  const routes: readonly Route[] = [
    // ---- agent ----
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews$/,
      auth: "agent",
      handle: async ({ body }) => {
        const b = parseBody(newReviewBody, body);
        return b.ok ? service.newReview(b.data) : b;
      },
    },
    {
      // The one thread an agent can have the app start: the author of a new review, by the New review dialog's own path.
      method: "POST",
      path: /^\/v1\/agent\/handoff$/,
      auth: "agent",
      handle: async ({ body }) => {
        const b = parseBody(handoffBody, body);
        if (!b.ok) return b;
        const { path, title, base, tip, context } = b.data;
        const repo = await service.repo(path);
        if (!repo.ok) return repo;
        const message = handoffMessage({ base, tip, folder: path, repo: repo.data, context });
        return message.ok ? service.createReview({ path, title, base, tip, instructions: message.data }) : message;
      },
    },
    { method: "GET", path: /^\/v1\/agent\/reviews$/, auth: "agent", handle: async ({ query }) => service.listReviews(query.get("path")) },
    {
      method: "GET",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/context$/,
      auth: "agent",
      handle: withReview(async (id, { query }) => {
        const thread = queryThread(query);
        const items = queryItems(query);
        if (!thread.ok) return thread;
        if (!items.ok) return items;
        return service.context(id, { thread: thread.data, item: items.data[0] ?? null });
      }),
    },
    {
      method: "GET",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/pull$/,
      auth: "agent",
      handle: withReview(async (id, { query }) => {
        const items = queryItems(query);
        return items.ok ? service.pull(id, items.data) : items;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/validate$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(commitBody, body);
        return b.ok ? service.validate(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/commit$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(commitBody, body);
        return b.ok ? service.commit(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/remove$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(removeBody, body);
        return b.ok ? service.remove(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/ask$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(askBody, body);
        return b.ok ? service.ask(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/dive$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(diveBody, body);
        return b.ok ? service.landDive(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/reviews\/([^/]+)\/reply$/,
      auth: "agent",
      handle: withReview(async (id, { body }) => {
        const b = parseBody(replyBody, body);
        return b.ok ? service.reply(id, b.data) : b;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/blobs\/missing$/,
      auth: "agent",
      handle: async ({ body }) => {
        const b = parseBody(missingBody, body);
        return b.ok ? service.missingBlobs(b.data.hashes) : b;
      },
    },
    {
      method: "POST",
      path: /^\/v1\/agent\/blobs\/([0-9a-f]{64})$/,
      auth: "agent",
      raw: true,
      handle: async ({ params, body, contentType }) => {
        const hash = hashParam(params[0]);
        if (hash === null || !Buffer.isBuffer(body)) return usage("an image upload is its bytes, posted to its SHA-256");
        return service.putBlob(hash, contentType, body);
      },
    },
    { method: "GET", path: /^\/v1\/agent\/blobs\/([^/]+)$/, auth: "agent", handle: readBlob },
    {
      method: "POST",
      path: /^\/v1\/agent\/import$/,
      auth: "agent",
      handle: async ({ body }) => {
        const b = parseBody(importBody, body);
        return b.ok ? service.importReview(b.data) : b;
      },
    },

    // ---- window ----
    {
      method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/chat-files\/([a-f0-9-]{36})$/, auth: "ui",
      handle: withReview(async (id, { params }) => service.chatFile(id, params[1]!)),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/chat$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(chatAction, body);
        return parsed.ok ? service.chat(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/conversation$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(conversation, body);
        return parsed.ok ? service.converse(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/learn$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(learnStart, body);
        return parsed.ok ? service.openLearn(id, parsed.data) : parsed;
      }),
    },
    { method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/learn$/, auth: "ui", handle: withReview((id) => service.learnList(id)) },
    {
      method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/learn\/([1-9]\d{0,8})$/, auth: "ui",
      handle: withReview((id, { params }) => service.learn(id, Number(params[1]) as import("../core/learning/types").LearnN)),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/learn\/([1-9]\d{0,8})$/, auth: "ui",
      handle: withReview(async (id, { body, params }) => {
        const parsed = parseBody(learnAction, body);
        return parsed.ok ? service.learn(id, Number(params[1]) as import("../core/learning/types").LearnN, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/plans$/, auth: "ui",
      handle: async ({ body }) => {
        const request = parseBody(planInputSchema, body);
        return request.ok ? inspectPlan(request.data) : request;
      },
    },
    {
      method: "POST", path: /^\/v1\/ui\/plans\/create$/, auth: "ui",
      handle: async ({ body }) => {
        const request = parseBody(z.strictObject({
          input: planInputSchema, token: z.string().min(1).max(300), title: z.string().trim().min(1),
          regeneratedFrom: zBranded(z.string(), parseReviewId, "review id").optional(),
          choice: planChoiceSchema, ownership: z.enum(["mine", "peer"]), agent: agentOptionsShape.optional(),
        }), body);
        if (!request.ok) return request;
        if (request.data.regeneratedFrom && !hasSource(request.data.regeneratedFrom)) return missingSource;
        return service.createPlan(request.data);
      },
    },
    { method: "GET", path: /^\/v1\/ui\/agent-defaults$/, auth: "ui", handle: async () => service.agentDefaults() },
    { method: "GET", path: /^\/v1\/ui\/models$/, auth: "ui", handle: async () => service.models() },
    {
      method: "POST", path: /^\/v1\/ui\/models$/, auth: "ui",
      handle: async ({ body }) => {
        const request = parseBody(z.strictObject({ start: z.literal(true) }), body);
        return request.ok ? service.models(true) : request;
      },
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/agent$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion, agent: agentOptionsShape, retry: z.boolean() }), body);
        return parsed.ok ? service.changeAgent(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/verify$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(verificationRequest, body);
        return parsed.ok ? service.verify(id, parsed.data.kind === "check" ? undefined : parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/fix-preview$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({chain:chainN}), body);
        return parsed.ok ? service.fixPreview(id,parsed.data.chain) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/advice$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.union([
          z.strictObject({key:z.string().regex(/^[a-f0-9]{32}$/)}),
          z.strictObject({kind:z.literal("plan"),batch:sourceVersion}),
          z.strictObject({kind:z.literal("feedback"),item:itemId,text:z.string().trim().min(1).max(1800),vote:z.enum(["up","down"])}),
          z.strictObject({kind:z.literal("opinion"),text:z.string().trim().min(1).max(6000),provider:z.enum(["codex","claudeAgent"]).optional(),model:z.string().regex(adviceModel).optional(),effort:z.string().regex(EFFORT).optional(),file:z.string().max(500).optional()}),
        ]),body);
        return parsed.ok ? service.advice(id,parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/draft$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion }), body);
        return parsed.ok ? service.suggestDraft(id, parsed.data.token) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/finish$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion }), body);
        return parsed.ok ? service.finish(id, parsed.data.token) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/legacy\/([^/]+)\/settle$/, auth: "ui",
      handle: withReview(async id => hasSource(id) ? service.settleV1(id) : missingSource),
    },
    { method: "GET", path: /^\/v1\/ui\/home$/, auth: "ui", handle: () => service.home(archive) },
    { method: "GET", path: /^\/v1\/ui\/reviews$/, auth: "ui", handle: () => service.list({ includeCheckout: true }) },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews$/,
      auth: "ui",
      handle: async ({ body }) => {
        const b = parseBody(uiNewReviewBody, body);
        return b.ok ? service.createReview(b.data) : b;
      },
    },
    { method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)$/, auth: "ui", handle: withReview((id) => service.view(id)) },
    { method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/navigation$/, auth: "ui", handle: withReview(async (id) => service.navigation(id)) },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/assignments$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(coordinationAction, body);
        return parsed.ok ? service.coordinate(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/history$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({
          path: sourcePath, file: sourcePath.optional(), since: historyRevision.optional(), commit: historyRevision.optional(),
          reverse: z.boolean().optional(), full: z.boolean().optional(),
        }), body);
        return parsed.ok ? service.history(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/history\/revert$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, commit: historyRevision, token: sourceVersion }), body);
        return parsed.ok ? service.revert(id, parsed.data) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/impacts$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ token: sourceVersion, reopen: z.array(itemId).max(20000) }), body);
        return parsed.ok ? service.reassess(id, parsed.data.token, parsed.data.reopen) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/imports$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, revision: historyRevision }), body);
        return parsed.ok ? service.imports(id, parsed.data.path, parsed.data.revision) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/source$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ path: sourcePath, fingerprint: sourceVersion }), body);
        return parsed.ok ? service.source(id, parsed.data.path, parsed.data.fingerprint) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/source\/commit$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({
          path: sourcePath, revision: sourceVersion, text: z.string().max(1024 * 1024), subject: z.string().trim().min(1).max(72).optional(),
        }), body);
        return parsed.ok ? service.saveSource(id, parsed.data.path, parsed.data.revision, parsed.data.text, parsed.data.subject) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/navigation$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const patch = parseBody(z.record(z.string().min(1).max(256), z.unknown()), body);
        return patch.ok ? service.saveNavigation(id, patch.data) : patch;
      }),
    },
    {
      method: "GET",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/threads\/([0-9]+)\/activity$/,
      auth: "ui",
      handle: withReview(async (id, { params }) => {
        const thread = parseThreadN(Number(params[1]));
        return thread === null ? usage("Invalid thread number.") : service.activity(id, thread);
      }),
    },
    {
      method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/session\/([a-f0-9]{64})$/, auth: "ui",
      handle: withReview((id, { params }) => service.session(id, params[1]!)),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/session\/([a-f0-9]{64}|[0-9]{1,10})\/control$/, auth: "ui",
      handle: withReview(async (id, { params, body }) => {
        const key = params[1]!.length === 64 ? params[1]! : parseThreadN(Number(params[1]));
        if (key === null) return usage("Invalid session.");
        const action = parseBody(sessionControlShape, body);
        return action.ok ? service.control(id, key, action.data) : action;
      }),
    },
    { method: "GET", path: /^\/v1\/ui\/reviews\/([^/]+)\/journal$/, auth: "ui", handle: withReview(async (id, { query }) => {
      if (!query.has("before")) return service.journal(id);
      const [before, extra] = query.getAll("before");
      if (!before || extra !== undefined || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))) {
        return usage("Provide one valid event number.");
      }
      return service.journal(id, Number(before));
    }) },
    { method: "DELETE", path: /^\/v1\/ui\/reviews\/([^/]+)$/, auth: "ui", handle: withReview((id) => service.deleteReview(id)) },
    {
      method: "GET",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/items\/([^/]+)$/,
      auth: "ui",
      handle: withReview(async (id, { params }) => {
        const item = parseItemId(decodeSegment(params[1] ?? "") ?? "");
        if (item === null) return usage(`"${params[1]}" is not an item id`);
        const view = await service.item(id, item);
        // An item the window opened is never reworded in this session.
        if (view.ok) service.adaptSeen(id, item);
        return view;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/adapt$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ insight: z.int().nonnegative(), open: itemId.nullable() }), body);
        return parsed.ok ? service.adaptWriting(id, parsed.data.insight, parsed.data.open) : parsed;
      }),
    },
    {
      method: "POST", path: /^\/v1\/ui\/reviews\/([^/]+)\/adapt\/dismiss$/, auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(z.strictObject({ item: itemId }), body);
        return parsed.ok ? service.adaptDismiss(id, parsed.data.item) : parsed;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/items\/([^/]+)\/open-editor$/,
      auth: "ui",
      handle: withReview(async (id, { params }) => {
        const item = parseItemId(decodeSegment(params[1] ?? "") ?? "");
        if (item === null) return usage(`"${params[1]}" is not an item id`);
        const target = await service.editorFiles(id, item);
        return target.ok ? options.openEditor(target.data.folder, target.data.files) : target;
      }),
    },
    {
      method: "GET",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/workspace$/,
      auth: "ui",
      handle: withReview(async (id) => service.workspace(id)),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/workspace$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const parsed = parseBody(workspaceMark, body);
        return parsed.ok ? service.mark(id, parsed.data) : parsed;
      }),
    },
    {
      method: "GET",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/diff$/,
      auth: "ui",
      handle: withReview(async (id, { query }) => {
        const path = query.get("path");
        if (path === null || path === "") return usage("path is required");
        const rawThread = query.get("thread");
        const thread = rawThread === null ? null : parseThreadN(Number(rawThread));
        if (rawThread !== null && thread === null) return usage(`"${rawThread}" is not a thread number`);
        return service.diff(id, path, thread, query.get("context") === "file");
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/actions$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const action = parseAction(body);
        return action.ok ? service.act(id, action.data) : action;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/dives$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const from = parseBody(diveFrom, body);
        return from.ok ? service.startDive(id, from.data) : from;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/chains$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const from = parseBody(chainFrom, body);
        return from.ok ? service.startChain(id, from.data, "request") : from;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/asks$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const from = parseBody(chainFrom, body);
        return from.ok ? service.startChain(id, from.data, "ask") : from;
      }),
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/reviews\/([^/]+)\/discuss$/,
      auth: "ui",
      handle: withReview(async (id, { body }) => {
        const from = parseBody(chainFrom, body);
        return from.ok ? service.startChain(id, from.data, "discuss") : from;
      }),
    },
    { method: "GET", path: /^\/v1\/ui\/blobs\/([^/]+)$/, auth: "ui", handle: readBlob },
    {
      method: "GET",
      path: /^\/v1\/ui\/repo$/,
      auth: "ui",
      handle: async ({ query }) => {
        const path = query.get("path");
        return path === null || path.trim() === "" ? usage("path is required") : service.repo(path.trim());
      },
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/pick-folder$/,
      auth: "ui",
      handle: async () => {
        const pick = options.pickFolder;
        if (pick === null) return { ok: false, error: { code: "unavailable", message: "Only the app's window can open a folder dialog. Paste the folder's path instead." } };
        return { ok: true, data: { path: await pick() } };
      },
    },
    { method: "GET", path: /^\/v1\/ui\/projects$/, auth: "ui", handle: async () => service.projects() },
    {
      method: "POST", path: /^\/v1\/ui\/projects$/, auth: "ui",
      handle: async ({ body }) => {
        const input = parseBody(saveProject, body);
        return input.ok ? service.saveProject(input.data) : input;
      },
    },
    { method: "GET", path: /^\/v1\/ui\/projects\/setup$/, auth: "ui", handle: async () => service.setupModel() },
    {
      method: "POST", path: /^\/v1\/ui\/projects\/setup$/, auth: "ui",
      handle: async ({ body }) => {
        const input = parseBody(suggestSetup, body);
        return input.ok ? service.suggestSetup(input.data.path) : input;
      },
    },
    { method: "GET", path: /^\/v1\/ui\/projects\/setup\/([0-9a-f]{32})$/, auth: "ui", handle: async ({ params }) => service.readSetup(params[0]!) },
    { method: "DELETE", path: /^\/v1\/ui\/projects\/setup\/([0-9a-f]{32})$/, auth: "ui", handle: async ({ params }) => service.cancelSetup(params[0]!) },
    { method: "GET", path: /^\/v1\/ui\/prefs$/, auth: "ui", handle: async () => service.prefs() },
    {
      method: "POST",
      path: /^\/v1\/ui\/prefs$/,
      auth: "ui",
      handle: async ({ body }) => {
        const patch = parseBody(uiPrefsPatch, body);
        if (!patch.ok) return patch;
        const saved = service.setPrefs(patch.data);
        if (saved.ok && patch.data.settings !== undefined) options.onSettings?.(saved.data.settings);
        return saved;
      },
    },
    {
      method: "GET",
      path: /^\/v1\/ui\/about$/,
      auth: "ui",
      handle: async () => {
        const skill = options.skill ?? null;
        const about: AppAbout = {
          ...(service.privateRuntime ? { privateRuntime: true } : {}),
          version: options.version,
          platform: process.platform,
          home: options.home,
          cli: options.cli,
          skill: skill === null ? null : { target: skill.target, backups: skill.backups },
        };
        return { ok: true, data: about };
      },
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/skill\/install$/,
      auth: "ui",
      handle: async () => {
        const skill = options.skill ?? null;
        if (skill === null) return { ok: false, error: { code: "unavailable", message: "Only the app on your own home manages the agent skill." } };
        try {
          return { ok: true, data: skill.install() };
        } catch (e) {
          return { ok: false, error: { code: "unavailable", message: `The skill didn't install: ${e instanceof Error ? e.message : String(e)}` } };
        }
      },
    },
    { method: "GET", path: /^\/v1\/ui\/update$/, auth: "ui", handle: async () => ({ ok: true, data: updates.state() }) },
    {
      method: "POST",
      path: /^\/v1\/ui\/update\/install$/,
      auth: "ui",
      handle: async () =>
        updates.install()
          ? { ok: true, data: updates.state() }
          : { ok: false, error: { code: "invalid_action", message: "There's no downloaded update to install." } },
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/update\/check$/,
      auth: "ui",
      handle: async () => {
        if (updates.check()) return { ok: true, data: updates.state() };
        const state = updates.state();
        const message = state.kind === "off" ? state.reason : "Review Assistant is already checking for, downloading or installing an update.";
        return { ok: false, error: { code: "invalid_action", message } };
      },
    },
    {
      method: "POST",
      path: /^\/v1\/ui\/update\/download$/,
      auth: "ui",
      handle: async () =>
        updates.download()
          ? { ok: true, data: updates.state() }
          : { ok: false, error: { code: "invalid_action", message: "There's no update waiting to download." } },
    },
    { method: "GET", path: /^\/health$/, auth: "none", handle: async () => ({ ok: true, data: { pid: process.pid, version: options.version } }) },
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

  const allowedHosts = () => [`127.0.0.1:${port()}`, `localhost:${port()}`];

  const authorized = (req: IncomingMessage, auth: Auth): boolean => {
    if (auth === "none") return true;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    return sameToken(token, auth === "agent" ? options.agentToken : options.uiToken);
  };

  const eventData = (event: ReviewsEvent): object => {
    switch (event.kind) {
      case "review":
        return { review: event.review };
      case "worktree":
        return { thread: event.thread };
      case "reviews":
        return {};
      default:
        return event satisfies never;
    }
  };

  const openEvents = (req: IncomingMessage, res: ServerResponse) => {
    // The window reopens its stream as soon as one ends, and one that opens during shutdown would hold the server open.
    if (closing) {
      res.writeHead(503, { connection: "close" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": connected\n\n");
    streams.add(res);
    const unsubscribe = service.subscribe((event) => res.write(`event: ${event.kind}\ndata: ${JSON.stringify(eventData(event))}\n\n`));
    const unsubscribeUpdates = updates.subscribe((state) => res.write(`event: update\ndata: ${JSON.stringify(state)}\n\n`));
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeUpdates();
      streams.delete(res);
    });
  };

  async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.headers.upgrade !== undefined) return refuse(res, "upgrades are refused");
      if (!allowedHosts().includes(req.headers.host ?? "")) return refuse(res, "unexpected Host header");
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedHosts().some((h) => origin === `http://${h}`)) return refuse(res, "cross-origin requests are refused");

      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (req.method === "GET" && url.pathname === "/v1/ui/events") {
        return authorized(req, "ui") ? openEvents(req, res) : refuse(res, "a UI token is required");
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname.startsWith("/assets/"))) return serveRenderer(res, url.pathname);
      if (req.method === "GET" && url.pathname === PANE_PAGE) return sendPage(res, "text/html; charset=utf-8", Buffer.from(PANE_DOCUMENT), "no-store");

      for (const route of routes) {
        const match = route.path.exec(url.pathname);
        if (match === null || route.method !== req.method) continue;
        if (!authorized(req, route.auth)) return refuse(res, `${route.auth === "agent" ? "an agent" : "a UI"} token is required`);
        const body = route.method !== "POST" ? undefined : route.raw === true ? await readBytes(req, MAX_BLOB_BYTES) : await readJson(req);
        if (body instanceof BodyError) return send(res, usage(body.message));
        const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        const result = await route.handle({ params: match.slice(1), query: url.searchParams, body, contentType });
        return isBytes(result) ? sendBytes(res, result) : send(res, result);
      }
      send(res, usage(`no route ${req.method} ${url.pathname}`));
    } catch (e) {
      send(res, { ok: false, error: { code: "internal", message: e instanceof Error ? e.message : String(e) } });
    }
  }

  return {
    listener: (req: IncomingMessage, res: ServerResponse) => void listener(req, res),
    closeStreams: () => {
      closing = true;
      for (const res of streams) res.end();
      streams.clear();
    },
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

class BodyError extends Error {}

async function readBytes(req: IncomingMessage, max: number): Promise<Buffer | BodyError> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return new BodyError(`the request body is over ${Math.floor(max / 1024 / 1024)} MB`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const bytes = await readBytes(req, MAX_BODY_BYTES);
  if (bytes instanceof BodyError) return bytes;
  const text = bytes.toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return new BodyError("the request body is not JSON");
  }
}
