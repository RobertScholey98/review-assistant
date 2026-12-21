import { contentHash } from "../src/core/workingCopy";
import { git } from "./helpers";
import { DatabaseSync } from "node:sqlite";
import { dbFile } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { expect, it } from "vitest";
import type { ChainN, CommitResult, ItemId, PullResult, RoundN } from "../src/core/types";
import type { FixPreview } from "../src/core/decisions/fixes";
import { act, agent, bad, call, gate, good, manifest, oldThread, rows, TestGit, writerReview, itemJson, itemView, refresh, refused, RENAME, seeded, setup, ui, view } from "./httpHarness";

it.each(["approve_chain", "withdraw_chain"])("rejects stale %s and retains both pending messages", async kind => {
  const ctx = await setup(), id = await seeded(ctx);
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "review" }, text: "Lighten borders" }));
  const displayed = (await view(ctx, id)).chains[0]!;
  await act(ctx, id, { kind: "request_chain", chain, text: "Round corners" });
  await refused(ctx, id, { kind, chain, expected: displayed.expected! });
  expect((await view(ctx, id)).chains[0]!.entries.filter(e => e.kind === "request").map(r => r.text)).toEqual(["Lighten borders", "Round corners"]);
});

it.each(["document", "tip", "remove"])("protects a partial working copy when racing another change (%s)", async race => {
  const ctx = await setup(), id = await seeded(ctx);
  const root = "/v1/agent/reviews/" + id;
  const pull = () => good(agent<PullResult>(ctx, "GET", root + "/pull?item=rename-helper"));
  const older = await pull(), newer = await pull();
  const change = (copy: PullResult, title: string) => agent(ctx, "POST", root + "/commit", {
    thread: null, basis: copy.basis, files: { ...copy.files, "items/rename-helper/item.json": itemJson({ ...RENAME, title }) },
  });
  if (race === "tip") {
    ctx.repo.write("src/new-name.ts", "export const radius = 8;\n");
    ctx.repo.commit("Round the corners");
  } else {
    await good(change(newer, "Newer decision"));
    await act(ctx, id, { kind: "approve", item: "rename-helper" as ItemId });
  }
  const current = await itemView(ctx, id, "rename-helper");
  await bad(race === "remove" ? agent(ctx, "POST", root + "/remove", { thread: null, basis: older.basis, items: ["rename-helper"] }) : change(older, "Stale decision"));
  expect(await itemView(ctx, id, "rename-helper")).toMatchObject({ revision: current.revision, approval: current.approval });
});

