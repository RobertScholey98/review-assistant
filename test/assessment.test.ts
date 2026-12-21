import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { validate, type Accounts } from "../src/core/assessment/contract";
import { changes, type Snapshot } from "../src/core/assessment/evidence";
import { sessionKey } from "../src/core/bridge/registry";
import { digest } from "../src/core/decisions/ranges";
import type { ItemId } from "../src/core/types";
import type { Completion } from "../src/core/verification/types";
import { dbFile } from "../src/server/appData";
import { paths, controls, observe, message, readControls, compareControls } from "./assessmentFixtures";
import { FakeRuntime } from "./fakeRuntime";
import { git } from "./helpers";
import { act, agent, good, itemJson, manifest, gate as pause, restarted, rows, seeded, setup, ui, view } from "./httpHarness";

it("W15 persists an independent reading before revealing reports and explanations", async () => {
  const { ctx, id } = await controls({ leak: true });
  const run = observe(ctx, id, ["input.css", "buttons.css", ".review/solution.ts", ".env", "claim.md", "review.json", "AGENTS.md"]);
  const first = await run.queue();
  await run.poll();
  const data = message<Snapshot>(run.bridge);
  expect(data.requests.map((r) => r.quote)).toEqual(["Lighten the input border", "Round the corners", "darken the background"]);
  expect(data.limitations).toHaveLength(1);
  const forbidden = /WRITER|AUTHOR|PRIVATE|PLANNER|UNSENT|FILE-LEAK|TITLE-LEAK|DIRTY-CHECKOUT/;
  expect(JSON.stringify(run.job())).not.toMatch(forbidden);
  expect(JSON.stringify(run.bridge.started)).not.toMatch(forbidden);
  const inventory = readControls(data);
  await run.answer(inventory);
  expect(run.job()).toMatchObject({ id: first, state: "applied", result: JSON.stringify(inventory) });
  expect(run.record().second).toBeUndefined();
  const runtime = run.bridge;
  await run.close();
  const again = observe(ctx, id, ["input.css", "buttons.css"], runtime);
  await again.poll();
  const comparison = message<Accounts>(runtime);
  expect(comparison.inventory).toEqual(inventory);
  expect(JSON.stringify(comparison)).toContain("WRITER-CLAIM");
  expect(JSON.stringify(comparison)).toContain("AUTHOR-EXPLANATION");
  expect(JSON.stringify(comparison)).not.toMatch(/PRIVATE|UNSENT|FILE-LEAK|DIRTY-CHECKOUT/);
  await again.answer(compareControls(comparison));
  expect(again.record().findings).toMatchObject([{ kind: "unchecked" }]);
  expect(runtime.started).toHaveLength(2);
});

const appPaths = ["src/app.ts", "src/added.ts", "src/new-name.ts", "src/old-name.ts"];
async function pending(runtime = new FakeRuntime(), options: Parameters<typeof observe>[4] = {}) {
  const ctx = await setup(),
    id = await seeded(ctx);
  const run = observe(ctx, id, appPaths, runtime, options);
  await run.queue();
  await run.poll();
  return { ctx, id, run, runtime };
}
const incomplete = (data: Snapshot) => ({
  effects: [],
  requests: [],
  unchecked: changes(data).map((id) => ({ id, reason: "A manual inspection is needed." })),
});

it("W1, W15 · repair a bad citation twice, then resume exactly the acknowledged comparison after a restart", async () => {
  const { ctx, id, run, runtime } = await pending();
  const data = message<Snapshot>(runtime);
  const good = incomplete(data);
  await run.answer("invalid");
  expect(runtime.started.at(-1)!.message).toContain("Invalid JSON");
  await run.answer({ ...good, unchecked: [{ id: "invented", reason: "bad citation" }] });
  expect(runtime.started.at(-1)!.message).toContain("unchecked.id[0] unknown ID invented");
  expect(runtime.started.at(-1)!.message).toContain("Schema ");
  await run.answer(good);
  const first = run.record().first;
  await run.poll();
  const { thread, run: ack } = run.job();
  const comparison = message<Accounts>(runtime);
  expect(comparison.inventory).toEqual(good);
  await run.close();
  const second = observe(ctx, id, appPaths, runtime);
  expect(second.job()).toMatchObject({ thread, run: ack });
  await second.answer({ effects: [], reports: [], items: [] });
  expect(runtime.started.at(-1)!.message).toContain("items.id missing app-constants");
  expect(runtime.started.at(-1)!.title).toBe("Compare independent findings");
  await second.answer({
    effects: [],
    reports: [],
    items: comparison.items.map((i) => ({ id: i.id, state: "uncertain", reason: "No direct proof.", evidence: [data.git.tipSha] })),
  });
  expect(second.record().findings?.map((f) => f.kind)).toContain("uncertain");
  expect(second.core.store.readers.get(first)?.result).toBe(JSON.stringify(good));
  expect(runtime.started).toHaveLength(5);
  const receipts = second.core.store.records.all(id, "observationInput");
  expect([...receipts.values()].map((r) => r.digest).sort()).toEqual(runtime.started.map((s) => digest(s.message)).sort());
  expect(new Set(runtime.started.map((s) => s.thread)).size).toBe(5);
  for (const call of runtime.started) {
    expect(call.agent).toEqual({ ...runtime.defaultAgent(), access: "read-only" });
    expect(call.message.length).toBeLessThanOrEqual(112000);
    expect(call.cwd).not.toBe(ctx.repo.root);
    expect(runtime.writerGrant("fake-" + ack)).toBeNull();
  }
  expect(await second.queue()).toBe(first);
  await second.poll();
  expect(runtime.started).toHaveLength(5);
  expect(ctx.bridge.started).toHaveLength(0);
  expect(runtime.sent).toHaveLength(0);
});

