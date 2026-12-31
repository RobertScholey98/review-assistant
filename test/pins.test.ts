import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeHistory } from "../src/core/history/types";
import type { CommitResult, ImportResult, NewReviewResult, ReviewId } from "../src/core/types";
import { commitFiles, git, sha256, tempDir, until, type TestRepo } from "./helpers";
import { type Ctx, CONSTANTS, RENAME, act, agent, bad, good, itemJson, itemView, manifest, refresh, restarted, seeded, setup, stopServer, ui } from "./httpHarness";
import { approve, decisions, owed, pin, pinCalls, pinName, pinned, published, reopen, said, stored, unpin } from "./pinsHarness";

const APP = "src/app.ts";

/**
 * Moves `main` on, rebases the reviewed branch onto it in `checkout`, changes a file the approved item names, and
 * collects garbage with nothing left in a reflog. The branch's old tip is then on no branch.
 */
function rewrite(repo: TestRepo, checkout: string, beforeCollecting: () => void = () => {}): void {
  commitFiles(repo, "main", repo.sha("main"), { "docs/more.md": "# More\n" });
  git(checkout, "rebase", "-q", "main");
  repo.write(APP, "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n", checkout);
  repo.commit("b is 21 now", checkout);
  beforeCollecting();
  git(repo.root, "reflog", "expire", "--expire=now", "--all");
  git(repo.root, "gc", "-q", "--prune=now");
}

/** What a newly opened service shows of the approval, since `Git` keeps answers by commit. */
async function reread(ctx: Ctx, id: ReviewId, approvedTip: string) {
  const again = await restarted(ctx);
  await again.server.service.idle();
  await refresh(again, id);
  const item = await itemView(again, id, "app-constants");
  const history = await ui<ChangeHistory>(again, "POST", `/v1/ui/reviews/${id}/history`, { path: APP, since: approvedTip });
  return { again, item, history: history.result };
}

describe("a pinned commit outlives its branch", () => {
  it("shows the approved version after a rebase and a garbage collection", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await approve(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, tip)].sort());

    rewrite(ctx.repo, root);
    expect(git(root, "cat-file", "-t", tip)).toBe("commit");
    const { again, item, history } = await reread(ctx, id, tip);
    expect(item.approval.state).toBe("stale");
    expect(item.sinceApproval).toMatchObject({ since: tip, head: ctx.repo.sha("feature"), baseChanged: true });
    expect(item.sinceApproval?.unavailable).toBeUndefined();
    expect(item.sinceApproval?.files.map((file) => file.path)).toEqual([APP]);
    if (!history.ok) throw new Error(history.error.message);
    expect(history.data.from).toBe(tip);
    expect(history.data.diff?.text).toContain("-export const b = 20;");
    expect(history.data.diff?.text).toContain("+export const b = 21;");
    expect(said(again)).toEqual([]);

    // The collection packed the pins into one file, and a delete of the review removes them from it.
    expect(existsSync(join(root, ".git", ...pinName(id, tip).split("/")))).toBe(false);
    await act(again, id, { kind: "settle", settled: true });
    await good(ui(again, "DELETE", `/v1/ui/reviews/${id}`));
    await again.server.service.idle();
    expect(pinned(root)).toEqual([]);
  });

  it("loses that version when the pins are deleted before the collection, and says once that the commit is gone", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await approve(ctx, id);

    rewrite(ctx.repo, root, () => unpin(root));
    expect(() => git(root, "cat-file", "-t", tip)).toThrow();
    const { again, item, history } = await reread(ctx, id, tip);
    expect(item.approval.state).toBe("stale");
    expect(item.sinceApproval).toMatchObject({ since: tip, unavailable: true, files: [] });
    expect(history.ok).toBe(false);
    // The start found the commit missing. The base is still there, so its ref is written again.
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "gone" });
    expect(pinned(root)).toEqual([pin(id, base)]);
    expect(said(again)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} won't be pinned: the repository no longer has the commit`]);
    expect(decisions(again, id)).toBeGreaterThan(0);
    // The next start has nothing new to say.
    await (await restarted(again)).server.service.idle();
    expect(said(again)).toHaveLength(1);
  });

  it("pins a review of a linked worktree in the repository's common folder, where removing the worktree leaves it", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    git(root, "branch", "topic", "feature");
    const tree = ctx.repo.worktree("topic");
    const id = await published(ctx, tree, "topic");
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("topic");
    await approve(ctx, id);
    const pins = [pin(id, base), pin(id, tip)].sort();
    expect(pinned(tree)).toEqual(pins);
    expect(existsSync(join(root, ".git", ...pinName(id, tip).split("/")))).toBe(true);

    rewrite(ctx.repo, tree);
    git(root, "worktree", "remove", "--force", tree);
    git(root, "gc", "-q", "--prune=now");
    expect(pinned(root)).toEqual(pins);
    expect(git(root, "cat-file", "-t", tip)).toBe("commit");
    const { item, history } = await reread(ctx, id, tip);
    expect(item.sinceApproval).toMatchObject({ since: tip, head: ctx.repo.sha("topic") });
    expect(item.sinceApproval?.unavailable).toBeUndefined();
    expect(history.ok && history.data.diff?.text).toContain("+export const b = 21;");
  });
});

