import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { dbFile } from "../src/server/appData";
import type { TopicPage } from "../src/core/requests/topics";
import { agent, bad, good, restarted, seeded, setup, ui } from "./httpHarness";

it("W8 · pages tied timestamps deterministically and searches older words without shipping transcripts", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const url = "/v1/ui/reviews/" + id + "/topics";
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.exec("BEGIN IMMEDIATE");
    const chain = db.prepare("INSERT INTO chain(review_id,n,item_id,created_at) VALUES(?,?,?,?)");
    const entry = db.prepare(
      "INSERT INTO chain_entry(review_id,chain_n,seq,who,kind,text,created_at) VALUES(?,?,?,'user','comment',?,'then')",
    );
    for (let i = 1; i <= 150; i++) {
      chain.run(id, i, "app-constants", "then");
      entry.run(id, i, 1, "Shared subject");
    }
    for (let i = 2; i <= 3000; i++) entry.run(id, 1, i, "Only inside the conversation " + i);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  const list = (search?: string, before?: object) =>
    good(ui<Extract<TopicPage, { kind: "list" }>>(ctx, "POST", url, { kind: "list", search, before }));
  const first = await list();
  expect(first.topics).toHaveLength(50);
  const focused = await good(ui<Extract<TopicPage, { kind: "list" }>>(ctx, "POST", url, { kind: "list", focus: 1 }));
  expect(focused.selected?.chain).toBe(1);
  expect(focused.topics).toEqual(first.topics);
  expect(focused.older).toEqual(first.older);
  const second = await list("", first.older);
  const third = await list("", second.older);
  expect(new Set([...first.topics, ...second.topics, ...third.topics].map((t) => t.chain)).size).toBe(150);
  const found = await list("inside the conversation");
  expect(found.topics).toMatchObject([{ chain: 1, messages: 3000 }]);
  expect(JSON.stringify(found)).not.toMatch(/inside the conversation|prompt|inventory|messages":\[/);
  expect(JSON.stringify(first).length).toBeLessThan(20000);
  const history = (before?: object) =>
    good(ui<Extract<TopicPage, { kind: "history" }>>(ctx, "POST", url, { kind: "history", chain: 1, before }));
  const latest = await history();
  expect(latest.events.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 2951 + i));
  expect((await history(latest.older)).events.at(-1)?.seq).toBe(2950);
  await bad(agent(ctx, "POST", url, { kind: "list" }));
  const update = new DatabaseSync(dbFile(ctx.home));
  try {
    const focus = () => good(ui<Extract<TopicPage, { kind: "list" }>>(ctx, "POST", url, { kind: "list", focus: 150 }));
    update.prepare("UPDATE chain SET approved_at='done' WHERE review_id=? AND n=150").run(id);
    const moved = await focus();
    expect(moved.topics.some((t) => t.chain === 150)).toBe(false);
    expect(moved.selected).toMatchObject({ chain: 150, group: "resolved" });
    update.prepare("UPDATE chain SET approved_at=NULL WHERE review_id=? AND n=150").run(id);
    const reopened = await focus();
    expect(reopened.selected).toBeUndefined();
    expect(reopened.topics[0]).toMatchObject({ chain: 150, group: "needs" });
    expect((await list("not in the conversation")).topics).toHaveLength(0);
    update.prepare("UPDATE chain SET approved_at='done' WHERE review_id=? AND n>1").run(id);
  } finally {
    update.close();
  }
  const grouped = await list();
  expect(grouped.topics[0]).toMatchObject({ chain: 1, group: "needs" });
  const next = await list("", grouped.older);
  const end = await list("", next.older);
  expect(new Set([...grouped.topics, ...next.topics, ...end.topics].map((t) => t.chain)).size).toBe(150);
  const recent = await good(ui<Extract<TopicPage, { kind: "list" }>>(ctx, "POST", url, { kind: "list", recent: true }));
  expect(recent.topics[0]?.chain).toBe(150);
});

it("W10 · separate stable subjects and item paths, manual rename persists without reordering or changing decisions", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const root = "/v1/ui/reviews/" + id;
  await good(ui(ctx, "POST", root + "/chains", { about: { kind: "item", item: "app-constants" }, text: "Make this label wider" }));
  const query = (body: object) => ui<Extract<TopicPage, { kind: "list" }>>(ctx, "POST", root + "/topics", body);
  const list = await good(query({ kind: "list", search: "src/app.ts" }));
  expect(list.topics).toMatchObject([{ chain: 1, title: "Make this label wider", group: "pending" }]);
  const rename = { kind: "rename", expected: list.topics[0]!.title, chain: 1, title: "Label width" };
  await good(query(rename));
  await bad(query({ ...rename, title: "Old tab" }));
  const again = await restarted(ctx);
  const refreshed = await good(
    ui<Extract<TopicPage, { kind: "list" }>>(again, "POST", root + "/topics", { kind: "list", search: "width" }),
  );
  expect(refreshed.topics).toMatchObject([{ chain: 1, title: "Label width", at: list.topics[0]?.at }]);
  expect(again.bridge.started).toEqual([]);
});
