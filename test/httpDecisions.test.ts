import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Coverage } from "../src/core/coverage";
import type { CommitResult, FileDiff, NewReviewResult, ReviewId, ThreadId } from "../src/core/types";
import { git } from "./helpers";
import {
  type Ctx,
  setup,
  agent,
  ui,
  good,
  bad,
  contextOf,
  act,
  view,
  itemView,
  refused,
  rows,
  refresh,
  manifest,
  itemJson,
  PR,
  CONSTANTS,
  seeded,
} from "./httpHarness";

describe("The user's verdicts follow the code", () => {
  it("turns an approval stale and an item's words behind when its files change", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const approved = await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    expect(approved.items.map((i) => [i.id, i.approval.state, i.status])).toEqual([
      ["app-constants", "approved", "approved"],
      ["rename-helper", "none", "none"],
    ]);
    expect(approved.tally).toMatchObject({ approved: 1, none: 1 });

    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    const moved = await refresh(ctx, id);
    expect(moved.items.map((i) => [i.id, i.approval.state, i.freshness, i.status])).toEqual([
      ["app-constants", "stale", "behind", "stale"],
      ["rename-helper", "none", "current", "none"],
    ]);
    expect(moved.tally).toMatchObject({ approved: 0, stale: 1, none: 1 });

    expect((await act(ctx, id, { kind: "approve", item: "app-constants" as never })).items[0]?.approval.state).toBe("approved");
    expect((await act(ctx, id, { kind: "unapprove", item: "app-constants" as never })).items[0]?.approval.state).toBe("none");
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: "no-such-item" }))).toMatchObject({ status: 404 });
  });

  it("renames and re-points a review", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await act(ctx, id, { kind: "rename", title: "Feature, take two" })).review.title).toBe("Feature, take two");
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "set_refs", base: "main", tip: "gone" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    git(ctx.repo.root, "branch", "feature-2", "feature");
    const repointed = await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(repointed.review.tip).toBe("feature-2");
    expect(repointed.tipCheckout).toBeNull();
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "explode" }))).toMatchObject({ status: 400, code: "usage" });
  });
});

