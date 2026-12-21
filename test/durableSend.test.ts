import { DatabaseSync } from "node:sqlite";
import { git, tempDir } from "./helpers";
import { reviewMigrations } from "../src/core/storage/reviewSchema";
import { dbFile, checkReviewHome } from "../src/server/appData";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Said } from "../src/core/learning/conversation";
import {
  act,
  agent,
  bad,
  contextOf,
  good,
  CONSTANTS,
  itemJson,
  manifest,
  refused,
  refresh,
  restarted,
  rows,
  seeded,
  serve,
  setup,
  ui,
  view,
  type Ctx,
} from "./httpHarness";
import type { ChainN, ReviewId } from "../src/core/types";

const message = (now = true) => ({
  operation: randomUUID(),
  now,
  text: "Round the corners and lighten the background",
  access: "change",
  about: { kind: "review" },
});
const submit = (ctx: Ctx, id: ReviewId, body: ReturnType<typeof message>) =>
  ui<Said>(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", body);
const plans = (ctx: Ctx) => ctx.bridge.started.filter((t) => t.title === "Plan change requests");
const finish = async (ctx: Ctx, text: string) => {
  ctx.bridge.finish(plans(ctx).at(-1)!.thread, false, text);
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
};
const route = (key: string) =>
  JSON.stringify({
    groups: [[key]],
    conflicts: [],
    parts: {
      [key]: [
        { label: "Radius", quote: "Round the corners" },
        { label: "Background", quote: "lighten the background" },
      ],
    },
  });

it("S5, S11, S12. Replays only the same receipt and resumes each exact selection once across a restart", async () => {
  let ctx = await setup();
  const id = await seeded(ctx),
    first = message();
  const [a, again] = await Promise.all([good(submit(ctx, id, first)), good(submit(ctx, id, first))]);
  expect(a).toEqual(again);
  expect(a.receipt).toEqual({ operation: first.operation, entries: [{ chain: 1, seq: 1 }] });
  await bad(submit(ctx, id, { ...first, text: "Different instructions" }));
  await good(submit(ctx, id, message(false)));
  const b = await good(submit(ctx, id, message()));
  await ctx.server.service.idle();
  expect(plans(ctx)).toHaveLength(1);
  expect(b.receipt?.entries).toEqual([{ chain: 3, seq: 1 }]);
  const overview = await view(ctx, id);
  expect(overview.rounds.open.map((r) => r.chain)).toEqual([2]);
  expect(overview.chains.map(c => c.expected?.pending)).toEqual([[], [1], []]);
  ctx = await restarted(ctx);
  expect(await good(submit(ctx, id, first))).toEqual(a);
  await finish(ctx, route("1.1"));
  expect(plans(ctx)).toHaveLength(2);
  expect(JSON.parse(plans(ctx)[1]!.message.split("\n").at(-1)!).outgoing.map((r: { id: string }) => r.id)).toEqual(["3.1"]);
  await finish(ctx, route("3.1"));
  expect(rows(ctx, "SELECT chain_n,round_n FROM chain_entry ORDER BY chain_n")).toEqual([
    { chain_n: 1, round_n: 1 },
    { chain_n: 2, round_n: null },
    { chain_n: 3, round_n: 2 },
  ]);
  expect(rows(ctx, "SELECT state FROM accepted_send")).toEqual([{ state: "enrolled" }, { state: "enrolled" }]);
  expect(rows(ctx, "SELECT label FROM request_part WHERE chain_n=1 AND state='open' ORDER BY ordinal")).toEqual([
    { label: "Radius" },
    { label: "Background" },
  ]);
  expect(ctx.bridge.started.filter((t) => t.agent?.access !== "read-only")).toHaveLength(1);
});

it("cancels a selected request in flight and does not apply the late answer", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  await good(submit(ctx, id, message()));
  await ctx.server.service.idle();
  const c = (await view(ctx, id)).chains[0]!;
  const selected = c.parts![0]!;
  await refused(ctx, id, { kind: "withdraw_chain", chain: c.n, expected: c.expected });
  await act(ctx, id, {
    kind: "part",
    action: "withdraw",
    key: selected.key,
    expected: selected.expected,
    operation: randomUUID(),
    comparison: (await view(ctx, id)).requestBasis!,
  });
  await finish(ctx, route("1.1"));
  expect(rows(ctx, "SELECT state FROM reader_job")).toEqual([{ state: "cancelled" }]);
  expect(rows(ctx, "SELECT * FROM coordination_assignment")).toEqual([]);
  expect((await view(ctx, id)).rounds.open).toEqual([]);
});

