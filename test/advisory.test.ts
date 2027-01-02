import { expect, it } from "vitest";
import { Advisory, AdvisoryError, type ReadOnlyAssessor } from "../src/core/assessment/advisory";
import type { AdvisoryAction, AdvisoryView } from "../src/core/assessment/advisoryTypes";
import { changes, type Snapshot } from "../src/core/assessment/evidence";
import type { ReviewContext } from "../src/core/review/context";
import type { ReviewId } from "../src/core/types";
import { guardSubscription } from "../src/server/advisoryClaude";
import {
  act,
  agent,
  bad,
  call,
  CONSTANTS,
  gate,
  good,
  itemJson,
  manifest,
  rows,
  seeded,
  serve,
  setup,
  stopServer,
  TestGit,
  ui,
  view,
  type Ctx,
} from "./httpHarness";

type Args = Parameters<ReadOnlyAssessor>[0];
const input = (job: Args["job"]) => JSON.parse(job.prompt.split("\n").at(-1)!);
const answer = ({ job }: Args) => {
  const data = input(job);
  const wire =
    job.stage === "inventory"
      ? {
          effects: [
            {
              id: "choice",
              kind: "behaviour",
              evidence: changes(data as Snapshot),
              reason: "The return value changes.",
              requests: [],
            },
          ],
          requests: [],
          unchecked: [],
        }
      : job.stage === "comparison"
        ? {
            effects: {
              choice: [
                ["behaviour", "unexplained", "*", [], null, null, "Guide leaves out the new value."],
                [
                  "support",
                  "direct",
                  "*",
                  ["i1"],
                  "Constants",
                  "Support edit",
                  "New declarations directly implement the constants.",
                ],
              ],
            },
            items: {
              i1: ["supported", data.items[0].evidence, "Matches the title."],
              i2: ["uncertain", [data.snapshot.git.tipSha], "Cannot confirm the rename."],
            },
          }
        : { cards: [{ refs: [1], reason: "Review this independent return value." }] };
  return { pin: job.pin, text: JSON.stringify(wire), turns: 1, stop: "end_turn" as const };
};
const route = (id: ReviewId) => "/v1/ui/reviews/" + id + "/advisory";
const api = (ctx: Ctx, id: ReviewId) => (a: AdvisoryAction) => ui<AdvisoryView>(ctx, "POST", route(id), a);
async function fixture(hook?: (a: Args) => Promise<void>, pre?: (a: Args) => Promise<void>, reader?: TestGit) {
  const calls: Args[] = [];
  let core!: ReviewContext;
  const factory = (c: ReviewContext) => {
    core = c;
    return new Advisory(c, async (a) => {
      await pre?.(a);
      await a.beforeSend();
      calls.push(a);
      await hook?.(a);
      return answer(a);
    });
  };
  const ctx = await setup(reader, undefined, false, factory);
  const id = await seeded(ctx);
  const send = api(ctx, id);
  const current = async () => (await good(send({ kind: "status" }))).run;
  const preview = async () => (await good(send({ kind: "preview", model: "sonnet" }))).preview!;
  const start = async () => (await good(send({ kind: "start", model: "sonnet", token: (await preview()).token }))).run!;
  const restart = async () => {
    await stopServer(ctx);
    Object.assign(ctx, await serve(ctx.home, ctx.bridge, ctx.logged, undefined, false, factory));
  };
  const revise = async (summary: string) =>
    good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
          "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary }),
        },
      }),
    );
  return { ctx, id, send, calls, current, preview, start, restart, revise, core };
}

it("has no active service or tab outside the candidate and refuses agent tokens", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  expect((await view(ctx, id)).advisoryAvailable).toBeUndefined();
  expect((await bad(api(ctx, id)({ kind: "status" }))).status).toBe(404);
  expect((await bad(call(ctx, ctx.agentToken, "POST", route(id), { kind: "preview", model: "sonnet" }))).status).toBe(401);
});

