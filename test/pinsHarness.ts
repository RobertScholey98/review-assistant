import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dbFile } from "../src/server/appData";
import type { ChangeHistory } from "../src/core/history/types";
import type { CommitResult, NewReviewResult, ReviewId } from "../src/core/types";
import { commitFiles, git, tempDir, type TestRepo } from "./helpers";
import { type Ctx, CONSTANTS, PR, RENAME, act, agent, good, itemJson, itemView, manifest, refresh, restarted, rows, ui } from "./httpHarness";

/** The state stored for each commit a review needs kept. */
export const stored = (ctx: Ctx, id: ReviewId): Record<string, string> =>
  Object.fromEntries(rows(ctx, `SELECT sha, state FROM review_pin WHERE review_id = '${id}'`).map((row) => [String(row.sha), String(row.state)]));

/** The pins whose removal is still owed, as `review commit`. */
export const owed = (ctx: Ctx): string[] => rows(ctx, "SELECT review_id, sha FROM review_pin_release ORDER BY review_id, sha").map((row) => `${row.review_id} ${row.sha}`);

export const pinName = (id: string, sha: string): string => `refs/revdoc/${id}/${sha}`;

/** A pin as `pinned` lists it. */
export const pin = (id: string, sha: string): string => `${pinName(id, sha)} ${sha}`;

/** Every ref under `refs/revdoc/` in a repository, as `name commit`, in git's order, which is by name. */
export const pinned = (repo: string): string[] => git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/revdoc/").split("\n").filter(Boolean);

/** Deletes every pin by hand, as the guide tells a user to. */
export function unpin(repo: string): void {
  for (const line of pinned(repo)) git(repo, "update-ref", "-d", line.split(" ")[0]!);
}

/** What the service logged about pins. */
export const said = (ctx: Ctx): string[] => ctx.logged.filter((line) => /\bpins?\b/.test(line));

export const decisions = (ctx: Ctx, id: ReviewId): number => Number(rows(ctx, `SELECT count(*) AS n FROM review_decision WHERE review_id = '${id}'`)[0]?.n);

/** A review of `tip` against `main` with the two items of `seeded`, made from a folder of any repository. */
export async function published(ctx: Ctx, path = ctx.repo.root, tip = "feature"): Promise<ReviewId> {
  const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip, thread: null, path }))).review.id;
  await good(
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
    }),
  );
  return id;
}

/** The file of the approved item that `rewrite` changes. */
export const APP = "src/app.ts";

/**
 * Moves `main` on, rebases the reviewed branch onto it in `checkout`, changes a file the approved item names, and
 * collects garbage with nothing left in a reflog. The branch's old tip is then on no branch.
 */
export function rewrite(repo: TestRepo, checkout: string, beforeCollecting: () => void = () => {}): void {
  commitFiles(repo, "main", repo.sha("main"), { "docs/more.md": "# More\n" });
  git(checkout, "rebase", "-q", "main");
  repo.write(APP, "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n", checkout);
  repo.commit("b is 21 now", checkout);
  beforeCollecting();
  git(repo.root, "reflog", "expire", "--expire=now", "--all");
  git(repo.root, "gc", "-q", "--prune=now");
}

/** What a newly opened service shows of the approval, since `Git` keeps answers by commit. */
export async function reread(ctx: Ctx, id: ReviewId, approvedTip: string) {
  const again = await restarted(ctx);
  await again.server.service.idle();
  await refresh(again, id);
  const item = await itemView(again, id, "app-constants");
  const history = await ui<ChangeHistory>(again, "POST", `/v1/ui/reviews/${id}/history`, { path: APP, since: approvedTip });
  return { again, item, history: history.result };
}

export const approve = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "approve", item: "app-constants" as never });
export const reopen = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "unapprove", item: "app-constants" as never });

/** Writes to the review database while no server has it open. */
export function writeRows(ctx: Ctx, sql: string): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

/**
 * The git commands the pins ran while `run` did, in order. A script ahead of git on the PATH writes each call down and
 * then runs the real git, and a pin's call is known by a setting that only pins pass. It needs a POSIX shell. `first`
 * gives shell commands by git command, which the script runs before a pin's call of it: to kill it, hold it or slow it.
 */
export async function pinCalls(run: () => Promise<unknown>, first: Readonly<Record<string, string>> = {}): Promise<string[]> {
  const path = process.env.PATH ?? "";
  const real = path.split(delimiter).map((dir) => join(dir, "git")).find((file) => existsSync(file));
  if (real === undefined) throw new Error("git isn't on the PATH");
  const dir = tempDir("review-git-");
  const calls = join(dir, "calls");
  const cases = Object.entries(first).map(([command, shell]) => `case "$*" in *core.logAllRefUpdates=false*" ${command} "*) ${shell} ;; esac\n`).join("");
  writeFileSync(join(dir, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\n${cases}exec '${real}' "$@"\n`);
  chmodSync(join(dir, "git"), 0o755);
  process.env.PATH = `${dir}${delimiter}${path}`;
  try {
    await run();
  } finally {
    process.env.PATH = path;
  }
  if (!existsSync(calls)) return [];
  return readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("core.logAllRefUpdates=false")).map((line) => /=false (?:(?:-c \S+|--config-env=\S+) )*(\S+)/.exec(line)?.[1] ?? line);
}
