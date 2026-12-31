import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dbFile } from "../src/server/appData";
import { act, agent, bad, contextOf, refused, good, refresh, restarted, rows, seeded, setup, ui, view } from "./httpHarness";
import type { Report } from "../src/core/requests/types";
import { git } from "./helpers";

const first = "1.1.2",
  second = "1.1.3";
const light = "Lighten the background",
  round = "round the corners";
async function assigned() {
  const ctx = await setup(),
    id = await seeded(ctx),
    service = ctx.server.service;
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      text: light + " and " + round,
      about: { kind: "item", item: "app-constants" },
      access: "change",
      operation: randomUUID(),
      now: true,
    }),
  );
  await service.idle();
  ctx.bridge.finish(
    ctx.bridge.started[0]!.thread,
    false,
    JSON.stringify({
      groups: [["1.1"]],
      conflicts: [],
      parts: {
        "1.1": [
          { label: "Background", quote: light },
          { label: "Radius", quote: round },
        ],
      },
    }),
  );
  await service.pollAsks();
  await service.idle();
  const writer = ctx.bridge.started[1]!;
  expect(writer.message).toContain(first);
  expect(writer.message).toContain(second);
  const report = (parts: unknown, attempt = 1) =>
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread: writer.thread,
      chain: 1,
      assignment: 1,
      text: "Here is the outcome.",
      report: typeof parts === "string" ? parts : JSON.stringify({ attempt, parts }),
    });
  const stopped = async () => {
    ctx.bridge.finish(writer.thread);
    for (let i = 0; i < 4; i++) {
      await service.pollRounds();
      await service.pollAsks();
      await service.idle();
    }
    await refresh(ctx, id);
    return view(ctx, id);
  };
  const commit = () => {
    ctx.repo.write("src/added.ts", 'export const background="#eee";\n');
    ctx.repo.commit("Lighten the background");
    return git(ctx.repo.root, "rev-parse", "HEAD");
  };
  return { ctx, id, writer, service, report, stopped, commit };
}
const answer = (key: string, outcome: Report["outcome"], commits: string[] = []) => ({
  key,
  outcome,
  reason: "The footer needs a separate decision.",
  commits,
});

it("H1–4. Attributes one real reply to two decisions and preserves the open remainder across restart", async () => {
  const { ctx, id, report, stopped, commit } = await assigned();
  const sha = commit();
  await good(report([{ ...answer(first, "changed", [sha]), items: ["rename-helper"] }, answer(second, "question")]));
  await bad(report([answer(first, "unchanged"), answer(second, "unchanged")]));
  const v = await stopped(),
    chain = v.itemChains[0]!;
  expect(chain.entries.filter((e) => e.kind === "reply")).toHaveLength(1);
  const part = chain.parts!.find((p) => p.key === first)!;
  expect(part.report).toMatchObject({ outcome: "changed", commits: [sha], reply: 2 });
  expect(part.targets.map((t) => t.item)).toEqual(["rename-helper"]);
  expect(chain.parts!.find((p) => p.key === second)?.report?.outcome).toBe("question");
  await act(ctx, id, {
    kind: "part",
    key: first,
    action: "resolve",
    expected: part.expected,
    operation: randomUUID(),
    comparison: v.requestBasis!,
  });
  const again = await restarted(ctx);
  expect((await view(again, id)).itemChains[0]?.parts?.filter((p) => p.state === "open").map((p) => p.key)).toEqual([second]);
  expect(again.bridge.started).toHaveLength(2);
});
it("keeps a valid sibling, rejects unknown, repeated and unsupported results, accepts a corrected report once", async () => {
  const { ctx, report, commit, stopped } = await assigned();
  const sha = commit(),
    fixed = answer(first, "changed", [sha]);
  await bad(report([fixed], 2));
  await bad(report([fixed, answer(second, "changed", ["a".repeat(40)])]));
  expect(rows(ctx, "SELECT key FROM part_result")).toEqual([{ key: first }]);
  expect(rows(ctx, "SELECT seq FROM chain_entry WHERE kind='reply'")).toEqual([]);
  await bad(report([fixed, answer(second, "question"), answer(second, "satisfied"), answer("3.5.6", "unchanged")]));
  await good(report([fixed, answer(second, "satisfied")]));
  await stopped();
  expect(rows(ctx, "SELECT status FROM writer_report")).toEqual([{ status: "accepted" }]);
  expect(rows(ctx, "SELECT outcome FROM coordination_request")).toEqual([{ outcome: "changed" }]);
  expect(rows(ctx, "SELECT seq FROM chain_entry WHERE kind='reply'")).toHaveLength(1);
});