async function assigned(approved = false, unnamed = false) {
  const ctx = await setup(), id = await seeded(ctx);
  const root = "/v1/ui/reviews/" + id;
  const service = ctx.server.service;
  if (approved) await act(ctx, id, { kind: "approve", item: "app-constants" as ItemId });
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", root + "/chains", { about: { kind: "item", item: "app-constants" }, text: "Make borders lighter" }));
  await act(ctx, id, { kind: "send_round", operation:crypto.randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  const planner = ctx.bridge.started.at(-1)!.thread;
  ctx.bridge.namesRuns = !unnamed;
  ctx.bridge.finish(planner, false, '{"groups":[["1.1"]],"conflicts":[]}');
  await service.pollAsks();
  await service.idle();
  const writer = ctx.bridge.started.at(-1)!.thread;
  expect(writer).not.toBe(planner);
  return { ctx, id, root, chain, writer, service };
}

it.each(["answer", "delayed answer", "unnamed"])("binds the verified %s turn to the same assignment and lease", async mode => {
  const { ctx, id, chain, writer, service } = await assigned(false, mode === "unnamed");
  const first = ctx.bridge.grant(writer)!;
  if (mode !== "unnamed") {
    const n = (await view(ctx, id)).threads.find(t => t.thread === writer)!.n;
    ctx.bridge.finish(writer, false, "Which colour?");
    ctx.bridge.request(writer, 1);
    ctx.bridge.control = async t => {
      ctx.bridge.begin(t, "after-answer");
      if (mode === "delayed answer") {
        const read = ctx.bridge.status.bind(ctx.bridge);
        ctx.bridge.status = async () => {
          ctx.bridge.status = read;
          return { kind: "unreachable", error: "One missed status" };
        };
      }
      return { ok: true, data: { action: "answer", request: "q", status: "recorded" } };
    };
    const read=ctx.bridge.activity.bind(ctx.bridge);
    let summary="Colour?";
    ctx.bridge.activity=async t=>{
      const response=await read(t);
      if(!response.ok || !response.data.session || t!==writer) return response;
      return {ok:true,data:{...response.data,session:{...response.data.session,requests:[{
        kind:"question",id:"q",run:first.run,at:"then",answerable:true,summary,reason:null,questions:[],
      }]}}};
    };
    const expected=async()=>{
      const state=await service.activity(id,n);
      if(!state.ok) throw Error(state.error.message);
      return state.data.session!.requests[0]!.expected!;
    };
    const stale=await expected();
    summary="Choose colour";
    const answer={action:"answer" as const,request:"q",answers:{colour:"blue"}};
    expect((await service.control(id,n,{...answer,expected:stale})).ok).toBe(false);
    expect((await service.control(id,n,{...answer,expected:await expected()})).ok).toBe(true);
    if (mode === "delayed answer") await service.pollAsks();
    expect((await service.reply(id, { thread: writer, chain, text: "Old turn" }, first)).ok).toBe(false);
  } else {
    await service.pollAsks();
  }
  const path = "/v1/agent/reviews/" + id;
  const { files, basis } = await good(agent<PullResult>(ctx, "GET", path + "/pull?item=rename-helper"));
  await good(agent(ctx, "POST", path + "/commit", { thread: writer, basis, files: {
    ...files, "items/rename-helper/item.json": itemJson({ ...RENAME, title: "Fresh prose" }),
  } }));
  await good(agent(ctx, "POST", path + "/reply", { thread: writer, chain, text: "No code change.", outcome: "unchanged" }));
  const state = (await view(ctx, id)).coordination!;
  expect(state.assignments[0]?.attempts).toMatchObject([{ run: ctx.bridge.grant(writer)!.run }]);
  expect(state.leases).toHaveLength(1);
  expect(ctx.bridge.started).toHaveLength(2);
});

async function finishAttempt({ ctx, id, writer, service }: Awaited<ReturnType<typeof assigned>>) {
  ctx.bridge.finish(writer);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  await refresh(ctx, id);
}

async function fixed(approved: boolean, later: boolean) {
  const job = await assigned(approved);
  const { ctx, id, root, chain, writer, service } = job;
  await bad(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/remove", { thread: writer, items: ["rename-helper"] }));
  const followUp = () => act(ctx, id, { kind: "request_chain", chain, text: "Round the corners too" });
  // Exercise both sides of the commit boundary, including a reply in flight.
  if (later && !approved) await followUp();
  ctx.repo.write("src/added.ts", 'export const borderColor = "#ccc";\n');
  ctx.repo.commit("Lighten borders\n\nReview-Comment: " + id + "/" + chain);
  const reply = () => agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply",
    { thread: writer, chain, text: "Lightened borders.", outcome: "changed" });
  if (later && approved) {
    const pause = gate(), read = ctx.bridge.status.bind(ctx.bridge);
    ctx.bridge.status = async t => {
      ctx.bridge.status = read;
      await pause.wait();
      return read(t);
    };
    const arriving = reply();
    await pause.asked;
    try { await followUp(); } finally { pause.letGo(); }
    await good(arriving);
  } else await good(reply());
  expect((await service.reply(id, { thread: writer, chain, text: "Duplicate.", outcome: "changed" }, ctx.bridge.grant(writer))).ok).toBe(false);
  await finishAttempt(job);
  return { ctx, id, root, chain };
}

it.each([true, false])("a fresh preview after an out-of-order answer cannot hide the pending follow-up (prior approval %s)", async approved => {
  const { ctx, id, root, chain } = await fixed(approved, true);
  const preview = await good(ui<FixPreview>(ctx, "POST", root + "/fix-preview", { chain }));
  expect(preview.seq).toBe(3);
  await refused(ctx, id, { kind: "approve_chain", chain, fix: preview.token });
  expect(preview.restore.kind).toBe("manual");
  const after = await view(ctx, id);
  expect(after.rounds.open).toMatchObject([{ words: "Round the corners too" }]);
  expect(after.rounds.open[0]!.state).not.toBe("approved");
  expect(after.items.find(i => i.id === "app-constants")!.approval.state).not.toBe("approved");
});

it.each([true, false])("accepts exactly one verified reply (prior approval %s), leaving unrelated threads alone", async approved => {
  const { ctx, id, root, chain } = await fixed(approved, false);
  const preview = () => good(ui<FixPreview>(ctx, "POST", root + "/fix-preview", { chain }));
  const first = await preview();
  expect(first.blocked).toBeUndefined();
  expect(first.restore.kind).toBe(approved ? "restore" : "manual");
  const visible = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as ItemId }, message: "Review the radius", mode: "tip" });
  const thread = visible.threads.find(t => t.scope.kind === "item")!.n;
  await refused(ctx, id, { kind: "approve_chain", chain, fix: first.token });
  const competing = await preview();
  expect(competing.blocked).toBeTruthy();
  await refused(ctx, id, { kind: "approve_chain", chain, fix: competing.token });
  expect((await view(ctx, id)).threads.find(t => t.n === thread)?.phase.kind).toBe("started");
  await act(ctx, id, { kind: "close_thread", thread });
  const result = await act(ctx, id, { kind: "approve_chain", chain, fix: (await preview()).token });
  expect(result.itemChains[0]?.state).toBe("approved");
  expect(result.items[0]?.approval.state === "approved").toBe(approved);
});