it("repairs invalid groups twice in the authorised read-only model, then leaves a manual retry", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  await good(submit(ctx, id, message(false)));
  const action = { kind: "send_round" as const, operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken };
  const response = await act(ctx, id, action);
  expect((await act(ctx, id, action)).receipt).toEqual(response.receipt);
  await refused(ctx, id, { ...action, plan: "different" });
  await ctx.server.service.idle();
  for (let i = 0; i < 3; i++) await finish(ctx, '{"groups":[["2.5"]],"conflicts":[]}');
  expect(plans(ctx)).toHaveLength(3);
  expect(plans(ctx).every((r) => r.agent?.access === "read-only" && r.agent.model === plans(ctx)[0]!.agent?.model)).toBe(true);
  expect(plans(ctx)[2]!.message).toContain("each outgoing id exactly once: 1.1");
  expect((await view(ctx, id)).batchPlanning?.state).toBe("failed");
  expect(rows(ctx, "SELECT * FROM coordination_assignment")).toEqual([]);
  expect(rows(ctx, "SELECT state FROM reader_attempt")).toHaveLength(3);
});

it("never infers implementation permission from a sentence", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const auto = { ...message(false), access: "auto", text: "Change the radius to 8px." };
  expect((await good(submit(ctx, id, auto))).route.kind).toBe("clarify");
  await bad(submit(ctx, id, { ...auto, operation: randomUUID(), now: true }));
  expect((await view(ctx, id)).rounds.open).toEqual([]);
  expect(rows(ctx, "SELECT * FROM accepted_send")).toEqual([]);
});

it("waits for held prerequisites across restart while an independent assignment runs", async () => {
  let ctx = await setup();
  const id = await seeded(ctx);
  for (const text of ["Add the map", "Remove the map", "Update the marker", "Document colours"])
    await good(submit(ctx, id, { ...message(false), text }));
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await ctx.server.service.idle();
  await finish(
    ctx,
    JSON.stringify({
      groups: [["1.1", "2.1"], ["3.1"], ["4.1"]],
      conflicts: [{ a: "1.1", b: "2.1", why: "Cannot both add and remove" }],
      dependencies: [{ after: "3.1", before: "1.1" }],
    }),
  );
  const assignments = (await view(ctx, id)).coordination!.assignments;
  const dependency = assignments.find((a) => a.requests.some((r) => r.chain === 3))!;
  expect(dependency.state).toBe("queued");
  expect(dependency.waitsFor).toContain(assignments.find((a) => a.state === "held")!.id);
  expect(assignments.find((a) => a.state === "working")?.requests.map((r) => r.chain)).toEqual([4]);
  ctx = await restarted(ctx);
  expect((await view(ctx, id)).coordination!.assignments.find((a) => a.id === dependency.id)?.waitsFor).toEqual(dependency.waitsFor);
});

it("W10. Uses only explicitly configured short writing tasks and published request words for headings", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const choice = { provider: "claudeAgent" as const, model: "title", effort: "low" };
  await good(submit(ctx, id, message()));
  await good(submit(ctx, id, { ...message(false), text: "Pending secret" }));
  await ctx.server.service.idle();
  await finish(ctx, route("1.1"));
  expect(ctx.bridge.started.some((s) => s.title === "Name discussions")).toBe(false);
  ctx.server.service.setPrefs({ settings: { textProvider: choice } });
  await ctx.server.service.pollAsks();
  const run = ctx.bridge.started.find((s) => s.title === "Name discussions")!;
  expect(run.agent).toEqual({ ...choice, access: "read-only" });
  expect(run.message).not.toContain("Pending secret");
  ctx.bridge.finish(run.thread, false, '[{"chain":1,"heading":"Lighter rounded inputs"}]');
  await ctx.server.service.pollAsks();
  expect(rows(ctx, "SELECT heading FROM topic_heading")).toEqual([{ heading: "Lighter rounded inputs" }]);
  await ctx.server.service.pollAsks();
  expect(ctx.bridge.started.filter((s) => s.title === "Name discussions")).toHaveLength(1);
});