it("H2. Offers manual inspection after a partial report, never repeats work during reconciliation", async () => {
  const { ctx, report, commit, stopped } = await assigned();
  await good(report([answer(first, "changed", [commit()]), answer(second, "partial")]));
  const v = await stopped();
  expect(v.coordination?.assignments[0]?.state).toBe("attention");
  expect(ctx.bridge.started).toHaveLength(2);
  expect(rows(ctx, "SELECT key FROM part_result WHERE outcome='changed'")).toEqual([{ key: first }]);
});

it("W14. Repairs an actual malformed report with the original model read-only and never invents an author message", async () => {
  const { ctx, id, writer, report, stopped, service } = await assigned();
  const original = JSON.stringify({ attempt: 1, parts: [answer(first, "unchanged"), answer(second, "question")] });
  await bad(report("Here is my report\n" + original));
  await stopped();
  const repair = ctx.bridge.started.find((t) => t.title === "Check writer report")!;
  expect(repair.agent).toEqual({ ...writer.agent, access: "read-only" });
  expect(repair.cwd).not.toBe(writer.cwd);
  expect(repair.thread).not.toBe(writer.thread);
  expect(ctx.bridge.sent).toHaveLength(0);
  expect(ctx.bridge.writerGrant("fake-" + ctx.bridge.grant(repair.thread)!.run)).toBeNull();
  expect(repair.message).toContain("Invalid JSON");
  ctx.bridge.finish(repair.thread, false, original);
  await service.pollAsks();
  await service.idle();
  expect(rows(ctx, "SELECT status FROM writer_report")).toEqual([{ status: "repaired" }]);
  expect(rows(ctx, "SELECT * FROM chain_entry WHERE kind='reply'")).toEqual([]);
  expect(rows(ctx, "SELECT outcome FROM coordination_request")).toEqual([{ outcome: "asked" }]);
  expect((await view(ctx, id)).itemChains[0]!.parts!.filter((p) => p.state === "open")).toHaveLength(2);
});

it("W14. Rejects a late report repair after the review changes", async () => {
  const { ctx, id, report, stopped, service } = await assigned();
  const original = JSON.stringify({ attempt: 1, parts: [answer(first, "unchanged"), answer(second, "satisfied")] });
  await bad(report("bad envelope\n" + original));
  await stopped();
  const repair = ctx.bridge.started.find((t) => t.title === "Check writer report")!;
  ctx.repo.write("src/added.ts", "export const external=4;\n");
  ctx.repo.commit("A newer commit");
  ctx.bridge.finish(repair.thread, false, original);
  await service.pollAsks();
  await service.idle();
  expect(rows(ctx, "SELECT state FROM reader_job WHERE role='report'")).toEqual([{ state: "stale" }]);
  expect(rows(ctx, "SELECT * FROM part_result")).toHaveLength(0);
  expect((await view(ctx, id)).coordination?.assignments[0]?.state).toBe("attention");
});

