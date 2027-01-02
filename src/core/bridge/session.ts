import { EFFORT, MODEL } from "./models";
import { z } from "zod";
import { fail, ok, type Result, type SessionActivity } from "../types";

/** What the private runtime lets a person choose about a session, see about it and do to it. */

export const PROVIDERS = ["codex", "claudeAgent"] as const;
export const ACCESS = ["read-only", "ask", "write"] as const;
export type Provider = (typeof PROVIDERS)[number];
export type Effort = string;
/**
 * `read-only` reads files and nothing else: the runtime withholds writing, MCP and delegation tools. `ask` puts each
 * command and edit to the person. `write` works unattended with full access, as every session did before this existed.
 */
export type Access = (typeof ACCESS)[number];

export type AgentOptions = {
  readonly provider: Provider;
  readonly model: string;
  readonly effort: Effort;
  /** Left out, the session gets the project's default, which is full access. */
  readonly access?: Access;
};

export { MODEL };
export const agentOptionsShape: z.ZodType<AgentOptions> = z.strictObject({
  provider: z.enum(PROVIDERS),
  model: z.string().regex(MODEL, "is not a model name"),
  effort: z.string().regex(EFFORT, "is not an effort id"),
  access: z.enum(ACCESS).optional(),
});

export const RUNTIME_MODE: Record<Access, string> = { "read-only": "read-only", ask: "approval-required", write: "full-access" };

// The runtime builds its ids from the provider's, nested and escaped.
const id = z.string().min(1).max(2000);
export const sessionControlShape = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve_once"), request: id }),
  z.strictObject({ action: z.literal("deny"), request: id }),
  z.strictObject({ action: z.literal("answer"), request: id, answers: z.record(id, z.union([z.string().max(20_000), z.array(z.string().max(2000)).max(50)])) }),
  z.strictObject({ action: z.literal("interrupt"), run: id }),
]);
/** Each names the request or run the person was looking at, so a late click never lands on a newer one. */
export type SessionControl = z.infer<typeof sessionControlShape>;
export type DisplayedControl=Extract<SessionControl,{action:"interrupt"}> |
  (Exclude<SessionControl,{action:"interrupt"}> & {expected:string});

export type ControlAck =
  /** The runtime saved the decision for the agent. A delivery failure shows up later as a failed run. */
  | { readonly action: "approve_once" | "deny" | "answer"; readonly request: string; readonly status: "recorded" }
  /** `stopped` once the run has ended; `stopping` when the provider has not confirmed it yet. */
  | { readonly action: "interrupt"; readonly run: string; readonly status: "stopped" | "stopping" };

/** A reviewer action and its receipt, separate from what the provider subsequently did. */
export type ControlReceipt = {
  readonly automatic?: true;
  readonly at: string;
  readonly run: string | null;
  readonly kind: SessionRequest["kind"] | null;
  readonly action: SessionControl["action"];
  readonly outcome: ControlAck["status"] | "refused" | "unconfirmed";
};

export type SessionQuestion = {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description: string; readonly value: string }[];
  readonly multiple: boolean;
  /** Whether typed text is accepted as well as the options. */
  readonly custom: boolean;
  readonly required: boolean;
};

export type SessionRequest = {
  readonly expected?:string;
  readonly topics?:readonly number[];
  readonly id: string;
  readonly run: string | null;
  readonly kind: "command" | "file_change" | "file_read" | "permission" | "question" | "other";
  readonly at: string;
  /** False when the session that asked is gone, so controls should be off. */
  readonly answerable: boolean;
  /** What the agent wants to do, cut short and with credentials removed. Show it as plain text. */
  readonly summary: string | null;
  /** `summary` is not all of what the agent wants to do: some of it was cut off, hidden or never said. */
  readonly partial?: true;
  readonly reason: string | null;
  readonly questions: readonly SessionQuestion[];
};

