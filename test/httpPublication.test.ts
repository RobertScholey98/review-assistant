import { describe, expect, it } from "vitest";
import type {
  AgentContext,
  CommitResult,
  FileDiff,
  ImportResult,
  NewReviewResult,
  PullResult,
  Result,
  ReviewId,
  ReviewListing,
  WireFile,
} from "../src/core/types";
import { commitFiles, git, png, sha256, tempDir } from "./helpers";
import {
  type Ctx,
  TestGit,
  setup,
  agent,
  ui,
  good,
  bad,
  act,
  view,
  itemView,
  uploadImage,
  manifest,
  itemJson,
  PR,
  NO_PR,
  CONSTANTS,
  RENAME,
  writerReview,
  seeded,
  rows,
} from "./httpHarness";
import { pinned } from "./pinsHarness";

describe("an agent writes a review and the window reads it", () => {
  it("goes from an empty review to chapters, items, files and images", async () => {
    const ctx = await setup();
    const { id, thread } = await writerReview(ctx, true);
    expect((await view(ctx, id)).review).toMatchObject({ title: "Feature work", base: "main", tip: "feature", settledAt: null });
    const empty = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    expect(Object.keys(empty.files).sort()).toEqual([".gitignore", "GUIDE.md", "review.json"]);
    expect(empty.items).toEqual([]);

    // An image is posted to its own hash, and nothing else is taken under that name.
    const shot = png(8, 6, [20, 120, 110]);
    const wrong = await fetch(`${ctx.url}/v1/agent/blobs/${"0".repeat(64)}`, { method: "POST", headers: { authorization: `Bearer ${ctx.agentToken}`, "content-type": "image/png" }, body: new Uint8Array(shot) });
    expect(wrong.status).toBe(401);
    const hash = sha256(shot);
    expect(await good(agent<{ missing: string[] }>(ctx, "POST", "/v1/agent/blobs/missing", { hashes: [hash] }))).toEqual({ missing: [hash] });

    const files: Record<string, WireFile> = {
      "review.json": manifest(id, undefined, ["rename-helper", "app-constants"]),
      "items/app-constants/item.json": itemJson({ ...CONSTANTS, shots: [{ label: "The settings page", after: "after.png" }], pros: ["One more constant."], tests: [{ file: "src/app.test.ts", name: "exports d", proves: "d is there." }] }),
      "items/app-constants/after.png": { blob: hash as never },
      "items/rename-helper/item.json": itemJson(RENAME),
    };
    // Named but not uploaded yet: the commit says so, and writes nothing.
    const early = await agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files });
    expect(early.status).toBe(422);
    expect(!early.result.ok && early.result.error.code === "validation_failed" && early.result.error.issues.map((i) => i.code)).toEqual(["missing_image"]);
    await uploadImage(ctx, shot);
    expect(await good(agent<{ missing: string[] }>(ctx, "POST", "/v1/agent/blobs/missing", { hashes: [hash] }))).toEqual({ missing: [] });

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread, files }));
    expect(dry).toMatchObject({ created: ["app-constants", "rename-helper"], changed: [], unchanged: 0, chapters: true });
    expect((await view(ctx, id)).items).toEqual([]);
    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files, note: "First chapter" }));
    // The first chapter comes before the PR description, which the agent writes last, so the commit warns of that alone.
    expect(committed).toMatchObject({ created: ["app-constants", "rename-helper"], changed: [], unchanged: 0, chapters: true, pr: false });
    expect(committed.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message])).toEqual([NO_PR]);
    const again = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files }));
    expect(again).toMatchObject({ created: [], changed: [], unchanged: 2, chapters: false });
    // Last, the PR description, which the window then reads.
    const described = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: { "review.json": manifest(id, undefined, ["rename-helper", "app-constants"], { pr: PR }) } }));
    expect(described).toMatchObject({ created: [], changed: [], pr: true, warnings: [] });

    const v = await view(ctx, id);
    expect(v.git).toEqual({ kind: "ok", baseSha: ctx.repo.sha("main"), tipSha: ctx.repo.sha("feature"), mergeBase: ctx.repo.sha("main") });
    expect(v.project.name).toBe(ctx.repo.root.split(/[\\/]/).pop());
    expect(v.chapters).toEqual([
      { n: 1, title: "Core", blurb: "The app's own code.", ready: true, files: 3 },
      { n: 2, title: "Docs", blurb: "What is written down.", ready: false, files: 0 },
    ]);
    // review.json's order, not the folders'.
    expect(v.items.map((i) => i.id)).toEqual(["rename-helper", "app-constants"]);
    expect(v.items[1]).toMatchObject({ chapter: 1, title: "Constants grow a fourth", visible: true, ruling: "not-ruled", approval: { state: "none" }, freshness: "current", threads: [], status: "none", files: 2 });
    expect(v.files.map((f) => [f.path, f.status, f.items])).toEqual([
      ["legacy.txt", "deleted", []],
      ["src/added.ts", "added", ["app-constants"]],
      ["src/app.ts", "modified", ["app-constants"]],
      ["src/new-name.ts", "renamed", ["rename-helper"]],
    ]);
    expect(v.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 0, none: 2 });
    expect(v.pr).toEqual(PR);
    expect(v.tipCheckout?.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    // The agent's own thread comes with its id alone: the app gives it a title, and asks T3 once where its page is.
    expect(v.threads.map((t) => [t.n, t.scope, t.thread, t.title, t.link, t.phase.kind])).toEqual([
      [1, { kind: "review", purpose: "generate" }, thread, "Write the review: Feature work", null, "started"],
    ]);
    expect(ctx.bridge.linked).toEqual([]);

    const item = await itemView(ctx, id, "app-constants");
    expect(item.content.shots).toEqual([{ label: "The settings page", before: null, after: { blob: hash, name: "after.png" }, same: false, note: null }]);
    expect(item.revision).toMatchObject({ n: 1, thread: 1, note: "First chapter" });
    expect(item.history).toEqual([]);
    expect(item.files).toEqual([
      { path: "src/app.ts", change: { path: "src/app.ts", added: 2, removed: 1, status: "modified", binary: false, from: null } },
      { path: "src/added.ts", change: { path: "src/added.ts", added: 1, removed: 0, status: "added", binary: false, from: null } },
    ]);

    const image = await fetch(`${ctx.url}/v1/ui/blobs/${hash}`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` } });
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer()).equals(shot)).toBe(true);
    expect((await fetch(`${ctx.url}/v1/ui/blobs/${hash}`)).status).toBe(401);

    const diff = await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/app.ts")}`));
    expect(diff).toMatchObject({ path: "src/app.ts", from: "main", to: "feature" });
    expect(diff.text).toContain("+export const d = 4;");
    expect((await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/new-name.ts")}`))).text).toBeNull();
    expect(await bad(ui(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=README.md`))).toMatchObject({ status: 404 });

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${thread}`));
    expect(context.thread).toEqual({ n: 1, scope: { kind: "review", purpose: "generate" }, mode: "tip", branch: "feature", message: "", closed: false, settles: false, roundsSent: false, author: true });
    expect(context.uncovered).toEqual(["legacy.txt"]);
    expect(context.items.map((i) => i.id)).toEqual(["rename-helper", "app-constants"]);
    expect(context.item).toBeNull();
    expect(context.next).toEqual([`review pull ${id}`, `review commit ${id} --note "<what you wrote>"`]);

    // One item pulled, rewritten and committed leaves the other alone.
    const one = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    expect(one.items).toEqual(["rename-helper"]);
    expect(Object.keys(one.files).filter((p) => p.startsWith("items/"))).toEqual(["items/rename-helper/item.json"]);
    const rewritten = { ...one.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name.", files: ["src/new-name.ts", "README.md"] }) };
    const second = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: rewritten }));
    expect(second).toMatchObject({ created: [], changed: ["rename-helper"], unchanged: 0, chapters: false });
    expect(second.warnings.map((w) => [w.code, w.file])).toEqual([["file_not_in_diff", "items/rename-helper/item.json"]]);
    const renamed = await itemView(ctx, id, "rename-helper");
    expect(renamed.content.summary).toBe("The helper moved to a clearer name.");
    expect(renamed.revision).toMatchObject({ n: 2, thread: null });
    expect(renamed.history.map((r) => r.n)).toEqual([1]);
    expect(renamed.files[1]).toEqual({ path: "README.md", change: null });

    // A chapter can't go while an item is in it, and an item can be removed.
    const dropped = await agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, [{ n: 2, title: "Docs", blurb: "" }]) } });
    expect(dropped.status).toBe(422);
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }))).toMatchObject({ removed: ["rename-helper"] });
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants"]);
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }))).toMatchObject({ status: 404 });

    const listed = await good(agent<ReviewListing[]>(ctx, "GET", `/v1/agent/reviews?path=${encodeURIComponent(ctx.repo.root)}`));
    expect(listed.map((r) => [r.id, r.tally.total, r.generating])).toEqual([[id, 1, false]]);
  });

  it("warns about an item that runs long or reads like a machine, and commits it all the same", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const questions = ["Keep the old name as an alias?", "Rename the tests too?", "Move the docs?", "Tell the other teams?"];
    const files = { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, title: `The helper's file is renamed${", and renamed again".repeat(4)}`, summary: "We delve into the helper.", open: questions }) };
    const warnings = [
      ["over_limit", "warning", "items/rename-helper/item.json", "/title", "the title is 104 characters, over the limit of 90; cut it"],
      ["over_limit", "warning", "items/rename-helper/item.json", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones the user must answer, or split the item"],
      ["style", "warning", "items/rename-helper/item.json", "/summary", '"delve" is a banned word; use a plain one'],
    ];
    const lines = (result: CommitResult) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files }));
    expect(dry.changed).toEqual(["rename-helper"]);
    expect(lines(dry)).toEqual(warnings);
    expect((await itemView(ctx, id, "rename-helper")).content.open).toEqual([]);

    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
    expect(committed.changed).toEqual(["rename-helper"]);
    expect(lines(committed)).toEqual(warnings);
    const stored = await itemView(ctx, id, "rename-helper");
    expect(stored.content.open).toEqual(questions);
    expect(stored.revision.n).toBe(2);
  });

  it("warns about a chapter whose title or blurb reads like a machine, and commits the chapters all the same", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const files = { "review.json": manifest(id, [{ n: 1, title: "The pivotal core", blurb: "The app's own code \u2014 and its constants." }, { n: 2, title: "Docs", blurb: "What is written down." }], ["app-constants", "rename-helper"]) };
    const warnings = [
      ["style", "warning", "review.json", "/chapters/0/title", '"pivotal" is a banned word; use a plain one'],
      ["style", "warning", "review.json", "/chapters/0/blurb", "an em dash (\u2014); use a full stop or a comma"],
    ];
    const lines = (result: CommitResult) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
    const chapters = async () => (await view(ctx, id)).chapters.map((c) => [c.n, c.title, c.blurb]);

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files }));
    expect(lines(dry)).toEqual(warnings);
    expect(await chapters()).toEqual([[1, "Core", "The app's own code."], [2, "Docs", "What is written down."]]);

    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
    expect(committed).toMatchObject({ created: [], changed: [], chapters: true });
    expect(lines(committed)).toEqual(warnings);
    expect(await chapters()).toEqual([[1, "The pivotal core", "The app's own code \u2014 and its constants."], [2, "Docs", "What is written down."]]);
  });

  it("refuses a review of something that isn't there", async () => {
    const ctx = await setup();
    const body = { title: "T", base: "main", tip: "feature", thread: null, path: ctx.repo.root };
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, tip: "no-such-branch" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, base: "--all" }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, path: tempDir("review-plain-") }))).toMatchObject({ status: 404, code: "not_found" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, title: "  " }))).toMatchObject({ status: 400 });
  });
});

