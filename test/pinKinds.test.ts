import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import type { ReviewId } from "../src/core/types";
import { git, makeRepo, makeReviewedRepo, reviewedIn, tempDir, testRepo, type TestRepo } from "./helpers";
import { type Ctx, act, good, setup, ui } from "./httpHarness";
import { approve, pin, pinName, pinned, published, reread, rewrite, said, stored } from "./pinsHarness";

/**
 * For a clone. Git for Windows writes its files with CRLF unless told otherwise, and `testRepo`, which tells the
 * clone to leave line endings alone, comes after they are written. They would all look edited.
 */
const LF = ["-c", "core.autocrlf=false"];

/** Whether the installed git can make a repository with these settings. An older git refuses the option. */
function gitMakes(...init: string[]): boolean {
  try {
    git(tempDir("review-kind-"), "init", "-q", ...init);
    return true;
  } catch {
    return false;
  }
}
const SHA256 = gitMakes("--object-format=sha256");
const REFTABLE = gitMakes("--ref-format=reftable");

/**
 * What every kind of repository has to give: a review published from `folder` and approved there pins its base and its
 * tip in `repo`, where all of the repository's checkouts keep their refs. The approved commit is still read after the
 * branch was rebased in `folder` and the garbage collected, with nothing logged about pins, and a delete of the review
 * removes its pins. Answers the review's two pins as it was approved.
 */
async function pinsAndOutlives(ctx: Ctx, repo: TestRepo, folder = repo.root): Promise<{ id: ReviewId; pins: string[]; again: Ctx }> {
  const id = await published(ctx, folder);
  const base = repo.sha("main");
  const tip = repo.sha("feature");
  await approve(ctx, id);
  expect(stored(ctx, id)).toEqual({ [base]: "held", [tip]: "held" });
  const pins = [pin(id, base), pin(id, tip)].sort();
  expect(pinned(repo.root)).toEqual(pins);
  // No other ref than the branch holds the tip, so the pin alone keeps it once the branch has moved on.
  expect(git(repo.root, "for-each-ref", "--format=%(refname)", "--points-at", tip).split("\n").sort()).toEqual(["refs/heads/feature", pinName(id, tip)].sort());

  rewrite(repo, folder);
  expect(repo.sha("feature")).not.toBe(tip);
  expect(git(repo.root, "cat-file", "-t", tip)).toBe("commit");
  expect(pinned(repo.root)).toEqual(pins);
  const { again, item, history } = await reread(ctx, id, tip);
  expect(item.approval.state).toBe("stale");
  expect(item.sinceApproval).toMatchObject({ since: tip, head: repo.sha("feature"), baseChanged: true });
  expect(item.sinceApproval?.unavailable).toBeUndefined();
  if (!history.ok) throw new Error(history.error.message);
  expect(history.data.diff?.text).toContain("+export const b = 21;");
  expect(said(again)).toEqual([]);
  return { id, pins, again };
}

/** Deletes a review, and waits for the removal of its pins. */
async function deleted(ctx: Ctx, id: ReviewId): Promise<void> {
  await act(ctx, id, { kind: "settle", settled: true });
  await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
  await ctx.server.service.idle();
}

