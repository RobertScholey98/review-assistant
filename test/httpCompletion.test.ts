import { DatabaseSync } from "node:sqlite";
import { dbFile } from "../src/server/appData";
import { describe, expect, it, vi } from "vitest";
import type { ChainN } from "../src/core/types";
import { QUIET_POLLS } from "../src/core/machines";
import { FakeRuntime } from "./fakeRuntime";
import { TestGit, type Ctx, setup, restarted, agent, ui, good, bad, contextOf, act, displayed, view, itemView, refused, refresh, seeded } from "./httpHarness";

describe("private learning and completion through the window", () => {
  it("reads a saved model list without starting a provider and requires an explicit UI request for discovery", async () => {
    const ctx = await setup(undefined, new FakeRuntime());
    const models = vi.fn(async ({ start }: { start: boolean }) => ({ providers: [], problem: start ? null : "No saved list" }));
    Object.assign(ctx.bridge, { models });
    const app = await restarted(ctx);
    const url = "/v1/ui/models";
    expect(models).not.toHaveBeenCalled();
    expect(await good(ui(app, "GET", url))).toEqual({ providers: [], problem: "No saved list" });
    await bad(agent(app, "POST", url, { start: true }));
    await bad(ui(app, "POST", url, { start: true, model: "anything" }));
    await bad(ui(app, "POST", url, {}));
    expect(models.mock.calls).toEqual([[{ start: false }]]);
    expect(await good(ui(app, "POST", url, { start: true }))).toEqual({ providers: [], problem: null });
    expect(models.mock.calls).toEqual([[{ start: false }], [{ start: true }]]);
    expect(app.bridge.started).toHaveLength(0);
  });
  async function privateExample() {
    const ctx = await setup(undefined, new FakeRuntime());
    const id = await seeded(ctx);
    const isolated = await restarted(ctx);
    const respond = async (text: string) => {
      const bridge = isolated.bridge;
      await isolated.server.service.idle();
      const session = bridge.started.at(-1)!;
      expect(session).toMatchObject({ agent: { access: "read-only" }, worktree: null });
      expect(session.message).not.toContain("my private reminder");
      bridge.finish(session.thread, false, text);
      for (let n = 0; n < QUIET_POLLS + 1; ++n) {
        await isolated.server.service.pollAsks();
        await isolated.server.service.idle();
      }
    };
    const url = "/v1/ui/reviews/" + id;
    await good(ui(isolated, "POST", url + "/workspace", { kind: "note", item: "app-constants", value: "my private reminder" }));
    const about = { kind: "diff", item: "app-constants", diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 2 } }, quote: "export const b = 20;" };
    const seen = { tip: ctx.repo.sha("feature"), base: ctx.repo.sha("main") };
    return { id, ctx: isolated, respond, url, seen, about };
  }

  it("keeps polling a question after removing its item and permits resolution after the answer", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", url + "/conversation", { about, seen, text: "What is b?", access: "read-only" }));
    await ctx.server.service.idle();
    await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/remove", { thread: null, items: [about.item] }));
    const resolve = async () => ({ kind: "approve_chain" as const, chain, expected: await displayed(ctx, id, chain) });
    expect((await refused(ctx, id, await resolve())).message).toMatch(/waiting/);
    await respond("The constant b is now 20.");
    const result = await act(ctx, id, await resolve());
    expect(result.itemChains[0]?.entries.at(-1)?.text).toBe("The constant b is now 20.");
    expect(result.itemChains[0]?.state).toBe("approved");
    expect(ctx.bridge.started).toHaveLength(1);
  });

  it("revisits all files changed since the item decision even after a later file approval", async () => {
    const { id, ctx, url, about, seen } = await privateExample();
    const item = await itemView(ctx, id, about.item);
    await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    const path = "src/app.ts";
    const update = (b: number) => {
      ctx.repo.write(path, "export const a = 1;\nexport const b = " + b + ";\nexport const c = 3;\nexport const d = 4;\n");
      ctx.repo.commit("Set b to " + b);
      return ctx.repo.sha("feature");
    };
    const middle = update(21);
    const file = (await refresh(ctx, id)).files.find(f => f.path === path)!;
    await good(ui(ctx, "POST", url + "/workspace", {
      kind: "file", path, fingerprint: file.fingerprint, value: "all", previous: file.coverage?.selection ?? [],
    }));
    ctx.repo.write("src/added.ts", "export const added = false;\n");
    ctx.repo.write("src/unrelated.ts", "export const c = 5;\n");
    const head = update(22);
    await refresh(ctx, id);
    const stale = await itemView(ctx, id, about.item);
    expect(stale.approval.state).toBe("stale");
    const changes = stale.sinceApproval;
    expect(changes).toMatchObject({ since: seen.tip, head, baseChanged: false });
    expect(changes!.files.map(f => f.path).sort()).toEqual(["src/added.ts", path]);
    const inspect = (since?: string) =>
      good(ui<import("../src/core/history/types").ChangeHistory>(ctx, "POST", url + "/history", { path, since }));
    expect((await inspect()).from).toBe(middle);
    const total = await inspect(changes!.since);
    expect(total.from).toBe(seen.tip);
    expect(total.to).toBe(head);
    expect(total.diff?.text).toContain("b = 20");
    expect(total.diff?.text).toContain("b = 22");
    expect(total.diff?.text).not.toContain("b = 21");
    expect((await itemView(ctx, id, about.item)).approval.state).toBe("stale");
  });

  it("can reverse an approval shortcut once, including its automatic question resolution", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    await good(ui(ctx, "POST", url + "/conversation", { about, seen, text: "What does b contain?", access: "read-only" }));
    await respond("The constant b is now 20.");
    const before = await itemView(ctx, id, about.item);
    const approval = { kind: "approve", item: before.id, expected: before.decisionToken, advance: true } as const;
    const approved = await act(ctx,id,approval);
    expect(approved.itemChains[0]?.state).toBe("approved");
    expect(approved.justApproved?.item).toBe(before.id);
    expect((await view(ctx, id)).justApproved).toBeUndefined();
    const reverse = { kind: "unapprove", ...approved.justApproved!, restore: true } as const;
    const restored = await act(ctx, id, reverse);
    expect(restored.items.find(i => i.id === before.id)?.approval.state).toBe("none");
    expect(restored.itemChains[0]?.state).toBe(before.chains[0]?.state);
    // The first undo recorded a decision, so the receipt's token is an old one.
    expect(await refused(ctx, id, reverse)).toMatchObject({ code: "stale", message: expect.stringMatching(/made or undone/) });
    expect((await itemView(ctx, id, about.item)).chains[0]?.entries).toEqual(before.chains[0]?.entries);
  });

  it("won't reverse the approval after a new message in the conversation it settled", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", url + "/conversation", { about, seen, text: "What is b?", access: "read-only" }));
    await respond("20");
    const before = await itemView(ctx, id, about.item);
    const approved = await act(ctx, id, { kind: "approve", item: before.id, expected: before.decisionToken, advance: true });
    await good(ui(ctx, "POST", url + "/conversation", { chain, text: "And the other exports?", access: "read-only" }));
    expect(await refused(ctx, id, { kind: "unapprove", ...approved.justApproved, restore: true })).toMatchObject({ code: "stale", message: expect.stringMatching(/to check on this item changed/) });
    const result = await itemView(ctx, id, about.item);
    expect(result.approval.state).toBe("approved");
    expect(result.chains[0]?.entries.at(-1)?.text).toBe("And the other exports?");
  });

  it("keeps a clarification open across approval, finish and restart until explicitly dismissed", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", url + "/conversation", {
      about, seen, text: "Change b to 42. What are the effects?", access: "auto",
    }));
    await respond("Do you want to change the export?\n[needs decision]");
    const check = async (active: Ctx) => {
      const item = await itemView(active, id, about.item);
      const approval = { kind: "approve", item: item.id, expected: item.decisionToken } as const;
      expect(item.chains[0]?.ask?.clarification).toEqual({ question: 1, reply: 2 });
      expect((await refused(active, id, approval)).message).toMatch(/clarification/);
      expect((await view(active, id)).attention).toContainEqual(expect.objectContaining({ kind: "question", chain, item: about.item }));
      const result = await good(ui<import("../src/core/verification/types").Completion>(active, "POST", url + "/verify", { kind: "check" }));
      const issues = result.readiness.blockers.filter(b => b.chain === chain || /clarification/i.test(b.message));
      expect(issues).toEqual([expect.objectContaining({ chain, item: about.item, message: expect.stringMatching(/clarification/i) })]);
      return approval;
    };
    await check(ctx);
    const fresh = await restarted(ctx);
    const approval = await check(fresh);
    await act(fresh, id, { kind: "approve_chain", chain, expected: await displayed(fresh, id, chain) });
    expect((await refused(fresh, id, approval)).message).toMatch(/changed/);
    const approved = await act(fresh, id, {...approval,expected:(await itemView(fresh,id,about.item)).decisionToken});
    expect(approved.itemChains[0]?.state).toBe("approved");
    expect(approved.items.find(i => i.id === about.item)?.approval.state).toBe("approved");
    expect((approved.attention ?? []).some(a => a.kind === "question")).toBe(false);
  });

  it("only an ordinary answered question can be resolved by approving its item", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    await good(ui(ctx, "POST", url + "/conversation", { about, seen, text: "What is b?", access: "read-only" }));
    const item = await itemView(ctx, id, about.item);
    const approval = { kind: "approve", item: item.id, expected: item.decisionToken } as const;
    expect((await refused(ctx, id, approval)).message).toMatch(/waiting for an answer/);
    await respond("The constant b is now 20.");
    expect((await refused(ctx,id,approval)).message).toMatch(/changed/);
    const approved = await act(ctx, id, {...approval,expected:(await itemView(ctx,id,about.item)).decisionToken});
    expect(approved.itemChains[0]?.state).toBe("approved");
  });

  it("does not treat the last reply as an answer to a question queued during that run", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", url + "/conversation", {
      about, seen, text: "What is b?", access: "read-only",
    }));
    await ctx.server.service.idle();
    await good(ui(ctx, "POST", url + "/conversation", { chain, text: "What else uses it?", access: "read-only" }));
    await respond("The constant b is now 20.");
    const item = await itemView(ctx, id, about.item);
    expect(item.chains[0]?.entries.map(e => e.kind)).toEqual(["ask", "ask", "reply"]);
    expect((await refused(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken })).message).toMatch(/waiting for an answer/);
    expect((await view(ctx, id)).itemChains[0]?.state).not.toBe("approved");
  });

  it("associates a private read-only answer and later pending request with the same exact selection", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const boundary = url + "/conversation";
    const call = (words: object) => good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", boundary, words));
    const from = { about, seen, text: "Change b to 42. What are the effects?", access: "auto" };
    await bad(agent(ctx, "POST", boundary, from));
    const conversation = await call(from);
    expect(conversation.route.kind).toBe("clarify");
    await respond("Does b need to be 42 or are you checking the effect?");
    const chain = conversation.chain;
    const question = await call({ chain, text: "Change the value to 90.", access: "read-only" });
    expect(question.route.kind).toBe("investigate");
    await respond("That would change the exported constant. Nothing has been edited.");
    const change = await call({ chain, text: "Please change b to 42.", access: "change", operation:crypto.randomUUID() });
    expect(change.route.kind).toBe("change");
    expect(ctx.repo.sha("feature")).toBe(seen.tip);
    const item = await itemView(ctx, id, about.item);
    expect(item.chains).toHaveLength(1);
    const first = item.chains[0]!;
    expect(first.entries.map((e) => e.kind)).toEqual(["ask", "reply", "ask", "reply", "request"]);
    expect(first.origin).toMatchObject({ ...seen, exact: true, excerpt: about.quote });
    expect(first.ask?.answers).toBeDefined();
    expect((await view(ctx, id)).itemChains[0]?.origin).toEqual(first.origin);
    expect(first.state).toBe("open");
  });

  it("keeps the explainer, suggestions and cited revision through undo and a restart, outside agent context", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const endpoint = url + "/learn";
    await bad(agent(ctx, "POST", endpoint, { about }));
    const { learn } = await good(ui<{ learn: number }>(ctx, "POST", endpoint, { about, seen }));
    const call = (action?: object) => good(ui<import("../src/core/learning/types").LearnView>(ctx, action ? "POST" : "GET", endpoint + "/" + learn, action));
    await respond(JSON.stringify({ questions: ["What is a constant?", "Where does b come from?"] }));
    expect((await call()).suggestions.kind).toBe("ready");
    await call({ kind: "ask", text: "" });
    await respond(JSON.stringify({ title: "An exported constant", passages: [{ text: "The binding cannot be reassigned." }] }));
    const first = (await call()).current!;
    expect(first.document.passages[0]?.text).toContain("binding");
    const passage = first.document.passages[0]!.id;
    await call({ kind: "ask", text: "How does this apply here?", quotes: [{ passage, quote: "binding", comment: "Clarify this name." }] });
    await respond(JSON.stringify({ edits: [{ op: "replace", passage, with: { text: "The binding b cannot be reassigned after initialisation." } }] }));
    const expanded = await call();
    const second = expanded.current!;
    expect(expanded.previous).toEqual(first);
    expect((await view(ctx, id)).learning?.[0]?.previous).toBeUndefined();
    expect(second.n).toBeGreaterThan(first.n);
    expect(second.replaced).toEqual([passage]);
    await call({ kind: "undo" });
    const after = await restarted(ctx);
    const restored = (await view(after, id)).learning?.[0];
    expect(restored?.revisions).toHaveLength(2);
    expect(restored?.current).toEqual(first);
    const reopen = await good(ui<import("../src/core/learning/types").LearnView>(after, "POST", endpoint + "/" + learn, { kind: "restore", revision: second.n }));
    expect(reopen.current).toEqual(second);
    expect(reopen.previous).toEqual(first);
    await bad(agent(after, "GET", endpoint));
    expect(JSON.stringify(await contextOf(after, id, after.bridge.started[0]!.thread))).not.toMatch(/binding|Clarify this name|my private reminder/);
  });

  it("keeps archive and completion separate, blocks every missing decision and expires a receipt after a commit", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
    ctx.repo.write("check.cjs", "require('assert').ok(require('fs').existsSync('src/app.ts'));\n");
    ctx.repo.commit("Add a real test command");
    const id = await seeded(ctx);
    const root = "/v1/ui/reviews/" + id;
    const verify = (action: object = { kind: "check" }) => good(ui<import("../src/core/verification/types").Completion>(ctx, "POST", root + "/verify", action));
    const finish = (token: string) => ui<import("../src/core/verification/types").Completion>(ctx, "POST", root + "/finish", { token });
    const first = await verify();
    expect(first.readiness.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(["item_unapproved", "file_unapproved", "tests_not_run"]));
    await bad(finish("a".repeat(64)));
    await bad(agent(ctx, "POST", root + "/verify", { kind: "check" }));
    const plan = first.verification!.plans.find((p) => p.purpose === "test")!;
    await bad(ui(ctx, "POST", root + "/verify", { kind: "run_tests", plan: plan.id, token: "wrong" }));
    await verify({ kind: "run_tests", plan: plan.id, token: plan.token });
    await vi.waitFor(async () => expect((await verify()).verification?.tests[0]?.run?.outcome).toBe("passed"), { timeout: 10000 });
    const state = await view(ctx, id);
    const mark = (request: object) => good(ui(ctx, "POST", root + "/workspace", request));
    await mark({ kind: "note", item: "app-constants", value: "my private reminder" });
    for (const item of state.items) await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    for (const file of state.files) await mark({ kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: file.coverage?.selection ?? [] });
    expect((await verify()).readiness.blockers.some(b=>b.code==="unexplained")).toBe(true);
    for(const {path} of state.files) {
      const file=(await view(ctx,id)).files.find(f=>f.path===path)!;
      if(!file.gap) continue;
      const action={kind:"treatment",decision:"direct",operation:crypto.randomUUID(),expected:file.gap.expected,path,
        reason:"Inspected the entire patch against the stated behaviour."} as const;
      await act(ctx,id,action);
      expect(await refused(ctx,id,{...action,operation:crypto.randomUUID()})).toMatchObject({code:"stale",message:expect.stringMatching(/made or undone/)});
    }
    await mark({ kind: "park", item: "app-constants", value: true });
    expect((await verify()).readiness.blockers.map((b) => b.code)).toEqual(["item_parked"]);
    await mark({ kind: "park", item: "app-constants", value: false });
    const clean = await verify();
    expect(clean.readiness.ready).toBe(true);
    expect(clean.draft?.body).toContain("Verified");
    expect(clean.draft?.body).not.toContain("my private reminder");
    await mark({ kind: "note", item: "app-constants", value: "a different private reminder" });
    expect((await verify()).token).toBe(clean.token);
    const pause = reader.holdNext();
    const writing = finish(clean.token!);
    await pause.asked;
    // Simulate the contradictory state left by an old client during a Finish.
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO chain(review_id, n, created_at, approved_at) VALUES (?, 99, 'a', 'b')").run(id);
      db.prepare("INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, created_at) VALUES (?, 99, 1, 'user', 'request', 'Check width', 'a')").run(id);
    } finally {
      db.close();
      pause.letGo();
    }
    await bad(writing);
    expect((await verify()).readiness.ready).toBe(false);
    const legacy = (await view(ctx, id)).chains.find(c => c.n === 99)!;
    expect(legacy.state).not.toBe("approved");
    await act(ctx, id, { kind: "withdraw_chain", chain: legacy.n, expected: legacy.expected! });
    await act(ctx, id, { kind: "approve_chain", chain: legacy.n, expected: await displayed(ctx, id, legacy.n) });
    const resumed = await verify();
    expect(resumed.readiness.ready).toBe(true);
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", root + "/chains", { about: { kind: "review" }, text: "Round corners" }));
    await bad(finish(clean.token!));
    const pending = (await view(ctx, id)).chains.find(c => c.n === chain)!;
    const withdrawn = await act(ctx, id, { kind: "withdraw_chain", chain, expected: pending.expected! });
    await act(ctx, id, { kind: "approve_chain", chain, expected: withdrawn.chains.find(c => c.n === chain)!.expected! });
    const ready = await verify();
    expect(ready.readiness.ready).toBe(true);
    expect(ready.token).not.toBe(resumed.token);
    await bad(finish(resumed.token!));
    await bad(finish(clean.token!));
    const done = await good(finish(ready.token!));
    expect(done.completedAt).toBeTruthy();
    expect((await verify()).completedAt).toBe(done.completedAt);
    ctx.repo.write("docs/more.md", "More to read");
    ctx.repo.commit("New work after completion");
    await bad(finish(clean.token!));
    expect(await verify()).toMatchObject({ completedAt: null, token: null, draft: null, readiness: { ready: false } });
    expect((await view(ctx, id)).review.settledAt).toBeNull();
  }, 30000);
});
