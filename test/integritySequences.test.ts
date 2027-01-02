import { expect, it } from "vitest";
import { act, agent, bad, good, manifest, refresh, refused, restarted, rows, seeded, setup, ui, view, writerReview } from "./httpHarness";
import type { ClientId } from "../src/core/sync/client";
import type { ItemId, ReviewView } from "../src/core/types";
import type { Completion } from "../src/core/verification/types";
import { controls, observe, message, readControls, compareControls } from "./assessmentFixtures";
import type { Snapshot } from "../src/core/assessment/evidence";
import type { Accounts } from "../src/core/assessment/contract";
import { git } from "./helpers";

// The command ordering is deterministic. Provider IDs and Git object names
// come from disposable reviews, so the oracle reasons about actions and keys.
const seeds = process.env.REVDOC_SEQUENCE_SEED ? [Number(process.env.REVDOC_SEQUENCE_SEED)] : [0, 11, 28, 53, 90];
function scenario(seed: number) {
  if (!Number.isSafeInteger(seed)) throw Error("Expected an integer sequence seed");
  let state = seed >>> 0;
  const pick = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state * n) / 2 ** 32);
  };
  const trace: string[] = [];
  async function step(name: string, action: () => Promise<void>) {
    trace.push(name);
    try {
      await action();
    } catch (error) {
      throw Error("REVDOC_SEQUENCE_SEED=" + seed + "\n" + trace.join(" → ") + "\n" + String(error), { cause: error });
    }
  }
  return { pick, step };
}
it.each(seeds)(
  "A+B+C.8 transitions, seed %i",
  async (seed) => {
    const { pick, step } = scenario(seed);
    const fixture = await controls({ route: "overlap" });
    const { id } = fixture;
    let ctx = fixture.ctx;
    const get = () => view(ctx, id);
    const url = "/v1/ui/reviews/" + id;
    const parts = (v: ReviewView) => v.itemChains[0]!.parts!.filter((p) => p.state !== "superseded");
    const first = parts(await get());
    expect(first.map((p) => p.quote)).toEqual(["Make the input borders lighter.", "Round the corners to 8px", "darken the background."]);
    expect(first.map((p) => p.targets.map((t) => t.item))).toEqual([["border"], ["radius"], ["background"]]);
    expect(first[1]!.report?.commits).toHaveLength(1);
    expect(first[1]!.report?.commits).toEqual(first[2]!.report?.commits);
    const [border, radius, background] = ["1.1.1", "1.2.2", "1.2.3"] as const;
    const resolved = new Set<string>([border]);
    const approved = new Set(["buttons"]);
    const starts = ctx.bridge.started.length;
    const sends = ctx.bridge.sent.length;
    const decision = (v: ReviewView, key: string, action: "resolve" | "reopen") => ({
      kind: "part" as const,
      action,
      key,
      operation: crypto.randomUUID(),
      comparison: v.requestBasis!,
      expected: parts(v).find((p) => p.key === key)!.expected,
    });
    const invariant = async () => {
      const state = await get();
      expect(state.itemChains).toHaveLength(1);
      expect(parts(state).map((p) => p.key)).toEqual([border, radius, background]);
      expect(parts(state).map((p) => p.state)).toEqual([border, radius, background].map((k) => (resolved.has(k) ? "resolved" : "open")));
      expect(
        state.items
          .filter((i) => i.approval.state === "approved")
          .map((i) => i.id)
          .sort(),
      ).toEqual([...approved].sort());
      expect([ctx.bridge.started.length, ctx.bridge.sent.length]).toEqual([starts, sends]);
      expect(rows(ctx, "SELECT * FROM coordination_lease")).toEqual([]);
      expect(rows(ctx, "SELECT state FROM accepted_send ORDER BY id")).toEqual([{ state: "enrolled" }, { state: "enrolled" }]);
      expect(rows(ctx, "SELECT * FROM coordination_attempt")).toHaveLength(2);
      expect(rows(ctx, "SELECT * FROM chain_entry WHERE kind='reply'")).toHaveLength(2);
      expect(rows(ctx, "PRAGMA foreign_key_check")).toEqual([]);
      if (resolved.size < 3) {
        const ready = await good(ui<Completion>(ctx, "POST", url + "/verify", { kind: "check" }));
        expect(ready.token).toBeFalsy();
        expect(ready.readiness.blockers.some((b) => b.chain === 1)).toBe(true);
      }
    };
    const transition = (name: string, fn: () => Promise<void>) =>
      step(name, async () => {
        await fn();
        await invariant();
      });
    const toggle = async (key: string) => {
      const old = await get(),
        action = resolved.has(key) ? "reopen" : "resolve";
      const command = decision(old, key, action);
      await act(ctx, id, command);
      if (action === "resolve") resolved.add(key);
      else resolved.delete(key);
      await refused(ctx, id, decision(old, key, action));
    };
    const restart = async () => {
      ctx = await restarted(ctx);
    };
    const approve = async () => {
      const item = "buttons" as ItemId;
      const kind = approved.has(item) ? "unapprove" : "approve";
      const old = (await get()).items.find((i) => i.id === item)!;
      await act(ctx, id, { kind, item });
      if (kind === "approve") approved.add(item);
      else approved.delete(item);
      // A pane of this window that still shows the item as it was makes the same click. The window made that decision
      // with that token, so the click is answered as made and stores nothing. Another client's pane did not make it,
      // and is refused.
      const stored = rows(ctx, "SELECT seq FROM review_decision");
      await act(ctx, id, { kind, item, expected: old.decisionToken });
      expect(rows(ctx, "SELECT seq FROM review_decision")).toEqual(stored);
      expect((await ctx.server.service.act(id, { kind, item, expected: old.decisionToken }, { client: "phone-1" as ClientId, operation: null })).ok).toBe(false);
    };
    const observeOnce = async () => {
      const run = observe(ctx, id);
      await run.queue();
      const cached = !!run.record().findings;
      await run.poll();
      if (cached) {
        expect(run.job().state).toBe("applied");
        expect(run.bridge.started).toHaveLength(0);
      } else {
        expect(run.job().state).toBe("running");
        if (run.job().task.role === "inventory") {
          await run.answer(readControls(message<Snapshot>(run.bridge)));
          await run.poll();
        }
        await run.answer(compareControls(message<Accounts>(run.bridge)));
      }
      expect(run.record().findings).toBeDefined();
      await run.close();
    };
    await step("two overlapping sends", invariant);
    await transition("resolve corners", () => toggle(radius));
    await transition("reopen app", restart);
    await transition("observe", observeOnce);
    for (let n = 0; n < 8; n++) {
      const choice = pick(6);
      if (choice === 0) await transition("restart", restart);
      else if (choice === 1) await transition("approval and stale pane", approve);
      else if (choice === 2) await transition("assess", observeOnce);
      else {
        const key = [border, radius, background][choice - 3]!;
        await transition("toggle " + key, () => toggle(key));
      }
    }
    if (!resolved.has(radius)) await transition("resolve radius", () => toggle(radius));
    // Change a decision even when the final generated action was a cache hit.
    await transition("fresh comparison before revert", approve);
    const late = decision(await get(), radius, "reopen");
    const watch = observe(ctx, id);
    await watch.queue();
    await watch.poll();
    expect(watch.job().state).toBe("running");
    await transition("revert shared commit", async () => {
      git(ctx.repo.root, "revert", "--no-edit", "HEAD");
      // Seed 0 resolves the border again after the follow-up. Its credited
      // file is now byte-for-byte identical, so Git has no hunks to map.
      expect(git(ctx.repo.root, "diff", "--raw", first[0]!.report!.commits[0]!, "HEAD", "--", "input.css")).toBe("");
      await refresh(ctx, id);
      resolved.delete(radius);
      resolved.delete(background);
      await refused(ctx, id, late);
      await watch.answer("late");
      expect(watch.job().state).toBe("stale");
      await watch.close();
    });
    await transition("restart after revert", restart);
    await transition("assess reversion", observeOnce);
  },
  60000,
);