it("W5. A later Send now on a topic never exposes its earlier unsent words", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const { chain } = await good(submit(ctx, id, { ...message(false), text: "Secret pending draft" }));
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      chain,
      text: "Change the input.",
      operation: randomUUID(),
      now: true,
      access: "change",
    }),
  );
  await ctx.server.service.idle();
  expect(plans(ctx)[0]!.message).not.toContain("Secret pending draft");
  await finish(ctx, JSON.stringify({ groups: [["1.2"]], conflicts: [] }));
  const writer = ctx.bridge.started[1]!;
  expect(writer.message).not.toContain("Secret pending draft");
  const context = await contextOf(ctx, id, writer.thread);
  expect(context.rounds?.chains[0]?.entries.map((e) => e.text)).toEqual(["Change the input."]);
  expect(JSON.stringify(context)).not.toContain("Secret pending draft");
  expect((await view(ctx, id)).rounds.open).toHaveLength(1);
});
it("S5. A report covers two topics once, including after a lost response", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  for (const text of ["Change the input", "Update its tests"]) await good(submit(ctx, id, { ...message(false), text }));
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await ctx.server.service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1.1", "2.1"]], conflicts: [] }));
  const writer = ctx.bridge.started[1]!;
  const body = {
    thread: writer.thread,
    chain: 1,
    assignment: 1,
    text: "I need a decision.",
    report: JSON.stringify({
      attempt: 1,
      parts: ["1.1.1", "2.1.1"].map((key) => ({ key, outcome: "question", reason: "Which input?", commits: [] })),
    }),
  };
  const reply = (value: unknown) => agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", value);
  const receipt = await good(reply(body));
  expect((await contextOf(ctx, id, writer.thread)).rounds).toBeNull();
  expect(await good(reply(body))).toEqual(receipt);
  await bad(reply({ ...body, text: "Different text" }));
  await bad(reply({ thread: writer.thread, chain: 2, assignment: 1, text: "Duplicate answer" }));
  expect(rows(ctx, "SELECT chain_n,seq FROM chain_entry WHERE kind='reply'")).toEqual([{ chain_n: 1, seq: 2 }]);
  expect(rows(ctx, "SELECT key,reply_chain,reply_seq FROM part_result ORDER BY key")).toEqual(
    ["1.1.1", "2.1.1"].map((key) => ({ key, reply_chain: 1, reply_seq: 2 })),
  );
});

it("W5. Promotion checks the answer and target revision, then shares just the reviewed words once", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const item = "app-constants";
  const chat = (body: object) => ui(ctx, "POST", "/v1/ui/reviews/" + id + "/chat", { item, ...body });
  await good(chat({ kind: "send", key: randomUUID(), parts: [{ text: "Private question." }] }));
  await ctx.server.service.idle();
  ctx.bridge.finish(ctx.bridge.started[0]!.thread, false, "Secret answer.\nREQUEST: Improve the tests.");
  for (let i = 0; i < 3; i++) {
    await ctx.server.service.pollAsks();
    await ctx.server.service.idle();
  }
  const v = await view(ctx, id);
  const turn = v.chats![0]!.turns[0]!;
  expect(turn.promotion).toBeTruthy();
  const body = {
    kind: "comment",
    expected: turn.promotion,
    turn: turn.n,
    target: item,
    revision: turn.itemRevision!,
    text: "Add an input test.",
  };
  await bad(chat({ ...body, revision: body.revision + 1 }));
  await bad(chat({ ...body, expected: "0".repeat(64) }));
  expect((await view(ctx, id)).rounds.open).toHaveLength(0);
  await good(chat(body));
  await good(chat(body));
  await bad(chat({ ...body, text: "Other change" }));
  const pending = await view(ctx, id);
  expect(pending.rounds.open.map((r) => r.words)).toEqual([body.text]);
  expect(rows(ctx, "SELECT json_extract(source_json,'$.surface') AS surface FROM entry_source")).toEqual([{ surface: "chat" }]);
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: pending.batchToken });
  await ctx.server.service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  for (const job of ctx.bridge.started.slice(1)) {
    expect(job.message).toContain(body.text);
    expect(job.message).not.toMatch(/Private question|Secret answer|Improve the tests/);
  }
});

it("W10. Corrects malformed subjects on the chosen model and leaves manual names intact across restart", async () => {
  let ctx = await setup();
  const id = await seeded(ctx);
  await good(submit(ctx, id, message()));
  await ctx.server.service.idle();
  await finish(ctx, route("1.1"));
  ctx.server.service.setPrefs({ settings: { textProvider: { provider: "claudeAgent", model: "title", effort: "low" } } });
  const names = () => ctx.bridge.started.filter((r) => r.title === "Name discussions");
  await ctx.server.service.pollAsks();
  const first = names()[0]!;
  ctx = await restarted(ctx);
  ctx.bridge.finish(first.thread, false, '[{"chain":1,"heading":"One"},{"chain":1,"heading":"Two"}]');
  await ctx.server.service.pollAsks();
  const second = names()[1]!;
  expect(second.agent).toEqual(first.agent);
  expect(second.message).toContain("chain 1 was repeated");
  const path = "/v1/ui/reviews/" + id + "/topics";
  const list = await good(ui<{ topics: { title: string }[] }>(ctx, "POST", path, { kind: "list" }));
  const rename = { kind: "rename", chain: 1, title: "Input borders", expected: list.topics[0]!.title };
  await good(ui(ctx, "POST", path, rename));
  await bad(ui(ctx, "POST", path, { ...rename, title: "Obsolete title" }));
  ctx.bridge.finish(second.thread, false, '[{"chain":1,"heading":"Rounded edges"}]');
  await ctx.server.service.pollAsks();
  expect(names()).toHaveLength(2);
  expect(rows(ctx, "SELECT heading,manual FROM topic_heading")).toEqual([{ heading: "Input borders", manual: 1 }]);
});