it("refuses an unseen set, including a missing precondition, and persists withdrawal without rewriting the request", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", "/v1/ui/reviews/" + id + "/chains", { about: { kind: "review" }, text: "Lighter" }));
  const expected = (await view(ctx, id)).chains[0]!.expected!;
  await refused(ctx, id, { kind: "approve_chain", chain, expected });
  await refused(ctx, id, { kind: "withdraw_chain", chain });
  await refused(ctx, id, { kind: "withdraw_chain", chain, expected: { ...expected, pending: [] } });
  const next = await act(ctx, id, { kind: "withdraw_chain", chain, expected });
  expect(next.rounds.open).toHaveLength(0);
  expect(rows(ctx, "SELECT text, kind FROM chain_entry")).toEqual([{ text: "Lighter", kind: "request" }]);
  await refused(ctx, id, { kind: "approve_chain", chain, expected });
});

it("rejects unsigned, misattributed and expired writes even with a valid copy and discovery token", async () => {
  const reader = new TestGit(), ctx = await setup(reader);
  const other = await seeded(ctx);
  const { id, thread } = await writerReview(ctx, true);
  const root = "/v1/agent/reviews/" + id;
  const pull = await good(call<PullResult>(ctx, ctx.agentToken, "GET", root + "/pull"));
  const path = root + "/commit";
  const body = { thread, files: { "review.json": manifest(id) }, basis: pull.basis };
  const token = "fake-" + ctx.bridge.grant(thread)!.run;
  const post = (input: object, proof?: string) => call(ctx, ctx.agentToken, "POST", path, input, proof);
  expect((await bad(post(body))).status).toBe(401);
  await bad(post(body, localSignature(ctx.home, path, body)));
  await bad(post({ ...body, thread: null }, token));
  expect((await bad(post({ thread, files: body.files }, token))).message).toMatch(/CLI/);
  const elsewhere = "/v1/agent/reviews/" + other;
  const copy = await good(agent<PullResult>(ctx, "GET", elsewhere + "/pull"));
  expect((await bad(call(ctx, ctx.agentToken, "POST", elsewhere + "/commit", {
    files: copy.files, basis: copy.basis, thread,
  }, token))).code).toBe("invalid_action");
  const paused = reader.holdNext();
  const pending = post(body, token);
  await paused.asked;
  ctx.bridge.finish(thread);
  paused.letGo();
  await bad(pending);
  expect((await bad(post(body, token))).status).toBe(401);
  expect((await view(ctx, id)).chapters).toEqual([]);
  expect(JSON.stringify([pull, ctx.logged, ctx.bridge.started])).not.toContain(token);
});