it.each(seeds)(
  "lost writer and stale recovery controls, seed %i",
  async (seed) => {
    const { pick, step } = scenario(seed);
    let ctx = await setup();
    const id = await seeded(ctx);
    const root = "/v1/ui/reviews/" + id;
    const request = {
      about: { kind: "item", item: "app-constants" },
      now: true,
      access: "change",
      operation: crypto.randomUUID(),
      text: "Make the input borders lighter.",
    };
    const send = () => good(ui(ctx, "POST", root + "/conversation", request));
    const [receipt, duplicate] = await Promise.all([send(), send()]);
    expect(receipt).toEqual(duplicate);
    await ctx.server.service.idle();
    const bridge = ctx.bridge;
    bridge.startMode = "deliver_then_fail";
    bridge.finish(bridge.started[0]!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
    const tick = async () => {
      await ctx.server.service.pollAsks();
      await ctx.server.service.pollRounds();
      await ctx.server.service.idle();
    };
    await tick();
    const task = async () => (await view(ctx, id)).coordination!.assignments[0]!;
    const first = await task();
    const retry = { kind: "retry", assignment: first.id, expected: first.expected! };
    bridge.startMode = "deliver";
    const stale = () => bad(ui(ctx, "POST", root + "/assignments", retry));
    const assertHeld = async () => {
      expect((await task()).state).toBe("unknown");
      expect(bridge.started).toHaveLength(2);
      expect(bridge.sent).toHaveLength(0);
      expect(rows(ctx, "SELECT * FROM coordination_lease")).toHaveLength(1);
      expect(rows(ctx, "SELECT * FROM coordination_attempt")).toHaveLength(1);
      expect(rows(ctx, "SELECT * FROM chain_entry")).toHaveLength(1);
    };
    for (const action of [0, 1, 2, 3, ...Array.from({ length: 4 }, () => pick(4))]) {
      await step(["check", "replay", "unconfirmed retry", "restart"][action]!, async () => {
        if (action === 0) await tick();
        if (action === 1) expect(await send()).toEqual(receipt);
        if (action === 2) await stale();
        if (action === 3) ctx = await restarted(ctx);
        await assertHeld();
      });
    }
    bridge.finish(bridge.started[1]!.thread, true);
    await step("explicit retry after stop", async () => {
      const current = await task();
      await good(
        ui(ctx, "POST", root + "/assignments", {
          ...retry,
          expected: current.expected,
          confirmedStopped: true,
          attempt: current.attempts.at(-1)!.n,
        }),
      );
      await tick();
      expect((await task()).attempts).toHaveLength(2);
      await stale();
      expect(rows(ctx, "SELECT * FROM coordination_lease")).toHaveLength(1);
    });
    const active = (await task()).attempts.at(-1)!.threadId!;
    bridge.finish(active, true);
    for (let i = 0; i < 4; i++) await tick();
    await step("stale retry after restart", async () => {
      ctx = await restarted(ctx);
      await stale();
      expect((await task()).attempts).toHaveLength(2);
      expect(rows(ctx, "SELECT * FROM coordination_lease")).toEqual([]);
    });
  },
  40000,
);

it.each(seeds)("revoked publication across windows, seed %i", async (seed) => {
  const { pick, step } = scenario(seed);
  let ctx = await setup();
  const { id, thread } = await writerReview(ctx, true);
  const live = structuredClone(ctx.bridge.statuses.get(thread)!);
  const run = ctx.bridge.grant(thread)!.run;
  const n = (await view(ctx, id)).threads[0]!.n;
  const copy = await ctx.server.service.pull(id, []);
  if (!copy.ok) throw Error(copy.error.message);
  const result = await ctx.server.service.control(id, n, { action: "interrupt", run });
  expect(result.ok).toBe(true);
  for (const action of [0, 1, 2, 3, ...Array.from({ length: 5 }, () => pick(4))]) {
    await step(["delayed status", "old write", "restart", "new window"][action]!, async () => {
      if (action === 0) ctx.bridge.statuses.set(thread, structuredClone(live));
      if (action === 2) ctx = await restarted(ctx);
      if (action === 1 || action === 3)
        await bad(
          agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
            thread,
            files: { "review.json": manifest(id) },
            ...(action === 1 && { basis: copy.data.basis }),
          }),
        );
      expect((await view(ctx, id)).chapters).toHaveLength(0);
      expect(rows(ctx, "SELECT * FROM review_decision")).toEqual([]);
      expect(ctx.bridge.started).toHaveLength(1);
    });
  }
});
