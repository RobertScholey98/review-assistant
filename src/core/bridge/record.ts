import { z } from "zod";
import type { ThreadStatus } from "../types";
import { carriedOn, EVENT_KINDS, readAnswer, safeText, type ControllableActivity, type SessionEvent } from "./session";

/**
 * What the runtime last confirmed of a private session, kept so that the window can tell a finished session from one it
 * can't reach, also after a restart. It is evidence and never something to act on: it holds states, times and counts, and
 * no message, command, output, title, request id or prompt.
 */

const STATES = ["working", "waiting", "finished", "unconfirmed"] as const;
const OUTCOMES = ["open", "completed", "failed", "stopped", "cancelled", "undone", "unknown"] as const;
const ACTIVITY = ["full", "limited", "unsupported", "unread"] as const;
const EVENTS = 8;
const ERROR = 300;

const recordShape = z.strictObject({
  at: z.string().max(40),
  state: z.enum(STATES),
  status: z.string().max(81),
  pending: z.number().int().nonnegative(),
  activity: z.enum(ACTIVITY),
  run: z.strictObject({ id: z.string().min(1).max(2000), status: z.string().max(81), outcome: z.enum(OUTCOMES), answered: z.boolean() }).nullable(),
  error: z.string().max(ERROR + 1).nullable(),
  events: z.array(z.strictObject({ position: z.number().int().nullable(), kind: z.enum(EVENT_KINDS), status: z.string().max(81), at: z.string().max(40) })).max(EVENTS),
});
const storedShape = z.strictObject({ for: z.string().nullable(), record: recordShape });

export type SessionRecord = {
  /** When the app asked for the reading that says this, by its own clock. */
  readonly at: string;
  /** `waiting` is for the user. `unconfirmed` is a session that stopped, or is gone, without the runtime saying how its run ended. */
  readonly state: (typeof STATES)[number];
  /** The runtime's own word for the session. */
  readonly status: string;
  /** How many requests waited on the user then. Only a live reading can say which, and whether they still do. */
  readonly pending: number;
  /** `limited` activity has messages alone, without runs, requests or events. `unread` is activity nobody has read yet. */
  readonly activity: (typeof ACTIVITY)[number];
  /** The run that has the session's last message, or the one that carried on from it. `answered` says it left a final text. */
  readonly run: { readonly id: string; readonly status: string; readonly outcome: (typeof OUTCOMES)[number]; readonly answered: boolean } | null;
  readonly error: string | null;
  /** The run's newest events, oldest first. `position` counts up along the session. */
  readonly events: readonly { readonly position: number | null; readonly kind: SessionEvent["kind"]; readonly status: string; readonly at: string }[];
};

/**
 * The record as the window gets it. `connection` is how this process last fared with the runtime, and says nothing of the
 * session: `unread` until it asks. A session that is `offline` and `finished` did finish.
 */
export type SessionLast = SessionRecord & { readonly connection: "connected" | "offline" | "unread" };

/** A record belongs to the run the app was given for the session's last message, and says nothing of any other. */
export type StoredRecord = { readonly for: string | null; readonly record: SessionRecord };
/** A record this version can read. Any other is dropped, since a guess is worse than none. */
export function readStored(value: unknown): StoredRecord | null {
  const parsed = storedShape.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** T3's words for a thread with nothing left to run. `waiting`, for work in the background, has no active run either, and may still write. */
const ENDED = new Set(["idle", "completed", "failed", "error", "interrupted", "stopped", "cancelled", "rolled_back"]);
export const ended = (status: Pick<ThreadStatus, "status" | "activeRunId" | "pending" | "background">) =>
  status.activeRunId === null && status.pending === 0 && !status.background && ENDED.has(status.status);

const OUTCOME: Record<string, (typeof OUTCOMES)[number]> = {
  completed: "completed", failed: "failed", error: "failed", interrupted: "stopped", stopped: "stopped", cancelled: "cancelled", rolled_back: "undone",
};
const word = (text: string) => safeText(text, 80);
const runOf = (id: string | null, status: string, outcome: (typeof OUTCOMES)[number], answered = false): SessionRecord["run"] =>
  id === null || id.length > 2000 ? null : { id, status: word(status), outcome, answered };

/** The runtime took a message. Nothing an earlier run left counts for this one. */
export const accepted = (run: string | null, at: string, activity: SessionRecord["activity"]): SessionRecord =>
  ({ at, state: "working", status: "starting", pending: 0, activity, run: runOf(run, "starting", "open"), error: null, events: [] });

/** A status reading, and what the app made of it. The status is the newest run's, so it tells how `run` ended only when that is the newest. */
export function fromStatus(previous: SessionRecord, status: ThreadStatus, state: SessionRecord["state"], run: string | null, at: string): SessionRecord {
  const over = state === "finished" || state === "unconfirmed";
  const told = state === "finished" && status.latestRunId === run ? OUTCOME[status.status] ?? "unknown" : "unknown";
  const known = previous.state === state && over ? previous.run : null;
  return {
    ...previous, at, state, status: word(status.status), pending: status.pending,
    run: known ?? runOf(run, status.status, over ? told : "open"), error: over ? previous.error : null,
  };
}

/** A reading of the session's activity. It confirms an end only for the very run, and a cancelled run may yet be carried on. */
export function fromActivity(previous: SessionRecord, read: ControllableActivity, run: string | null, at: string): SessionRecord {
  const { thread, session } = read;
  const base = { ...previous, at, status: word(thread.status), pending: thread.pendingRequestCount };
  if (session === undefined) return { ...base, activity: "limited" };
  const found = run === null ? undefined : carriedOn(session.runs, run);
  const answer = run === null ? null : readAnswer(read, run);
  const said = answer?.ok ? answer.data : undefined;
  const working = said === null || !ended({ status: thread.status, activeRunId: session.activeRun, pending: 0 });
  const over = said?.kind === "text" || (said?.kind === "failed" && !said.mayResume && found?.status !== "cancelled");
  const state = thread.pendingRequestCount > 0 ? "waiting" : working ? "working" : previous.state === "finished" || over ? "finished" : "unconfirmed";
  return {
    ...base, state, activity: "full",
    run: found ? runOf(found.id, found.status, OUTCOME[found.status] ?? "open", !!found.answer?.trim()) : working ? runOf(run, thread.status, "open") : previous.run ?? runOf(run, "unknown", "unknown"),
    error: said?.kind === "failed" ? safeText(said.error, ERROR) : null,
    events: session.events.filter((e) => e.run === (found?.id ?? run)).slice(-EVENTS)
      .map((e) => ({ position: e.position ?? null, kind: e.kind, status: word(e.status), at: e.at.slice(0, 40) })),
  };
}

/** The runtime has no such session any more. A confirmed end stands. */
export const gone = (previous: SessionRecord): SessionRecord => previous.state === "finished" ? previous : { ...previous, state: "unconfirmed", pending: 0 };

/** Whether two records say the same, whenever it was said. */
export const same = (a: SessionRecord, b: SessionRecord) => JSON.stringify({ ...a, at: "" }) === JSON.stringify({ ...b, at: "" });