it("checks shared order, selection and evidence before saving anything from a partial pull", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const root = "/v1/agent/reviews/" + id;
  const get = () => good(agent<PullResult>(ctx, "GET", root + "/pull?item=app-constants"));
  const first = await get(), second = await get();
  expect(second.basis.nonce).not.toBe(first.basis.nonce);
  const publish = (copy: PullResult, files: object) => agent<CommitResult>(ctx, "POST", root + "/commit",
    { thread: null, basis: copy.basis, files: { ...copy.files, ...files } });
  const structure = { "review.json": manifest(id, [{ n: 1, title: "Shared", blurb: "Shared decisions." }], ["rename-helper", "app-constants"]) };
  const edit = (before: string, after: string) => ({ "items/app-constants/item.json": itemJson({
    title: "Updated", files: ["src/app.ts"], excerpts: [{ file: "src/app.ts", before, after }],
  }) });
  await bad(publish(first, { "items/rename-helper/item.json": itemJson(RENAME) }));
  await bad(publish(first, { ...structure, ...edit("export const b = 20;", "export const b = 2;") }));
  expect((await get()).files).toEqual(first.files);
  await good(publish(second, structure));
  await bad(publish(first, edit("export const b = 2;", "export const b = 20;")));
  expect((await view(ctx, id)).items.map(i => i.id)).toEqual(["rename-helper", "app-constants"]);
  const context = await good(publish(await get(), edit("export const a = 1;", "export const a = 1;")));
  expect(context.warnings.some(w => w.code === "context_only")).toBe(true);
  const verified = await good(publish(await get(), edit("export const b = 2;", "export const b = 20;")));
  expect(verified.warnings.some(w => w.code === "context_only")).toBe(false);
});

it("closes a run's authority even if its thread is reopened and its checkout lease remains", async () => {
  const ctx = await setup();
  const { id, thread } = await writerReview(ctx, true);
  const root = "/v1/agent/reviews/" + id;
  const n = (await view(ctx, id)).threads[0]!.n;
  const path = root + "/commit";
  const publish = async () => {
    const { basis } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
    return agent(ctx, "POST", path, { files: { "review.json": manifest(id) }, thread, basis });
  };
  await act(ctx, id, { kind: "close_thread", thread: n });
  await act(ctx, id, { kind: "reopen_thread", thread: n });
  await bad(publish());
  expect((await view(ctx, id)).coordination?.leases).toHaveLength(1);
  expect(ctx.bridge.started).toHaveLength(1);
});

it("binds local signatures to one path, payload and use, without granting the caller a managed role", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const root = "/v1/agent/reviews/" + id;
  const { basis, files } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
  const body = { basis, files, thread: null };
  const signed = localSignature(ctx.home, root + "/validate", body);
  const submit = (route: string, input: object) => call(ctx, ctx.agentToken, "POST", root + route, input, signed);
  expect((await bad(submit("/commit", body))).status).toBe(401);
  expect((await bad(submit("/validate", { ...body, note: "another purpose" }))).status).toBe(401);
  await good(submit("/validate", body));
  expect((await bad(submit("/validate", body))).status).toBe(401);
});

it("keeps a removed item's unwritten request visible when a stale approval is present", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", "/v1/ui/reviews/" + id + "/chains",
    { about: { kind: "item", item: "rename-helper" }, text: "Keep this work" }));
  const db = new DatabaseSync(dbFile(ctx.home));
  try { db.prepare("UPDATE chain SET approved_at = 'legacy' WHERE review_id = ? AND n = ?").run(id, chain); }
  finally { db.close(); }
  await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/remove", { thread: null, items: ["rename-helper"] }));
  const current = await view(ctx, id);
  expect(current.rounds.open).toMatchObject([{ chain, state: "open" }]);
  const shown = current.itemChains[0]!;
  expect(shown.gone).toBe(true);
  await refused(ctx, id, { kind: "approve_chain", chain, expected: shown.expected! });
  const checks = await ctx.server.service.verify(id);
  expect(checks.ok && checks.data.readiness.blockers.some(b => b.chain === chain)).toBe(true);
});