describe("what is pinned", () => {
  const files = (id: string) => ({ "review.json": manifest(id, undefined, ["app-constants"]), "items/app-constants/item.json": itemJson(CONSTANTS) });

  it("pins the comparison a commit is made on, and nothing for a validate or a refused commit", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: root }))).review.id;
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files: files(id) }));
    expect(stored(ctx, id)).toEqual({});

    // A commit of a copy that was pulled before the branch moved is refused.
    const pulled = await ctx.server.service.pull(id, []);
    if (!pulled.ok) throw new Error(pulled.error.message);
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
    ctx.repo.commit("more notes");
    await refresh(ctx, id);
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: files(id), basis: pulled.data.basis }))).toMatchObject({ code: "invalid_action" });
    expect(stored(ctx, id)).toEqual({});
    expect(pinned(root)).toEqual([]);

    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: files(id) }));
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, tip)].sort());
  });

  it("pins an imported guide's comparison and the commit it was written against", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const base = ctx.repo.sha("main");
    const described = ctx.repo.sha("feature");
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
    const tip = ctx.repo.commit("more notes");
    const guide = (branch: string) => ({ path: root, title: "Feature Review Guide", base: "main", tip: branch, describedAt: described, files: files("guide"), verdicts: [] });

    const whole = (await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", guide("feature")))).review.id;
    expect(stored(ctx, whole)).toEqual({ [base]: "held", [described]: "held", [tip]: "held" });
    expect(pinned(root)).toEqual([pin(whole, base), pin(whole, described), pin(whole, tip)].sort());

    // A guide whose branch has gone still names the commit it was written against.
    const partial = (await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", guide("long-gone")))).review.id;
    expect(stored(ctx, partial)).toEqual({ [described]: "held" });
    expect(pinned(root)).toContain(pin(partial, described));
  });
});

describe("a pin that is already there", () => {
  it.skipIf(process.platform === "win32")("costs one git call to find, and is not written again", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const tip = ctx.repo.sha("feature");
    await approve(ctx, id);
    const before = pinned(root);
    const file = join(root, ".git", ...pinName(id, tip).split("/"));
    const written = statSync(file);

    const calls = await pinCalls(async () => {
      await reopen(ctx, id);
      await approve(ctx, id);
    });
    expect(calls).toEqual(["for-each-ref", "for-each-ref"]);
    expect(pinned(root)).toEqual(before);
    expect([statSync(file).ino, statSync(file).mtimeMs]).toEqual([written.ino, written.mtimeMs]);
    expect(stored(ctx, id)).toEqual({ [ctx.repo.sha("main")]: "held", [tip]: "held" });
    expect(said(ctx)).toEqual([]);
  });

  it("leaves a symbolic ref under a pin's name, and the branch it points to, when it pins and when the review is deleted", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    git(root, "branch", "dev", "feature");
    const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: root }))).review.id;
    // Read through, it would pass for a pin of the tip, until the branch moves.
    git(root, "symbolic-ref", pinName(id, tip), "refs/heads/dev");

    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, ["rename-helper"]), "items/rename-helper/item.json": itemJson(RENAME) } }));
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "gone" });
    expect(git(root, "symbolic-ref", pinName(id, tip))).toBe("refs/heads/dev");
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} won't be pinned: another tool has pointed the ref at something else`]);

    await act(ctx, id, { kind: "settle", settled: true });
    await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
    await ctx.server.service.idle();
    expect(owed(ctx)).toEqual([]);
    expect(pinned(root)).toEqual([]);
    expect(git(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/dev")).toBe(`refs/heads/dev ${tip}`);
  });
});