describe("versioned review decisions", () => {
  const path = "src/app.ts";

  it("publishes the guide and items together even when coverage started on an empty review", async () => {
    const ctx = await setup();
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Opening", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    let release!: () => void, started!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const reading = new Promise<void>(done => { started = done; });
    const files = Coverage.prototype.files;
    const spy = vi.spyOn(Coverage.prototype, "files").mockImplementationOnce(async function(this: Coverage, ...args) {
      started();
      await held;
      return files.apply(this, args);
    });
    const pending = view(ctx, id);
    try {
      await reading;
      await good(agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null, files: {
          "review.json": manifest(id, undefined, ["app-constants"], { guide: { purpose: "Review the new constants" } }),
          "items/app-constants/item.json": itemJson(CONSTANTS),
        },
      }));
    } finally {
      release();
      spy.mockRestore();
    }
    const published = await pending;
    expect(published.guide?.purpose).toBe("Review the new constants");
    expect(published.items.map(i => i.id)).toEqual(["app-constants"]);
    expect(published.chapters[0]?.ready).toBe(true);
    expect(published.files.find(f => f.path === path)?.items).toEqual(["app-constants"]);
  });

  it("identifies the actual Git objects behind a binary addition and a pure rename", async () => {
    const ctx = await setup();
    const name = "src/icon[1].bin";
    ctx.repo.write(name, "a\0b");
    ctx.repo.commit("Add a three-byte icon");
    const id = await seeded(ctx);
    const open = (path: string) => good(ui<FileDiff>(ctx, "GET", "/v1/ui/reviews/" + id + "/diff?context=file&path=" + encodeURIComponent(path)));
    const binary = await open(name);
    expect(binary.text).toBeNull();
    expect(binary.objects).toEqual({
      before: null, after: { mode: "100644", oid: ctx.repo.sha("HEAD:" + name), bytes: 3 },
    });
    const rename = await open("src/new-name.ts");
    expect(rename.objects?.before?.oid).toBe(ctx.repo.sha("main:src/old-name.ts"));
    expect(rename.objects?.after).toEqual(rename.objects?.before);
    expect((await open(path)).objects).toBeUndefined();
  });

  it("merges independent block decisions from two windows without reapproving a withdrawn range", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const route = "/v1/ui/reviews/" + id + "/workspace";
    const file = (await view(ctx, id)).files.find((f) => f.path === path)!;
    const mark = { kind: "file", path, fingerprint: file.fingerprint };
    const save = (data: object) => ui(ctx, "POST", route, { ...mark, ...data });
    await good(save({ block: 0, previous: [], value: [0] }));
    // Both windows see block 0 checked. A unchecks it while B checks 1.
    await good(save({ block: 0, previous: [0], value: [] }));
    expect(await good(save({ block: 1, previous: [0], value: "all" }))).toEqual({ ...mark, value: [1] });
    expect(await good(ui(ctx, "GET", route))).toContainEqual({ ...mark, value: [1] });
    // A stale undo would silently withdraw someone else's work. File-wide decisions compare all ranges.
    expect((await bad(save({ block: 0, previous: [0], value: [] }))).code).toBe("stale");
    expect((await bad(save({ previous: [], value: "all" }))).code).toBe("stale");
    // A selection that no window could have sent is the caller's mistake, whatever stands: checking a change never
    // empties a selection that has another, and the file has no third change.
    expect((await bad(save({ previous: [1], block: 0, value: [] }))).code).toBe("usage");
    expect((await bad(save({ previous: [1], block: 2, value: "all" }))).code).toBe("usage");
    // With no selection to compare, nothing is known to have moved.
    expect((await bad(save({ block: 0, value: "all" }))).code).toBe("invalid_action");
    expect((await good(save({ previous: [1], block: 0, value: "all" })))).toEqual({ ...mark, value: "all" });
    expect(await good(save({ previous: "all", block: 1, value: [0] }))).toEqual({ ...mark, value: [0] });
    expect((await view(ctx, id)).files.find(f => f.path === path)?.coverage).toMatchObject({ selection: [0], approved: false });
    expect((await itemView(ctx, id, "app-constants")).approval.state).toBe("none");
  });

  it("cannot replay a decision after another window undoes and reapproves the same item on unchanged code", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const before = await itemView(ctx, id, "app-constants");
    const item = before.id;
    const press = async (kind: "approve" | "unapprove", expected?: string) =>
      (await act(ctx, id, { kind, item, expected })).items.find(i => i.id === item)!;
    const first = await press("approve", before.decisionToken);
    const opened = await press("unapprove", first.decisionToken);
    expect(opened.approval.state).toBe("none");
    expect((await refused(ctx, id, { kind: "approve", item, expected: before.decisionToken })).code).toBe("stale");
    const later = await press("approve", opened.decisionToken);
    expect(later.decisionToken).not.toEqual(first.decisionToken);
    expect((await refused(ctx, id, { kind: "unapprove", item, expected: first.decisionToken })).code).toBe("stale");
    expect((await itemView(ctx, id, item)).approval).toEqual(later.approval);
    expect((await press("unapprove", later.decisionToken)).approval.state).toBe("none");
  });

  it("refuses a click for obsolete code, including before a UI refresh", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = await itemView(ctx, id, "app-constants");
    const file = (await view(ctx, id)).files.find((file) => file.path === path)!;
    expect(item.decisionToken).toMatch(/^[a-f0-9]{64}$/);
    ctx.repo.write(path, "export const b = 77;\n");
    ctx.repo.commit("someone edited the displayed code");
    expect(await refused(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken })).toMatchObject({ code: "stale", message: expect.stringMatching(/code changed/i) });
    expect(await bad(ui(ctx, "POST", "/v1/ui/reviews/" + id + "/workspace", { kind: "file", path, value: "all", fingerprint: file.fingerprint }))).toMatchObject({ code: "stale", message: expect.stringMatching(/code changed/i) });
    expect((await itemView(ctx, id, item.id)).approval.state).toBe("none");
    expect(rows(ctx, "SELECT * FROM review_decision")).toEqual([]);
  });

  it("commits just the inspected file, retains unrelated staged work and revokes affected approvals", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const base = "/v1/ui/reviews/" + id;
    const item = await itemView(ctx, id, "app-constants");
    const accepted = await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    const file = accepted.files.find((file) => file.path === path)!;
    expect(file.coverage).toMatchObject({ approved: false, unmapped: true }); // Named without line evidence.
    const fingerprint = file.fingerprint;
    await good(ui(ctx, "POST", base + "/workspace", { kind: "file", path, value: "all", fingerprint, previous: [] }));
    const { text, revision } = await good(ui<{ text: string; revision: string }>(ctx, "POST", base + "/source", { path, fingerprint }));
    const root = ctx.repo.root;
    ctx.repo.write("docs/notes.md", "Local staged note\n");
    git(root, "add", "--", "docs/notes.md");
    ctx.repo.write("other.md", "Untracked\n");
    const edited = text.replace("b = 20", "b = 21");
    const subject = "Adjust the upper limit after review";
    await bad(ui(ctx, "POST", base + "/source/commit", { path, revision, text: edited, subject: subject + "\nInvalid trailer" }));
    const { sha } = await good(ui<{ sha: string }>(ctx, "POST", base + "/source/commit", { path, revision, text: edited, subject }));
    expect(sha).toEqual(ctx.repo.sha("HEAD"));
    expect(git(root, "log", "-1", "--format=%s")).toBe(subject);
    expect(git(root, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")).toEqual(path);
    expect(git(root, "diff", "--cached", "--name-only")).toEqual("docs/notes.md");
    expect(readFileSync(join(root, "other.md"), "utf8")).toEqual("Untracked\n");
    expect(readFileSync(join(root, path), "utf8")).toBe(edited);
    const after = await view(ctx, id);
    expect(after.items.find((i) => i.id === item.id)?.approval.state).toBe("stale");
    expect(after.files.find((file) => file.path === path)?.coverage).toMatchObject({ approved: false, changed: true, covered: 1 });
    expect((await bad(ui(ctx, "POST", base + "/source/commit", { path, revision, text }))).message).toMatch(/changed/);
    expect(ctx.repo.sha("HEAD")).toBe(sha);
  });

  it("denies the agent token, out of scope paths and dirty or intervening writes", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const endpoint = "/v1/ui/reviews/" + id + "/source";
    const fingerprint = (await view(ctx, id)).files.find((file) => file.path === path)!.fingerprint;
    expect((await bad(agent(ctx, "POST", endpoint, { path, fingerprint }))).status).toBeGreaterThanOrEqual(400);
    for (const name of ["../.git/config", "docs/notes.md", "legacy.txt", ":(glob)**"]) {
      expect((await bad(ui(ctx, "POST", endpoint, { path: name, fingerprint }))).code).toBe("invalid_action");
    }
    const { revision } = await good(ui<{ revision: string }>(ctx, "POST", endpoint, { path, fingerprint }));
    const before = ctx.repo.sha("HEAD");
    ctx.repo.write(path, "external edit\n");
    const save = () => ui(ctx, "POST", endpoint + "/commit", { path, text: "my edit\n", revision });
    expect((await bad(save())).message).toMatch(/local changes/);
    expect(ctx.repo.sha("HEAD")).toEqual(before);
    expect(readFileSync(join(ctx.repo.root, path), "utf8")).toEqual("external edit\n");
    const head = ctx.repo.commit("external edit");
    expect((await bad(save())).message).toMatch(/changed/);
    expect(ctx.repo.sha("HEAD")).toEqual(head);
  });

  it("saves private state field by field and ignores stale keepalive values from another window", async () => {
    const ctx = await setup();
    const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
    const id = await seeded(ctx, author);
    const other = await seeded(ctx);
    const endpoint = (review: ReviewId) => "/v1/ui/reviews/" + review + "/navigation";
    await good(ui(ctx, "POST", endpoint(id), { _writtenAt: 40, page: "new", draft: "PRIVATE READING DRAFT" }));
    await good(ui(ctx, "POST", endpoint(id), { _writtenAt: 20, page: "old", editor: "src/app.ts" }));
    // The highest stamp held comes back beside the fields, for the page to stamp above.
    expect(await good(ui(ctx, "GET", endpoint(id)))).toEqual({ page: "new", draft: "PRIVATE READING DRAFT", editor: "src/app.ts", _writtenAt: 40 });
    expect(await good(ui(ctx, "GET", endpoint(other)))).toEqual({});
    expect((await bad(agent(ctx, "GET", endpoint(id)))).status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await contextOf(ctx, id, author))).not.toContain("PRIVATE READING DRAFT");
    expect((await bad(ui(ctx, "POST", endpoint(id), { _writtenAt: 9999999999999999, page: "bad" }))).code).toBe("usage");
  });
});

