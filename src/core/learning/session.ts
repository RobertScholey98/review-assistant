/**
 * One read-only run on the private provider: how it starts, when it is over, and what it said. Questions and Learn share
 * it. Every session here is started read-only with no worktree, so nothing it is told can make it write.
 */
import { QUIET_POLLS, runState } from "../machines";
import type { ProjectRow } from "../store";
import { reason, type ReviewSummary, type StartInput, type StartResult, type T3Reading, type ThreadId } from "../types";
import type { FinalAnswer, PrivateRole, PrivateSessions, PrivateStart } from "./types";

type Starter = (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;

export async function startReadOnly(
  sessions: PrivateSessions,
  start: Starter,
  review: ReviewSummary,
  project: ProjectRow,
  role: PrivateRole,
  words: { readonly title: string; readonly message: string; readonly chain?: import("../types").ChainN; readonly learn?: number },
): Promise<StartResult> {
  const agent = sessions.agent(role, review.id);
  if (!agent.ok) return { kind: "failed", error: agent.error.message };
  const { title, message, ...origin } = words;
  const input: PrivateStart = { title, message, source: { role, ...origin }, worktree: null, agent: { ...agent.data, access: "read-only" } };
  return start(review, project, input).catch((e: unknown): StartResult => ({ kind: "failed", error: reason(e) }));
}

export type RunStand = "working" | "blocked" | "ended" | "stopped" | "lost";

/**
 * How the run that owes an answer stands. `before` is the newest run the thread had when the words were sent, null for a
 * new thread, so an idle thread that still shows that run has not begun on them. It reads stopped once it has shown none
 * for `QUIET_POLLS` readings.
 */
export function runStand(t3: T3Reading | null, before: string | null): RunStand {
  if (t3 === null || t3.kind === "unreachable") return "working";
  if (t3.kind === "gone") return "lost";
  if (t3.status.pending > 0) return "blocked";
  if (runState(t3.status) !== "idle") return "working";
  if (t3.status.latestRunId !== null && t3.status.latestRunId !== before) return "ended";
  return t3.idlePolls < QUIET_POLLS ? "working" : "stopped";
}

export const NO_ANSWER = "The session ended without an answer.";

/** What an ended run said, or null while the runtime has yet to write it down. It stops waiting after `QUIET_POLLS` readings. */
export async function answerOf(sessions: PrivateSessions, thread: ThreadId, t3: T3Reading | null, review: ReviewSummary["id"]): Promise<FinalAnswer | null> {
  if (t3?.kind !== "ok") return null;
  const answer = await sessions.final(thread, t3.status, review).catch((e: unknown): FinalAnswer => ({ kind: "failed", error: `The session's answer couldn't be read: ${reason(e)}` }));
  if (answer === null) return t3.idlePolls < QUIET_POLLS ? null : { kind: "failed", error: NO_ANSWER };
  return answer.kind === "text" && answer.text.trim() === "" ? { kind: "failed", error: NO_ANSWER } : answer;
}