export const EVENT_KINDS = [
  "user", "agent", "reasoning", "command", "file_change", "search", "tool", "plan", "approval", "question", "subagent", "stopped", "error", "other",
] as const;
export type SessionEvent = {
  readonly id: string;
  /** Counts up along the session, so a reader can tell whether it has seen an event. */
  readonly position?: number;
  readonly run: string | null;
  readonly kind: (typeof EVENT_KINDS)[number];
  readonly status: string;
  readonly at: string;
};

export type SessionRun = {
  /** Null marks a new turn. Older runtimes omit both restart fields. */
  readonly restartOf?: string | null;
  readonly restartPending?: boolean;
  readonly id: string;
  readonly status: string;
  /** The model the provider says it used, when that is not the one asked for. */
  readonly reroutedTo: string | null;
  /** The agent's last message, only once the run has completed. */
  readonly answer: string | null;
};

export type SessionState = {
  /** What the runtime has in effect, not what was asked for. */
  readonly agent: { readonly provider: string; readonly model: string; readonly effort: string | null; readonly access: Access | "other"; readonly runtimeMode: string };
  readonly activeRun: string | null;
  /** Newest first, ten at most. */
  readonly runs: readonly SessionRun[];
  readonly requests: readonly SessionRequest[];
  /** Oldest first, fifty at most. Kinds and states only: no commands, output or arguments. */
  readonly events: readonly SessionEvent[];
};

export type ControllableActivity = SessionActivity & { readonly session?: SessionState };

const SECRETS: readonly [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [hidden]"],
  [/\b(?:sk|pk|ghp|gho|ghs|github_pat|glpat|xox[a-z]|npm|AKIA|AIza)[-_]?[A-Za-z0-9_-]{12,}/g, "[hidden]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, "[hidden]"],
  [/((?:api[-_]?key|token|secret|password|passwd|authorization)["']?\s*[=:]\s*["']?)(?!\[hidden|Bearer|Basic)[^\s"'&]{4,}/gi, "$1[hidden]"],
  [/(\/\/[^\s/:@]+:)[^\s/@]+@/g, "$1[hidden]@"],
];
/** Text from a provider or command, made fit to show: no credentials or control characters, and a bounded length. */
export function safeText(text: string, max = 1000): string {
  // eslint-disable-next-line no-control-regex
  let clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, "");
  for (const [pattern, replacement] of SECRETS) clean = clean.replace(pattern, replacement);
  clean = clean.trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const question = z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string(), value: z.string().optional() })),
  multiSelect: z.boolean().optional(),
  allowCustomAnswer: z.boolean().optional(),
  required: z.boolean().optional(),
});

/** `thread show --json --session`, as the private runtime prints it. */
export const shownShape = z.object({
  thread: z.object({
    status: z.string(),
    model: z.string(),
    providerInstanceId: z.string(),
    pendingRequestCount: z.number().int().nonnegative(),
    runtimeMode: z.string().optional(),
    activeRunId: z.string().nullish(),
  }),
  messages: z.array(z.object({ role: z.enum(["user", "assistant", "system"]), runId: z.string().nullish(), text: z.string() })).max(20),
  error: z.string().nullable().default(null),
  modelSelection: z.object({ options: z.array(z.object({ id: z.string(), value: z.union([z.string(), z.boolean()]) })).optional() }).optional(),
  runs: z.array(z.object({
    runId: z.string(), status: z.string(), model: z.string(), executedModel: z.string().nullish(),
    restartContinuationOfRunId: z.string().nullish(), restartContinuationPending: z.boolean().optional(),
  })).max(10).optional(),
  events: z.array(z.object({ itemId: z.string(), position: z.number().int().optional(), runId: z.string().nullable(), type: z.string(), status: z.string(), updatedAt: z.string() })).max(50).optional(),
  requests: z
    .array(
      z.object({
        requestId: z.string(),
        runId: z.string().nullable(),
        kind: z.string(),
        createdAt: z.string(),
        answerable: z.boolean(),
        prompt: z.string().nullable(),
        reason: z.string().nullable(),
        app: z.string().nullable(),
        questions: z.array(question),
      }),
    )
    .optional(),
});