it.each(["substantive", "cosmetic", "excerpt"])("checks the scope of a queued writer after a %s target edit", async (change) => {
  const ctx = await setup(),
    id = await seeded(ctx),
    service = ctx.server.service;
  const url = "/v1/ui/reviews/" + id;
  for (const item of ["rename-helper", "app-constants"])
    await good(
      ui(ctx, "POST", url + "/chains", {
        about: { kind: "item", item },
        text: item === "rename-helper" ? "Check the rename" : "Update the constant.",
      }),
    );
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1.1"], ["2.1"]], conflicts: [] }));
  const writer = ctx.bridge.started[1]!;
  expect((await view(ctx, id)).coordination!.assignments.map((a) => a.state)).toEqual(["working", "queued"]);
  const root = "/v1/agent/reviews/" + id;
  const edit =
    change === "cosmetic"
      ? { title: "New heading" }
      : change === "excerpt"
        ? { excerpts: [{ file: "src/added.ts", after: git(ctx.repo.root, "show", "HEAD:src/added.ts").trim() }] }
        : { summary: "A different behaviour.", files: ["src/added.ts"] };
  await good(
    agent(ctx, "POST", root + "/commit", {
      thread: null,
      files: {
        "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
        "items/app-constants/item.json": itemJson({ ...CONSTANTS, ...edit }),
      },
    }),
  );
  await good(
    agent(ctx, "POST", root + "/reply", {
      thread: writer.thread,
      chain: 1,
      assignment: 1,
      text: "It works already.",
      outcome: "unchanged",
    }),
  );
  ctx.bridge.finish(writer.thread);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  const next = (await view(ctx, id)).coordination!.assignments[1]!;
  expect(next.state).toBe(change === "substantive" ? "held" : "working");
  if (change === "substantive") {
    expect(next.attempts).toEqual([]);
    const retry = { kind: "retry" as const, assignment: next.id, expected: next.expected! };
    expect(await service.coordinate(id, retry)).toMatchObject({ ok: false });
    const scopeToken = next.scopeChange!.token;
    await good(
      agent(ctx, "POST", root + "/commit", {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
          "items/app-constants/item.json": itemJson({ ...CONSTANTS, ...edit, summary: "One more change." }),
        },
      }),
    );
    expect(await service.coordinate(id, { ...retry, scopeToken })).toMatchObject({ ok: false });
    const current = (await view(ctx, id)).coordination!.assignments[1]!;
    expect(current.scopeChange!.token).not.toBe(scopeToken);
    expect(await service.coordinate(id, { ...retry, expected: current.expected!, scopeToken: current.scopeChange!.token })).toMatchObject({
      ok: true,
    });
    await service.idle();
    const final = (await view(ctx, id)).coordination!.assignments[1]!;
    expect(final.state).toBe("working");
    expect(final.attempts).toHaveLength(1);
    expect(rows(ctx, "SELECT key FROM part_attempt WHERE assignment=2")).toEqual([{ key: "2.1.1" }]);
  }
});