describe("history and dependency decisions", () => {
  const path = "src/app.ts";
  const base = (id: ReviewId) => "/v1/ui/reviews/" + id;
  const inspect = (ctx: Ctx, id: ReviewId, extra = {}) =>
    good(ui<import("../src/core/history/types").ChangeHistory>(ctx, "POST", base(id) + "/history", { path, ...extra }));
  async function edit(ctx: Ctx, id: ReviewId, from: number, to: number) {
    const fingerprint = (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint;
    const source = await good(ui<{ text: string; revision: string }>(ctx, "POST", base(id) + "/source", { path, fingerprint }));
    const text = source.text.replace("b = " + from, "b = " + to);
    const { sha } = await good(ui<{ sha: string }>(ctx, "POST", base(id) + "/source/commit", { path, revision: source.revision, text }));
    return sha;
  }

  it("separates the total change from each fix, refuses undo over a newer fix, and commits the confirmed inverse only", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const original = ctx.repo.sha("HEAD");
    const route = base(id) + "/history/revert";
    const fingerprint = (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint;
    await good(ui(ctx, "POST", base(id) + "/workspace", { kind: "file", path, value: "all", fingerprint, previous: [] }));
    const first = await edit(ctx, id, 20, 99);
    const stale = await inspect(ctx, id, { commit: first, reverse: true });
    expect(stale.revert).toHaveProperty("token");
    const second = await edit(ctx, id, 99, 123);
    const history = await inspect(ctx, id);
    expect(history).toMatchObject({ from: original, to: second, points: [{ kind: "file", sha: original }] });
    expect(history.commits.slice(0, 2).map((c) => [c.sha, c.origin])).toEqual([[second, "editor"], [first, "editor"]]);
    expect(history.diff?.text).toContain("b = 123");
    expect(history.diff?.text).toContain("b = 20");
    expect(history.diff?.text).not.toContain("b = 99");
    const single = await inspect(ctx, id, { commit: second });
    expect(single.diff?.text).toContain("b = 99");
    expect(single.diff?.text).not.toContain("b = 20");
    expect(single.from).toBe(first);
    expect((await inspect(ctx, id, { commit: first, reverse: true })).revert).toMatchObject({ reason: expect.stringContaining("depend") });
    await bad(ui(ctx, "POST", route, { path, commit: first, ...stale.revert }));
    expect(ctx.repo.sha("HEAD")).toBe(second);
    const reverse = await inspect(ctx, id, { commit: second, reverse: true });
    expect(reverse).toMatchObject({ from: second, to: first, revert: { token: expect.any(String) } });
    expect(reverse.diff?.text).toMatch(/^\+.*b = 99/m);
    const request = { path, commit: second, ...reverse.revert };
    await bad(agent(ctx, "POST", route, request));
    await bad(ui(ctx, "POST", route, { ...request, token: "a".repeat(64) }));
    ctx.repo.write("untracked.md", "draft");
    expect((await bad(ui(ctx, "POST", route, request))).message).toMatch(/local work/);
    expect(readFileSync(join(ctx.repo.root, "untracked.md"), "utf8")).toBe("draft");
    rmSync(join(ctx.repo.root, "untracked.md"));
    const reverted = await good(ui<{ sha: string }>(ctx, "POST", route, request));
    expect(ctx.repo.sha("HEAD")).toBe(reverted.sha);
    expect(ctx.repo.sha("HEAD^")).toBe(second);
    expect(git(ctx.repo.root, "rev-parse", "HEAD^{tree}")).toBe(git(ctx.repo.root, "rev-parse", first + "^{tree}"));
    expect((await inspect(ctx, id)).commits[0]?.origin).toBe("revert");
    await bad(ui(ctx, "POST", route, request));
    expect(ctx.repo.sha("HEAD")).toBe(reverted.sha);
  });

  it("disallows arbitrary history queries and unrecorded commits claiming an editor or agent trailer", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write(path, "unattributed");
    const commit = ctx.repo.commit("Review edit in " + path + "\n\nReview-Comment: " + id + "/1");
    const r = await inspect(ctx, id, { commit, reverse: true });
    expect(r.revert).toMatchObject({ reason: expect.stringMatching(/recorded/) });
    expect(r.commits[0]?.origin).toBe("other");
    for (const extra of [{ path: "outside.txt" }, { since: "a".repeat(40) }, { commit: "main" }, { commit: ctx.repo.sha("main") }, { file: "other.md" }]) {
      await bad(ui(ctx, "POST", base(id) + "/history", { path, ...extra }));
    }
  });

  it("groups unchanged consumers, reopens only my choices and remembers the rest across unrelated commits", async () => {
    const ctx = await setup();
    const consumers = ["one", "two", "three"];
    for (const name of consumers) ctx.repo.write("pages/" + name + ".tsx", 'import { b } from "../src/app.js";\nexport const value = b * 2;\n');
    ctx.repo.commit("Three consumers");
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Use b", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    const files = Object.fromEntries(consumers.map((name) => ["items/" + name + "/item.json", itemJson({ title: name, files: ["pages/" + name + ".tsx"] })]));
    await good(agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
      thread: null, files: { ...files, "review.json": manifest(id, undefined, consumers, { pr: PR }) },
    }));
    for (const name of consumers) {
      const item = await itemView(ctx, id, name);
      await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    }
    await edit(ctx, id, 20, 47);
    const changed = await view(ctx, id);
    expect(changed.items.every((i) => i.approval.state === "approved")).toBe(true);
    expect(changed.impacts).toHaveLength(1);
    const impact = changed.impacts![0]!;
    expect(impact.path).toBe(path);
    expect(impact.groups).toHaveLength(1);
    expect(impact.groups[0]?.reason).toBe("Imports b");
    expect(impact.groups[0]?.items.map((item) => item.id)).toEqual(["one", "three", "two"]);
    const route = base(id) + "/impacts";
    await bad(ui(ctx, "POST", route, { token: impact.token, reopen: ["unknown"] }));
    await good(ui(ctx, "POST", route, { token: impact.token, reopen: ["two"] }));
    expect((await view(ctx, id)).items.map((i) => i.approval.state)).toEqual(["approved", "none", "approved"]);
    ctx.repo.write("extra.md", "same behaviour");
    ctx.repo.commit("Unrelated");
    expect((await refresh(ctx, id)).impacts).toBeUndefined();
    await edit(ctx, id, 47, 48);
    const next = await view(ctx, id);
    expect(next.impacts?.[0]?.groups[0]?.items.map((i) => i.id)).toEqual(["one", "three"]);
    await bad(ui(ctx, "POST", route, { token: impact.token, reopen: [] }));
    await good(ui(ctx, "POST", route, { token: next.impacts![0]!.token, reopen: [] }));
    expect((await view(ctx, id)).impacts).toBeUndefined();
  });
});