it("caps corrections, including oversized responses, with no invented inventory", async () => {
  const { run, runtime } = await pending();
  await run.answer("x".repeat(64001));
  expect(runtime.started.at(-1)?.message).toContain("exceeds 64000");
  await run.answer({ effects: [], requests: [], unchecked: [] });
  expect(runtime.started.at(-1)?.message).toContain("Missing change");
  await run.answer("{");
  await run.poll();
  await run.queue();
  await run.poll();
  expect(run.job()).toMatchObject({ state: "failed", n: 3 });
  expect(run.record().findings).toBeUndefined();
  expect(runtime.started).toHaveLength(3);
});

it.each(["delivered, acknowledgement lost", "no run", "different run", "missing run", "timeout", "interrupted before acknowledgement"])(
  "S9 · %s is held without replay",
  async (mode) => {
    const runtime = new FakeRuntime();
    if (mode === "no run") runtime.namesRuns = false;
    if (mode === "delivered, acknowledgement lost") runtime.startMode = "deliver_then_fail";
    let time = Date.now();
    const { ctx, id, run } = await pending(runtime, { now: () => new Date(time) });
    if (mode === "different run") runtime.begin(run.job().thread!, "unexpected");
    if (mode === "missing run") runtime.gone(run.job().thread!);
    if (mode === "timeout") time += 310000;
    if (mode === "interrupted before acknowledgement") {
      // Simulate losing the process before the journal received the runtime ID.
      const db = new DatabaseSync(dbFile(ctx.home));
      db.exec("UPDATE reader_job SET state='observe/starting'; UPDATE reader_attempt SET thread=NULL,run=NULL,state='starting'");
      db.close();
    }
    await run.close();
    const again = observe(ctx, id, appPaths, runtime, { now: () => new Date(time) });
    await again.poll();
    await again.queue();
    await again.poll();
    expect(again.job().state).toBe("lost");
    expect(runtime.started).toHaveLength(1);
    expect(again.record().findings).toBeUndefined();
  },
);

it("coalesces queued changes, drains a superseded run and ignores late answers even after cancellation", async () => {
  const { ctx, id, run, runtime } = await pending();
  const change = async (n: number) => {
    ctx.repo.write("src/app.ts", "export const a=" + n + ";\n");
    ctx.repo.commit("edit " + n);
    return run.queue();
  };
  const original = run.job();
  const second = await change(2);
  const latest = await change(3);
  expect(await run.queue()).toBe(latest);
  expect(run.core.store.readers.get(second!)?.state).toBe("stale");
  await run.poll();
  expect(runtime.started).toHaveLength(1);
  runtime.finish(original.thread!, false, "late");
  await Promise.all([run.poll(), run.poll()]);
  expect(runtime.started).toHaveLength(2);
  expect(run.job().state).toBe("running");
  expect(run.core.store.readers.get(original.id)?.result).toBeNull();
  const thread = run.job().thread!;
  run.worker.cancel(id);
  runtime.finish(thread, false, "late");
  await run.close();
  const again = observe(ctx, id, appPaths, runtime);
  await again.poll();
  await again.queue();
  await again.poll();
  expect(runtime.started).toHaveLength(2);
  expect(again.job()).toMatchObject({ state: "cancelled", result: null });
});