it.each([1, 2])("prerequisite: after choosing request %s the dependent needs the actual prerequisite", async (keep) => {
  let ctx = await setup();
  const id = await seeded(ctx);
  for (const text of ["Add the map", "Remove the map", "Update the marker"]) await good(submit(ctx, id, { ...message(false), text }));
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await ctx.server.service.idle();
  await finish(
    ctx,
    JSON.stringify({
      groups: [["1.1", "2.1"], ["3.1"]],
      conflicts: [{ a: "1.1", b: "2.1", why: "Opposite" }],
      dependencies: [{ after: "3.1", before: "1.1" }],
    }),
  );
  const a = (await view(ctx, id)).coordination!.assignments.find((a) => a.state === "held")!;
  expect(
    await ctx.server.service.coordinate(id, {
      kind: "resolve_conflict",
      hold: a.hold!.id,
      resolution: { kind: "keep", request: { review: id, chain: keep as ChainN, seq: 1 } },
    }),
  ).toMatchObject({ ok: true });
  await ctx.server.service.idle();
  const writer = ctx.bridge.started.at(-1)!;
  await good(
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread: writer.thread,
      chain: keep,
      assignment: a.id,
      text: "Already satisfied",
      outcome: "unchanged",
    }),
  );
  ctx.bridge.finish(writer.thread);
  for (let i = 0; i < 3; i++) {
    await ctx.server.service.pollRounds();
    await ctx.server.service.idle();
  }
  ctx = await restarted(ctx);
  const dependent = (await view(ctx, id)).coordination!.assignments.find((a) => a.requests.some((r) => r.chain === 3))!;
  expect(dependent.attempts).toHaveLength(keep === 1 ? 1 : 0);
  if (keep === 2) {
    expect(dependent.state).toBe("held");
    expect(
      await ctx.server.service.coordinate(id, { kind: "retry", assignment: dependent.id, expected: dependent.expected! }),
    ).toMatchObject({ ok: false });
  }
});
it("S11 · The pending menu cannot silently withdraw an accepted Send on the same chain", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const { chain } = await good(submit(ctx, id, message()));
  await ctx.server.service.idle();
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      chain,
      text: "Later pending",
      operation: randomUUID(),
      now: false,
      access: "change",
    }),
  );
  const c = (await view(ctx, id)).chains[0]!;
  await act(ctx, id, { kind: "withdraw_chain", chain: c.n, expected: c.expected! });
  await finish(ctx, route("1.1"));
  expect(rows(ctx, "SELECT state FROM accepted_send")).toEqual([{ state: "enrolled" }]);
  const restored = await restarted(ctx);
  expect(rows(restored, "SELECT key,state FROM request_part ORDER BY seq,ordinal")).toEqual([
    { key: "1.1.1", state: "superseded" },
    { key: "1.1.2", state: "open" },
    { key: "1.1.3", state: "open" },
    { key: "1.2.1", state: "withdrawn" },
  ]);
  expect(rows(restored, "SELECT n FROM coordination_attempt")).toHaveLength(1);
});
it("W5 · A stale change cannot disclose a private question added after the preview", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const { chain } = await good(submit(ctx, id, message(false)));
  const change = { chain, shared: [], text: "Change the input", operation: randomUUID(), now: true, access: "change" };
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      chain,
      text: "Can you check PRIVATE-QUEUED?",
      operation: randomUUID(),
      access: "read-only",
    }),
  );
  await ctx.server.service.idle();
  const ask = ctx.bridge.started.at(-1)!;
  ctx.bridge.finish(ask.thread, false, "PRIVATE-ANSWER");
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
  expect(await bad(ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", change))).toMatchObject({
    code: "invalid_action",
    message: expect.stringMatching(/private messages/i),
  });
  expect(rows(ctx, "SELECT * FROM accepted_send")).toHaveLength(0);
  await good(ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", { ...change, shared: [2, 3] }));
  await ctx.server.service.idle();
  const seq = (await view(ctx, id)).chains[0]!.entries.at(-1)!.seq;
  await finish(ctx, JSON.stringify({ groups: [["1." + seq]], conflicts: [] }));
  const writer = ctx.bridge.started.at(-1)!;
  const context = JSON.stringify(await contextOf(ctx, id, writer.thread));
  expect(context).toContain("PRIVATE-QUEUED");
  expect(context).toContain("PRIVATE-ANSWER");
});

it.each([true, false])(
  "inherited: after upgrading a v18 review with explicit override %s recheck project consent before writer two",
  async (explicit) => {
    const before = await setup();
    const accepted = await before.server.service.saveProject({ path: before.repo.root, environment: null, writerAccess: "write" });
    if (!accepted.ok) throw Error(accepted.error.message);
    const project = accepted.data,
      home = tempDir("v18-prior-"),
      id = "r_oldgrant" as ReviewId;
    checkReviewHome(home, true);
    const db = new DatabaseSync(dbFile(home));
    try {
      for (const migration of reviewMigrations) db.exec(migration);
      db.exec("PRAGMA user_version=18");
      db.prepare("ATTACH DATABASE ? AS source").run(dbFile(before.home));
      db.exec("INSERT INTO project SELECT * FROM source.project; INSERT INTO ui_pref SELECT * FROM source.ui_pref");
      db.prepare("INSERT INTO review(id,project_id,title,base,tip,created_at) VALUES(?,?,'Historic','main','feature','then')").run(
        id,
        project.id,
      );
      db.prepare("INSERT INTO review_private VALUES(?,'settings','agent',?)").run(
        id,
        JSON.stringify({ provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "write" }),
      );
      if (explicit) db.prepare("INSERT INTO review_private VALUES(?,'settings','agentVersion',?)").run(id, JSON.stringify("v18 choice"));
    } finally {
      db.close();
    }
    const ctx = { ...before, home, ...(await serve(home, before.bridge, before.logged)) };
    const service = ctx.server.service;
    for (const text of ["Add map", "Change the marker"]) await good(submit(ctx, id, { ...message(false), text }));
    await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
    await service.idle();
    await finish(ctx, JSON.stringify({ groups: [["1.1"], ["2.1"]], conflicts: [] }));
    const writer = ctx.bridge.started.at(-1)!;
    expect(writer.agent?.access).toBe("write");
    expect(await service.saveProject({ id: project.id, path: before.repo.root, environment: null, writerAccess: "ask" })).toMatchObject({
      ok: true,
    });
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
        thread: writer.thread,
        chain: 1,
        assignment: 1,
        text: "Already satisfied",
        outcome: "unchanged",
      }),
    );
    ctx.bridge.finish(writer.thread);
    for (let i = 0; i < 3; i++) {
      await service.pollRounds();
      await service.idle();
    }
    const second = (await view(ctx, id)).coordination!.assignments[1]!;
    expect(second.state).toBe(explicit ? "working" : "held");
    expect(second.attempts).toHaveLength(explicit ? 1 : 0);
  },
);

