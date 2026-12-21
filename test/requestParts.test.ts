import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { dbFile } from "../src/server/appData";
import type { RequestPart } from "../src/core/requests/types";
import type { ItemId, ReviewView } from "../src/core/types";
import { itemJson, RENAME, manifest, act, agent, contextOf, good, refused, restarted, rows, seeded, setup, ui, view } from "./httpHarness";

const origin = "app-constants" as ItemId;
const target = "rename-helper" as ItemId;
const first = "Round the corners",
  second = "darken the background, even when disabled";
const split = [
  { label: "Corners", quote: first },
  { label: "Background", quote: second },
];
const words = first + " and " + second;
const active = (v: ReviewView) => v.itemChains[0]!.parts!.filter((p) => p.state !== "superseded");
const edit = (v: ReviewView, p: RequestPart) => ({
  kind: "part" as const,
  operation: randomUUID(),
  key: p.key,
  expected: p.expected,
  comparison: v.requestBasis!,
});

async function start(sent = false) {
  const ctx = await setup(),
    id = await seeded(ctx);
  await good(ui(ctx, "POST", "/v1/ui/reviews/" + id + "/chains", { about: { kind: "item", item: origin }, text: words }));
  if (sent) {
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO round(review_id,n,kind,created_at,sent_at) VALUES (?,1,'changes','a','b')").run(id);
      db.prepare("UPDATE chain_entry SET round_n=1 WHERE review_id=?").run(id);
    } finally {
      db.close();
    }
  }
  const v = await view(ctx, id);
  const request = edit(v, active(v)[0]!);
  const action = { ...request, action: "split" as const, parts: split };
  const result = await act(ctx, id, action);
  return { ctx, id, v: result, action };
}

it("keeps the entire message, independently linked decisions and scoped follow-ups across restart", async () => {
  const { ctx, id, v, action } = await start(true);
  expect(active(v).map((p) => p.quote)).toEqual([first, second]);
  expect(active(await act(ctx, id, action))).toHaveLength(2);
  await refused(ctx, id, { ...action, parts: [...split].reverse() });
  const [radius, bg] = active(v);
  const linked = await act(ctx, id, { ...edit(v, bg!), action: "target", items: [{ item: target, revision: 1 }] });
  await refused(ctx, id, { ...edit(v, bg!), action: "resolve" });
  await refused(ctx, id, { kind: "approve_chain", chain: 1, expected: linked.itemChains[0]!.expected });
  const after = await act(ctx, id, { ...edit(linked, radius!), action: "resolve" });
  expect(active(after).map((p) => p.state)).toEqual(["resolved", "open"]);
  expect(after.itemChains[0]?.state).not.toBe("approved");
  await refused(ctx, id, { kind: "approve", item: target, expected: after.items.find((i) => i.id === target)?.decisionToken });
  await act(ctx, id, { kind: "approve", item: origin });
  const again = await restarted(ctx);
  const saved = await view(again, id);
  expect(active(saved).map((p) => p.state)).toEqual(["resolved", "open"]);
  const follow = { ...edit(saved, active(saved)[1]!), action: "follow_up" as const, item: target, text: "A shade lighter." };
  const latest = await act(again, id, follow);
  await act(again, id, follow);
  expect(latest.itemChains[0]?.entries.map((e) => e.text)).toEqual([words, follow.text]);
  expect(active(latest).map((p) => p.state)).toEqual(["resolved", "open", "open"]);
  expect(rows(again, "SELECT reply_to,json_extract(source_json,'$.about.item') AS item FROM entry_source WHERE seq=2")).toEqual([
    { reply_to: bg!.key, item: target },
  ]);
  expect(again.bridge.started).toEqual([]);
});

it("withdraws, undoes and merges parts without inventing a second message", async () => {
  const { ctx, id, v } = await start();
  const one = await act(ctx, id, { ...edit(v, active(v)[0]!), action: "withdraw" });
  expect(one.rounds.open).toHaveLength(1);
  const both = await act(ctx, id, { ...edit(one, active(one)[1]!), action: "withdraw" });
  expect(both.rounds.open).toHaveLength(0);
  const partial = await act(ctx, id, { ...edit(both, active(both)[1]!), action: "undo" });
  const restored = await act(ctx, id, { ...edit(partial, active(partial)[0]!), action: "reopen" });
  const other = active(restored)[1]!;
  const merged = await act(ctx, id, {
    ...edit(restored, active(restored)[0]!),
    action: "merge",
    others: [{ key: other.key, expected: other.expected }],
  });
  expect(active(merged)).toMatchObject([{ quote: words, parents: ["1.1.2", "1.1.3"] }]);
  expect(rows(ctx, "SELECT kind,text FROM chain_entry")).toEqual([{ kind: "request", text: words }]);
  expect(ctx.bridge.started).toEqual([]);
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    expect(() => db.exec("UPDATE chain_entry SET text='edited'")).toThrow(/immutable/);
  } finally {
    db.close();
  }
});