describe("what the user's repository sees of its pins", () => {
  it("changes no file, index, HEAD, branch, tag, remote, setting or reflog, runs no hook, and leaves with no push, fetch or clone", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const gitDir = join(root, ".git");
    const remote = tempDir("review-remote-");
    git(remote, "init", "-q", "--bare");
    git(root, "remote", "add", "origin", remote);
    git(root, "push", "-q", "-u", "origin", "main");
    git(root, "tag", "v1", "main");
    // Settings that keep no pin away: a push of branches only, a remote that is no mirror, and a reflog for every ref.
    git(root, "config", "remote.origin.push", "refs/heads/*:refs/heads/*");
    git(root, "config", "remote.origin.mirror", "false");
    git(root, "config", "core.logAllRefUpdates", "always");
    // One hook in the hooks folder and one in git's configuration, each of which writes a line when it runs.
    const ran = join(tempDir("review-hook-"), "ran");
    writeFileSync(join(gitDir, "hooks", "reference-transaction"), `#!/bin/sh\necho folder >> '${ran}'\n`, { mode: 0o755 });
    git(root, "config", "hook.audit.event", "reference-transaction");
    git(root, "config", "hook.audit.command", `echo configuration >> '${ran}'`);

    const snapshot = () => ({
      head: [git(root, "rev-parse", "HEAD"), git(root, "symbolic-ref", "HEAD")],
      index: sha256(readFileSync(join(gitDir, "index"))),
      status: git(root, "--no-optional-locks", "status", "--porcelain=v2", "--branch"),
      refs: git(root, "for-each-ref", "refs/heads", "refs/tags", "refs/remotes"),
      remotes: git(root, "remote", "-v"),
      config: readFileSync(join(gitDir, "config"), "utf8"),
      reflogs: readdirSync(join(gitDir, "logs"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
        .map((entry) => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), "utf8")]).sort(),
    });
    const before = snapshot();
    const id = await seeded(ctx);
    await approve(ctx, id);
    await reopen(ctx, id);
    const pins = [pin(id, ctx.repo.sha("main")), pin(id, ctx.repo.sha("feature"))].sort();
    expect(pinned(root)).toEqual(pins);
    expect(snapshot()).toEqual(before);
    expect(existsSync(ran)).toBe(false);

    git(root, "push", "-q", "origin", "feature");
    git(root, "push", "-q", "--all", "origin");
    git(root, "push", "-q", "--tags", "origin");
    // A push that names nothing, with no setting but the repository's: by the remote's push setting, and then
    // without one, by the branch's upstream.
    const push = () => execFileSync("git", ["push", "-q"], { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe" });
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
    const second = ctx.repo.commit("more notes");
    push();
    expect(git(remote, "rev-parse", "feature")).toBe(second);
    git(root, "config", "--unset", "remote.origin.push");
    git(root, "branch", "-q", "--set-upstream-to=origin/feature", "feature");
    ctx.repo.write("docs/notes.md", "# Notes\n\nStill more.\n");
    const third = ctx.repo.commit("still more notes");
    push();
    expect(git(remote, "rev-parse", "feature")).toBe(third);
    expect(pinned(remote)).toEqual([]);
    // The control: a mirror push does send them, which is why a repository with a mirror remote gets none.
    const mirror = tempDir("review-mirror-");
    git(mirror, "init", "-q", "--bare");
    git(root, "push", "-q", "--mirror", mirror);
    expect(pinned(mirror)).toEqual(pins);
    git(root, "fetch", "-q", "--prune", "origin");
    expect(pinned(root)).toEqual(pins);
    const clone = join(tempDir("review-clone-"), "clone");
    git(root, "clone", "-q", root, clone);
    expect(pinned(clone)).toEqual([]);

    // Removing the pins runs no hook either. Both hooks do run for a ref the user writes.
    rmSync(ran, { force: true });
    await act(ctx, id, { kind: "settle", settled: true });
    await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
    await ctx.server.service.idle();
    expect(pinned(root)).toEqual([]);
    expect(existsSync(ran)).toBe(false);
    git(root, "update-ref", "refs/heads/control", "HEAD");
    expect(readFileSync(ran, "utf8")).toContain("folder");
    expect(readFileSync(ran, "utf8")).toContain("configuration");
  });
});