it("accepts one confirmed run, excludes private inputs and keeps warnings and disagreement independent of workflow", async () => {
  const { ctx, id, calls, current, preview, send, restart } = await fixture();
  const base = "/v1/ui/reviews/" + id;
  const v = await view(ctx, id);
  expect(v.advisoryAvailable).toBe(true);
  await act(ctx, id, { kind: "approve", item: v.items[0]!.id });
  const facts = async () => ({
    topics: await good(ui(ctx, "POST", base + "/topics", { kind: "list" })),
    view: await view(ctx, id),
    readiness: await good(ui(ctx, "POST", base + "/verify", { kind: "check" })),
    decisions: rows(ctx, "SELECT * FROM review_decision"),
    leases: rows(ctx, "SELECT * FROM coordination_lease"),
    sessions: rows(ctx, "SELECT * FROM review_private WHERE namespace LIKE 'session%'"),
    threads: rows(ctx, "SELECT * FROM thread"),
    jobs: rows(ctx, "SELECT * FROM reader_job"),
  });
  ctx.repo.write("src/app.ts", "DO-NOT-SEND");
  const before = await facts();
  const events: unknown[] = [];
  const off = ctx.server.service.subscribe((e) => events.push(e));
  const p = await preview();
  expect(JSON.stringify(p)).not.toContain("DO-NOT-SEND");
  expect(p.guide).toHaveLength(2);
  expect(calls).toHaveLength(0);
  const start = { kind: "start", model: "sonnet", token: p.token } as const;
  expect((await bad(send({ ...start, model: "opus" }))).status).toBe(409);
  const both = await Promise.all([send(start), send(start)]);
  expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  await ctx.server.service.idle();
  const result = await current();
  expect(result).toMatchObject({
    state: "complete",
    starts: 3,
    report: {
      warnings: [{ slot: 1 }],
      gaps: [{ title: "The return value changes." }],
      claims: [{ reason: "Cannot confirm the rename." }],
      links: [{ title: "Support edit" }],
    },
  });
  expect(calls.map((x) => x.job.stage)).toEqual(["inventory", "comparison", "editor"]);
  expect(calls[0]!.job.prompt).not.toContain(CONSTANTS.title);
  expect(calls[1]!.job.prompt).toContain(CONSTANTS.title);
  for (const a of calls)
    expect(a.job.prompt).not.toMatch(/DO-NOT-SEND|smallest change|PR description|test fixture has nothing|legacy.txt/);
  const mark = { kind: "disagree", run: result!.id, slot: 1, value: true } as const;
  expect((await good(send(mark))).run!.disagreed).toEqual([1]);
  expect(ctx.bridge.started).toHaveLength(0);
  expect(await facts()).toEqual(before);
  expect(events).toEqual([]);
  off();
  await restart();
  expect((await current())!.disagreed).toEqual([1]);
  expect((await good(send({ ...mark, value: false }))).run!.disagreed).toEqual([]);
  expect(calls).toHaveLength(3);
}, 30000);

it.each(["inventory", "comparison", "editor"])("stops during %s without accepting a late result", async (stage) => {
  const lock = gate(),
    f = await fixture(async (a) => {
      if (a.job.stage === stage) await lock.wait();
    });
  const run = await f.start();
  await lock.asked;
  const count = f.calls.length;
  await good(f.send({ kind: "stop", run: run.id }));
  expect(f.calls.at(-1)!.signal.aborted).toBe(true);
  lock.letGo();
  await f.ctx.server.service.idle();
  expect(await f.current()).toMatchObject({ state: "stopped", starts: count });
  expect((await f.current())!.report).toBeUndefined();
  expect(f.calls).toHaveLength(count);
});