it.each(["base", "tip", "item", "approval", "authority", "policy", "request", "report"])(
  "W2 · reject a late answer after a change to %s",
  async (what) => {
    const { ctx, id } =
      what === "request" || what === "report" ? await controls() : await setup().then(async (ctx) => ({ ctx, id: await seeded(ctx) }));
    const run = observe(ctx, id, what === "request" || what === "report" ? paths : appPaths);
    await run.queue();
    await run.poll();
    const data = message<Snapshot>(run.bridge);
    const before = run.job();
    if (what === "item")
      await good(
        agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
          thread: null,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
            "items/app-constants/item.json": itemJson({ title: "New words", summary: "A new claim.", files: ["src/app.ts"] }),
          },
        }),
      );
    if (what === "approval") await act(ctx, id, { kind: "approve", item: "app-constants" as ItemId });
    if (what === "base") git(ctx.repo.root, "branch", "-f", "main", "HEAD");
    if (what === "tip") {
      ctx.repo.write("x.ts", "x");
      ctx.repo.commit("External");
    }
    if (what === "authority") run.core.store.records.set(id, "settings", "authorityEpoch", 88);
    if (what === "request" || what === "report") {
      const db = new DatabaseSync(dbFile(ctx.home));
      db.exec(
        what === "request"
          ? "UPDATE entry_source SET audience='private' WHERE seq=3"
          : "UPDATE part_result SET reason='Changed claim' WHERE key='1.3.3'",
      );
      db.close();
    }
    if (what === "policy") {
      await run.close();
      const again = observe(ctx, id, ["src/app.ts"], run.bridge);
      await again.poll();
      expect(again.job().state).toBe("stale");
      return;
    }
    await run.answer(what === "request" || what === "report" ? readControls(data) : incomplete(data));
    expect(run.job()).toMatchObject({ id: before.id, state: "stale", result: null });
    expect(run.record().findings).toBeUndefined();
    expect(run.bridge.started).toHaveLength(1);
  },
);

it("W3 · preserves Finish, review, decisions, Activity, sessions, leases and events through restart and cancellation", async () => {
  let ctx = await setup();
  ctx.repo.write("app.test.cjs", "require('node:assert').ok(require('fs').existsSync('src/app.ts'));\n");
  ctx.repo.commit("Exercise the Finish test requirement");
  const id = await seeded(ctx);
  const url = "/v1/ui/reviews/" + id;
  const state = await view(ctx, id);
  const check = () => good(ui<Completion>(ctx, "POST", url + "/verify", { kind: "check" }));
  const topics = () => good(ui(ctx, "POST", url + "/topics", { kind: "list" }));
  for (const item of state.items) await act(ctx, id, { kind: "approve", item: item.id });
  for (const file of state.files)
    await good(
      ui(ctx, "POST", url + "/workspace", {
        kind: "file",
        path: file.path,
        fingerprint: file.fingerprint,
        value: "all",
        previous: file.coverage?.selection ?? [],
      }),
    );
  for (const { path } of state.files) {
    const file = (await view(ctx, id)).files.find((f) => f.path === path)!;
    if (file.gap)
      await act(ctx, id, {
        kind: "treatment",
        decision: "direct",
        path,
        operation: crypto.randomUUID(),
        expected: file.gap.expected,
        reason: "Examined each change in the fixture.",
      });
  }
  const plan = (await check()).verification!.plans.find((p) => p.purpose === "test")!;
  await good(ui(ctx, "POST", url + "/verify", { kind: "run_tests", plan: plan.id, token: plan.token }));
  await vi.waitFor(async () => expect((await check()).verification?.tests[0]?.run?.outcome).toBe("passed"), { timeout: 10000 });
  const ready = await check();
  expect(ready.readiness.blockers).toEqual([]);
  expect(ready.token).toBeTruthy();
  const facts = async () => ({
    view: await view(ctx, id),
    topics: await topics(),
    token: (await check()).token,
    decisions: rows(ctx, "SELECT * FROM review_decision"),
    leases: rows(ctx, "SELECT * FROM coordination_lease"),
    sessions: rows(ctx, "SELECT * FROM review_private WHERE namespace LIKE 'session%'"),
    threads: rows(ctx, "SELECT * FROM thread"),
    starts: ctx.bridge.started.length,
  });
  const off = await facts();
  const events: unknown[] = [];
  const run = observe(ctx, id, appPaths);
  ctx.server.service.subscribe((e) => events.push(e));
  run.core.subscribe((e) => events.push(e));
  await run.queue();
  await run.poll();
  expect(run.core.store.readers.pending()).toEqual([]);
  await ctx.server.service.pollAsks();
  expect(await facts()).toEqual(off);
  expect(events).toEqual([]);
  ctx = await restarted(ctx);
  await ctx.server.service.pollAsks();
  expect(await facts()).toEqual(off);
  run.worker.cancel(id);
  run.bridge.finish(run.job().thread!);
  await run.poll();
  expect(await facts()).toEqual(off);
  const receipt = await good(ui<Completion>(ctx, "POST", url + "/finish", { token: ready.token }));
  expect(receipt.completedAt).toBeTruthy();
});

it("does not hold a checkout or block a private question while an assessment is pending", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const run = observe(ctx, id, appPaths, ctx.bridge);
  await run.queue();
  await run.poll();
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      about: { kind: "item", item: "app-constants" },
      text: "Private question",
      access: "read-only",
    }),
  );
  await ctx.server.service.idle();
  expect(ctx.bridge.started).toHaveLength(2);
  const ask = ctx.bridge.started[1]!;
  expect(ask.message).toContain("Private question");
  const result = await ctx.server.service.control(id, sessionKey(id, ask.thread), {
    action: "interrupt",
    run: ctx.bridge.grant(ask.thread)!.run,
  });
  expect(result.ok).toBe(true);
  expect(ctx.bridge.grant(run.job().thread!)?.run).toBe(run.job().run);
  expect(rows(ctx, "SELECT * FROM coordination_lease")).toEqual([]);
  expect(run.job().state).toBe("running");
  expect(run.bridge.started[0]!.message).not.toContain("Private question");
});