describe("what the environment of the host can't change", () => {
  it("writes to the review's repository when the environment names another, as it does for a host that a git hook started", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const pins = pinned(root);
    await stopServer(ctx);
    unpin(root);
    const other = tempDir("review-other-");
    git(other, "init", "-q");
    process.env.GIT_COMMON_DIR = join(other, ".git");
    try {
      await (await restarted(ctx)).server.service.idle();
    } finally {
      delete process.env.GIT_COMMON_DIR;
    }
    expect(pinned(root)).toEqual(pins);
    expect(pinned(other)).toEqual([]);
    expect(Object.values(stored(ctx, id))).toEqual(["held", "held"]);
  });

  it.each<[string, Record<string, string>]>([
    ["names one file for git config to read", { GIT_CONFIG: devNull }],
    ["passes a git command line's setting on", { GIT_CONFIG_PARAMETERS: "'hook.audit.enabled'='true'" }],
    ["sets it in numbered variables", { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "hook.audit.enabled", GIT_CONFIG_VALUE_0: "true" }],
  ])("runs no configured hook when the environment %s", async (_, environment) => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const ran = join(tempDir("review-hook-"), "ran");
    git(root, "config", "hook.audit.event", "reference-transaction");
    git(root, "config", "hook.audit.command", `echo ran >> '${ran}'`);
    Object.assign(process.env, environment);
    try {
      const id = await seeded(ctx);
      expect(pinned(root)).toHaveLength(2);
      await act(ctx, id, { kind: "settle", settled: true });
      await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
      await ctx.server.service.idle();
      expect(pinned(root)).toEqual([]);
    } finally {
      for (const name of Object.keys(environment)) delete process.env[name];
    }
    expect(existsSync(ran)).toBe(false);
    git(root, "update-ref", "refs/heads/control", "HEAD");
    expect(readFileSync(ran, "utf8")).toContain("ran");
  });
});

describe.skipIf(process.platform === "win32")("a git call that takes long", () => {
  it("is stopped when the service closes, which waits until it has gone, and no other starts", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    unpin(root);
    const dir = tempDir("review-held-");
    const [held, go] = [join(dir, "held"), join(dir, "go")];
    // Before git checks the commits, the script writes its process down and waits to be let go, for 20 seconds at most.
    // Told to stop, it takes a second to go, so a close that didn't wait for it would be over while it is still there.
    const wait = `echo $$ > '${held}'; trap 'sleep 1; exit' TERM; n=0; while [ ! -e '${go}' ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done`;

    const calls = await pinCalls(async () => {
      const approving = approve(ctx, id).catch(() => undefined);
      await until(() => existsSync(held) && readFileSync(held, "utf8").trim() !== "", "git to be asked to check the commits");
      // A close that waited for git to end by itself would wait for this test, so git is let go after a while either way.
      const letGo = setTimeout(() => writeFileSync(go, ""), 3000);
      try {
        await stopServer(ctx);
        expect(() => process.kill(Number(readFileSync(held, "utf8")), 0)).toThrow();
      } finally {
        clearTimeout(letGo);
        writeFileSync(go, "");
      }
      await approving;
      await new Promise((done) => setTimeout(done, 300));
    }, { "rev-list": wait });
    expect(calls).toEqual(["for-each-ref", "config", "cat-file", "rev-list"]);
    expect(pinned(root)).toEqual([]);
  });

  it("shares ten seconds with the other calls of its attempt", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    unpin(root);

    // Each listing takes six seconds, and an attempt that writes makes one before and one after.
    await pinCalls(() => approve(ctx, id), { "for-each-ref": "sleep 6" });
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "failed" });
    expect(said(ctx)).toHaveLength(1);
    expect(said(ctx)[0]).toContain(`2 commits of review ${id} couldn't be pinned: `);
    expect(said(ctx)[0]).toContain("git took longer than 10 seconds");

    await reopen(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, tip)].sort());
  });
});