const EVENT_KIND: Record<string, SessionEvent["kind"]> = {
  user_message: "user",
  assistant_message: "agent",
  reasoning: "reasoning",
  command_execution: "command",
  file_change: "file_change",
  file_search: "search",
  web_search: "search",
  dynamic_tool: "tool",
  proposed_plan: "plan",
  todo_list: "plan",
  approval_request: "approval",
  user_input_request: "question",
  subagent: "subagent",
  run_interrupt_request: "stopped",
  run_interrupt_result: "stopped",
  error: "error",
};

const REQUEST_KIND: Record<string, SessionRequest["kind"]> = {
  command: "command",
  "file-change": "file_change",
  "file-read": "file_read",
  permission: "permission",
  user_input: "question",
};

/**
 * Whether the summary of a request is the whole of what would be done. An app's name is all there is to a request for
 * it, and says nothing of a command. A question is answered and never allowed, and its words come whole beside it.
 */
function showsAll({ prompt, app, kind }: { readonly prompt: string | null; readonly app: string | null; readonly kind: string }): boolean {
  const asks = REQUEST_KIND[kind];
  if (asks === "question") return true;
  if (prompt === null) return app !== null && asks === "permission";
  return safeText(prompt) === prompt.replace(/\r\n/g, "\n").trim();
}

export function readActivity(shown: z.infer<typeof shownShape>): ControllableActivity {
  const { thread, messages, runs, events, requests } = shown;
  const activity: SessionActivity = {
    thread: { status: thread.status, model: thread.model, providerInstanceId: thread.providerInstanceId, pendingRequestCount: thread.pendingRequestCount },
    messages: messages.map(({ role, text }) => ({ role, text })),
    error: shown.error === null ? null : safeText(shown.error),
  };
  if (runs === undefined || events === undefined || requests === undefined || thread.runtimeMode === undefined) return activity;
  const effort = shown.modelSelection?.options?.find(({ id }) => id === "effort" || id === "reasoningEffort")?.value;
  const access = ACCESS.find((name) => RUNTIME_MODE[name] === thread.runtimeMode) ?? "other";
  return {
    ...activity,
    session: {
      agent: { provider: thread.providerInstanceId, model: thread.model, effort: typeof effort === "string" ? effort : null, access, runtimeMode: thread.runtimeMode },
      activeRun: thread.activeRunId ?? null,
      runs: runs.map((run) => ({
        id: run.runId,
        status: run.status,
        ...(run.restartContinuationOfRunId !== undefined && { restartOf: run.restartContinuationOfRunId }),
        ...(run.restartContinuationPending !== undefined && { restartPending: run.restartContinuationPending }),
        reroutedTo:
          // A provider may add a release date to the name it was given.
          run.executedModel && !run.executedModel.startsWith(run.model) ? run.executedModel : null,
        answer: run.status === "completed" ? (messages.findLast((m) => m.role === "assistant" && m.runId === run.runId)?.text ?? null) : null,
      })),
      requests: requests.map((r) => ({
        ...(showsAll(r) ? {} : { partial: true as const }),
        id: r.requestId,
        run: r.runId,
        kind: REQUEST_KIND[r.kind] ?? "other",
        at: r.createdAt,
        answerable: r.answerable,
        summary: r.prompt === null ? r.app : safeText(r.prompt),
        reason: r.reason === null ? null : safeText(r.reason, 500),
        questions: r.questions.map((q) => ({
          id: q.id,
          header: q.header,
          question: q.question,
          options: q.options.map((o) => ({ label: o.label, description: o.description, value: o.value ?? o.label })),
          multiple: q.multiSelect === true,
          custom: q.allowCustomAnswer !== false,
          required: q.required !== false,
        })),
      })),
      events: events.map((e) => ({ id: e.itemId, ...(e.position === undefined ? {} : { position: e.position }), run: e.runId, kind: EVENT_KIND[e.type] ?? "other", status: e.status, at: e.updatedAt })),
    },
  };
}

/**
 * How a run came out: the agent's last message alone, or why there is none. With `mayResume` the runtime may still start
 * the work again by itself, so the failure doesn't say that the session is over.
 */