describe("pins in another kind of repository", () => {
  it.skipIf(!SHA256)("are kept in one that names its objects by SHA-256, under the commit's 64 characters", async () => {
    const ctx = await setup();
    const repo = makeReviewedRepo("--object-format=sha256");
    expect(git(repo.root, "rev-parse", "--show-object-format")).toBe("sha256");
    const { id, pins, again } = await pinsAndOutlives(ctx, repo);
    expect(pins.map((line) => line.split(" ")[1])).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
    await deleted(again, id);
    expect(pinned(repo.root)).toEqual([]);
  });

  it.skipIf(!REFTABLE)("are kept in one that stores its refs in a reftable, where no ref is a file", async () => {
    const ctx = await setup();
    const repo = makeReviewedRepo("--ref-format=reftable");
    expect(git(repo.root, "rev-parse", "--show-ref-format")).toBe("reftable");
    const { id, again } = await pinsAndOutlives(ctx, repo);
    expect(existsSync(join(repo.root, ".git", "refs", "revdoc"))).toBe(false);
    await deleted(again, id);
    expect(pinned(repo.root)).toEqual([]);
  });

  it("are kept in a bare repository for a review of its linked worktree, and stay when the worktree is removed", async () => {
    const ctx = await setup();
    const source = makeReviewedRepo();
    const bare = join(tempDir("review-bare-"), "shop.git");
    git(source.root, "clone", "-q", "--bare", source.root, bare);
    const repo = testRepo(bare);
    expect(git(bare, "rev-parse", "--is-bare-repository")).toBe("true");
    const tree = repo.worktree("feature");
    const { id, pins, again } = await pinsAndOutlives(ctx, repo, tree);
    expect(pinned(tree)).toEqual(pins);

    git(bare, "worktree", "remove", "--force", tree);
    git(bare, "gc", "-q", "--prune=now");
    expect(pinned(bare)).toEqual(pins);
    await deleted(again, id);
    expect(pinned(bare)).toEqual([]);
  });

  it("are kept in a shallow clone, whose history is cut off below the base", async () => {
    const ctx = await setup();
    // Two commits below the base, so that a clone two commits deep has the base and cuts off under its parent.
    const source = makeRepo();
    for (const n of [1, 2]) {
      source.write("docs/old.md", `Older, ${n}.\n`);
      source.commit(`older ${n}`);
    }
    reviewedIn(source);
    const clone = join(tempDir("review-shallow-"), "shop");
    git(source.root, ...LF, "clone", "-q", "--depth", "2", "--no-single-branch", pathToFileURL(source.root).href, clone);
    const repo = testRepo(clone);
    git(clone, "branch", "main", "origin/main");
    // Without the remote, whose refs would hold the old tip as the pin does.
    git(clone, "remote", "remove", "origin");
    expect(git(clone, "rev-parse", "--is-shallow-repository")).toBe("true");
    const cut = readFileSync(join(clone, ".git", "shallow"), "utf8").trim().split("\n");
    expect(cut).toEqual([git(clone, "rev-parse", "main~1")]);

    const { id, again } = await pinsAndOutlives(ctx, repo);
    expect(git(clone, "rev-parse", "--is-shallow-repository")).toBe("true");
    await deleted(again, id);
    expect(pinned(clone)).toEqual([]);
  });

  it("are kept in a repository with a submodule, and in the submodule's own repository for a review made there, each apart from the other", async () => {
    const ctx = await setup();
    const library = makeReviewedRepo();
    const repo = makeReviewedRepo();
    // Git clones a submodule from a folder only when told that it may.
    git(repo.root, ...LF, "-c", "protocol.file.allow=always", "submodule", "add", "-q", pathToFileURL(library.root).href, "libs/dep");
    repo.commit("Take the library in");
    expect(git(repo.root, "ls-files", "--stage", "libs/dep")).toMatch(/^160000 /);
    const inside = testRepo(join(repo.root, "libs", "dep"));
    git(inside.root, "branch", "main", "origin/main");
    git(inside.root, "remote", "remove", "origin");
    expect(resolve(git(inside.root, "rev-parse", "--absolute-git-dir"))).toBe(join(repo.root, ".git", "modules", "libs", "dep"));

    // The reviewed branch of the outer repository changes a file and takes the submodule in. Its pins are its own.
    const outer = await pinsAndOutlives(ctx, repo);
    expect(pinned(inside.root)).toEqual([]);

    // A review made in the submodule's folder is one of the submodule's repository, and its pins are kept there.
    const inner = await pinsAndOutlives(outer.again, inside);
    expect(pinned(repo.root)).toEqual(outer.pins);
    expect(inner.pins.every((line) => !outer.pins.includes(line))).toBe(true);

    await deleted(inner.again, outer.id);
    expect(pinned(repo.root)).toEqual([]);
    expect(pinned(inside.root)).toEqual(inner.pins);
    await deleted(inner.again, inner.id);
    expect(pinned(inside.root)).toEqual([]);
  });
});