it("keeps pause, deletion and a late start outside the ordinary recovery path", async () => {
  const runtime = new FakeRuntime();
  const { ctx, id, run } = await pending(runtime, { recovery: { pauseRequests: true } });
  expect(run.record()).toBeNull();
  expect(runtime.started).toHaveLength(0);
  await run.close();
  const resumed = observe(ctx, id, appPaths, runtime);
  await resumed.queue();
  runtime.startMode = "hang";
  const poll = resumed.poll();
  await vi.waitFor(() => expect(runtime.held).toBe(1));
  expect(resumed.job().state).toBe("starting");
  expect(resumed.core.store.records.get(id, "observationInput", resumed.job().id + "/1")?.digest).toBe(digest(resumed.job().task.message));
  resumed.core.store.deleteReview(id);
  runtime.release();
  await poll;
  expect(rows(ctx, "SELECT * FROM reader_job")).toEqual([]);
  expect(rows(ctx, "SELECT * FROM reader_attempt")).toEqual([]);
  expect(rows(ctx, "SELECT * FROM review_private WHERE namespace='observation'")).toEqual([]);
});

async function complete(run: ReturnType<typeof observe>) {
  await run.queue();
  await run.poll();
  if (!run.record().reused) {
    const data = message<Snapshot>(run.bridge);
    await run.answer(readControls(data));
    await run.poll();
  }
  const accounts = message<Accounts>(run.bridge);
  await run.answer(compareControls(accounts));
  expect(run.job().state, run.job().problem ?? "").toBe("applied");
  return accounts;
}

it("D3 · cosmetic moves keep approval. Changed scope is assessed separately without mutating the decision", async () => {
  const { ctx, id } = await controls();
  const run = observe(ctx, id);
  await complete(run);
  const before = rows(ctx, "SELECT * FROM review_decision");
  const update = async (summary: string, files: string[]) => {
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["buttons", "border", "radius", "background"]),
          "items/buttons/item.json": itemJson({ title: "Button shape", summary, files }),
        },
      }),
    );
    const current = await view(ctx, id);
    const prior = await complete(run);
    expect(prior.prior?.items.find((i) => i.id === "buttons")).toBeDefined();
    expect(await view(ctx, id)).toEqual(current);
    return current.items.find((i) => i.id === "buttons")!;
  };
  const title = await update("Buttons inherit the shared corner token.", ["buttons.css"]);
  expect(title.approval.state).toBe("approved");
  expect(run.record().findings).toEqual([]);
  expect(rows(ctx, "SELECT * FROM review_decision")).toEqual(before);
  expect(run.record().reused).toBeDefined();
  expect(run.bridge.started.filter((c) => c.title === "Read changes independently")).toHaveLength(1);
  const changed = await update("Buttons and inputs always match.", ["buttons.css", "input.css"]);
  expect(changed.approval.state).not.toBe("approved");
  expect(run.record().findings).toMatchObject([{ kind: "scope", subject: "buttons" }]);
});

it("D4 · a real revert compares prior effects to current Git and keeps the earlier report as a claim", async () => {
  const { ctx, id, lighter } = await controls();
  const run = observe(ctx, id);
  const initial = await complete(run);
  ctx.repo.write("input.css", lighter);
  ctx.repo.commit("Revert the second change");
  const result = await complete(run);
  expect(result.prior?.git).toEqual(initial.snapshot.git);
  expect(result.inventory.effects.map((e) => e.id)).toEqual(["border"]);
  expect(result.reports.map((r) => r.outcome)).toEqual(["changed", "changed", "changed"]);
  expect(
    run
      .record()
      .findings?.filter((f) => f.kind === "reverted")
      .map((f) => f.subject),
  ).toEqual(["1.3.2", "1.3.3"]);
  expect(run.record().findings?.some((f) => f.reason.includes("stale"))).toBe(true);
});