it.each(["cancelled", "wrong role"])("rejects a %s writer even if the runtime still reports an active run", async reason => {
  const ctx = await setup();
  const { id, thread } = await writerReview(ctx, true);
  const grant = ctx.bridge.grant(thread)!;
  if (reason === "cancelled") {
    const n = (await view(ctx, id)).threads[0]!.n;
    const status = structuredClone(ctx.bridge.statuses.get(thread)!);
    const stopped = await ctx.server.service.control(id, n, { action: "interrupt", run: grant.run });
    expect(stopped.ok).toBe(true);
    ctx.bridge.statuses.set(thread, status);
  } else {
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const changed = db.prepare("UPDATE review_private SET value_json=json_set(value_json,'$.view.role','planner') WHERE namespace='sessions' AND review_id=?").run(id);
      expect(changed.changes).toBe(1);
    } finally { db.close(); }
  }
  expect(ctx.bridge.grant(thread)).toEqual(grant);
  await bad(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread, files: { "review.json": manifest(id) } }));
  expect((await view(ctx, id)).chapters).toEqual([]);
});

it("never reauthorises a launch closed and reopened before its thread ID arrives", async () => {
  const ctx = await setup();
  ctx.bridge.startMode = "hang";
  const result = await ctx.server.service.createReview({ title: "Late", base: "main", tip: "feature", instructions: "", path: ctx.repo.root });
  if (!result.ok) throw Error(result.error.message);
  const id = result.data.review;
  try {
    await expect.poll(() => ctx.bridge.held).toBe(1);
    const thread = (await view(ctx, id)).threads[0]!.n;
    await act(ctx, id, { kind: "close_thread", thread });
    await act(ctx, id, { kind: "reopen_thread", thread });
  } finally {
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
  }
  await ctx.server.service.idle();
  const writer = ctx.bridge.started[0]!.thread;
  await bad(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread: writer, files: { "review.json": manifest(id) } }));
  expect((await view(ctx, id)).coordination?.leases).toHaveLength(1);
});

it.each(["sent", "failed"])("preserves settled history and lets a reviewer inspect an old %s request with no journal", async delivery => {
  const ctx = await setup(), id = await seeded(ctx);
  const previous = delivery === "sent"
    ? await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Old author", mode: "tip" })
    : null;
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    // oldThread and FakeRuntime both number their first thread from one.
    if (previous) db.prepare("UPDATE thread SET thread_id = 'a0000000-0000-4000-8000-000000000001' WHERE review_id = ?").run(id);
    db.prepare("INSERT INTO round(review_id,n,kind,created_at,sent_at,send_error,author_n) VALUES (?,1,'changes','a',?,?,?)")
      .run(id, delivery === "sent" ? "b" : null, delivery === "failed" ? "No model" : null, previous?.threads[0]?.n ?? null);
    db.prepare("INSERT INTO chain(review_id,n,created_at,approved_at) VALUES (?,1,'a','d')").run(id);
    db.prepare("INSERT INTO chain_entry(review_id,chain_n,seq,who,kind,text,round_n,created_at) VALUES (?,1,1,'user','request','Check colour',1,'a')").run(id);
  } finally { db.close(); }
  const settled = await act(ctx, id, { kind: "settle", settled: true });
  expect(settled.chains[0]?.state).toBe("approved");
  const shown = (await act(ctx, id, { kind: "settle", settled: false })).chains[0]!;
  expect(shown.state).not.toBe("approved");
  const resolved = await act(ctx, id, { kind: "approve_chain", chain: shown.n, expected: shown.expected! });
  expect(resolved.chains[0]?.state).toBe("approved");
  expect(resolved.rounds.underway).toEqual([]);
  const checks = await ctx.server.service.verify(id);
  expect(checks.ok && checks.data.readiness.blockers.every(b => b.chain !== shown.n)).toBe(true);
  expect(ctx.bridge.started).toEqual([]);
  if (previous) {
    await act(ctx, id, { kind: "send_tighten" });
    await ctx.server.service.idle();
    const busy = await view(ctx, id);
    expect(busy.coordination?.leases).toHaveLength(1);
    expect(busy.chains[0]?.state).toBe("approved");
  }
});

