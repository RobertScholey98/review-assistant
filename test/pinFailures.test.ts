import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { NewReviewResult, ReviewId } from "../src/core/types";
import { git, tempDir } from "./helpers";
import { type Ctx, act, agent, good, refresh, restarted, seeded, setup, stopServer, ui, view } from "./httpHarness";
import { approve, decisions, owed, pin, pinCalls, pinName, pinned, published, reopen, said, stored, unpin, writeRows } from "./pinsHarness";

const settle = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: true });
const remove = (ctx: Ctx, id: ReviewId) => good(ui<{ deleted: ReviewId }>(ctx, "DELETE", `/v1/ui/reviews/${id}`));

/** The app started again on the same data, with its work at start over. */
async function started(ctx: Ctx): Promise<Ctx> {
  const again = await restarted(ctx);
  await again.server.service.idle();
  return again;
}

/** Moves a repository out of the way, into a folder the cleanup clears, and answers with what brings it back. */
function movedAway(root: string): () => void {
  const parked = join(tempDir("review-away-"), "repo");
  renameSync(root, parked);
  return () => renameSync(parked, root);
}

/** Folders a test made read-only, which the cleanup of temp folders couldn't remove. */
const locked: string[] = [];
afterEach(() => {
  for (const dir of locked.splice(0)) execFileSync("chmod", ["-R", "u+w", dir]);
});