it("D4, D6 · retain rename, deletion and executable evidence. Withhold missing, oversized, secret and binary inputs", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const { repo } = ctx;
  repo.write("mode.ts", "mode\n");
  repo.write("remove.ts", "old\n");
  repo.commit("New base");
  git(repo.root, "branch", "-f", "main", "HEAD");
  git(repo.root, "mv", "src/app.ts", "moved.ts");
  git(repo.root, "rm", "remove.ts");
  repo.write("large.ts", "X".repeat(50000));
  writeFileSync(join(repo.root, "binary.ts"), Buffer.from([0, 20, 100]));
  repo.write("key.ts", "-----BEGIN PRIVATE KEY-----\n" + "P".repeat(80) + "\n");
  git(repo.root, "add", "-A");
  git(repo.root, "update-index", "--chmod=+x", "mode.ts");
  git(repo.root, "commit", "-qm", "Change metadata");
  const run = observe(ctx, id, ["mode.ts", "remove.ts", "src/app.ts", "moved.ts", "large.ts", "binary.ts", "absent.ts", "key.ts"]);
  await run.queue();
  await run.poll();
  const data = message<Snapshot>(run.bridge);
  expect(data.files.find((f) => f.path === "mode.ts")?.metadata?.changes.join()).toContain("Executable");
  expect(data.files.find((f) => f.path === "moved.ts")?.metadata?.changes.join()).toContain("Renamed from src/app.ts");
  expect(data.files.find((f) => f.path === "remove.ts")?.patch).toContain("-old");
  expect(data.limitations.map((v) => v.split(" ")[0]).sort()).toEqual(["absent.ts", "binary.ts", "key.ts", "large.ts"]);
  expect(JSON.stringify(run.job())).not.toMatch(/XXXXX|PRIVATE KEY/);
  expect(validate(data, "{}")).not.toEqual([]);
  await run.answer(incomplete(data));
  await run.poll();
  // No permitted items or reports, so the host records unchecked evidence without another call.
  expect(run.bridge.started).toHaveLength(1);
  expect(run.record().findings?.filter((f) => f.kind === "unchecked").length).toBeGreaterThanOrEqual(7);
});

it("D5 · approving a whole file leaves the unexplained radius in the observation", async () => {
  const { ctx, id } = await controls({ review: "broad" });
  const file = (await view(ctx, id)).files.find((f) => f.path === "input.css")!;
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/workspace", {
      kind: "file",
      path: file.path,
      fingerprint: file.fingerprint,
      value: "all",
      previous: file.coverage?.selection ?? [],
    }),
  );
  const before = await view(ctx, id);
  expect(before.files.find((f) => f.path === "input.css")?.coverage?.approved).toBe(true);
  const run = observe(ctx, id);
  await complete(run);
  expect(run.record().findings).toMatchObject([{ kind: "missing", subject: "radius" }]);
  expect(await view(ctx, id)).toEqual(before);
});

it("D6 · a shifted surviving consumer stays in scope even after the old line numbers move", async () => {
  const { ctx, id } = await controls({ token: true, distant: true });
  ctx.repo.write("buttons.css", "/* moved */\n" + "/* context */\n".repeat(12) + "button { border-radius: var(--corner); }\n");
  ctx.repo.commit("Move a consumer");
  const run = observe(ctx, id);
  await run.queue();
  await run.poll();
  const data = message<Snapshot>(run.bridge);
  const changed = data.files.find((f) => f.path === "buttons.css")!;
  expect(changed.patch).not.toContain("var(--corner)");
  expect(changed.source?.text).toContain("button { border-radius: var(--corner); }");
  const inventory = readControls(data);
  inventory.effects.find((e) => e.id === "buttons")!.evidence.push(changed.blocks[0]!.id);
  await run.answer(inventory);
  await run.poll();
  const accounts = message<Accounts>(run.bridge);
  expect(accounts.items.find((i) => i.id === "buttons")?.approved?.revision).toBe(1);
  await run.answer(compareControls(accounts));
  expect(run.record().findings?.some((f) => f.kind === "impact" && f.subject === "buttons")).toBe(true);
});

it("W2 · changes during comparison leave the independent inventory intact and no current result", async () => {
  const { ctx, id, run, runtime } = await pending();
  const inventory = incomplete(message<Snapshot>(runtime));
  await run.answer(inventory);
  await run.poll();
  const gate = pause();
  const answer = runtime.answer.bind(runtime);
  runtime.answer = async (...args) => {
    const result = await answer(...args);
    await gate.wait();
    return result;
  };
  const reply = run.answer("bad comparison");
  await gate.asked;
  await act(ctx, id, { kind: "approve", item: "app-constants" as ItemId });
  gate.letGo();
  await reply;
  expect(run.job().state).toBe("stale");
  expect(run.core.store.readers.get(run.record().first)?.result).toBe(JSON.stringify(inventory));
  expect(run.record().findings).toBeUndefined();
  expect(runtime.started).toHaveLength(2);
});

it("W15 · interrupted comparison preparation resumes from the durable reading without sending it twice", async () => {
  const { run, runtime } = await pending();
  const inventory = incomplete(message<Snapshot>(runtime));
  await run.answer(inventory);
  vi.spyOn(run.core.git, "blobs").mockRejectedValueOnce(new Error("Temporarily unavailable"));
  await expect(run.poll()).rejects.toThrow("Temporarily unavailable");
  expect(run.job()).toMatchObject({ state: "applied", result: JSON.stringify(inventory) });
  expect(runtime.started).toHaveLength(1);
  await run.poll();
  expect(message<Accounts>(runtime).inventory).toEqual(inventory);
  expect(runtime.started).toHaveLength(2);
});

