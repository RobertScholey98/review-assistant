/**
 * One read-only run on the private provider: what it reads, how it starts, when it is over, and what it said. Questions
 * and Learn share it. Every session here is started read-only with no worktree, in a copy of the committed files, so
 * its file tools cannot change the project. Chat can also receive files the reviewer explicitly attaches.
 */
import { QUIET_POLLS, runState } from "../machines";
import type { ProjectRow } from "../store";
import { fail, reason, type ChainAnchor, type GitState, type ItemContent, type Result, type ReviewSummary, type StartInput, type StartResult, type T3Reading, type ThreadId } from "../types";
import { pathsIn } from "./sourceRules";
import type { Delivered, FinalAnswer, Origin, PrivateRole, PrivateSessions, PrivateStart, Source, SourceRequest } from "./types";

/** How a host starts a session. `cwd` is the host's to choose only where none is given, as a writer's is. */
export type Starter = (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd"> & { readonly cwd?: string }) => Promise<StartResult>;

const NO_SOURCE = "The app can't give a session the committed files, so nothing was asked. Restart Review Assistant and try again.";

/** What a question is about, for the files it must be given. */
export type Concern = {
  readonly about: ChainAnchor;
  readonly origin: Origin | null;
  readonly item: ItemContent<unknown> | null;
  /** Files known by their whole path, such as those a document cites. */
  readonly files: readonly string[];
  /** The words of the question and the conversation, which may name more. */
  readonly words: readonly string[];
  /** The commits earlier answers were given at, the newest first. */
  readonly commits: readonly (string | null)[];
};

/** The committed files a session answers from. It fails with what to show the user, and then nothing may be started. */
export async function sourceFor(sessions: PrivateSessions, project: ProjectRow, git: GitState, concern: Concern): Promise<Result<Source>> {
  if (git.kind !== "ok") return fail("unavailable", git.reason);
  if (sessions.source === undefined) return fail("unavailable", NO_SOURCE);
  const { about, origin, item, files, words, commits } = concern;
  const wanted = [...new Set([...(about.kind === "diff" ? [about.diff.file] : []), ...files, ...[...words, origin?.excerpt ?? ""].flatMap(pathsIn), ...(item?.files ?? [])])];
  const earlier = [...new Set([origin?.tip ?? null, ...commits])].flatMap((commit) => (commit === null ? [] : [{ commit, paths: wanted }]));
  const request: SourceRequest = { repo: project.repoPath, base: git.mergeBase, tip: git.tipSha, wanted, earlier };
  return sessions.source(request).catch((e: unknown) => fail("unavailable", `The committed files couldn't be prepared: ${reason(e)}`));
}
export const deliveredOf = ({ tip, base, partial }: Source): Delivered => ({ tip, base, partial });

export async function startReadOnly(
  sessions: PrivateSessions,
  start: Starter,
  review: ReviewSummary,
  project: ProjectRow,
  role: PrivateRole,
  source: Source,
  words: { readonly title: string; readonly message: string; readonly chain?: import("../types").ChainN; readonly learn?: number;
    model?: import("./chat").ChatModel; attachments?: StartInput["attachments"] },
): Promise<StartResult> {
  const { title, message, model, attachments, ...origin } = words;
  const agent = model ? { ok: true as const, data: model } : sessions.agent(role, review.id);
  if (!agent.ok) return { kind: "failed", error: agent.error.message };
  const input: PrivateStart = { title, message, ...(attachments?.length ? { attachments } : {}), source: { role, ...origin }, cwd: source.cwd, worktree: null, agent: { ...agent.data, access: "read-only" } };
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