export type RunAnswer = { readonly kind: "text"; readonly text: string } | { readonly kind: "failed"; readonly error: string; readonly mayResume?: true };

/** A failed continuation can still resume and write to the same checkout. */
export function runEnded(answer: RunAnswer | null): boolean {
  return answer !== null && !(answer.kind === "failed" && answer.mayResume);
}

const UNANSWERED: Record<string, string> = {
  failed: "The agent failed before it answered.",
  interrupted: "The session was stopped before it answered.",
  cancelled: "The session ended before it answered.",
  rolled_back: "This question was undone.",
};

/** Runs arrive newest first. Follow only this turn's continuation chain, including retries. */
export function carriedOn(runs: readonly SessionRun[], run: string): SessionRun | undefined {
  const at = runs.findIndex(r => r.id === run);
  let current = runs[at];
  if (!current) return;
  for (let i = at - 1; i >= 0; i--) {
    const next = runs[i]!;
    // Old snapshots only identified a continuation by its position after a cancellation.
    if (next.restartOf === current.id || (next.restartOf === undefined && current.status === "cancelled")) current = next;
  }
  return current;
}

/** The answer of one run, or null while it is still under way. A run among the newest ten is found. */
export function readAnswer({ error, session }: ControllableActivity, run: string): Result<RunAnswer | null> {
  const found = session && carriedOn(session.runs, run);
  if (session === undefined || found === undefined) return fail("not_found", "This session has no such recent run.");
  const latest = session.runs[0]?.id === found.id;
  if (found.status === "completed") {
    if (found.answer?.trim()) return ok({ kind: "text", text: found.answer });
    return ok({ kind: "failed", error: latest ? "The agent finished without an answer." : "The agent finished, but its answer is no longer among the session's recent messages." });
  }
  if (found.status === "cancelled" && found.restartPending) return ok(null);
  const unanswered = UNANSWERED[found.status];
  if (unanswered === undefined) return ok(null);
  // The runtime's error is the latest run's. It tries a run that failed to carry on again, up to minutes later.
  const mayResume = found.status === "failed" && (found.restartPending ?? (found.restartOf != null || found.id !== run));
  return ok({ kind: "failed", error: (latest ? error : null) ?? unanswered, ...(mayResume ? { mayResume: true } : {}) });
}

const controlShape = z.union([
  z.object({ requestId: z.string(), status: z.enum(["recorded", "not_found", "stale", "wrong_kind", "invalid_answer"]), message: z.string() }),
  z.object({ runId: z.string(), status: z.enum(["stopped", "requested", "stale", "not_found"]), runStatus: z.string().nullable() }),
]);

/** What `thread control` goes by for a checked input, sent on stdin. */
export const controlMessage = (input: SessionControl): string =>
  JSON.stringify(
    input.action === "interrupt"
      ? { action: input.action, runId: input.run }
      : { action: input.action, requestId: input.request, ...(input.action === "answer" ? { answers: input.answers } : {}) },
  );

/** The runtime's word on a control. Anything but a recorded decision or a stop is a failure, so it can't read as done. */
export function readControl(input: SessionControl, printed: unknown): Result<ControlAck> {
  const parsed = controlShape.safeParse(printed);
  if (!parsed.success) return fail("unavailable", "The private runtime returned an unfamiliar answer.");
  const told = parsed.data;
  if (input.action === "interrupt" && "runId" in told && told.runId === input.run) {
    if (told.status === "not_found") return fail("not_found", "This session has no such run.");
    if (told.status === "stale") return fail("invalid_action", "That run has already ended.");
    return ok({ action: input.action, run: told.runId, status: told.status === "stopped" ? "stopped" : "stopping" });
  }
  if (input.action !== "interrupt" && "requestId" in told && told.requestId === input.request) {
    if (told.status === "recorded") return ok({ action: input.action, request: told.requestId, status: "recorded" });
    return fail(told.status === "not_found" ? "not_found" : told.status === "invalid_answer" ? "usage" : "invalid_action", safeText(told.message));
  }
  return fail("unavailable", "The private runtime answered for something else.");
}