it("H4 · the reviewer can resolve corners alone after a disagreement. Neither account closes background", async () => {
  const { ctx, id } = await controls({ missing: true });
  const run = observe(ctx, id);
  const accounts = await complete(run);
  const before = await view(ctx, id);
  const radius = before.itemChains[0]!.parts!.find((p) => p.key === "1.3.2")!;
  const action = {
    kind: "part" as const,
    action: "resolve" as const,
    key: radius.key,
    expected: radius.expected,
    operation: crypto.randomUUID(),
    comparison: before.requestBasis!,
  };
  await act(ctx, id, action);
  const again = await restarted(ctx);
  const after = await view(again, id);
  expect(after.itemChains[0]!.parts!.filter((p) => p.state === "open").map((p) => p.key)).toEqual(["1.3.3"]);
  expect(after.items.find((i) => i.id === "radius")!.approval.state).toBe("none");
  expect(accounts.inventory.requests.find((r) => r.key === "1.3.3")?.state).toBe("absent");
  expect(run.record().findings?.some((f) => f.kind === "unsupported")).toBe(true);
  expect(run.bridge.started).toHaveLength(2);
});

it("rejects repeated effects, missing reasons and invented request, item and evidence IDs", async () => {
  const { ctx, id } = await controls();
  const run = observe(ctx, id);
  const data = await complete(run);
  const inventory = structuredClone(data.inventory);
  const effect = inventory.effects[0]!;
  inventory.effects.push(effect);
  effect.requests = ["999.999.999"];
  effect.evidence = ["fabricated"];
  const errors = validate(data.snapshot, JSON.stringify(inventory)).join(" ");
  expect(errors).toMatch(/repeated border/);
  expect(errors).toContain("requests[0] unknown ID");
  expect(errors).toContain("evidence[0] unknown ID");
  effect.reason = " ";
  expect(validate(data.snapshot, JSON.stringify(inventory)).join()).toContain("effects.0.reason");
  const compare = compareControls(data);
  compare.effects[0]!.items = ["old-item"];
  expect(validate(data, JSON.stringify(compare)).join()).toContain("items[0] unknown ID");
});

it("does not exceed a reduced correction allowance or recover an explicitly paused observation", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const run = observe(ctx, id, appPaths, new FakeRuntime(), {}, 0);
  await run.queue();
  const paused = observe(ctx, id, appPaths, run.bridge, { recovery: { pauseRequests: true } });
  await paused.poll();
  expect(run.bridge.started).toHaveLength(0);
  await run.poll();
  await run.answer("invalid");
  expect(run.job().state).toBe("failed");
  expect(run.bridge.started).toHaveLength(1);
});

it("W3 · a queued assessment neither takes the writer lease nor changes delivery", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const run = observe(ctx, id, appPaths, ctx.bridge);
  await run.queue();
  await run.poll();
  const first = run.job();
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      about: { kind: "review" },
      text: "Update a constant",
      access: "change",
      now: true,
      operation: crypto.randomUUID(),
    }),
  );
  await ctx.server.service.idle();
  const planner = ctx.bridge.started.at(-1)!;
  expect(planner.title).toBe("Plan change requests");
  ctx.bridge.finish(planner.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
  expect(ctx.bridge.started).toHaveLength(3);
  const writer = ctx.bridge.started.at(-1)!;
  expect(writer.agent?.access).not.toBe("read-only");
  const lease = rows(ctx, "SELECT * FROM coordination_lease");
  expect(lease).toHaveLength(1);
  ctx.bridge.finish(first.thread!, false, "late");
  await run.poll();
  expect(run.job().state).toBe("stale");
  expect(rows(ctx, "SELECT * FROM coordination_lease")).toEqual(lease);
  expect(ctx.bridge.started).toHaveLength(3);
  expect(ctx.bridge.sent).toHaveLength(0);
});

it("a late start cannot bind its run to another review reusing a deleted job number", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const original = observe(ctx, id, appPaths);
  const first = await original.queue();
  original.bridge.startMode = "hang";
  const late = original.poll();
  await vi.waitFor(() => expect(original.bridge.held).toBe(1));
  original.core.store.deleteReview(id);
  const next = observe(ctx, await seeded(ctx), appPaths);
  expect(await next.queue()).toBe(first);
  next.bridge.startMode = "hang";
  const start = next.poll();
  await vi.waitFor(() => expect(next.bridge.held).toBe(1));
  original.bridge.release();
  await late;
  expect(next.job()).toMatchObject({ state: "starting", thread: null, run: null });
  next.bridge.release();
  await start;
  expect(next.job().state).toBe("running");
});

