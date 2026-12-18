/**
 * `Runs` over the private runtime: the light text model, read-only, in the folder it is given, read by the same watch,
 * stand and answer rules Learn uses.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roundAtRest } from "../machines";
import type { ProjectRow } from "../store";
import type { AskStatus, ReviewId, ReviewSummary, ThreadId } from "../types";
import { answerOf, runStand, type Starter } from "../learning/session";
import type { PrivateSessions, PrivateStart } from "../learning/types";
import { T3Watch, type Watched, type WatchHost } from "../watch";
import type { Runs } from "./types";

export type RunsHost = Omit<WatchHost<AskStatus>, "rests" | "restPolls"> & {
  readonly sessions: PrivateSessions;
  readonly start: Starter;
  readonly found: (review: ReviewId) => { readonly review: ReviewSummary; readonly project: ProjectRow } | null;
  readonly changed: (review: ReviewId) => void;
};

const keyOf = (review: ReviewId, thread: ThreadId) => `adapt:${review}:${thread}`;

export function privateRuns(host: RunsHost): Runs {
  const watch = new T3Watch<AskStatus>({ ...host, rests: roundAtRest, restPolls: 1 });
  const watched = (review: ReviewId, thread: ThreadId): Watched<AskStatus> => ({
    key: keyOf(review, thread),
    thread,
    kind: "ask",
    name: `suggested wording for review ${review}`,
    now: () => (reading) => {
      const stand = runStand(reading, null);
      return { kind: stand === "ended" ? "working" : stand } as AskStatus;
    },
    link: () => false,
    changed: () => host.changed(review),
  });
  return {
    async start(id, { title, message, cwd }) {
      const found = host.found(id);
      if (found === null) return { kind: "failed", error: "The review is gone." };
      // `suggest` is the light text model. Access is read-only whatever the role's choice says.
      const agent = host.sessions.agent("suggest", id);
      if (!agent.ok) return { kind: "failed", error: agent.error.message };
      const input: PrivateStart = { title, message, cwd, worktree: null, source: { role: "suggest" }, agent: { ...agent.data, access: "read-only" } };
      const started = await host.start(found.review, found.project, input);
      if (started.kind === "started") watch.readNow(watched(id, started.thread));
      return started;
    },
    async outcome(review, thread) {
      const reading = watch.reading(keyOf(review, thread));
      const stand = runStand(reading, null);
      if (stand === "lost") return { kind: "failed", error: "The session is gone." };
      if (stand === "stopped") return { kind: "failed", error: "The session ended without an answer." };
      if (stand !== "ended") return { kind: "working" };
      const answer = await answerOf(host.sessions, thread, reading, review);
      if (answer === null) return { kind: "working" };
      watch.drop(keyOf(review, thread));
      return answer;
    },
    async stop(review, thread) {
      watch.drop(keyOf(review, thread));
      await host.sessions.stop?.(review, thread);
    },
    poll: (work) => watch.poll(() => work.map(({ review, thread }) => watched(review, thread))),
  };
}

/** A new empty folder under the system's temporary folder: no checkout, no committed files, nothing to obey. */
export async function emptyFolder(): Promise<{ readonly path: string; readonly remove: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "review-adapt-"));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
}