it.each(["commit", "remove"])("checks worktree movement while waiting on the writer at %s", async command => {
  const ctx = await setup(), { id, thread } = await writerReview(ctx, true);
  const path = "/v1/agent/reviews/" + id;
  await good(agent(ctx, "POST", path + "/commit", { thread, files: {
    "review.json": manifest(id), "items/rename-helper/item.json": itemJson(RENAME),
  } }));
  const visible = await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as ItemId }, message: "Inspect", mode: "worktree" });
  const branch = visible.threads.find(t => t.scope.kind === "item")!.work!.branch;
  const { basis } = await good(agent<PullResult>(ctx, "GET", path + "/pull"));
  const read = ctx.bridge.status.bind(ctx.bridge);
  let calls = 0;
  ctx.bridge.status = async t => {
    if (t === thread && ++calls === 2) git(ctx.repo.root, "branch", "-f", branch, "main");
    return read(t);
  };
  const body = command === "commit" ? { files: { "review.json": manifest(id, [{ n: 1, title: "Changed", blurb: "" }]) } } : { items: ["rename-helper"] };
  const failure = await bad(agent(ctx, "POST", path + "/" + command, { thread, basis, ...body }));
  expect(calls).toBe(2);
  expect(failure.message).toMatch(/--out/);
  expect((await view(ctx, id)).items).toHaveLength(1);
});

it("accepts a verified fix while leaving a merged worktree thread intact", async () => {
  const { ctx, id, root, chain } = await fixed(false, false);
  const visible = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as ItemId }, message: "Review", mode: "worktree" });
  const branch = visible.threads.find(t => t.scope.kind === "item")!.work!.branch;
  ctx.repo.write("notes.txt", "Merged work\n");
  ctx.repo.commit("Independent notes");
  git(ctx.repo.root, "branch", "-f", branch, "HEAD");
  await refresh(ctx, id);
  const preview = await good(ui<FixPreview>(ctx, "POST", root + "/fix-preview", { chain }));
  expect(preview.blocked).toBeUndefined();
  const after = await act(ctx, id, { kind: "approve_chain", chain, fix: preview.token });
  expect(after.threads.find(t => t.scope.kind === "item")!.phase.kind).toBe("merged");
});

it("accepts a blank missing side on an exact added-line excerpt", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  ctx.repo.write("new.ts", "export const added = 4;\n");
  ctx.repo.commit("Add constant");
  await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread: null, files: {
    "review.json": manifest(id), "items/new/item.json": itemJson({ title: "New constant", files: ["new.ts"],
      excerpts: [{ file: "new.ts", before: "", after: "export const added = 4;" }] }),
  } }));
});

it.each(["commit", "remove"])("rejects a writer expiring during the last Git read at %s", async command => {
  const git = new TestGit(), ctx = await setup(git), { id, thread } = await writerReview(ctx, true);
  const root = "/v1/agent/reviews/" + id;
  await good(agent(ctx, "POST", root + "/commit", { thread, files: {
    "review.json": manifest(id), "items/rename-helper/item.json": itemJson(RENAME),
  } }));
  const { basis, files } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
  const read = ctx.bridge.status.bind(ctx.bridge);
  const state = git.state.bind(git);
  let calls = 0, expired = false;
  ctx.bridge.status = async t => {
    if (t === thread && ++calls === 2) {
      git.state = async (...args) => {
        git.state = state;
        const result = await state(...args);
        ctx.bridge.finish(thread);
        expired = true;
        return result;
      };
    }
    return read(t);
  };
  const body = command === "remove" ? { items: ["rename-helper"] }
    : { files: { ...files, "items/rename-helper/item.json": itemJson({ ...RENAME, title: "Expired" }) } };
  const response = await agent(ctx, "POST", root + "/" + command, { thread, basis, ...body });
  expect(expired).toBe(true);
  expect(response.result.ok).toBe(false);
  expect((await view(ctx, id)).items.map(i => i.title)).toEqual([RENAME.title]);
});

it("leaves blank legacy excerpt sides untouched on a whole-copy commit", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    const row = db.prepare("SELECT content_json FROM item_revision WHERE review_id = ? AND item_id = 'app-constants'").get(id)!;
    const content = JSON.parse(String(row.content_json));
    content.excerpts = [{ file: "src/app.ts", caption: "", before: "", after: "now obsolete" }];
    db.prepare("UPDATE item_revision SET content_json = ?, hash = ? WHERE review_id = ? AND item_id = 'app-constants'")
      .run(JSON.stringify(content), contentHash(content), id);
  } finally { db.close(); }
  const root = "/v1/agent/reviews/" + id;
  const { files, basis } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
  const result = await good(agent<CommitResult>(ctx, "POST", root + "/commit", { thread: null, files, basis }));
  expect(result).toMatchObject({ changed: [], unchanged: 2 });
  expect(rows(ctx, "SELECT n FROM item_revision WHERE item_id = 'app-constants'")).toEqual([{ n: 1 }]);
});