it("a withheld source cannot return through an old item excerpt in the comparison", async () => {
  const { ctx, id } = await controls();
  ctx.repo.write("input.css", "-----BEGIN PRIVATE KEY-----\n" + "K".repeat(80) + "\n");
  ctx.repo.commit("Withhold input");
  const run = observe(ctx, id);
  const comparison = await complete(run);
  expect(comparison.items.map((i) => i.id)).toEqual(["buttons"]);
  expect(comparison.limitations).toContain("A review item is outside permitted evidence.");
  expect(JSON.stringify(run.bridge.started)).not.toMatch(/PRIVATE KEY|AUTHOR-EXPLANATION/);
});

it.each([true, false])("withholds a permitted path that names a directory on the other side, reverse=%s", async (reverse) => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const repo = ctx.repo;
  const write = (folder: boolean) => {
    repo.write(folder ? "input.css/.private.ts" : "input.css", folder ? "WITHHELD-CHILD" : "input {}");
    repo.commit("Swap");
  };
  write(reverse);
  git(repo.root, "branch", "-f", "main", "HEAD");
  git(repo.root, "rm", "-r", "input.css");
  write(!reverse);
  const run = observe(ctx, id, ["input.css"]);
  await run.queue();
  await run.poll();
  const data = message<Snapshot>(run.bridge);
  expect(data.files).toEqual([]);
  expect(data.limitations.join()).toContain("directory");
  expect(JSON.stringify([run.job(), run.bridge.started])).not.toMatch(/WITHHELD-CHILD|private\.ts/);
});

it("returning A→B→A gets a fresh receipt, drains the old run once and cannot lose a comparison", async () => {
  const { ctx, run, runtime } = await pending();
  const a = run.job();
  const tip = git(ctx.repo.root, "rev-parse", "HEAD");
  ctx.repo.write("src/app.ts", "different\n");
  ctx.repo.commit("B");
  await run.queue();
  git(ctx.repo.root, "reset", "--hard", tip);
  const replacement = await run.queue();
  expect(replacement).not.toBe(a.id);
  expect(await run.queue()).toBe(replacement);
  await run.poll();
  expect(runtime.started).toHaveLength(1);
  runtime.finish(a.thread!, false, "late");
  await run.poll();
  await run.answer(incomplete(message<Snapshot>(runtime)));
  await run.poll();
  const accounts = message<Accounts>(runtime);
  await run.answer(compareControls(accounts));
  expect(run.record().findings).toBeDefined();
  expect(runtime.started).toHaveLength(3);
});

it("records disagreement over supporting edits without repairing the second reader's opinion", async () => {
  const { ctx, id } = await controls();
  const run = observe(ctx, id);
  await run.queue();
  await run.poll();
  const inventory = readControls(message<Snapshot>(run.bridge));
  await run.answer(inventory);
  await run.poll();
  const comparison = compareControls(message<Accounts>(run.bridge));
  comparison.effects[0]!.state = "support";
  await run.answer(comparison);
  expect(run.record().findings).toMatchObject([{ kind: "uncertain", subject: inventory.effects[0]!.id }]);
  expect(run.bridge.started).toHaveLength(2);
});

it("an assignment rescan cannot claim an external commit made after the first terminal checkout inspection", async () => {
  const { ctx, id } = await controls({ route: "external" });
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    // Model a late rescan at the same clock tick as the original stop.
    db.prepare(
      `INSERT INTO coordination_effect(checkout, assignment_id, attempt, review_id, commit_sha, path, change, requests_json, at)
      SELECT b.checkout,b.id,a.n,b.review_id,?,'input.css','modified',?,a.ended_at FROM coordination_assignment b
      JOIN coordination_attempt a ON b.id=a.assignment_id WHERE b.review_id=?`,
    ).run(git(ctx.repo.root, "rev-parse", "HEAD"), JSON.stringify([{ review: id, chain: 1, seq: 1 }]), id);
  } finally {
    db.close();
  }
  const run = observe(ctx, id);
  const result = await complete(run);
  expect(result.origins.map((o) => o.origin)).toEqual(["unknown", "unknown"]);
  expect(run.record().findings).toEqual([]);
});

it("distinguishes a manual edit before the first Send and work before an acknowledgement", async () => {
  const { ctx, id } = await controls({ extra: "original" });
  const run = observe(ctx, id);
  const first = String(rows(ctx, "SELECT head FROM coordination_attempt ORDER BY assignment_id LIMIT 1")[0]!.head);
  run.core.store.records.set(id, "edits", first, {
    kind: "editor",
    paths: ["input.css"],
    parent: git(ctx.repo.root, "rev-parse", first + "^"),
  });
  const result = await complete(run);
  expect(result.origins).toEqual([{ id: "padding", origin: "manual" }]);
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.exec("UPDATE coordination_attempt SET run_id=NULL WHERE assignment_id=1");
  } finally {
    db.close();
  }
  const history = run.core.store.parts.observationHistory(id);
  expect(history.head).toBe(first);
  expect(history.uncertain).toBe(true);
});