it("starts one run and keeps one disagreement when each is sent twice with one ID", async () => {
  const f = await fixture();
  const send = (body: AdvisoryAction, operation: string) =>
    fetch(f.ctx.url + route(f.id), {
      method: "POST",
      headers: { authorization: "Bearer " + f.ctx.server.uiToken, "content-type": "application/json", "x-review-operation": operation },
      body: JSON.stringify(body),
    }).then(async (res) => ({ status: res.status, result: await res.json() }));
  const row = (operation: string) => rows(f.ctx, `SELECT kind, state FROM client_operation WHERE operation = '${operation}'`);

  const start = { kind: "start", model: "sonnet", token: (await f.preview()).token } as const;
  expect((await send(start, "advisory:start-1")).status).toBe(200);
  await f.ctx.server.service.idle();
  const run = (await f.current())!;
  expect(run).toMatchObject({ state: "complete", starts: 3 });
  const calls = f.calls.length;
  // A preview's token starts one run, so a second run of the request would be refused.
  expect(await send(start, "advisory:start-1")).toMatchObject({ status: 200, result: { ok: true, data: { run: { id: run.id } } } });
  await f.ctx.server.service.idle();
  expect(f.calls).toHaveLength(calls);
  expect(row("advisory:start-1")).toEqual([{ kind: "start", state: "done" }]);

  const disagree = { kind: "disagree", run: run.id, slot: 1, value: true } as const;
  expect((await send(disagree, "advisory:disagree-1")).status).toBe(200);
  // The mark is taken back meanwhile. The first request sent again does not put it there a second time.
  expect((await send({ ...disagree, value: false }, "advisory:disagree-2")).status).toBe(200);
  expect(await send(disagree, "advisory:disagree-1")).toMatchObject({ status: 200, result: { ok: true, data: { run: { disagreed: [] } } } });
  expect((await f.current())!.disagreed).toEqual([]);
  expect(row("advisory:disagree-1")).toEqual([{ kind: "disagree", state: "done" }]);
});

