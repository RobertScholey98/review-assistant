import { request } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { dbFile } from "../src/server/appData";
import type { CommitResult, ImportResult, RepoInfo, Result, ReviewId, ReviewListing } from "../src/core/types";
import type { UiPrefs } from "../src/core/prefs";
import { git, tempDir, until } from "./helpers";
import {
  edited,
  setup,
  serve,
  restarted,
  call,
  agent,
  ui,
  good,
  bad,
  act,
  view,
  itemView,
  manifest,
  itemJson,
  PR,
  NO_PR,
  CONSTANTS,
  RENAME,
  seeded,
  stopServer,
} from "./httpHarness";

describe("the server's guards", () => {
  it("keeps retired Dive and Discuss callers from acting as standalone writers", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const dive = "f0000000-0000-4000-8000-000000000002";
    const discuss = "f0000000-0000-4000-8000-000000000003";
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const at = new Date().toISOString();
      db.prepare("INSERT INTO dive(review_id, n, item_id, section, quote, thread_id, created_at) VALUES (?, 1, 'rename-helper', 'why', 'rename', ?, ?)").run(id, dive, at);
      db.prepare("INSERT INTO chain(review_id, n, created_at) VALUES (?, 1, ?)").run(id, at);
      db.prepare("INSERT INTO disposable(review_id, chain_n, n, thread_id, created_at) VALUES (?, 1, 1, ?, ?)").run(id, discuss, at);
    } finally {
      db.close();
    }
    const path = `/v1/agent/reviews/${id}`;
    const denied = { status: 409, code: "invalid_action", message: "This conversation has been retired." };
    const files = { "review.json": manifest(id, undefined, ["rename-helper", "app-constants"], { pr: PR }) };
    for (const thread of [dive, discuss]) {
      expect(await bad(agent(ctx, "GET", `${path}/context?thread=${thread}`))).toMatchObject(denied);
      for (const command of ["validate", "commit"]) {
        expect(await bad(agent(ctx, "POST", `${path}/${command}`, { thread, files }))).toMatchObject(denied);
      }
      expect(await bad(agent(ctx, "POST", `${path}/reply`, { thread, chain: 1, text: "Closed." }))).toMatchObject(denied);
      expect(await bad(agent(ctx, "POST", `${path}/remove`, { thread, items: ["rename-helper"] }))).toMatchObject(denied);
    }
    expect((await view(ctx, id)).items).toHaveLength(2);
  });

  it("answers health to anyone, and keeps agent and window routes behind their own tokens", async () => {
    const ctx = await setup();
    const health = (await (await fetch(`${ctx.url}/health`)).json()) as Result<{ pid: number }>;
    expect(health.ok && health.data.pid).toBe(process.pid);
    expect(await bad(call(ctx, "wrong", "GET", "/v1/agent/reviews"))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(await bad(call(ctx, ctx.server.uiToken, "GET", "/v1/agent/reviews"))).toMatchObject({ status: 401 });
    expect(await bad(call(ctx, ctx.agentToken, "GET", "/v1/ui/reviews"))).toMatchObject({ status: 401 });
    expect(await bad(ui(ctx, "GET", "/v1/ui/nope"))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "GET", "/v1/ui/reviews/not-an-id"))).toMatchObject({ status: 404, code: "not_found" });
    expect(await bad(ui(ctx, "GET", "/v1/ui/reviews/r_missing1"))).toMatchObject({ status: 404, code: "not_found" });
  });

  it("serves the empty page a window of panes loads, under the app's own policy, with nothing in it to run or to find", async () => {
    const ctx = await setup();
    const [page, app] = await Promise.all([fetch(`${ctx.url}/pane`), fetch(`${ctx.url}/`)]);
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
    expect(page.headers.get("content-security-policy")).toBe(app.headers.get("content-security-policy"));
    const body = await page.text();
    expect(body).toMatch(/^<!doctype html>/i);
    expect(body).not.toMatch(/<script|<link|<iframe/i);
    for (const secret of [ctx.server.uiToken, ctx.agentToken]) expect(body).not.toContain(secret);
    expect((await fetch(`${ctx.url}/pane`, { method: "POST" })).ok).toBe(false);
  });

  it("refuses another Host and another Origin", async () => {
    const ctx = await setup();
    const withHeaders = (headers: Record<string, string>) =>
      new Promise<number>((done, reject) => {
        const req = request({ host: "127.0.0.1", port: ctx.server.port, path: "/health", headers }, (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
    expect(await withHeaders({ host: "evil.example" })).toBe(401);
    expect(await withHeaders({ host: `127.0.0.1:${ctx.server.port}`, origin: "http://evil.example" })).toBe(401);
    expect(await withHeaders({ host: `localhost:${ctx.server.port}`, origin: `http://localhost:${ctx.server.port}` })).toBe(200);
  });

  it("drops a WebSocket handshake without answering it", async () => {
    const ctx = await setup();
    const outcome = await new Promise<string>((done) => {
      const req = request({
        host: "127.0.0.1", port: ctx.server.port, path: "/v1/ui/reviews",
        headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", authorization: `Bearer ${ctx.server.uiToken}` },
      });
      req.on("upgrade", () => done("upgraded"));
      req.on("response", (res) => { res.resume(); done("answered " + res.statusCode); });
      req.on("error", () => done("dropped"));
      req.end();
    });
    expect(outcome).toBe("dropped");
  });
});

describe("the window's own routes", () => {
  it("opens an item's files in VS Code from the checkout that has the tip out", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const open = (item: string) => ui<null>(ctx, "POST", `/v1/ui/reviews/${id}/items/${item}/open-editor`);
    edited.length = 0;
    await good(open("app-constants"));
    const root = (await view(ctx, id)).tipCheckout ?? "";
    expect(edited).toEqual([{ folder: root, files: [join(root, "src", "app.ts"), join(root, "src", "added.ts")] }]);

    // An item written before the rename names the old path, and the tip's deleted file isn't there to open.
    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["app-constants", "rename-helper", "old-names"]),
          "items/app-constants/item.json": itemJson(CONSTANTS),
          "items/rename-helper/item.json": itemJson(RENAME),
          "items/old-names/item.json": itemJson({ title: "Old names", files: ["src/old-name.ts", "legacy.txt"] }),
        },
      }),
    );
    await good(open("old-names"));
    expect(edited.at(-1)?.files).toEqual([join(root, "src", "new-name.ts")]);

    expect(await bad(open("nope"))).toMatchObject({ status: 404, code: "not_found" });
    git(ctx.repo.root, "branch", "feature-2", "feature");
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(await bad(open("app-constants"))).toMatchObject({ status: 409, code: "invalid_action", message: "No checkout has feature-2 out, so the tip's files aren't on disk to open." });
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature" });
    await act(ctx, id, { kind: "settle", settled: true });
    expect(await bad(open("app-constants"))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(edited).toHaveLength(2);
  });

  it("starts the thread that writes a new review", async () => {
    const ctx = await setup();
    const info = await good(ui<RepoInfo>(ctx, "GET", `/v1/ui/repo?path=${encodeURIComponent(`${ctx.repo.root}/src`)}`));
    expect(info).toMatchObject({ current: "feature", defaultBase: "main" });
    expect(info.root.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    expect(await bad(ui(ctx, "GET", `/v1/ui/repo?path=${encodeURIComponent(tempDir("review-plain-"))}`))).toMatchObject({ status: 404 });

    const input = { path: ctx.repo.root, title: "Feature work", base: "main", tip: "feature", instructions: "Mind the rename." };
    expect(await bad(ui(ctx, "POST", "/v1/ui/reviews", { ...input, tip: "gone" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    const { review } = await good(ui<{ review: ReviewId }>(ctx, "POST", "/v1/ui/reviews", input));
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    // The project folder has the tip out, so the thread that only writes words runs there.
    expect(start?.worktree).toBeNull();
    expect(start?.title).toBe("Write the review: Feature work");
    expect(start?.message.split("\n").slice(0, 2)).toEqual([`[review] review ${review} · thread 1 · generate`, "Mind the rename."]);
    const [listing] = await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"));
    expect(listing).toMatchObject({ id: review, title: "Feature work", generating: true, threads: { open: 1, failed: 0 } });
    expect(listing?.projectName).toBe(ctx.repo.root.split(/[\\/]/).pop());

    // A thread that couldn't start is writing nothing.
    ctx.bridge.startMode = "fail";
    const second = await good(ui<{ review: ReviewId }>(ctx, "POST", "/v1/ui/reviews", { ...input, title: "Again" }));
    await ctx.server.service.idle();
    const listings = await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"));
    expect(listings.find((r) => r.id === second.review)).toMatchObject({ title: "Again", generating: false, threads: { open: 0, failed: 1 } });
    expect(await bad(ui(ctx, "POST", "/v1/ui/pick-folder"))).toMatchObject({ status: 503, code: "unavailable" });
  });

  it("imports a published guide as a new review, with its verdicts", async () => {
    const ctx = await setup();
    const questions = ["Keep the notes?", "Move them?", "Date them?", "Sign them?"];
    const result = await good(
      agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
        path: ctx.repo.root,
        title: "Feature Review Guide",
        base: "main",
        tip: "feature",
        // The guide was written against an older commit than the tip has now.
        describedAt: ctx.repo.sha("main"),
        files: {
          "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["notes", "app-constants"]),
          "items/app-constants/item.json": itemJson(CONSTANTS),
          "items/notes/item.json": itemJson({ title: "The notes stay", summary: "The notes showcase the old layout.", open: questions, files: ["docs/notes.md"] }),
        },
        verdicts: [
          { item: "app-constants", state: "approved", note: "Keep 20 for now. " },
          { item: "notes", state: "changes", note: "  Say more here.  " },
          { item: "not-in-the-guide", state: "changes", note: "Gone from the guide." },
        ],
      }),
    );
    expect(result).toMatchObject({ items: 2, approved: 1, requests: 1, comments: 1 });
    // An imported item is held to the same length and voice as a committed one, and comes over all the same.
    expect(result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message])).toEqual([
      ["over_limit", "warning", "items/notes/item.json", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones the user must answer, or split the item"],
      ["style", "warning", "items/notes/item.json", "/summary", '"showcase" is a banned word; use a plain one'],
      NO_PR,
    ]);
    expect((await itemView(ctx, result.review.id, "notes")).content.open).toEqual(questions);
    const v = await view(ctx, result.review.id);
    expect(v.items.map((i) => [i.id, i.approval.state, i.freshness])).toEqual([
      ["notes", "none", "current"],
      // Approved in the guide, and its files have changed since the commit the guide described.
      ["app-constants", "stale", "behind"],
    ]);
    // The Needs change note is a request about the whole item, in the open round, which the header counts. The note on
    // the approved item is a plain comment about it, outside any round, and left open.
    expect([v.rounds.open.map((row) => [row.chain, row.item?.id]), v.rounds.underway]).toEqual([[[2, "notes"]], []]);
    expect((await itemView(ctx, result.review.id, "notes")).chains.map((c) => [c.n, c.anchor, c.state, c.round, c.entries])).toEqual([
      [2, { kind: "item", item: "notes" }, "open", null, [{ kind: "request", seq: 1, text: "Say more here.", round: null, at: expect.any(String) }]],
    ]);
    expect((await itemView(ctx, result.review.id, "app-constants")).chains.map((c) => [c.n, c.anchor, c.state, c.round, c.entries])).toEqual([
      [1, { kind: "item", item: "app-constants" }, "open", null, [{ kind: "comment", seq: 1, text: "Keep 20 for now.", at: expect.any(String) }]],
    ]);
    expect((await itemView(ctx, result.review.id, "app-constants")).revision).toMatchObject({ n: 1, thread: null, note: "Imported from the published guide" });
  });

  it("refuses a guide whose note is longer than a request or a comment, naming the item, and makes no review", async () => {
    const ctx = await setup();
    const importing = (note: string, state: "changes" | "none" = "changes") =>
      agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
        path: ctx.repo.root,
        title: "Feature Review Guide",
        base: "main",
        tip: "feature",
        describedAt: null,
        files: { "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["app-constants"]), "items/app-constants/item.json": itemJson(CONSTANTS) },
        verdicts: [{ item: "app-constants", state, note }],
      });
    expect(await bad(importing(` ${"x".repeat(4001)} `))).toEqual({
      status: 400,
      code: "usage",
      message: "the Needs change note on item app-constants is 4,001 characters, and a request is at most 4,000",
    });
    expect(await bad(importing("x".repeat(4001), "none"))).toEqual({
      status: 400,
      code: "usage",
      message: "the note on item app-constants is 4,001 characters, and a comment is at most 4,000",
    });
    expect(await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).toEqual([]);
    expect(await good(importing("x".repeat(4000)))).toMatchObject({ requests: 1, comments: 0 });
    expect(await good(importing("x".repeat(4000), "none"))).toMatchObject({ requests: 0, comments: 1 });
  });

  it("remembers preferences, and passes over one an earlier version kept that nothing reads now", async () => {
    const ctx = await setup();
    // An earlier version kept the mode the user last started a thread in.
    const db = new DatabaseSync(dbFile(ctx.home));
    db.prepare("INSERT INTO ui_pref(key, value_json) VALUES ('thread.mode', ?)").run(JSON.stringify("tip"));
    db.prepare("INSERT INTO ui_pref(key, value_json) VALUES ('setting.skillUpdate', 'true')").run();
    db.close();
    const prefs = await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"));
    expect(prefs).toMatchObject({ panes: { sidebar: null, viewer: null }, settings: { theme: "system" } });
    expect(prefs).not.toHaveProperty("threadMode");
    const saved = await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark" } }));
    expect(saved).toMatchObject({ panes: { sidebar: null, viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark" } });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: "wide" } }))).toMatchObject({ status: 400 });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { threadMode: "tip" }))).toMatchObject({ status: 400 });
    expect(saved.settings).not.toHaveProperty("skillUpdate");
    expect(await good(ui(ctx, "GET", "/v1/ui/about"))).not.toHaveProperty("skill");
    expect(await bad(ui(ctx, "POST", "/v1/ui/skill/install", {}))).toEqual({
      status: 400, code: "usage", message: "no route POST /v1/ui/skill/install",
    });
  });

  it("rejects retired external review routes without starting a session", async () => {
    const ctx = await setup();
    for (const action of ["dives", "discuss"]) {
      const path = `/v1/ui/reviews/r_01234567/${action}`;
      expect(await bad(ui(ctx, "POST", path, {}))).toEqual({ status: 400, code: "usage", message: `no route POST ${path}` });
    }
    expect(ctx.bridge.started).toEqual([]);
  });

  it("remembers whether the user reads in order, through a patch of another preference and a restart", async () => {
    let ctx = await setup();
    const inOrder = async () => (await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).inOrder;
    expect(await inOrder()).toBe(false);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { inOrder: true }))).inOrder).toBe(true);
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { inOrder: "yes" }))).toMatchObject({ status: 400, code: "usage" });
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 } }))).inOrder).toBe(true);
    ctx = await restarted(ctx);
    expect(await inOrder()).toBe(true);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { inOrder: false }))).inOrder).toBe(false);
    ctx = await restarted(ctx);
    expect(await inOrder()).toBe(false);
  });

  it("remembers which folds of an item page are open, and drops a stored id it doesn't know", async () => {
    let ctx = await setup();
    const folds = async () => (await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).folds;
    expect(await folds()).toEqual([]);
    // The list comes back in page order, each fold once.
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { folds: ["history", "ruling", "history"] }))).folds).toEqual(["ruling", "history"]);
    expect(await folds()).toEqual(["ruling", "history"]);
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { folds: ["history", "tests"] }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { folds: "history" }))).toMatchObject({ status: 400, code: "usage" });
    // A patch of another preference leaves the list as it was, and a patch of the list replaces it.
    await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 } }));
    expect(await folds()).toEqual(["ruling", "history"]);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { folds: ["arch"] }))).folds).toEqual(["arch"]);

    // Another build stored a list with an id this one doesn't know, and then a row that is no list at all.
    const stored = async (value: unknown): Promise<UiPrefs> => {
      await stopServer(ctx);
      const db = new DatabaseSync(dbFile(ctx.home));
      try {
        db.prepare("UPDATE ui_pref SET value_json = ? WHERE key = 'folds'").run(JSON.stringify(value));
      } finally {
        db.close();
      }
      ctx = { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
      return good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"));
    };
    // The fold ids of the page before Also on file, such as tests and files, are dropped the same way.
    expect(await stored(["history", "tests", 7, "arch", "files"])).toMatchObject({ folds: ["history", "arch"], panes: { viewer: 640 } });
    expect(await stored({ open: ["history"] })).toMatchObject({ folds: [], panes: { viewer: 640 } });
  });

  it("notices a commit on the tip of a review the window has open, without being asked", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const heard: string[] = [];
    ctx.server.service.subscribe((event) => heard.push(event.kind === "review" ? event.review : "reviews"));
    const settle = () => new Promise((r) => setTimeout(r, 0));
    // Only the clock is faked: the tracker looks for a moved branch at most every few seconds.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await view(ctx, id);
      await ctx.server.service.tick();
      await settle();
      heard.length = 0;
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      await settle();
      expect(heard).toEqual([]);

      ctx.repo.write("src/added.ts", "export const added = 'moved';\n");
      ctx.repo.commit("the tip moves");
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      await settle();
      expect(heard).toContain(id);
    } finally {
      vi.useRealTimers();
    }
    expect((await view(ctx, id)).items[0]?.freshness).toBe("behind");
  });

  it("tells the window when a review changes", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const abort = new AbortController();
    const res = await fetch(`${ctx.url}/v1/ui/events`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` }, signal: abort.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let heard = "";
    const listen = (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) return;
        heard += decoder.decode(value, { stream: true });
      }
    })();
    await until(() => heard.includes(": connected"), "the stream to open");
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    await until(() => heard.includes("event: reviews") && heard.includes(`event: review\ndata: ${JSON.stringify({ review: id })}`), "the review's event");
    abort.abort();
    await listen;
    expect((await fetch(`${ctx.url}/v1/ui/events`)).status).toBe(401);
  });
});

it.each(["missing revision", "invalid excerpt"])("imports historical words without granting current approval for %s", async reason => {
  const ctx = await setup();
  const describedAt = reason === "missing revision" ? "f".repeat(40) : ctx.repo.sha("feature");
  const result = await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
    path: ctx.repo.root, title: "Historical guide", base: "main", tip: "feature", describedAt,
    files: {
      "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["app-constants"]),
      "items/app-constants/item.json": itemJson({ ...CONSTANTS, excerpts: [
        { file: "src/app.ts", after: "export const b = 999;" },
      ] }),
    },
    verdicts: [{ item: "app-constants", state: "approved", note: "Saved opinion" }],
  }));
  expect(result).toMatchObject({ approved: 0, comments: 1 });
  expect(result.warnings.some(w => w.code === "unverified_import")).toBe(true);
  const item = await itemView(ctx, result.review.id, "app-constants");
  expect(item.revision.note).toContain("Approved in the imported guide");
  expect(item.chains[0]?.entries[0]?.text).toBe("Saved opinion");
  expect((await view(ctx, result.review.id)).items[0]).toMatchObject({ freshness: "unknown", approval: { state: "none" } });
});