describe("the last look before an agent's write", () => {
  it("sees the reviewed branch leave its checkout as that look begins, and removes nothing", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    const root = `/v1/agent/reviews/${id}`;
    const { basis } = await good(agent<PullResult>(ctx, "GET", `${root}/pull`));
    const state = reader.state.bind(reader);
    let looks = 0;
    reader.state = (...args) => {
      if (++looks === 2) git(ctx.repo.root, "switch", "--detach", "feature");
      return state(...args);
    };
    expect(await bad(agent(ctx, "POST", `${root}/remove`, { thread: null, basis, items: ["rename-helper"] }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(looks).toBe(2);
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants", "rename-helper"]);
  });

  it.each([
    ["the reviewed branch gains a commit", (ctx: Ctx) => {
      ctx.repo.write("docs/later.md", "Later.\n");
      ctx.repo.commit("Later");
    }],
    ["the base gains a commit", (ctx: Ctx) => commitFiles(ctx.repo, "main", "main", { "docs/later.md": "Later.\n" })],
    ["the base goes back a commit", (ctx: Ctx) => void git(ctx.repo.root, "branch", "-f", "main", "main~1")],
    ["the base moves to the reviewed branch", (ctx: Ctx) => void git(ctx.repo.root, "branch", "-f", "main", "feature")],
  ])("removes nothing and publishes nothing when %s while that look finds the checkout", async (_, move) => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    commitFiles(ctx.repo, "main", "main", { "docs/base.md": "The base went on.\n" });
    const id = await seeded(ctx);
    const root = `/v1/agent/reviews/${id}`;
    const kept = () => rows(ctx, "SELECT id, revision FROM item ORDER BY id");
    const before = kept();
    const refs = () => git(ctx.repo.root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");
    const was = [ctx.repo.sha("main"), ctx.repo.sha("feature")];
    // A publication looks at git once more than a removal does, before its turn to write.
    for (const [write, last] of [["remove", 2], ["commit", 3]] as const) {
      const { basis, files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=rename-helper`));
      const look = reader.moveBetween(last, () => move(ctx));
      const sent = write === "remove" ? { items: ["rename-helper"] } : { files: { ...files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "Said otherwise." }) } };
      const at = refs();
      expect(await bad(agent(ctx, "POST", `${root}/${write}`, { thread: null, basis, ...sent }))).toMatchObject({ status: 409, code: "invalid_action" });
      expect([look.moved, refs() === at]).toEqual([true, false]);
      expect(kept()).toEqual(before);
      look.stop();
      git(ctx.repo.root, "branch", "-f", "main", was[0]!);
      git(ctx.repo.root, "reset", "-q", "--hard", was[1]!);
    }
  });
});

describe("a commit whose pins git has yet to write", () => {
  it("is told to the window first, so a reading that began before it isn't shown while git works", async () => {
    const ctx = await setup();
    const told: number[] = [];
    // What git holds of the review when the window hears of a change with the item stored.
    const stop = ctx.server.service.subscribe((event) => {
      if (event.kind === "review" && rows(ctx, "SELECT id FROM item").length > 0) told.push(pinned(ctx.repo.root).length);
    });
    await seeded(ctx);
    stop();
    expect(told[0]).toBe(0);
    expect(pinned(ctx.repo.root)).toHaveLength(2);
  });
});

describe("an item's why and its evidence", () => {
  const send = (ctx: Ctx, id: ReviewId, route: "validate" | "commit", items: Record<string, WireFile>) =>
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/${route}`, { thread: null, files: { "review.json": manifest(id), ...items } });
  const refusedFor = async (pending: ReturnType<typeof send>) => {
    const { result } = await pending;
    return !result.ok && result.error.code === "validation_failed" ? result.error.issues.map((i) => [i.code, i.severity, i.file, i.pointer]) : result;
  };
  const warned = (result: CommitResult) => result.warnings.map((w) => [w.code, w.file, w.pointer, w.message]);
  const NEW = "items/new-one/item.json";

  it("accepts an evidenced change whose purpose fits in its summary", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = { [NEW]: itemJson({ title: "Enable the new screen", summary: "The screen is available in settings.", files: ["src/added.ts"], why: null, noEvidence: null,
      excerpts: [{ file: "src/added.ts", before: null, after: "export const added = true;", caption: "The flag is enabled." }] }) };
    expect(warned(await good(send(ctx, id, "validate", item)))).toEqual([]);
    expect((await good(send(ctx, id, "commit", item))).created).toEqual(["new-one"]);
    expect((await itemView(ctx, id, "new-one")).content.why).toBeNull();
  });

  it("keeps a concise rewrite without generating a warning or a Tighten request", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, title: "The helper is renamed", why: null }) }));
    expect(done.changed).toEqual(["rename-helper"]);
    expect(warned(done)).toEqual([]);
    expect((await itemView(ctx, id, "rename-helper")).content.why).toBeNull();
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("refuses a new item that nothing shows and no noEvidence explains, takes it with one, and only warns once the review has it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const bare = { title: "A new one", files: ["src/added.ts"], noEvidence: null };
    expect(await refusedFor(send(ctx, id, "commit", { [NEW]: itemJson(bare) }))).toEqual([["no_evidence", "error", NEW, "/noEvidence"]]);
    const said = await good(send(ctx, id, "commit", { [NEW]: itemJson({ ...bare, noEvidence: "A flag nothing reads yet has nothing to show." }) }));
    expect([said.created, warned(said)]).toEqual([["new-one"], []]);
    const rewritten = await good(send(ctx, id, "commit", { [NEW]: itemJson({ ...bare, title: "A new one, renamed" }) }));
    expect([rewritten.changed, warned(rewritten).map(([code]) => code)]).toEqual([["new-one"], ["no_evidence", "file_without_evidence"]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("warns only of the items a commit creates or changes, so an item left as it was draws nothing", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const OLD = "items/rename-helper/item.json";
    const old = { [OLD]: itemJson({ ...RENAME, visible: true, why: null, noEvidence: null }) };
    const first = await good(send(ctx, id, "commit", old));
    expect(warned(first).map(([code, file]) => [code, file])).toEqual([
      ["no_evidence", OLD],
      ["no_steps", OLD],
      ["file_without_evidence", OLD],
    ]);
    const constants = itemJson({ ...CONSTANTS, summary: "Four constants now.", noEvidence: null, excerpts: [{ file: "src/app.ts", caption: "d is new.", before: null, after: "export const d = 4;" }] });
    const done = await good(send(ctx, id, "commit", { ...old, "items/app-constants/item.json": constants }));
    expect([done.changed, done.unchanged, warned(done).map(([code, file]) => [code, file])]).toEqual([["app-constants"], 1, [["file_without_evidence", "items/app-constants/item.json"]]]);
  });

  it("takes a why set back to null as a new revision, and a pull and a commit after it write nothing", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const cleared = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, why: null }) }));
    expect([cleared.changed, (await itemView(ctx, id, "rename-helper")).revision.n]).toEqual([["rename-helper"], 2]);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    const again = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: pulled.files }));
    expect([again.created, again.changed, again.unchanged, again.warnings]).toEqual([[], [], 2, []]);
    expect((await itemView(ctx, id, "rename-helper")).revision.n).toBe(2);
  });

  it("warns of a visible item with no steps, commits it, and doesn't count it toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { [NEW]: itemJson({ title: "A new one", files: ["src/added.ts"], visible: true }) }));
    expect([done.created, warned(done)]).toEqual([["new-one"], [["no_steps", NEW, "/steps", "a user would see this change, and the item gives no steps to see it; write steps a person can follow from a clean checkout, or leave this warning when the change can't be run from one"]]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("warns of each file that no excerpt and no test names, and doesn't count it toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(
      send(ctx, id, "commit", {
        [NEW]: itemJson({
          title: "A new one",
          files: ["src/app.ts", "src/added.ts", "src/new-name.ts"],
          noEvidence: null,
          excerpts: [{ file: "src/app.ts", caption: "b moves.", before: "export const b = 2;", after: "export const b = 20;" }],
          tests: [{ file: "src/new-name.ts", name: "helps", proves: "The helper still helps." }],
        }),
      }),
    );
    expect([done.created, warned(done)]).toEqual([["new-one"], [["file_without_evidence", NEW, "/files", "no excerpt or test names src/added.ts; show what changed in each with an excerpt or a test"]]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("counts a why that says again a sentence of the summary toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name.", why: "The helper moved to a clearer name." }) }));
    expect(warned(done).map(([code, , pointer]) => [code, pointer])).toEqual([["style", "/why"]]);
    expect((await view(ctx, id)).needsTightening).toBe(1);
  });
});