it("prerequisite: cancelling a prerequisite leaves a visible hold and a way to cancel its dependent", async () => {
  let ctx = await setup();
  const id = await seeded(ctx);
  for (const text of ["Add the map", "Remove the map", "Update the marker"]) await good(submit(ctx, id, { ...message(false), text }));
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await ctx.server.service.idle();
  await finish(
    ctx,
    JSON.stringify({
      groups: [["1.1", "2.1"], ["3.1"]],
      conflicts: [{ a: "1.1", b: "2.1", why: "Opposite" }],
      dependencies: [{ after: "3.1", before: "1.1" }],
    }),
  );
  const held = (await view(ctx, id)).coordination!.assignments.find((a) => a.state === "held")!;
  expect(await ctx.server.service.coordinate(id, { kind: "cancel", assignment: held.id, expected: held.expected! })).toMatchObject({
    ok: true,
  });
  await ctx.server.service.idle();
  ctx = await restarted(ctx);
  const dependent = (await view(ctx, id)).coordination!.assignments.find((a) => a.requests.some((r) => r.chain === 3))!;
  expect(dependent.state).toBe("held");
  expect(dependent.hold?.message).toMatch(/prerequisite/i);
  expect(dependent.attempts).toHaveLength(0);
  expect(
    await ctx.server.service.coordinate(id, { kind: "cancel", assignment: dependent.id, expected: dependent.expected! }),
  ).toMatchObject({ ok: true });
});

it("S3 · accepts an independent plan when the previous writer finishes mid-plan", async () => {
  const ctx = await setup(),
    id = await seeded(ctx),
    service = ctx.server.service;
  await good(submit(ctx, id, { ...message(), text: "Document the first example." }));
  await service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  const writer = ctx.bridge.started[1]!;
  await good(submit(ctx, id, { ...message(), text: "Check the footer." }));
  await service.idle();
  expect(plans(ctx)).toHaveLength(2);
  await good(
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread: writer.thread,
      chain: 1,
      assignment: 1,
      text: "The example is documented.",
      outcome: "unchanged",
    }),
  );
  ctx.bridge.finish(writer.thread);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  expect((await view(ctx, id)).coordination!.assignments[0]!.state).toBe("done");
  await finish(ctx, JSON.stringify({ groups: [["2.1"]], conflicts: [] }));
  expect(rows(ctx, "SELECT state,problem FROM accepted_send ORDER BY id")).toEqual([
    { state: "enrolled", problem: null },
    { state: "enrolled", problem: null },
  ]);
  expect(plans(ctx)).toHaveLength(2);
  expect((await view(ctx, id)).coordination!.assignments[1]?.state).toBe("working");
});

it("uses the first named run on an acknowledged fresh planner thread", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  ctx.bridge.namesRuns = false;
  await good(submit(ctx, id, message()));
  await ctx.server.service.idle();
  ctx.bridge.namesRuns = true;
  await finish(ctx, route("1.1"));
  expect(rows(ctx, "SELECT state,problem FROM accepted_send")).toEqual([{ state: "enrolled", problem: null }]);
  expect(plans(ctx)).toHaveLength(1);
});

it("S10 · a held retry cannot silently follow a changed review branch", async () => {
  const ctx = await setup(),
    id = await seeded(ctx),
    { service } = ctx.server;
  ctx.repo.write("src/added.ts", "protected\n");
  await good(submit(ctx, id, message()));
  await service.idle();
  await finish(ctx, route("1.1"));
  const a = (await view(ctx, id)).coordination!.assignments[0]!;
  expect(a.state).toBe("held");
  const retry = { kind: "retry" as const, assignment: a.id, expected: a.expected! };
  git(ctx.repo.root, "restore", "src/added.ts");
  git(ctx.repo.root, "switch", "-c", "other");
  await act(ctx, id, { kind: "set_refs", base: "main", tip: "other" });
  const v = await refresh(ctx, id);
  const url = "/v1/ui/reviews/" + id + "/assignments";
  await bad(ui(ctx, "POST", url, retry));
  await bad(ui(ctx, "POST", url, { ...retry, destination: { branch: "other", checkout: "not-current" } }));
  await refused(ctx, id, { kind: "retry_round", round: a.round, expected: [a.expected] });
  expect(rows(ctx, "SELECT * FROM coordination_attempt")).toHaveLength(0);
  await good(
    ui(ctx, "POST", url, {
      ...retry,
      expected: v.coordination!.assignments[0]!.expected,
      destination: { branch: "other", checkout: v.tipCheckout },
    }),
  );
  await service.idle();
  expect((await view(ctx, id)).coordination!.assignments[0]).toMatchObject({ state: "working", branch: "other" });
});