it("D4 · an external revert of credited code reopens only the decision that relied on it", async () => {
  const { ctx, id, report, stopped, commit } = await assigned();
  const sha = commit();
  await good(report([answer(first, "changed", [sha]), answer(second, "satisfied")]));
  let v = await stopped();
  for (const key of [first, second]) {
    const part = v.itemChains[0]!.parts!.find((p) => p.key === key)!;
    v = await act(ctx, id, {
      kind: "part",
      key,
      action: "resolve",
      expected: part.expected,
      operation: randomUUID(),
      comparison: v.requestBasis!,
    });
  }
  expect(v.itemChains[0]?.state).toBe("approved");
  git(ctx.repo.root, "revert", "--no-edit", sha);
  const after = await refresh(ctx, id);
  expect(after.itemChains[0]?.parts?.filter((p) => p.state === "open").map((p) => p.key)).toEqual([first]);
  expect(after.itemChains[0]?.state).not.toBe("approved");
  expect(ctx.bridge.started).toHaveLength(2);
});

it.each(["other line", "changed at resolution", "different mode"])(
  "D4 · returning to the credited blob checks the resolution and file mode (%s)",
  async (variant) => {
    const { ctx, id, report, stopped, commit } = await assigned();
    const sha = commit();
    await good(report([answer(first, "changed", [sha]), answer(second, "satisfied")]));
    await stopped();
    const path = "src/added.ts";
    const credited = git(ctx.repo.root, "show", sha + ":" + path);
    ctx.repo.write(path, variant === "changed at resolution" ? credited.replace("#eee", "#aaa") + "\n" : "// Other edit\n" + credited + "\n");
    const other = ctx.repo.commit("Another change before resolution");
    const current = await refresh(ctx, id);
    const decided = await act(ctx, id, {
      kind: "part",
      key: first,
      action: "resolve",
      expected: current.itemChains[0]!.parts!.find((p) => p.key === first)!.expected,
      operation: randomUUID(),
      comparison: current.requestBasis!,
    });
    expect(decided.itemChains[0]!.parts!.find((p) => p.key === first)!.state).toBe("resolved");
    git(ctx.repo.root, "revert", "--no-edit", other);
    if (variant === "different mode") {
      git(ctx.repo.root, "update-index", "--chmod=+x", path);
      git(ctx.repo.root, "commit", "-m", "Make executable");
    }
    expect(ctx.repo.sha("HEAD:" + path)).toBe(ctx.repo.sha(sha + ":" + path));
    const next = await refresh(ctx, id);
    expect(next.itemChains[0]!.parts!.find((p) => p.key === first)!.state).toBe(variant === "other line" ? "resolved" : "open");
  },
);

it("boundary: refuses aggregate Resolve after the writer's commit is reverted in another window", async () => {
  const { ctx, id, report, stopped, commit } = await assigned();
  const sha = commit();
  await good(report([answer(first, "changed", [sha]), answer(second, "satisfied")]));
  const v = await stopped(),
    part = v.itemChains[0]!.parts!.find((p) => p.key === second)!;
  const after = await act(ctx, id, {
    kind: "part",
    action: "resolve",
    key: second,
    expected: part.expected,
    operation: randomUUID(),
    comparison: v.requestBasis!,
  });
  git(ctx.repo.root, "revert", "--no-edit", sha);
  expect(await refused(ctx, id, { kind: "approve_chain", chain: 1, expected: after.itemChains[0]!.expected })).toMatchObject({
    code: "stale",
    message: expect.stringMatching(/code changed/),
  });
  expect((await view(ctx, id)).itemChains[0]!.parts!.find((p) => p.key === first)?.state).toBe("open");
});
it.each(["duplicate", "wrong attempt"])("W14 · refuses a disputed report without a repair call (%s)", async (conflict) => {
  const { ctx, report, stopped } = await assigned();
  const fixed = [answer(first, "unchanged"), answer(second, "satisfied")];
  await bad(conflict === "duplicate" ? report([...fixed, answer(second, "question")]) : report(fixed, 2));
  await stopped();
  expect(ctx.bridge.started.some((t) => t.title === "Check writer report")).toBe(false);
  expect(rows(ctx, "SELECT key FROM part_result")).toEqual(conflict === "duplicate" ? [{ key: first }] : []);
  expect(rows(ctx, "SELECT status FROM writer_report")).toEqual([{ status: "disputed" }]);
});