it("resumes only the exhausted comparison on explicit retry, including across restart", async () => {
  const { ctx, id, run, runtime } = await pending();
  const inventory = incomplete(message<Snapshot>(runtime));
  await run.answer(inventory);
  const first = run.job().id;
  await run.poll();
  const second = run.job().id;
  for (let i = 0; i < 3; i++) await run.answer("bad");
  expect(run.record().unchecked).toContain("Inspect directly");
  await run.close();
  const again = observe(ctx, id, appPaths, runtime);
  expect(await again.queue()).toBeUndefined();
  expect(await again.worker.retryComparison(id, first)).toBeUndefined();
  expect(await again.worker.retryComparison(id, second)).toBeGreaterThan(second);
  expect(await again.worker.retryComparison(id, second)).toBeUndefined();
  await again.poll();
  const data = message<Accounts>(runtime);
  expect(data.inventory).toEqual(inventory);
  expect(again.job().task.message).toBe(again.core.store.readers.get(second)!.task.message);
  await again.answer(compareControls(data));
  expect(again.record().first).toBe(first);
  expect(again.record().findings).toBeDefined();
  expect(runtime.started.filter((c) => c.title === "Read changes independently")).toHaveLength(1);
});

it("keeps an uncertain comparison on hold even with explicit retry", async () => {
  const { id, run, runtime } = await pending();
  await run.answer(incomplete(message<Snapshot>(runtime)));
  runtime.startMode = "deliver_then_fail";
  await run.poll();
  expect(run.job().state).toBe("lost");
  expect(await run.worker.retryComparison(id, run.job().id)).toBeUndefined();
  await run.poll();
  expect(runtime.started).toHaveLength(2);
  expect(run.record().unchecked).toContain("uncertain");
});

it("treats withheld items as unknown coverage and preserves patches when full context is too large", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const prefix = "/* long */\n".repeat(4900);
  ctx.repo.write("other.css", prefix + "input { color: black; }\n");
  ctx.repo.commit("Prior");
  git(ctx.repo.root, "branch", "-f", "main", "HEAD");
  ctx.repo.write("other.css", prefix + "input { color: blue; }\n");
  ctx.repo.commit("Change");
  const run = observe(ctx, id, ["other.css"]);
  await run.queue();
  await run.poll();
  const data = message<Snapshot>(run.bridge);
  expect(data.limitations.join()).toContain("incomplete source context");
  expect(data.files[0]!.patch).toContain("color: blue");
  await run.answer({
    effects: [{ id: "colour", kind: "behaviour", requests: [], reason: "Changes text colour", evidence: changes(data) }],
    requests: [],
    unchecked: [],
  });
  await run.poll();
  expect(run.record().findings?.some((f) => f.kind === "missing")).toBe(false);
  expect(run.record().findings?.some((f) => f.kind === "uncertain")).toBe(true);
  expect(run.bridge.started).toHaveLength(1);
});

it.each([true, false])("S9 holds a start with unknown delivery when an approval changes, poll before queue=%s", async (pollFirst) => {
  const { ctx, id, run, runtime } = await pending();
  const uncertain = run.job().id;
  const db = new DatabaseSync(dbFile(ctx.home));
  db.exec("UPDATE reader_job SET state='observe/starting'; UPDATE reader_attempt SET thread=NULL,run=NULL,state='starting'");
  db.close();
  await run.close();
  await act(ctx, id, { kind: "approve", item: "app-constants" as ItemId });
  const again = observe(ctx, id, appPaths, runtime);
  if (pollFirst) await again.poll();
  await again.queue();
  await again.poll();
  expect(runtime.started).toHaveLength(1);
  expect(again.record().waiting).toBe(uncertain);
});

it("a recovered source at the same tip replaces an incomplete observation on explicit requeue", async () => {
  const { ctx, id } = await controls();
  const run = observe(ctx, id);
  const broken = vi.spyOn(run.core.git, "text").mockResolvedValueOnce(null);
  const before = await complete(run);
  broken.mockRestore();
  expect(before.snapshot.limitations.join()).toContain("unreadable");
  const first = run.job().id;
  const next = await run.queue();
  expect(next).toBeGreaterThan(first);
  await run.poll();
  expect(message<Snapshot>(run.bridge).limitations).toEqual([]);
});

it("holds a superseded reader while its run has outstanding background activity", async () => {
  const { ctx, run, runtime } = await pending();
  const thread = run.job().thread!;
  runtime.finish(thread);
  const status = runtime.statuses.get(thread)!;
  if (status.kind !== "ok") throw Error("missing fake thread");
  runtime.statuses.set(thread, { kind: "ok", status: { ...status.status, background: 1 } });
  ctx.repo.write("extra.ts", "external");
  ctx.repo.commit("Later");
  await run.queue();
  await run.poll();
  expect(runtime.started).toHaveLength(1);
  runtime.statuses.set(thread, status);
  await run.poll();
  expect(runtime.started).toHaveLength(2);
});