describe("a review's reading order", () => {
  const TWO = [
    { why: "The helper moves", items: ["rename-helper"] },
    { why: "Constants grow", items: ["app-constants"] },
  ];
  type Files = Record<string, WireFile>;
  const pathed = (id: string, path: unknown): WireFile => manifest(id, undefined, [], { path });
  const commit = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
  const validate = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files });
  const pull = (ctx: Ctx, id: ReviewId) => good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
  const context = (ctx: Ctx, id: ReviewId) => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context`));
  /** What a pulled `review.json` holds. */
  const manifestOf = (pulled: PullResult): Record<string, unknown> => {
    const file = pulled.files["review.json"];
    return file !== undefined && "text" in file ? (JSON.parse(file.text) as Record<string, unknown>) : {};
  };
  const refusal = async (pending: Promise<{ status: number; result: Result<unknown> }>) => {
    const { status, result } = await pending;
    return { status, issues: !result.ok && result.error.code === "validation_failed" ? result.error.issues.map((i) => [i.code, i.file, i.pointer, i.message]) : [] };
  };
  const warned = (result: { readonly warnings: CommitResult["warnings"] }) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
  const unplaced = (item: string) => ["unplaced_item", "warning", "review.json", "/path", `no group of the reading order names ${item}; add it to a group of review.json's path`];
  const NOTES = { "items/notes/item.json": itemJson({ title: "The notes stay", chapter: 2, files: ["src/added.ts"] }) };

  it("is stored as the agent wrote it, read by the window and an agent, and written back by a pull", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).path).toBeNull();
    expect((await context(ctx, id)).path).toBeNull();
    expect("path" in manifestOf(await pull(ctx, id))).toBe(false);

    // Validating says the order would change, and changes nothing.
    expect(await good(validate(ctx, id, { "review.json": pathed(id, TWO) }))).toMatchObject({ created: [], changed: [], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toBeNull();

    expect(await good(commit(ctx, id, { "review.json": pathed(id, TWO) }))).toMatchObject({ created: [], changed: [], unchanged: 0, chapters: false, path: true, warnings: [] });
    const after = await view(ctx, id);
    expect(after.path).toEqual({ groups: TWO, unplaced: [] });
    // The review's own order is as it was.
    expect(after.items.map((i) => i.id)).toEqual(["app-constants", "rename-helper"]);
    expect((await context(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });

    const pulled = await pull(ctx, id);
    expect(manifestOf(pulled).path).toEqual(TWO);
    // What a pull wrote commits as nothing changed.
    expect(await good(commit(ctx, id, pulled.files))).toMatchObject({ created: [], changed: [], unchanged: 2, chapters: false, path: false, warnings: [] });
  });

  it("keeps its reading order through a commit that leaves path out, and has none after one that gives an empty path", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, TWO) }));
    const rewritten = await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }));
    expect(rewritten).toMatchObject({ changed: ["rename-helper"], path: false, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });

    expect(await good(commit(ctx, id, { "review.json": pathed(id, []) }))).toMatchObject({ created: [], changed: [], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toBeNull();
    expect("path" in manifestOf(await pull(ctx, id))).toBe(false);
    // With none stored, an empty path changes nothing.
    expect((await good(commit(ctx, id, { "review.json": pathed(id, []) }))).path).toBe(false);
  });

  it("refuses a group that names an item the review won't have, and takes one the same commit adds", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const groups = [
      { why: "The helper moves", items: ["rename-helper", "notes"] },
      { why: "Constants grow", items: ["app-constants"] },
    ];
    const wrong = { "review.json": pathed(id, groups) };
    const issues = [["invalid_path", "review.json", "/path/0/items/1", "the review has no item notes, and this working copy adds none; name an item the review has, or take it out"]];
    expect(await refusal(validate(ctx, id, wrong))).toEqual({ status: 422, issues });
    expect(await refusal(commit(ctx, id, wrong))).toEqual({ status: 422, issues });
    expect((await view(ctx, id)).path).toBeNull();

    expect(await good(commit(ctx, id, { ...wrong, ...NOTES }))).toMatchObject({ created: ["notes"], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups, unplaced: [] });
  });

  it("refuses a group that breaks a rule of its own, each with a pointer to the place", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const broken = {
      "review.json": pathed(id, [
        { why: "Why the helper has a new name", items: ["rename-helper", "rename-helper"] },
        { why: "", items: [] },
        { why: "Constants grow", items: ["rename-helper"] },
      ]),
    };
    const issues = [
      ["invalid_path", "review.json", "/path/0/why", "the why is 7 words, over the limit of 5; cut it"],
      ["invalid_path", "review.json", "/path/0/items/1", "rename-helper is named twice in this group; name it once"],
      ["invalid_path", "review.json", "/path/1/why", "this group has no why; say in at most 5 words why its items belong together"],
      ["invalid_path", "review.json", "/path/1/items", "this group has no items; name at least one, or delete the group"],
      ["invalid_path", "review.json", "/path/2/items/0", "rename-helper is already in the group at /path/0; an item belongs in one group"],
    ];
    expect(await refusal(validate(ctx, id, broken))).toEqual({ status: 422, issues });
    expect(await refusal(commit(ctx, id, broken))).toEqual({ status: 422, issues });
    expect((await view(ctx, id)).path).toBeNull();
  });

  it("warns about each item no group names, once the review has a reading order or the commit gives one", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // The review has no reading order yet, so an item added without one draws nothing.
    expect(warned(await good(commit(ctx, id, { "review.json": manifest(id), ...NOTES })))).toEqual([]);

    const partial = { "review.json": pathed(id, [{ why: "The helper moves", items: ["rename-helper"] }]) };
    expect(warned(await good(validate(ctx, id, partial)))).toEqual([unplaced("app-constants"), unplaced("notes")]);
    expect(warned(await good(commit(ctx, id, partial)))).toEqual([unplaced("app-constants"), unplaced("notes")]);
    expect((await view(ctx, id)).path).toEqual({ groups: [{ why: "The helper moves", items: ["rename-helper"] }], unplaced: ["app-constants", "notes"] });

    // It has one now, so a commit that leaves path out is warned about every item still unplaced, the new one too.
    const later = await good(commit(ctx, id, { "review.json": manifest(id), "items/late/item.json": itemJson({ title: "A late addition", files: ["src/app.ts"] }) }));
    expect(warned(later)).toEqual([unplaced("app-constants"), unplaced("notes"), unplaced("late")]);
    // An agent reads them in the review's own order.
    expect((await context(ctx, id)).path?.unplaced).toEqual(["app-constants", "late", "notes"]);
  });

  it("checks a why against the voice rules", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(commit(ctx, id, { "review.json": pathed(id, [{ why: "We leverage the rename", items: ["rename-helper", "app-constants"] }]) }));
    expect(warned(done)).toEqual([["style", "warning", "review.json", "/path/0/why", '"leverage" is a banned word; use a plain one']]);
    expect(done.path).toBe(true);
  });

  it("keeps the stored order when an item is removed, which is left out of what is read until it is written again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, TWO) }));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    // Its group emptied, so the group is not read either.
    const left = [{ why: "Constants grow", items: ["app-constants"] }];
    expect((await view(ctx, id)).path).toEqual({ groups: left, unplaced: [] });
    expect((await context(ctx, id)).path).toEqual({ groups: left, unplaced: [] });
    // A pull writes the groups as they read, so the copy it wrote still commits.
    expect(manifestOf(await pull(ctx, id)).path).toEqual(left);

    // A commit of what that pull wrote is no change to the order, whatever else it carries, and the stored one stays whole.
    const reworded = await good(commit(ctx, id, { "review.json": pathed(id, left), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The constants grew by one." }) }));
    expect(reworded).toMatchObject({ changed: ["app-constants"], path: false, warnings: [] });

    // The stored order still names the removed item: written again, it is back in its group. The copy was pulled
    // before, so its path is the one that left the item out.
    const back = await good(commit(ctx, id, { "review.json": pathed(id, left), "items/rename-helper/item.json": itemJson(RENAME) }));
    expect(back).toMatchObject({ created: ["rename-helper"], path: false, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });
  });

  it("reads as having no reading order once every item its groups name is removed, to the window, an agent and a pull", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, [{ why: "The helper moves", items: ["rename-helper"] }]) }));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect((await view(ctx, id)).path).toBeNull();
    expect((await context(ctx, id)).path).toBeNull();
    const pulled = await pull(ctx, id);
    expect("path" in manifestOf(pulled)).toBe(false);
    // The copy that pull wrote commits as no change, with no warning that an item is unplaced.
    expect(await good(commit(ctx, id, { "review.json": manifest(id) }))).toMatchObject({ path: false, warnings: [] });
    // Written again, the item brings its group back.
    await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson(RENAME) }));
    expect((await view(ctx, id)).path).toEqual({ groups: [{ why: "The helper moves", items: ["rename-helper"] }], unplaced: ["app-constants"] });
  });

  it("comes in with an imported guide, which is warned about an item it doesn't place and refused an item it doesn't have", async () => {
    const ctx = await setup();
    const guide = (path: unknown) => ({
      path: ctx.repo.root,
      title: "Feature Review Guide",
      base: "main",
      tip: "feature",
      describedAt: ctx.repo.sha("feature"),
      files: {
        "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["notes", "app-constants"], { path }),
        "items/app-constants/item.json": itemJson(CONSTANTS),
        "items/notes/item.json": itemJson({ title: "The notes stay", files: ["docs/notes.md"] }),
      },
      verdicts: [],
    });
    expect(await refusal(agent(ctx, "POST", "/v1/agent/import", guide([{ why: "Constants grow", items: ["app-constants", "gone"] }])))).toEqual({
      status: 422,
      issues: [["invalid_path", "review.json", "/path/0/items/1", "the review has no item gone, and this working copy adds none; name an item the review has, or take it out"]],
    });
    const result = await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", guide([{ why: "Constants grow", items: ["app-constants"] }])));
    expect(warned(result)).toEqual([unplaced("notes"), NO_PR]);
    expect((await view(ctx, result.review.id)).path).toEqual({ groups: [{ why: "Constants grow", items: ["app-constants"] }], unplaced: ["notes"] });
  });
});