it.each(["edits", "proposed", "assignment"])("S13 · refuses a change attributed to other work (%s)", async (kind) => {
  const { ctx, id, commit, report } = await assigned();
  const sha = commit();
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    if (kind === "assignment")
      db.prepare(
        `INSERT INTO coordination_effect(checkout,assignment_id,attempt,review_id,commit_sha,path,change,requests_json,at)
      SELECT checkout,99,1,review_id,?,'src/added.ts','modified','[]','then' FROM coordination_assignment WHERE id=1`,
      ).run(sha);
    else db.prepare("INSERT INTO review_private VALUES(?,?,?,'{}')").run(id, kind, sha);
  } finally {
    db.close();
  }
  expect((await bad(report([answer(first, "changed", [sha]), answer(second, "satisfied")]))).message).toMatch(/commits/);
  expect(rows(ctx, "SELECT key FROM part_result")).toEqual([{ key: second }]);
});

it.each([true, false])("S14 · retry receives and answers only the unfinished key, target changed=%s", async (changed) => {
  const { ctx, id, report, stopped, service, commit } = await assigned();
  const sha = commit();
  await good(report([answer(first, "changed", [sha]), { ...answer(second, "partial"), ...(changed ? { items: ["rename-helper"] } : {}) }]));
  const before = await stopped();
  const original = before.coordination!.assignments[0]!;
  expect(original.state).toBe("attention");
  if (changed) expect(original.scopeChange?.items[0]).toMatchObject({ item: "rename-helper", revision: 1 });
  expect(
    await service.coordinate(id, { kind: "retry", assignment: 1, expected: original.expected!, scopeToken: original.scopeChange?.token }),
  ).toMatchObject({
    ok: true,
  });
  for (let i = 0; i < 4; i++) {
    await service.pollAsks();
    await service.pollRounds();
    await service.idle();
  }
  const a = (await view(ctx, id)).coordination!.assignments[0]!;
  expect(a.state).toBe("working");
  const thread = a.attempts.at(-1)!.threadId!;
  expect(rows(ctx, "SELECT key FROM part_attempt WHERE attempt=2")).toEqual([{ key: second }]);
  const context = await contextOf(ctx, id, thread);
  expect(context.rounds).toMatchObject({
    report: { attempt: 2, parts: [{ key: second, items: [changed ? "rename-helper" : "app-constants"] }] },
  });
  const respond = (attempt: number) =>
    agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
      thread,
      chain: 1,
      assignment: 1,
      text: "Answered the rest.",
      report: JSON.stringify({ attempt, parts: [answer(second, "satisfied")] }),
    });
  await bad(respond(1));
  await good(respond(2));
  await good(respond(2));
  ctx.bridge.finish(thread);
  await service.pollRounds();
  await service.idle();
  const restored = await restarted(ctx);
  const parts = (await view(restored, id)).itemChains[0]!.parts!;
  expect(parts.find((p) => p.key === first)!.report).toMatchObject({ attempt: 1, commits: [sha] });
  expect(parts.find((p) => p.key === second)!.report).toMatchObject({ attempt: 2, outcome: "satisfied" });
  expect(rows(restored, "SELECT * FROM chain_entry WHERE kind='reply'")).toHaveLength(2);
  expect(rows(restored, "SELECT * FROM coordination_attempt")).toHaveLength(2);
});