describe("a pin that can't be written", () => {
  type Obstacle = {
    readonly name: string;
    /** The repository the review is in, with the obstacle in place. */
    readonly put: (ctx: Ctx) => string;
    readonly clear: (repo: string) => void;
    readonly why: string;
    readonly posix?: true;
  };
  const obstacles: Obstacle[] = [
    {
      name: "a mirror remote",
      put: ({ repo }) => {
        git(repo.root, "remote", "add", "--mirror=push", "backup", join(tempDir("review-remote-"), "backup.git"));
        return repo.root;
      },
      clear: (repo) => git(repo, "remote", "remove", "backup"),
      why: "the repository has a mirror remote, and a push to it would publish the pins",
    },
    {
      name: "a push setting that covers every ref",
      put: ({ repo }) => {
        git(repo.root, "remote", "add", "origin", join(tempDir("review-remote-"), "origin.git"));
        git(repo.root, "config", "remote.origin.push", "+refs/*:refs/*");
        return repo.root;
      },
      clear: (repo) => git(repo, "config", "--unset", "remote.origin.push"),
      why: 'the push setting "+refs/*:refs/*" takes in the pin, and a push would publish it',
    },
    {
      name: "a clone made with --shared",
      put: ({ repo }) => {
        const clone = join(tempDir("review-clone-"), "clone");
        git(repo.root, "clone", "-q", "--shared", repo.root, clone);
        git(clone, "branch", "main", "origin/main");
        return clone;
      },
      clear: (repo) => {
        git(repo, "repack", "-a", "-d", "-q");
        rmSync(join(repo, ".git", "objects", "info", "alternates"));
      },
      why: "the repository borrows objects from another one, which can delete what a pin needs",
    },
    {
      name: "a .git that is read-only",
      put: ({ repo }) => {
        locked.push(join(repo.root, ".git"));
        execFileSync("chmod", ["-R", "a-w", join(repo.root, ".git")]);
        return repo.root;
      },
      clear: (repo) => execFileSync("chmod", ["-R", "u+w", join(repo, ".git")]),
      why: "git couldn't write the ref: fatal: cannot lock ref",
      posix: true,
    },
  ];

  // Root writes through a read-only folder.
  const unix = process.platform !== "win32" && process.getuid?.() !== 0;
  it.each(obstacles.filter((obstacle) => unix || !obstacle.posix))("keeps the publication and the decision with $name, says so once, and pins at the next decision without it", async ({ put, clear, why }) => {
    const ctx = await setup();
    const repo = put(ctx);
    const id = await published(ctx, repo);
    const base = git(repo, "rev-parse", "main");
    const tip = git(repo, "rev-parse", "feature");
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "failed" });
    expect(pinned(repo)).toEqual([]);
    expect(said(ctx)).toHaveLength(1);
    expect(said(ctx)[0]).toContain(`pins in ${join(repo, ".git")}: 2 commits of review ${id} couldn't be pinned: ${why}`);

    expect((await approve(ctx, id)).items[0]?.approval.state).toBe("approved");
    expect(decisions(ctx, id)).toBeGreaterThan(0);
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "failed" });
    expect(said(ctx)).toHaveLength(1);

    clear(repo);
    await reopen(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
    expect(pinned(repo)).toEqual([pin(id, base), pin(id, tip)].sort());
    expect(said(ctx)).toHaveLength(1);
  });

  it("writes the other refs when git refuses one of a batch, and never moves a ref that is there", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    unpin(root);
    // A symbolic ref that points nowhere is in no listing, and git refuses to create a ref over it.
    git(root, "symbolic-ref", pinName(id, base), "refs/heads/nowhere");

    await approve(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "held" });
    expect(pinned(root)).toEqual([pin(id, tip)]);
    expect(git(root, "symbolic-ref", pinName(id, base))).toBe("refs/heads/nowhere");
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} couldn't be pinned: git couldn't write the ref: fatal: cannot lock ref '${pinName(id, base)}': dangling symref already exists`]);
  });

  it.skipIf(process.platform === "win32")("asks git nothing more about a review's commits once a call didn't finish, and pins them at the next decision", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    unpin(root);

    const calls = await pinCalls(() => approve(ctx, id), { "rev-list": "kill -9 $$" });
    expect(calls).toEqual(["for-each-ref", "config", "cat-file", "rev-list"]);
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "failed" });
    expect(pinned(root)).toEqual([]);
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 2 commits of review ${id} couldn't be pinned: git couldn't check the commit: git was stopped by SIGKILL`]);

    expect(await pinCalls(() => reopen(ctx, id))).toEqual(["for-each-ref", "config", "cat-file", "rev-list", "update-ref", "for-each-ref"]);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
  });

  it.skipIf(process.platform === "win32")("asks about no commit alone when the check fails with no commit to check, and blames the repository", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    unpin(root);
    // A ref to an object the repository doesn't have fails every walk, whichever commit it starts from.
    mkdirSync(join(root, ".git", "refs", "elsewhere"));
    writeFileSync(join(root, ".git", "refs", "elsewhere", "broken"), `${"1".repeat(40)}\n`);

    expect(await pinCalls(() => approve(ctx, id))).toEqual(["for-each-ref", "config", "cat-file", "rev-list", "rev-list"]);
    expect(stored(ctx, id)).toEqual({ [base]: "failed", [tip]: "failed" });
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 2 commits of review ${id} couldn't be pinned: git couldn't check the commit: fatal: bad object refs/elsewhere/broken`]);
  });

  it.each<[string, (root: string, tree: string) => void]>([
    ["a settings file of its own", (root, tree) => {
      git(root, "config", "extensions.worktreeConfig", "true");
      git(tree, "config", "--worktree", "remote.origin.mirror", "true");
    }],
    ["an include that holds for its branch", (root) => {
      const extra = join(tempDir("review-settings-"), "extra");
      writeFileSync(extra, '[remote "origin"]\n\tmirror = true\n');
      git(root, "config", "includeIf.onbranch:topic.path", extra);
    }],
  ])("writes no pin when a linked worktree has a mirror remote by %s, which the shared folder doesn't show", async (_, set) => {
    const ctx = await setup();
    const { root } = ctx.repo;
    git(root, "branch", "topic", "main");
    set(root, ctx.repo.worktree("topic"));

    const id = await seeded(ctx);
    expect(stored(ctx, id)).toEqual({ [ctx.repo.sha("main")]: "failed", [ctx.repo.sha("feature")]: "failed" });
    expect(pinned(root)).toEqual([]);
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 2 commits of review ${id} couldn't be pinned: the repository has a mirror remote, and a push to it would publish the pins`]);
  });

  it("pins beside a linked worktree whose settings git can't read, since nothing can be pushed from it", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    git(root, "branch", "topic", "main");
    const tree = ctx.repo.worktree("topic");
    git(root, "config", "extensions.worktreeConfig", "true");
    writeFileSync(join(git(tree, "rev-parse", "--absolute-git-dir"), "config.worktree"), "[broken\n");
    expect(() => git(tree, "push", root, "topic:refs/heads/elsewhere")).toThrow("bad config line");

    const id = await seeded(ctx);
    expect(stored(ctx, id)).toEqual({ [ctx.repo.sha("main")]: "held", [ctx.repo.sha("feature")]: "held" });
    expect(said(ctx)).toEqual([]);
  });

  it("writes no pin that a push setting names in full", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    unpin(root);
    git(root, "remote", "add", "origin", join(tempDir("review-remote-"), "origin.git"));
    const setting = `${pinName(id, tip)}:refs/heads/kept`;
    git(root, "config", "remote.origin.push", setting);

    await approve(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "failed" });
    expect(pinned(root)).toEqual([pin(id, base)]);
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} couldn't be pinned: the push setting "${setting}" takes in the pin, and a push would publish it`]);
  });

  it("marks every review of a repository that is gone at start, says so in one line, and pins them at the start that finds it back", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const one = await seeded(ctx);
    const two = await published(ctx);
    await approve(ctx, one);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await stopServer(ctx);
    unpin(root);
    const bringBack = movedAway(root);

    let again = await started(ctx);
    const failed = { [base]: "failed", [tip]: "failed" };
    expect([stored(again, one), stored(again, two)]).toEqual([failed, failed]);
    const line = `pins in ${join(root, ".git")}: 4 commits of 2 reviews couldn't be pinned: git couldn't list the repository's refs: fatal: not a git repository: '${join(root, ".git")}'`;
    expect(said(again)).toEqual([line]);
    expect(decisions(again, one)).toBeGreaterThan(0);
    again = await started(again);
    expect(said(again)).toEqual([line]);

    bringBack();
    again = await started(again);
    const held = { [base]: "held", [tip]: "held" };
    expect([stored(again, one), stored(again, two)]).toEqual([held, held]);
    expect(pinned(root)).toEqual([pin(one, base), pin(one, tip), pin(two, base), pin(two, tip)].sort());
    expect(said(again)).toEqual([line]);
  });

  type Damage = { readonly name: string; readonly lost: (old: string) => string; readonly before?: (root: string) => void; readonly hide?: (root: string, old: string) => void };
  const damages: Damage[] = [
    { name: "its tree", lost: (old) => `${old}^{tree}` },
    { name: "a file of its parent", lost: (old) => `${old}~1:scratch.txt` },
    // Each of these makes a plain walk of the commit pass.
    { name: "its parent, which the commit graph still lists", lost: (old) => `${old}~1`, before: (root) => git(root, "commit-graph", "write", "--reachable") },
    { name: "a file of its parent, which a graft file cuts off", lost: (old) => `${old}~1:scratch.txt`, hide: (root, old) => writeFileSync(join(root, ".git", "info", "grafts"), `${old}\n`) },
    { name: "a file of its parent, which a replacement cuts off", lost: (old) => `${old}~1:scratch.txt`, hide: (root, old) => git(root, "replace", "--graft", old) },
  ];
  /**
   * A review whose approved tip is on no branch and has no pin, with the service stopped: the branch became one other
   * commit, and the pins were deleted by hand. The next start decides whether `old` gets its pin again.
   */
  async function orphaned(ctx: Ctx, before?: (root: string) => void): Promise<{ readonly id: ReviewId; readonly base: string; readonly old: string }> {
    const { root } = ctx.repo;
    // A commit starts git's maintenance in the background. It packs every loose object once enough of their IDs
    // start with 17, which the second of a commit decides, and these tests take single object files away.
    git(root, "config", "maintenance.auto", "false");
    ctx.repo.write("scratch.txt", "one\n");
    ctx.repo.commit("first try");
    ctx.repo.write("scratch.txt", "two\n");
    const old = ctx.repo.commit("second try");
    before?.(root);
    const base = ctx.repo.sha("main");
    const id = await seeded(ctx);
    await approve(ctx, id);
    expect(stored(ctx, id)).toEqual({ [base]: "held", [old]: "held" });
    await stopServer(ctx);
    git(root, "reset", "-q", "--soft", "main");
    ctx.repo.write("src/added.ts", "export const added = false;\n");
    ctx.repo.commit("squashed");
    git(root, "reflog", "expire", "--expire=now", "--all");
    unpin(root);
    return { id, base, old };
  }

  /** The file of an object. Maintenance that a commit of the fixture started may have packed it, so the packs are opened up first. */
  function looseFile(root: string, revision: string): string {
    const object = git(root, "rev-parse", revision);
    const packs = join(root, ".git", "objects", "pack");
    const aside = tempDir("review-packs-");
    for (const name of readdirSync(packs)) renameSync(join(packs, name), join(aside, name));
    for (const name of readdirSync(aside)) if (name.endsWith(".pack")) execFileSync("git", ["unpack-objects", "-q"], { cwd: root, input: readFileSync(join(aside, name)) });
    return join(root, ".git", "objects", object.slice(0, 2), object.slice(2));
  }

  it.each(damages)("writes no ref to a commit that has lost $name, so the user's own gc still works", async ({ lost, before, hide }) => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const { id, base, old } = await orphaned(ctx, before);
    const file = looseFile(root, lost(old));
    hide?.(root, old);
    rmSync(file);
    expect(git(root, "cat-file", "-t", old)).toBe("commit");

    const again = await started(ctx);
    expect(stored(again, id)).toEqual({ [base]: "held", [old]: "failed" });
    expect(pinned(root)).toEqual([pin(id, base)]);
    expect(said(again)).toHaveLength(1);
    expect(said(again)[0]).toContain(`pins in ${join(root, ".git")}: 1 commit of review ${id} couldn't be pinned: the commit didn't pass git's check: fatal: `);
    expect(decisions(again, id)).toBeGreaterThan(0);
    git(root, "gc", "-q", "--prune=now");
    expect((await view(again, id)).review.id).toBe(id);
  });

  it("keeps looking for a commit that git can't read, which git reports as it does one that is missing", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const { id, base, old } = await orphaned(ctx);
    const file = looseFile(root, old);
    // Git writes the part of the path under its folder with slashes, on Windows too.
    const named = `${join(root, ".git")}/objects/${old.slice(0, 2)}/${old.slice(2)}`;
    const whole = readFileSync(file);
    chmodSync(file, 0o644);
    writeFileSync(file, "");

    let again = await started(ctx);
    expect(stored(again, id)).toEqual({ [base]: "held", [old]: "failed" });
    expect(said(again)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} couldn't be pinned: git couldn't read the commit: error: object file ${named} is empty`]);

    writeFileSync(file, whole);
    again = await started(again);
    expect(stored(again, id)).toEqual({ [base]: "held", [old]: "held" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, old)].sort());
  });

  it("writes no ref for a row that names an annotated tag and not the commit under it", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    git(root, "tag", "-a", "-m", "a release", "v1", "feature");
    const tag = ctx.repo.sha("v1");
    await stopServer(ctx);
    // No decision lists a tag. The row is written here as a database from elsewhere could hold it.
    writeRows(ctx, `INSERT INTO review_pin(review_id, sha, state) VALUES ('${id}', '${tag}', 'wanted')`);

    const again = await started(ctx);
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "held", [tag]: "failed" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, tip)].sort());
    expect(said(again)).toEqual([`pins in ${join(root, ".git")}: 1 commit of review ${id} couldn't be pinned: the repository has no commit under this full ID`]);
  });
});

