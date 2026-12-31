import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { dbFile } from "../src/server/appData";
import type { ChainN, CommitResult, FileDiff, PullResult, ReviewId, ThreadId } from "../src/core/types";
import { QUIET_POLLS } from "../src/core/machines";
import { FakeRuntime } from "./fakeRuntime";
import {
  setup,
  restarted,
  agent,
  ui,
  good,
  bad,
  act,
  view,
  itemView,
  refused,
  manifest,
  itemJson,
  seeded,
  CONSTANTS,
} from "./httpHarness";

describe("private planning, session ownership and review guides", () => {
  async function isolated() {
    const ctx = await setup(undefined, new FakeRuntime());
    const original = ctx.bridge.start.bind(ctx.bridge);
    const send = ctx.bridge.send.bind(ctx.bridge);
    const controls: unknown[] = [];
    const answers: string[] = [];
    Object.assign(ctx.bridge, {
      start: async (input: import("../src/core/types").StartInput) => {
        const start = await original(input);
        return start.kind === "started" ? { ...start, run: "acknowledged-one" } : start;
      },
      send: async (thread: ThreadId, message: string) => {
        const sent = await send(thread, message);
        return sent.kind === "sent" ? { ...sent, run: "acknowledged-next" } : sent;
      },
      activity: async () => ({ ok: true, data: { thread: { status: "running", model: "example", pendingRequestCount: 0 }, messages: [], error: null } }),
      control: async (thread: ThreadId, input: object) => {
        controls.push({ thread, input });
        return { ok: true, data: { ...input, status: "recorded" } };
      },
      answer: async (_thread: ThreadId, run: string) => {
        answers.push(run);
        return { ok: true, data: { kind: "text", text: "Answer from " + run } };
      },
    });
    return { ctx: await restarted(ctx), controls, answers };
  }

  it("inspects again when creating, persists the selected writer and refuses stale or untrusted plans", async () => {
    const { ctx } = await isolated();
    const input = { path: ctx.repo.root, base: "main", tip: "feature" };
    const endpoint = "/v1/ui/plans";
    const inspect = () => good(ui<import("../src/core/planning").Plan>(ctx, "POST", endpoint, input));
    await bad(agent(ctx, "POST", endpoint, input));
    const plan = await inspect();
    const chosen = { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low", access: "ask" };
    const create = (patch: object = {}) => ui<{ review: ReviewId }>(ctx, "POST", endpoint + "/create", {
      input, token: plan.token, choice: { kind: "skip", instructions: "Look at the fourth constant." },
      title: "My review", ownership: "peer", agent: chosen, ...patch,
    });
    await bad(create({ agent: { ...chosen, access: "write" } }));
    await bad(create({ agent: { ...chosen, model: "--other" } }));
    await bad(create({ plan }));
    await bad(create({ choice: { kind: "revise", chapters: [{ title: "New", key: null, files: ["unrelated.mjs"] }] } }));
    ctx.repo.write("later.ts", "export const later = 1;\n");
    ctx.repo.commit("Feature changed after preview");
    expect((await bad(create())).code).toBe("invalid_action");
    expect(ctx.bridge.started).toHaveLength(0);
    const updated = await inspect();
    expect(updated.token).not.toEqual(plan.token);
    const { review: id } = await good(create({ token: updated.token }));
    await ctx.server.service.idle();
    expect(ctx.bridge.started).toHaveLength(1);
    expect(ctx.bridge.started[0]).toMatchObject({ agent: chosen, worktree: null });
    expect(ctx.bridge.started[0]?.message).toContain("Look at the fourth constant.");
    const after = await restarted(ctx);
    expect(await view(after, id)).toMatchObject({ ownership: "peer", agent: chosen, sessions: [{ role: "writer", agent: chosen, thread: 1 }] });
    for (const action of [{ kind: "send_round" }, { kind: "retry_round", round: 1 }]) {
      expect(await refused(after, id, action)).toMatchObject({
        code: "invalid_action", message: "This review is read-only. Copy your proposed feedback for the author.",
      });
    }
    for (const endpoint of ["chains"]) {
      const attempt = ui(after, "POST", "/v1/ui/reviews/" + id + "/" + endpoint, { about: { kind: "review" }, text: "Edit the branch" });
      expect((await bad(attempt)).code).toBe("invalid_action");
    }
    expect((await refused(after, id, { kind: "request_chain", chain: 1, text: "Make the change" })).code).toBe("invalid_action");
    expect((await refused(after, id, { kind: "settle", settled: true })).message).toMatch(/session/i);
    after.bridge.finish(ctx.bridge.started[0]!.thread);
    await after.server.service.pollAsks();
    await after.server.service.idle();
    await act(after, id, { kind: "settle", settled: true });
    await after.server.service.idle();
    expect(after.bridge.sent).toEqual([]);
    expect(after.bridge.started).toHaveLength(1);
  });

  it("pages the journal from the newest event without losing earlier requests as work arrives", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id + "/journal";
    type Page = { events: { seq: number; review: string }[]; older?: number };
    const read = (before?: number) => good(ui<Page>(ctx, "GET", url + (before === undefined ? "" : "?before=" + before)));
    const db = new DatabaseSync(dbFile(ctx.home));
    const insert = db.prepare("INSERT INTO coordination_event(at, kind, review_id, detail_json) VALUES(?,?,?,?)");
    const add = (review: string) => Number(insert.run("2026-06-01T00:00:00.000Z", "queued", review, "{}").lastInsertRowid);
    const seen: number[] = [];
    try {
      db.exec("BEGIN");
      for (let n = 0; n < 503; n++) {
        if (n % 10 === 1) add("other-review");
        seen.push(add(id));
      }
      db.exec("COMMIT");
      let page = await read();
      expect(page.events[0]?.seq).toBe(seen.at(-1));
      expect(page.events.length).toBe(100);
      const latest = add(id);
      const rows = [...page.events];
      while (page.older && rows.length <= seen.length) {
        expect(page.older).toBe(rows.at(-1)!.seq);
        page = await read(page.older);
        rows.push(...page.events);
      }
      expect(rows.every(e => e.review === id)).toBe(true);
      expect(rows.map(e => e.seq)).toEqual(seen.toReversed());
      expect((await read()).events[0]?.seq).toBe(latest);
      for (const raw of ["0", "-1", "9.5", "1e3", "9007199254740992", "2&before=3"]) {
        expect((await bad(ui(ctx, "GET", url + "?before=" + raw))).status).toBe(400);
      }
      await bad(agent(ctx, "GET", url));
    } finally {
      db.close();
    }
  });

  it("follows named imports only from the selected revision and only for a private review UI", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id + "/imports";
    const path = "src/chart.ts";
    ctx.repo.write(path, 'import { b as count } from "./app";');
    ctx.repo.commit("Show the current count");
    const revision = ctx.repo.sha("feature");
    const body = { path, revision };
    const read = () => ui<import("../src/core/history/types").ImportIndex>(ctx, "POST", url, body);
    await bad(agent(ctx, "POST", url, body));
    for (const packet of [{ path }, { path, revision: "HEAD" }, { ...body, repo: ctx.repo.root }]) {
      expect((await bad(ui(ctx, "POST", url, packet))).status).toBe(400);
    }
    await bad(ui(ctx, "POST", url, { ...body, path: "../chart.ts" }));
    ctx.repo.write(path, 'import { hidden } from "./unstaged";');
    expect((await good(read())).imports).toEqual([
      { local: "count", line: 1, imported: "b", from: "./app", target: { path: "src/app.ts", line: 2, via: [] } },
    ]);
    ctx.repo.commit("The uncommitted edit becomes current");
    expect((await bad(read())).message).toMatch(/earlier revision/);
  });

  it("opens a shared file only at the reviewed tip and locates unambiguous excerpts", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id;
    const read = (path: string) => ui<FileDiff>(ctx, "GET", url + "/diff?context=file&path=" + encodeURIComponent(path));
    ctx.repo.write("docs/notes.md", "These uncommitted words are private.");
    ctx.repo.write("untracked.md", "Untracked.");
    const snapshot = await good(read("docs/notes.md"));
    const comparison = (await view(ctx, id)).git;
    expect(comparison.kind).toBe("ok");
    expect((await good(read("src/app.ts"))).revision).toBe(comparison.kind === "ok" ? comparison.tipSha : null);
    expect(snapshot).toEqual({
      path: "docs/notes.md", text: null, from: "main", to: "feature", comparison,
      plain: { revision: comparison.kind === "ok" ? comparison.tipSha : null, text: "# Notes\n", fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    await bad(agent(ctx, "GET", url + "/diff?context=file&path=docs%2Fnotes.md"));
    for (const badPath of ["untracked.md", "../notes.md", ".git/config", "HEAD:docs/notes.md"]) await bad(read(badPath));
    await bad(ui(ctx, "GET", url + "/diff?path=docs%2Fnotes.md"));
    const file = "src/app.ts";
    const data = { ...CONSTANTS, noEvidence: null, excerpts: [
      { file, caption: "More b.", before: "export const b = 2;", after: "export const b = 20;" },
      { file, caption: "A final constant.", before: null, after: "export const d = 4;" },
    ] };
    await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
      thread: null, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson(data) },
    }));
    expect((await itemView(ctx, id, "app-constants")).locations).toMatchObject({
      revision: snapshot.plain?.revision, lines: [2, 4], available: ["src/app.ts", "src/added.ts"],
    });
  });

  it("keeps guide references and in-app routes in a partial working copy and checks them on validate and save", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const route = "/settings/:id?tab=limits";
    const excerpt = { id: "constants", title: "Constants", summary: "Shared exports", body: "Exports live here.", files: ["src/app.ts"], items: ["app-constants"] };
    const guide = { purpose: "Show how constants work.", explainers: [excerpt] };
    const save = (which: string, what: object) => agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/" + which, {
      thread: null, files: { "review.json": manifest(id, undefined, [], { guide: what }), "items/app-constants/item.json": itemJson({ ...CONSTANTS, route }) },
    });
    for (const which of ["validate", "commit"]) {
      const invalid = { ...guide, explainers: [{ ...excerpt, items: ["missing"] }] };
      expect((await bad(save(which, invalid))).code).toBe("validation_failed");
      await good(save(which, guide));
    }
    expect((await view(ctx, id)).guide).toEqual(guide);
    expect((await itemView(ctx, id, "app-constants")).content.route).toBe(route);
    const original = await good(agent<PullResult>(ctx, "GET", "/v1/agent/reviews/" + id + "/pull"));
    const saved = original.files["review.json"]!;
    if (!("text" in saved)) throw new Error("The review manifest is missing");
    expect(JSON.parse(saved.text).guide).toEqual(guide);
    await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread: null, files: { "review.json": manifest(id) } }));
    expect((await view(await restarted(ctx), id)).guide).toEqual(guide);
  });

  it("scopes activity and commands to the owning review and displays answers only from acknowledged runs", async () => {
    const { ctx, controls, answers } = await isolated();
    const id = await seeded(ctx);
    const other = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id;
    const ask = (input: object) => good(ui<{ chain: ChainN }>(ctx, "POST", url + "/conversation", { access: "read-only", ...input }));
    const { chain } = await ask({ about: { kind: "item", item: "app-constants" }, text: "What does b do?" });
    await ctx.server.service.idle();
    const record = (await view(ctx, id)).sessions![0]!;
    expect(record).toMatchObject({ role: "question", chain, agent: { access: "read-only" } });
    const thread = ctx.bridge.started[0]!.thread;
    const endpoint = url + "/session/" + record.key;
    const command = { action: "deny", request: "owned" };
    await bad(agent(ctx, "GET", endpoint));
    await bad(ui(ctx, "GET", endpoint.replace(id, other)));
    await bad(ui(ctx, "POST", endpoint.replace(id, other) + "/control", command));
    await bad(ui(ctx, "POST", endpoint + "/control", { ...command, thread }));
    expect(controls).toHaveLength(0);
    expect(await good(ui(ctx, "GET", endpoint))).toMatchObject({ thread: { model: "example" } });
    await bad(ui(ctx, "POST", endpoint + "/control", command));
    ctx.bridge.activity = async t => {
      const read = await FakeRuntime.prototype.activity.call(ctx.bridge, t);
      if (!read.ok || !read.data.session) return read;
      return { ok: true, data: { ...read.data, session: { ...read.data.session, activeRun:"acknowledged-one", requests: [{
        id:"owned", run:"acknowledged-one", kind:"command", at:"then", answerable:true, summary:"Run checks?", reason:null, questions:[],
      }] } } };
    };
    const visible=await good(ui<import("../src/core/types").SessionActivity>(ctx, "GET", endpoint));
    const expected=visible.session!.requests[0]!.expected;
    await good(ui(ctx, "POST", endpoint + "/control", { ...command,expected }));
    expect(controls).toEqual([{ thread, input: command }]);
    for (let i = 0; i < 2; i++) {
      if (i) await ask({ chain, text: "Explain it one more time." });
      await ctx.server.service.idle();
      ctx.bridge.finish(thread);
      for (let pass = 0; pass <= QUIET_POLLS; ++pass) {
        await ctx.server.service.pollAsks();
        await ctx.server.service.idle();
      }
    }
    expect(answers).toEqual(["acknowledged-one", "acknowledged-next"]);
    const result = (await view(ctx, id)).itemChains[0]!;
    expect(result.entries.filter(e => e.kind === "reply").map(e => e.text)).toEqual(answers.map(run => "Answer from " + run));
    const after = await restarted(ctx);
    await good(ui(after, "GET", endpoint));
    expect((await view(after, id)).sessions).toMatchObject([{ key: record.key, role: "question", status: "idle" }]);
    await bad(agent(after, "GET", url + "/journal"));
    expect(await good(ui(after, "GET", url + "/journal"))).toEqual({ effects: [], events: [] });
  });

  it("keeps both requests pending when another window adds words before Send now", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const say = (text: string, target: object) => good(ui<{ chain: ChainN }>(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", { text, access: "change", ...target }));
    const { chain } = await say("Please add a limit.", { about: { kind: "item", item: "app-constants" } });
    const before = await view(ctx, id);
    const seq = before.itemChains[0]!.entries[0]!.seq;
    expect(before.batchToken).toMatch(/^[0-9a-f]{64}$/);
    await say("Also change the default.", { chain });
    const batch = await refused(ctx, id, { kind: "send_round", operation:crypto.randomUUID(), batchToken: before.batchToken });
    expect(batch.message).toContain("pending requests changed");
    const failed = await refused(ctx, id, { kind: "send_round", only: { chain, seq } });
    expect(failed.message).toContain("pending requests changed");
    expect((await view(ctx, id)).itemChains[0]?.entries.filter(entry => entry.kind === "request" && entry.round === null)).toHaveLength(2);
    expect(ctx.bridge.started).toHaveLength(0);
  });
});