it("pins a legacy generation retry before dispatch and explains a moved comparison", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("DELETE FROM item WHERE review_id = ?").run(id);
    db.prepare("INSERT INTO thread(review_id,n,purpose,title,mode,start_sha,state,created_at,active_at) VALUES (?,1,'generate','Legacy','tip',?,'start_failed','a','a')")
      .run(id, ctx.repo.sha("feature"));
  } finally { db.close(); }
  await act(ctx, id, { kind: "retry_start", thread: (await view(ctx, id)).threads[0]!.n });
  await ctx.server.service.idle();
  const thread = ctx.bridge.started.at(-1)!.thread;
  const root = "/v1/agent/reviews/" + id;
  const publish = async () => {
    const { files, basis } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
    return agent(ctx, "POST", root + "/commit", { thread, files, basis });
  };
  await good(publish());
  ctx.repo.write("extra.txt", "another decision\n");
  ctx.repo.commit("Move generation tip");
  expect((await bad(publish())).message).toMatch(/comparison changed/i);
  expect(ctx.bridge.started).toHaveLength(1);
});

it("distinguishes unreadable source from a mismatched quote", async () => {
  const ctx = await setup(), id = await seeded(ctx);
  ctx.repo.write("binary.dat", "a\0b");
  ctx.repo.commit("Add a binary file");
  const { result } = await agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread: null, files: {
    "review.json": manifest(id), "items/binary/item.json": itemJson({ title: "Data", files: ["binary.dat"],
      excerpts: [{ file: "binary.dat", after: "b" }] }),
  } });
  expect(result).toMatchObject({ ok: false, error: { code: "validation_failed", issues: [{ code: "source_unreadable" }] } });
});

it("requires inspection when the reply and commit came from different attempts", async () => {
  const assignment = await assigned();
  const { ctx, id, root, chain, writer, service } = assignment;
  expect((await service.reply(id, { thread: writer, chain, text: "Fixed.", outcome: "changed" }, ctx.bridge.grant(writer))).ok).toBe(true);
  await finishAttempt(assignment);
  await act(ctx, id, { kind: "retry_round", round: 1 as RoundN });
  await service.idle();
  ctx.repo.write("src/added.ts", 'export const borderColor = "#ccc";\n');
  ctx.repo.commit("Later change\n\nReview-Comment: " + id + "/" + chain);
  await finishAttempt(assignment);
  const job = (await view(ctx, id)).coordination!.assignments[0]!;
  expect(job.attempts).toHaveLength(2);
  expect(job).toMatchObject({ state: "done", requests: [{ outcome: "changed", replySeq: 2 }] });
  const preview = await good(ui<FixPreview>(ctx, "POST", root + "/fix-preview", { chain }));
  expect(preview.blocked).toBeTruthy();
  await refused(ctx, id, { kind: "approve_chain", chain, fix: preview.token });
  await act(ctx, id, { kind: "approve_chain", chain, expected: (await itemView(ctx, id, "app-constants")).chains[0]!.expected! });
});

it("rejects a credential rotated while the provider still reports the previous run", async () => {
  const ctx = await setup(), { id, thread } = await writerReview(ctx, true);
  const root = "/v1/agent/reviews/" + id;
  const { basis } = await good(agent<PullResult>(ctx, "GET", root + "/pull"));
  const read = ctx.bridge.status.bind(ctx.bridge);
  let rotated = false;
  ctx.bridge.status = async t => {
    const status = await read(t);
    if (t === thread) {
      ctx.bridge.writerGrant = () => null;
      rotated = true;
    }
    return status;
  };
  const response = await agent(ctx, "POST", root + "/commit", {
    thread, basis, files: { "review.json": manifest(id), "items/rename-helper/item.json": itemJson(RENAME) },
  });
  expect(rotated).toBe(true);
  expect(response.result.ok).toBe(false);
  expect((await view(ctx, id)).items).toEqual([]);
});