describe("a review's PR description", () => {
  type Files = Record<string, WireFile>;
  const commit = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
  const validate = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files });
  const pull = (ctx: Ctx, id: ReviewId) => good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
  const manifestOf = (pulled: PullResult): Record<string, unknown> => {
    const file = pulled.files["review.json"];
    return file !== undefined && "text" in file ? (JSON.parse(file.text) as Record<string, unknown>) : {};
  };
  const warned = (result: { readonly warnings: CommitResult["warnings"] }) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
  const described = (id: string, pr: unknown): WireFile => manifest(id, undefined, [], { pr });
  const REWRITTEN = { title: "Grow the constants by one", body: "The app gains a fourth constant.\n\n- Checked with `npm test`.\n- Read by hand." };
  /** A review of `feature` with the same two items as `seeded`, written with no PR description. */
  const undescribed = async (ctx: Ctx): Promise<ReviewId> => {
    const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    await good(commit(ctx, id, { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) }));
    return id;
  };

  it("is stored as the agent wrote it, read by the window, written back by a pull, and kept by a commit that leaves it out", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).pr).toEqual(PR);
    expect(manifestOf(await pull(ctx, id)).pr).toEqual(PR);

    // Validating says the description would change, and changes nothing.
    expect(await good(validate(ctx, id, { "review.json": described(id, REWRITTEN) }))).toMatchObject({ created: [], changed: [], path: false, pr: true, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(PR);
    expect(await good(commit(ctx, id, { "review.json": described(id, REWRITTEN) }))).toMatchObject({ created: [], changed: [], pr: true, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(REWRITTEN);

    // A commit that leaves pr out keeps it, and so does one that gives it back as a pull wrote it.
    const kept = await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }));
    expect(kept).toMatchObject({ changed: ["rename-helper"], pr: false, warnings: [] });
    expect(await good(commit(ctx, id, (await pull(ctx, id)).files))).toMatchObject({ changed: [], pr: false, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(REWRITTEN);
  });

  it("warns a review with items and none, by validate and commit alike, and never refuses the commit", async () => {
    const ctx = await setup();
    const id = await undescribed(ctx);
    expect((await view(ctx, id)).pr).toBeNull();
    expect("pr" in manifestOf(await pull(ctx, id))).toBe(false);
    expect(warned(await good(validate(ctx, id, { "review.json": manifest(id) })))).toEqual([NO_PR]);
    expect(warned(await good(commit(ctx, id, { "review.json": manifest(id) })))).toEqual([NO_PR]);
    // A review with no items yet has nothing to describe, so the one warning is that it is empty.
    const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Empty", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    expect(warned(await good(commit(ctx, empty, { "review.json": manifest(empty) }))).map(([code]) => code)).toEqual(["empty_review"]);
    // Written, the warning is gone.
    expect(warned(await good(commit(ctx, id, { "review.json": described(id, PR) })))).toEqual([]);
    expect((await view(ctx, id)).pr).toEqual(PR);
  });

  it("warns a description over either limit and stores it, and refuses a title with a line break", async () => {
    const ctx = await setup();
    const id = await undescribed(ctx);
    const long = { title: "t".repeat(73), body: Array.from({ length: 200 }, () => "word").join(" ") };
    expect(warned(await good(commit(ctx, id, { "review.json": described(id, long) })))).toEqual([
      ["over_limit", "warning", "review.json", "/pr/title", "the PR title is 73 characters, over the limit of 72; cut it"],
      ["over_limit", "warning", "review.json", "/pr/body", "the PR body is 200 words, over the limit of 150; say what the branch does and why, then how it was checked"],
    ]);
    expect((await view(ctx, id)).pr).toEqual(long);
    const broken = await commit(ctx, id, { "review.json": described(id, { ...PR, title: "Two\nlines" }) });
    expect([broken.status, !broken.result.ok && broken.result.error.code === "validation_failed" && broken.result.error.issues.map((i) => [i.code, i.pointer, i.message])]).toEqual([
      422,
      [["invalid_manifest", "/pr/title", "the title is one line; put the rest in body"]],
    ]);
    expect((await view(ctx, id)).pr).toEqual(long);
  });
});