it.each([true, false])("H5: reopen only if the original reported lines move in the file, match=%s", async (same) => {
  const { ctx, id, report, stopped } = await assigned();
  const css = (r: number, c: string) => ".control {\n  border-radius: " + r + "px;\n  display: block;\n  background: " + c + ";\n}\n";
  ctx.repo.write("controls.css", css(2, "white"));
  ctx.repo.commit("First add controls");
  ctx.repo.write("controls.css", css(8, "white"));
  ctx.repo.commit("Round the corners");
  const sha = git(ctx.repo.root, "rev-parse", "HEAD");
  await good(report([answer(first, "satisfied"), answer(second, "changed", [sha])]));
  let v = await stopped();
  for (const key of [first, second]) {
    const p = v.itemChains[0]!.parts!.find((p) => p.key === key)!;
    v = await act(ctx, id, {
      kind: "part",
      key,
      action: "resolve",
      expected: p.expected,
      operation: randomUUID(),
      comparison: v.requestBasis!,
    });
  }
  expect(v.itemChains[0]!.state).toBe("approved");
  ctx.repo.write("controls.css", same ? css(2, "white") : css(8, "grey"));
  ctx.repo.commit("Follow up");
  const after = await refresh(ctx, id);
  expect(after.itemChains[0]!.parts!.find((p) => p.key === second)?.state).toBe(same ? "open" : "resolved");
  expect(after.itemChains[0]!.state === "approved").toBe(!same);
});
it("H8: removing a link target retains the decision and its old revision and unplaces open work", async () => {
  const { ctx, id, report, stopped } = await assigned();
  await good(report([answer(first, "satisfied"), answer(second, "question")]));
  const v = await stopped();
  const p = v.itemChains[0]!.parts!.find((p) => p.key === first)!;
  await act(ctx, id, {
    kind: "part",
    key: first,
    action: "resolve",
    expected: p.expected,
    operation: randomUUID(),
    comparison: v.requestBasis!,
  });
  await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/remove", { items: ["app-constants"], thread: null }));
  const parts = (await view(ctx, id)).itemChains[0]!.parts!.filter((p) => p.state !== "superseded");
  expect(parts.map((p) => [p.state, p.targets.length, p.earlier?.at(-1)?.revision])).toEqual([
    ["resolved", 0, 1],
    ["open", 0, 1],
  ]);
});
it("invalid: a malformed report with all real rows and a further unsupported row needs inspection", async () => {
  const { ctx, id, report, stopped, service } = await assigned();
  await bad(report([answer(first, "satisfied"), answer(second, "unchanged"), answer("9.9.9", "unchanged")]));
  const v = await stopped();
  expect(rows(ctx, "SELECT key FROM part_result")).toHaveLength(2);
  expect(v.coordination!.assignments[0]!.state).toBe("attention");
  expect(v.coordination!.recovery?.[1]?.retry).toBe("none");
  expect(await service.coordinate(id, { kind: "retry", assignment: 1, expected: v.coordination!.assignments[0]!.expected! })).toMatchObject(
    { ok: false },
  );
  expect(rows(ctx, "SELECT * FROM coordination_attempt")).toHaveLength(1);
});

it.each([false, true])("S10 · undoing a reopen cannot restore a resolution across a revert (reverted=%s)", async (reverted) => {
  const { ctx, id, report, stopped, commit } = await assigned();
  const sha = commit();
  await good(report([answer(first, "changed", [sha]), answer(second, "satisfied")]));
  let v = await stopped();
  const decision = (action: "resolve" | "reopen" | "undo") => ({
    kind: "part" as const,
    key: first,
    action,
    expected: v.itemChains[0]!.parts!.find((p) => p.key === first)!.expected,
    operation: randomUUID(),
    comparison: v.requestBasis!,
  });
  v = await act(ctx, id, decision("resolve"));
  v = await act(ctx, id, decision("reopen"));
  if (reverted) git(ctx.repo.root, "revert", "--no-edit", sha);
  v = await refresh(ctx, id);
  if (reverted) await refused(ctx, id, decision("undo"));
  else await act(ctx, id, decision("undo"));
  const latest = await refresh(ctx, id);
  expect(latest.itemChains[0]!.parts!.find((p) => p.key === first)!.state).toBe(reverted ? "open" : "resolved");
});