it("retains removed targets as history and never retargets a replacement by name", async () => {
  const { ctx, id, v } = await start(true);
  await act(ctx, id, {
    ...edit(v, active(v)[1]!),
    action: "target",
    items: [
      { item: origin, revision: 1 },
      { item: target, revision: 1 },
    ],
  });
  const root = "/v1/ui/reviews/" + id;
  await good(ui(ctx, "POST", root + "/workspace", { kind: "note", item: target, value: "Private detail" }));
  await good(ui(ctx, "POST", root + "/workspace", { kind: "park", item: target, value: true }));
  await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/remove", { items: [target], thread: null }));
  const historical = await good(ui(ctx, "POST", root + "/topics", { kind: "revision", item: target, revision: 1 }));
  expect(historical).toMatchObject({ item: target, notes: ["Private detail"], parked: true, revision: 1 });
  const after = await view(ctx, id);
  expect(active(after)[1]?.targets.map((t) => t.item)).toEqual([origin]);
  expect(rows(ctx, "SELECT active FROM part_item WHERE item_id='rename-helper'")).toEqual([{ active: 0 }]);
  expect(await ctx.server.service.verify(id)).toMatchObject({ ok: true, data: { readiness: { ready: false } } });
});

it("refuses loss of qualifiers and stale decisions after Git moves", async () => {
  const { ctx, id, v } = await start(true);
  const latest = active(v)[1]!;
  const request = edit(v, latest);
  await refused(ctx, id, {
    ...request,
    action: "split",
    parts: [
      { quote: "darken", label: "one" },
      { quote: "the background", label: "two" },
    ],
  });
  ctx.repo.write("src/change.ts", "export default 1;");
  ctx.repo.commit("A later comparison");
  await refused(ctx, id, { ...request, action: "resolve" });
  expect(active(await view(ctx, id)).every((p) => p.state === "open")).toBe(true);
});

it("keeps withdrawn phrases out of the pending preview, selected plan, worker and context", async () => {
  const { ctx, id, v } = await start();
  const p = active(v)[0]!;
  const pending = await act(ctx, id, { ...edit(v, p), action: "withdraw" });
  expect(pending.rounds.open[0]?.words).not.toContain(first);
  const send = await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: pending.batchToken });
  expect(send.receipt?.entries).toEqual([{ chain: 1, seq: 1 }]);
  await ctx.server.service.idle();
  const planner = ctx.bridge.started[0]!;
  ctx.bridge.finish(planner.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
  const writer = ctx.bridge.started[1]!;
  for (const output of [planner.message.split("\n").at(-1)!, writer.message, JSON.stringify(await contextOf(ctx, id, writer.thread))]) {
    expect(output).not.toContain(first);
    expect(output).toContain(second);
  }
  expect(rows(ctx, "SELECT key FROM part_attempt")).toEqual([{ key: "1.1.3" }]);
  expect((await view(ctx, id)).itemChains[0]!.entries[0]!.text).toBe(words);
});

it("boundary: linking requires the exact item shown, even when an item ID is reused", async () => {
  const { ctx, id, v } = await start(true);
  const action = { ...edit(v, active(v)[1]!), action: "target", items: [{ item: target, revision: 1 }] };
  const path = "/v1/agent/reviews/" + id;
  await good(agent(ctx, "POST", path + "/remove", { items: [target], thread: null }));
  await good(
    agent(ctx, "POST", path + "/commit", {
      thread: null,
      files: {
        "review.json": manifest(id, undefined, [origin, target]),
        ["items/" + target + "/item.json"]: itemJson({ ...RENAME, summary: "Now a different explanation." }),
      },
    }),
  );
  const response = await ui(ctx, "POST", "/v1/ui/reviews/" + id + "/actions", action);
  expect(response.result.ok).toBe(false);
  const latest = await view(ctx, id);
  const revision = latest.items.find((i) => i.id === target)!.sourceRevision!;
  expect(revision).toBeGreaterThan(1);
  await act(ctx, id, { ...edit(latest, active(latest)[1]!), action: "target", items: [{ item: target, revision }] });
});