it("S10 · the old pane cannot acknowledge, cancel or retry a later stopped attempt", async () => {
  const ctx = await setup(),
    id = await seeded(ctx),
    { service } = ctx.server;
  await good(submit(ctx, id, message()));
  await service.idle();
  await finish(ctx, route("1.1"));
  const url = "/v1/ui/reviews/" + id + "/assignments";
  const task = async () => (await view(ctx, id)).coordination!.assignments[0]!;
  const stop = async () => {
    const thread = (await task()).attempts.at(-1)!.threadId!;
    ctx.bridge.finish(thread, true);
    for (let i = 0; i < 4; i++) {
      await service.pollRounds();
      await service.idle();
    }
    const current = await task();
    expect(current.state).toBe("attention");
    return current;
  };
  const original = await stop();
  const old = { assignment: original.id, expected: original.expected! };
  await good(ui(ctx, "POST", url, { ...old, kind: "retry" }));
  await service.idle();
  const current = await stop();
  expect(current.attempts).toHaveLength(2);
  expect(current.expected).not.toBe(old.expected);
  const before = rows(ctx, "SELECT * FROM coordination_event");
  for (const action of [{ kind: "acknowledge", note: "Done" }, { kind: "cancel" }, { kind: "retry" }, { kind: "restart" }]) {
    await bad(ui(ctx, "POST", url, { ...old, ...action }));
    await bad(ui(ctx, "POST", url, { assignment: original.id, ...action }));
  }
  await refused(ctx, id, { kind: "retry_round", round: original.round, expected: [old.expected] });
  expect(rows(ctx, "SELECT * FROM coordination_event")).toEqual(before);
  await good(
    ui(ctx, "POST", url, { assignment: original.id, expected: current.expected, kind: "acknowledge", note: "Inspected the new attempt" }),
  );
  expect((await task()).state).toBe("done");
});

it.each(["failed", "answered"])("H11/H12 · a %s private question keeps its own decision after the change moves", async (status) => {
  const ctx = await setup(),
    id = await seeded(ctx),
    { service } = ctx.server;
  const url = "/v1/ui/reviews/" + id + "/conversation";
  const origin = "app-constants" as import("../src/core/types").ItemId;
  await good(
    ui(ctx, "POST", url, {
      about: { kind: "item", item: origin },
      text: "Why is this constant here?",
      operation: randomUUID(),
      access: "read-only",
    }),
  );
  await service.idle();
  ctx.bridge.finish(ctx.bridge.started[0]!.thread, status === "failed", status === "failed" ? "" : "It controls the colour.");
  await service.pollAsks();
  await service.idle();
  const c = (await view(ctx, id)).itemChains[0]!;
  const seq = c.entries.length + 1;
  await good(
    ui(ctx, "POST", url, {
      chain: c.n,
      text: "Rename the helper.",
      access: "change",
      now: true,
      operation: randomUUID(),
      shared: c.entries.map((e) => e.seq),
    }),
  );
  await service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1." + seq]], conflicts: [] }));
  const writer = ctx.bridge.started.at(-1)!;
  const part = { key: "1." + seq + ".1", outcome: "satisfied", items: ["rename-helper"], reason: "Already renamed." };
  await good(
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      chain: c.n,
      assignment: 1,
      thread: writer.thread,
      text: "Already renamed.",
      report: JSON.stringify({ attempt: 1, parts: [part] }),
    }),
  );
  ctx.bridge.finish(writer.thread);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.idle();
  }
  const v = await view(ctx, id);
  const p = v.itemChains[0]!.parts![0]!;
  expect(p.targets.map((t) => t.item)).toEqual(["rename-helper"]);
  if (status === "answered") {
    const after = await act(ctx, id, { kind: "approve", item: origin });
    expect(after.itemChains[0]!.parts![0]!.state).toBe("open");
    expect(after.itemChains[0]!.state).not.toBe("approved");
  } else {
    await act(ctx, id, {
      kind: "part",
      action: "resolve",
      key: p.key,
      expected: p.expected,
      operation: randomUUID(),
      comparison: v.requestBasis!,
    });
    const again = await restarted(ctx);
    const conv = (await view(again, id)).itemChains[0]!;
    expect(conv.state).not.toBe("approved");
    expect(rows(again, "SELECT * FROM review_private WHERE namespace='disposition'")).toHaveLength(0);
    await act(again, id, { kind: "approve_chain", chain: conv.n, expected: conv.expected! });
  }
});