it.each(["part", "chain"])("D4 · a known code change cannot receive a new resolution without a Git basis (%s)", async (via) => {
  const { ctx, id, report, stopped, commit } = await assigned();
  const sha = commit();
  await good(report([answer(first, "changed", [sha]), answer(second, "satisfied")]));
  let v = await stopped();
  const resolve = (key: string) => ({
    kind: "part" as const,
    key,
    action: "resolve" as const,
    expected: v.itemChains[0]!.parts!.find((p) => p.key === key)!.expected,
    operation: randomUUID(),
    comparison: v.requestBasis!,
  });
  v = await act(ctx, id, resolve(second));
  git(ctx.repo.root, "branch", "-m", "feature", "temporarily-renamed");
  v = await refresh(ctx, id);
  expect(v.git.kind).not.toBe("ok");
  const chain = v.itemChains[0]!;
  await refused(ctx, id, via === "part" ? resolve(first) : { kind: "approve_chain", chain: chain.n, expected: chain.expected! });
  expect((await view(ctx, id)).itemChains[0]!.parts!.find((p) => p.key === first)?.state).toBe("open");
});

it.each([0, 1])(
  "D4 · retains both contributions to the same part across retries and reopens after reverting contribution %i",
  async (index) => {
    const { ctx, id, report, stopped, service, commit } = await assigned();
    const firstCommit = commit();
    await good(report([answer(first, "partial", [firstCommit]), answer(second, "satisfied")]));
    const task = (await stopped()).coordination!.assignments[0]!;
    expect(await service.coordinate(id, { kind: "retry", assignment: task.id, expected: task.expected! })).toMatchObject({ ok: true });
    await service.idle();
    const thread = (await view(ctx, id)).coordination!.assignments[0]!.attempts.at(-1)!.threadId!;
    ctx.repo.write("src/another.ts", "export const radius=2;\n");
    ctx.repo.commit("Finish implementation");
    const commits = [firstCommit, git(ctx.repo.root, "rev-parse", "HEAD")];
    await good(
      agent(ctx, "POST", "/v1/agent/reviews/" + id + "/reply", {
        thread,
        chain: 1,
        assignment: 1,
        text: "Completed",
        report: JSON.stringify({ attempt: 2, parts: [answer(first, "changed", [commits[1]!])] }),
      }),
    );
    ctx.bridge.finish(thread);
    for (let i = 0; i < 4; i++) {
      await service.pollRounds();
      await service.idle();
    }
    const current = await refresh(ctx, id);
    const part = current.itemChains[0]!.parts!.find((p) => p.key === first)!;
    expect(current.coordination!.assignments[0]!.requests[0]!.commits).toEqual(commits);
    await act(ctx, id, {
      kind: "part",
      action: "resolve",
      key: first,
      expected: part.expected,
      operation: randomUUID(),
      comparison: current.requestBasis!,
    });
    const again = await restarted(ctx);
    git(ctx.repo.root, "revert", "--no-edit", commits[index]!);
    expect((await refresh(again, id)).itemChains[0]!.parts!.find((p) => p.key === first)?.state).toBe("open");
  },
);

it("H3 · an explicit empty target list unplaces a part, omitting the list preserves its target", async () => {
  const { report, stopped } = await assigned();
  await good(report([{ ...answer(first, "satisfied"), items: [] }, answer(second, "satisfied")]));
  const parts = (await stopped()).itemChains[0]!.parts!;
  expect(parts.find((p) => p.key === first)).toMatchObject({ targets: [], earlier: [{ item: "app-constants" }] });
  expect(parts.find((p) => p.key === second)?.targets).toMatchObject([{ item: "app-constants" }]);
});