describe("removing pins", () => {
  it("removes a deleted review's refs and no other's, and none when a review is settled", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const [one, two, three] = [await seeded(ctx), await published(ctx), await published(ctx)];
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    // Refs that no review here owns: another home's, and one whose review's name only starts like a review's here.
    git(root, "update-ref", pinName("r_elsewhere", tip), tip);
    git(root, "update-ref", pinName(`${one}0`, tip), tip);
    const others = [pin("r_elsewhere", tip), pin(`${one}0`, tip)];
    const of = (id: string) => [pin(id, base), pin(id, tip)];

    await settle(ctx, one);
    await ctx.server.service.idle();
    expect(pinned(root)).toEqual([...of(one), ...of(two), ...of(three), ...others].sort());

    await remove(ctx, one);
    await ctx.server.service.idle();
    expect(pinned(root)).toEqual([...of(two), ...of(three), ...others].sort());
    expect(owed(ctx)).toEqual([]);

    // Two deletes at once don't take each other's locks.
    await settle(ctx, two);
    await settle(ctx, three);
    await Promise.all([remove(ctx, two), remove(ctx, three)]);
    await ctx.server.service.idle();
    expect(pinned(root)).toEqual(others.sort());
    expect(owed(ctx)).toEqual([]);
    expect(said(ctx)).toEqual([]);
  });

  it("removes the other deleted reviews' pins when a ref of one is locked", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const stuck = await seeded(ctx);
    const free = await published(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await settle(ctx, stuck);
    await settle(ctx, free);
    // The lock of a git that is writing the ref, or of one that died while it was.
    const lock = `${join(root, ".git", ...pinName(stuck, tip).split("/"))}.lock`;
    writeFileSync(lock, "");

    // The second delete finds the first review's pins still owed, and git refuses the two together.
    await remove(ctx, stuck);
    await ctx.server.service.idle();
    await remove(ctx, free);
    await ctx.server.service.idle();
    expect(pinned(root)).toEqual([pin(stuck, base), pin(stuck, tip)].sort());
    expect(owed(ctx)).toEqual([`${stuck} ${base}`, `${stuck} ${tip}`].sort());
    expect(said(ctx)).toHaveLength(2);
    expect(said(ctx)[1]).toContain(`pins in ${join(root, ".git")}: the pins of 1 deleted review weren't removed, and the next start tries again: fatal: cannot lock ref '${pinName(stuck, tip)}'`);

    rmSync(lock);
    await started(ctx);
    expect(pinned(root)).toEqual([]);
    expect(owed(ctx)).toEqual([]);
  });

  it("clears at the next start the pins of a review that was deleted while its repository was away", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const doomed = await seeded(ctx);
    const kept = await published(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await settle(ctx, doomed);
    await ctx.server.service.idle();
    const bringBack = movedAway(root);

    await remove(ctx, doomed);
    await ctx.server.service.idle();
    expect(owed(ctx)).toEqual([`${doomed} ${base}`, `${doomed} ${tip}`].sort());
    expect(said(ctx)).toEqual([`pins in ${join(root, ".git")}: the pins of 1 deleted review weren't removed, and the next start tries again: fatal: not a git repository: '${join(root, ".git")}'`]);

    bringBack();
    expect(pinned(root)).toHaveLength(4);
    const again = await started(ctx);
    expect(pinned(root)).toEqual([pin(kept, base), pin(kept, tip)].sort());
    expect(owed(again)).toEqual([]);
    expect(said(again)).toHaveLength(1);
  });
});