it("answers a stop as done when the run cannot be read afterwards, records it as done, and stops once", async () => {
  const lock = gate(),
    reader = new TestGit(),
    f = await fixture(async () => lock.wait(), undefined, reader);
  const run = await f.start();
  await lock.asked;
  const stop = (operation?: string) =>
    fetch(f.ctx.url + route(f.id), {
      method: "POST",
      headers: { authorization: "Bearer " + f.ctx.server.uiToken, "content-type": "application/json", ...(operation && { "x-review-operation": operation }) },
      body: JSON.stringify({ kind: "stop", run: run.id }),
    }).then(async (res) => ({ status: res.status, result: await res.json() }));
  const row = () => rows(f.ctx, "SELECT kind, state, outcome_json FROM client_operation WHERE operation = 'advisory:stop-1'");
  // Git is gone once the stop is stored, so the comparison the answer is checked against cannot be read.
  const read = reader.state.bind(reader);
  reader.state = async () => {
    throw new Error("The repository could not be read.");
  };
  const first = await stop("advisory:stop-1");
  expect(first).toMatchObject({ status: 503, result: { ok: false, error: { code: "applied", message: expect.stringMatching(/^This was done, but what it changed couldn't be read afterwards\./) } } });
  expect(f.calls.at(-1)!.signal.aborted).toBe(true);
  expect(row()).toEqual([{ kind: "stop", state: "done", outcome_json: '{"ok":true}' }]);
  // While it still cannot be read, the same ID is answered the same and a request with no ID finds nothing to stop.
  expect(await stop("advisory:stop-1")).toEqual(first);
  expect(await stop()).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: "This assessment is no longer running." } } });

  reader.state = read;
  const again = await stop("advisory:stop-1");
  expect(again).toMatchObject({ status: 200, result: { ok: true, data: { run: { id: run.id, state: "stopped" } } } });
  lock.letGo();
  await f.ctx.server.service.idle();
  expect(await f.current()).toMatchObject({ state: "stopped", starts: 1 });
  expect(f.calls).toHaveLength(1);
});

it("holds a previously claimed start across restart", async () => {
  const lock = gate(),
    f = await fixture(async () => lock.wait());
  await f.start();
  await lock.asked;
  expect(await f.current()).toMatchObject({ state: "running", starts: 1 });
  await f.restart();
  lock.letGo();
  expect(await f.current()).toMatchObject({ state: "interrupted", starts: 1 });
  expect(f.calls).toHaveLength(1);
});

it("refuses stale guide consent, including a change during the comparison", async () => {
  const lock = gate(),
    f = await fixture(async (a) => {
      if (a.job.stage === "comparison") await lock.wait();
    });
  const p = await f.preview();
  await f.revise("Different explanation.");
  expect((await bad(f.send({ kind: "start", model: "sonnet", token: p.token }))).status).toBe(409);
  expect(f.calls).toHaveLength(0);
  await f.start();
  await lock.asked;
  await f.revise("Another version.");
  lock.letGo();
  await f.ctx.server.service.idle();
  expect(await f.current()).toMatchObject({ state: "stale" });
  expect((await f.current())!.report).toBeUndefined();
  expect(f.calls).toHaveLength(2);
});

it("refuses overlong guide items before spending and respects pause and ownership", async () => {
  const f = await fixture();
  await f.revise("Lengthy ".repeat(90));
  expect((await bad(f.send({ kind: "preview", model: "sonnet" }))).message).toContain("Guide item");
  await f.revise("Allowed.");
  f.core.recovery.pauseRequests = true;
  await bad(f.send({ kind: "preview", model: "sonnet" }));
  f.core.recovery.pauseRequests = false;
  f.core.store.records.set(f.id, "settings", "ownership", "peer");
  await bad(f.send({ kind: "preview", model: "sonnet" }));
  expect(f.calls).toHaveLength(0);
});

it("rechecks the Git tip during account setup and before showing saved warnings", async () => {
  const lock = gate(),
    f = await fixture(undefined, async () => lock.wait());
  await f.start();
  await lock.asked;
  f.ctx.repo.write("src/added.ts", "newer");
  f.ctx.repo.commit("Move");
  lock.letGo();
  await f.ctx.server.service.idle();
  expect(f.calls).toHaveLength(0);
  expect((await f.current())?.state).toBe("stale");
  await f.start();
  await f.ctx.server.service.idle();
  expect((await f.current())?.state).toBe("complete");
  f.ctx.repo.write("src/added.ts", "later");
  f.ctx.repo.commit("Move again");
  expect((await f.current())?.report).toBeUndefined();
});

it("keeps independent evidence and suppresses further starts when a later account check fails", async () => {
  const f = await fixture(undefined, async (a) => {
    if (a.job.stage === "comparison") throw new AdvisoryError("Limit reached.");
  });
  await f.start();
  await f.ctx.server.service.idle();
  expect(await f.current()).toMatchObject({
    state: "partial",
    starts: 1,
    reason: "Limit reached.",
    report: { unchecked: [{ title: "Unverified observation" }] },
  });
  expect(f.calls).toHaveLength(1);
});

it("rejects missing, expired, metered and near-limit subscriptions", () => {
  const window = { resets_at: new Date(Date.now() + 30000).toISOString(), utilization: 50 };
  const ok = { seven_day: window, extra_usage: { is_enabled: false }, spend: { enabled: false } };
  const check = (rate_limits: unknown) =>
    guardSubscription({ subscription_type: "max", rate_limits_available: true, rate_limits });
  check(ok);
  for (const limits of [
    {},
    { ...ok, spend: { enabled: true } },
    { ...ok, extra_usage: { is_enabled: true } },
    { ...ok, seven_day: { ...window, resets_at: "2000-01-01" } },
    { ...ok, five_hour: { ...window, utilization: 65 } },
  ])
    expect(() => check(limits)).toThrow();
});