describe("a review whose words need tightening", () => {
  const commit = (ctx: Ctx, id: ReviewId, files: Record<string, WireFile>) => good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));

  it("counts the items whose words draw a length or voice warning, and no others", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).needsTightening).toBe(0);
    const done = await commit(ctx, id, {
      "review.json": manifest(id),
      "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "We delve into the helper." }),
      "items/notes/item.json": itemJson({ title: "The notes stay", files: ["src/added.ts"], open: ["Keep them?", "Move them?", "Date them?", "Sign them?"] }),
      // A warning that isn't about the item's words doesn't count.
      "items/loose/item.json": itemJson({ title: "Nothing to point at", files: [] }),
    });
    expect(done.warnings.map((w) => [w.code, w.file])).toEqual([
      ["no_files", "items/loose/item.json"],
      ["over_limit", "items/notes/item.json"],
      ["style", "items/rename-helper/item.json"],
    ]);
    expect((await view(ctx, id)).needsTightening).toBe(2);

    await commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper has a new file." }) });
    expect((await view(ctx, id)).needsTightening).toBe(1);
  });

  it("preserves each note’s exact origin, refuses cross-item or stale edits and never stores previous drafts", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const url = `/v1/ui/reviews/${id}/workspace`;
    const current = await view(ctx, id);
    if (current.git.kind !== "ok") throw new Error("Expected git evidence");
    const seen = { tip: current.git.tipSha, base: current.git.baseSha };
    const item = "app-constants";
    const diff = { file: "src/app.ts", lines: { side: "after", from: 1, to: 2 } };
    const about = { kind: "diff", item, diff, quote: "quoted range" };
    const notes = [{ about, seen, text: "Check the threshold" }, { about: { kind: "item", item }, seen, text: "Ask first" }];
    const saved = { kind: "note", item, notes, value: "Check the threshold\n\nAsk first" };
    await good(ui(ctx, "POST", url, { ...saved, previous: "" }));
    expect(await good(ui(ctx, "GET", url))).toContainEqual(saved);
    expect(JSON.stringify(await view(ctx, id))).not.toContain(notes[0]!.text);
    const edit = { kind: "note", item, notes: [], value: "" };
    await bad(ui(ctx, "POST", url, { ...edit, previous: "a different window" }));
    await bad(ui(ctx, "POST", url, { ...saved, value: "Unrelated text" }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about: { ...about, item: "other" }, text: "Wrong item" }] }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about, seen: { tip: "HEAD", base: null }, text: "Invalid revision" }] }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about: { ...about, diff: { ...diff, lines: { side: "after", from: 2, to: 1 } } }, text: "Reversed" }] }));
    expect(await good(ui(ctx, "GET", url))).toContainEqual(saved);
    await good(ui(ctx, "POST", url, { ...edit, previous: saved.value }));
    expect(await good(ui(ctx, "GET", url))).not.toContainEqual(saved);
  });

  it("keeps reading marks private, refuses stale file decisions and preserves unrelated approvals", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const url = `/v1/ui/reviews/${id}/workspace`;
    const note = { kind: "note", item: "app-constants", value: "Only for the reviewer" };
    await good(ui(ctx, "POST", url, note));
    expect((await bad(agent(ctx, "GET", url))).status).toBe(401);
    expect(JSON.stringify(await view(ctx, id))).not.toContain(note.value);
    const park = { kind: "park", item: note.item, value: true, reminder: { reason: "ask", text: "Check a customer report before approving" } };
    await good(ui(ctx, "POST", url, park));
    expect(await good(ui(ctx, "GET", url))).toEqual(expect.arrayContaining([park]));
    expect(JSON.stringify(await view(ctx, id))).not.toContain(park.reminder.text);
    await bad(agent(ctx, "POST", url, park));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, text: "a".repeat(2001) } }));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, chain: 12 } }));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, reason: "feedback", chain: 12 } }));
    await good(ui(ctx, "POST", url, { kind: "park", item: note.item, value: false }));
    expect((await bad(ui(ctx, "POST", url, { ...note, item: "absent" }))).status).toBe(404);
    const read = () => good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=src%2Fapp.ts&context=file`));
    const before = await read();
    expect(before.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const file = { kind: "file", path: before.path, fingerprint: before.fingerprint, value: "all" };
    await good(ui(ctx, "POST", url, { ...file, previous: [] }));
    expect(await good(ui(ctx, "GET", url))).toEqual(expect.arrayContaining([note, file]));
    ctx.repo.write("unrelated.ts", "export const a = 1;");
    ctx.repo.commit("Unrelated change");
    await good(ui(ctx, "POST", url, { ...file, previous: "all" }));
    ctx.repo.write("src/app.ts", "export const a = 77;");
    ctx.repo.commit("Change the approved file");
    expect(await bad(ui(ctx, "POST", url, file))).toMatchObject({ code: "stale", message: expect.stringMatching(/code changed/) });
    expect((await read()).fingerprint).not.toBe(file.fingerprint);
    await good(ui(ctx, "POST", url, { ...note, value: "" }));
    expect(await good(ui(ctx, "GET", url))).toEqual([file]);
  });

  it("retains approval on a display title edit, then reopens changed claims on the same files", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    await commit(ctx,id,{"review.json":manifest(id),"items/rename-helper/item.json":itemJson({...RENAME,title:"Display only"})});
    expect((await itemView(ctx,id,"rename-helper")).approval.state).toBe("approved");
    const done = await commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, title: "The helper has a clearer name", summary: "Its file is src/new-name.ts now." }) });
    expect(done).toMatchObject({ created: [], changed: ["rename-helper"] });
    const after = await itemView(ctx, id, "rename-helper");
    expect([after.content.title, after.revision.n, after.approval.state, after.freshness]).toEqual(["The helper has a clearer name", 3, "stale", "current"]);
    expect((await view(ctx, id)).tally).toMatchObject({ total: 2, approved: 0, stale: 1 });
  });

});