describe("the pins at start", () => {
  it("pins what the last run left wanted, and writes again a ref that was deleted by hand", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const stopped = await seeded(ctx);
    const edited = await published(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    await stopServer(ctx);
    // As if the app had stopped between storing one review's commits and asking git for them.
    writeRows(ctx, `UPDATE review_pin SET state = 'wanted' WHERE review_id = '${stopped}'`);
    git(root, "update-ref", "-d", pinName(stopped, base));
    git(root, "update-ref", "-d", pinName(stopped, tip));
    git(root, "update-ref", "-d", pinName(edited, tip));

    const again = await started(ctx);
    const held = { [base]: "held", [tip]: "held" };
    expect([stored(again, stopped), stored(again, edited)]).toEqual([held, held]);
    expect(pinned(root)).toEqual([pin(stopped, base), pin(stopped, tip), pin(edited, base), pin(edited, tip)].sort());
    expect(said(again)).toEqual([]);
  });

  it("doesn't look again for a commit that is gone, at start or at a decision on other commits, until a decision is made on it", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    const id = await seeded(ctx);
    const base = ctx.repo.sha("main");
    const tip = ctx.repo.sha("feature");
    // Another tool points the pin at another commit, which revdoc leaves as it is.
    git(root, "update-ref", pinName(id, tip), base);
    let again = await started(ctx);
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "gone" });
    expect(git(root, "rev-parse", pinName(id, tip))).toBe(base);
    const line = `pins in ${join(root, ".git")}: 1 commit of review ${id} won't be pinned: another tool has pointed the ref at something else`;
    expect(said(again)).toEqual([line]);

    // With the ref out of the way a start could pin the commit, and doesn't.
    git(root, "update-ref", "-d", pinName(id, tip));
    again = await started(again);
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "gone" });
    expect(pinned(root)).toEqual([pin(id, base)]);

    // Nor does a decision on a comparison the commit is no part of.
    again.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
    const next = again.repo.commit("more notes");
    await refresh(again, id);
    await approve(again, id);
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "gone", [next]: "held" });

    git(root, "reset", "-q", "--hard", tip);
    await refresh(again, id);
    await reopen(again, id);
    expect(stored(again, id)).toEqual({ [base]: "held", [tip]: "held", [next]: "held" });
    expect(pinned(root)).toEqual([pin(id, base), pin(id, tip), pin(id, next)].sort());
    expect(said(again)).toEqual([line]);
  });

  it.skipIf(process.platform === "win32")("starts no git process with no pins, one for a repository whose pins are in order, and one for a repository that is gone", async () => {
    const ctx = await setup();
    const { root } = ctx.repo;
    await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: root }));
    let again = ctx;
    const start = () =>
      pinCalls(async () => {
        again = await started(again);
      });
    expect(await start()).toEqual([]);

    await seeded(again);
    await published(again);
    expect(await start()).toEqual(["for-each-ref"]);

    movedAway(root);
    expect(await start()).toEqual(["for-each-ref"]);
    expect(said(again)).toHaveLength(1);
  });
});