it.each(["unchanged", "satisfied"])("S3 · structured prerequisite reported as %s", async (outcome) => {
  const ctx = await setup(),
    id = await seeded(ctx),
    { service } = ctx.server;
  for (const text of ["Add endpoint", "Use endpoint"]) await good(submit(ctx, id, { ...message(false), text }));
  await act(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  await finish(ctx, JSON.stringify({ groups: [["1.1"], ["2.1"]], conflicts: [], dependencies: [{ after: "2.1", before: "1.1" }] }));
  const thread = ctx.bridge.started.at(-1)!.thread;
  await good(
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread,
      chain: 1,
      assignment: 1,
      text: "Checked.",
      report: JSON.stringify({
        attempt: 1,
        parts: [{ key: "1.1.1", outcome, reason: outcome === "satisfied" ? "Already present." : "Declined." }],
      }),
    }),
  );
  ctx.bridge.finish(thread);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.idle();
  }
  const dependent = (await view(ctx, id)).coordination!.assignments[1]!;
  expect(dependent.state).toBe(outcome === "satisfied" ? "working" : "held");
  expect(dependent.attempts).toHaveLength(outcome === "satisfied" ? 1 : 0);
});

it("W4 · upgrades only approved and stopped legacy dispositions without reopening settled work", async () => {
  const { coordinationMigrations } = await import("../src/core/coordination/schema");
  const { migrate } = await import("../src/core/storage/migrate");
  const db = new DatabaseSync(":memory:");
  try {
    for (const sql of reviewMigrations) db.exec(sql);
    for (const m of coordinationMigrations) typeof m === "string" ? db.exec(m) : m(db);
    db.exec(`PRAGMA user_version=18;
      CREATE TABLE coordination_version(only_row INTEGER PRIMARY KEY,version INTEGER);
      INSERT INTO coordination_version VALUES(1,${coordinationMigrations.length});
      INSERT INTO project VALUES ('p','repo/.git','repo','Demo','then');
      INSERT INTO review(id,project_id,title,base,tip,created_at) VALUES('r','p','Old','main','feature','then');
      INSERT INTO round(review_id,n,created_at,sent_at) VALUES('r',1,'then','sent');`);
    const cases = [
      ["acknowledged", "done"],
      ["cancelled", "cancelled"],
      ["superseded", "done"],
      ["acknowledged", "working"],
      ["acknowledged", "done"],
      ["committed", "attention"],
    ];
    cases.forEach(([outcome, state], i) => {
      const n = i + 1;
      db.prepare("INSERT INTO chain(review_id,n,created_at,approved_at) VALUES('r',?,'then',?)").run(n, i === 4 ? null : "now");
      db.prepare(
        "INSERT INTO chain_entry(review_id,chain_n,seq,who,kind,text,round_n,created_at) VALUES('r',?,1,'user','request','Original',1,'then')",
      ).run(n);
      db.prepare(
        "INSERT INTO coordination_assignment(id,review_id,round_n,checkout,branch,state,grouping,head,versions_json,created_at) VALUES(?,'r',1,'repo','feature',?,'group','head','{}','then')",
      ).run(n, state!);
      db.prepare(
        "INSERT INTO coordination_request(review_id,chain_n,seq,round_n,assignment_id,outcome,text,anchor_json,requested_at) VALUES('r',?,1,1,?,?,'Original','{}','then')",
      ).run(n, n, outcome!);
    });
    migrate(db, ":memory:");
    migrate(db, ":memory:");
    expect(
      db
        .prepare("SELECT state FROM request_part ORDER BY chain_n")
        .all()
        .map((r) => r.state),
    ).toEqual(["resolved", "resolved", "resolved", "open", "open", "open"]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("W1 · refuses an oversized batch before accepting, and keeps every entry pending", async () => {
  const ctx = await setup(),
    id = await seeded(ctx);
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    for (let n = 1; n <= 30; n++) {
      db.prepare("INSERT INTO chain(review_id,n,created_at) VALUES(?,?,'then')").run(id, n);
      db.prepare("INSERT INTO chain_entry(review_id,chain_n,seq,who,kind,text,created_at) VALUES(?,?,1,'user','request',?,'then')").run(
        id,
        n,
        "a".repeat(3950),
      );
    }
  } finally {
    db.close();
  }
  const err = await refused(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  expect(err.message).toContain("too large");
  expect(rows(ctx, "SELECT * FROM accepted_send")).toHaveLength(0);
  expect(rows(ctx, "SELECT * FROM request_part WHERE state='open'")).toHaveLength(30);
  expect(ctx.bridge.started).toHaveLength(0);
});
