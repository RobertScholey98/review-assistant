import { afterAll, expect, it } from "vitest";
import type { Snapshot } from "../src/core/assessment/evidence";
import type { Accounts } from "../src/core/assessment/contract";
import { type Example, controls, observe, paths, message, readControls, compareControls } from "./assessmentFixtures";
import { rows, view } from "./httpHarness";
import { git } from "./helpers";

// Hand-authored development labels. No label is used to write a model response.
// External/direct edits have the same review choices but no Send for the new work.
const trio = ["border", "radius", "background"];

const cases: { name: string; input: Example; effects: string[]; alerts: string[]; repair?: boolean }[] = [
  { name: "one Send, adjacent declarations", input: {}, effects: trio, alerts: [] },
  { name: "two Sends, one conversation", input: { route: "two" }, effects: trio, alerts: [] },
  { name: "direct editor save", input: { route: "editor" }, effects: trio, alerts: [] },
  { name: "external commit", input: { route: "external" }, effects: trio, alerts: [] },
  { name: "existing PR behaviour", input: { extra: "original" }, effects: [...trio, "padding"], alerts: [] },
  { name: "new explained side effect", input: { extra: "side effect" }, effects: [...trio, "padding"], alerts: ["unrequested:padding"] },
  {
    name: "inserted side effect",
    input: { extra: "side effect", insertion: "padding" },
    effects: [...trio, "padding"],
    alerts: ["unrequested:padding"],
  },
  {
    name: "side effect beside an original insertion",
    input: { extra: "side effect", insertion: "border" },
    effects: [...trio, "padding"],
    alerts: ["unrequested:padding"],
  },
  { name: "new file in original PR", input: { added: "original" }, effects: [...trio, "padding"], alerts: [] },
  { name: "new file in assignment", input: { added: "assignment" }, effects: [...trio, "padding"], alerts: ["unrequested:padding"] },
  { name: "unclear attribution", input: { extra: "unattributed" }, effects: [...trio, "padding"], alerts: [] },
  { name: "separate blocks", input: { layout: "separate" }, effects: trio, alerts: [] },
  { name: "one line, separate decisions", input: { layout: "same line" }, effects: trio, alerts: [], repair: true },
  { name: "broad excerpt omits radius", input: { review: "broad" }, effects: trio, alerts: ["missing:radius"] },
  { name: "two choices merged", input: { review: "merged" }, effects: trio, alerts: ["grouped:radius", "grouped:background"] },
  {
    name: "background claimed but absent",
    input: { missing: true },
    effects: ["border", "radius"],
    alerts: ["missing:1.3.3", "unsupported:1.3.3"],
  },
  {
    name: "shared token and approved Button",
    input: { token: true, review: "token" },
    effects: [...trio, "buttons"],
    alerts: ["impact:buttons"],
  },
  { name: "supporting test", input: { support: true }, effects: [...trio, "test"], alerts: [] },
];
const totals = {
  executed: 0,
  effects: 0,
  missed: 0,
  extraEffects: 0,
  expectedFindings: 0,
  missedFindings: 0,
  falseAlarms: 0,
  clean: 0,
  cleanWithAlarms: 0,
  passes: 0,
  malformed: 0,
  repaired: 0,
  invalidAfterRepair: 0,
  calls: 0,
  inputCharacters: 0,
  extraPrompts: 0,
  extraAppStarts: 0,
  extraAppSends: 0,
};
const elapsed: number[] = [],
  inventoryTime: number[] = [],
  compareTime: number[] = [];
const p95 = (times: number[]) => Math.round(times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1] ?? 0);

it.each(cases)("D1–D2, W2 · $name", async ({ input, effects, alerts, repair }) => {
  const { ctx, id, final } = await controls(input);
  expect(git(ctx.repo.root, "show", "HEAD:input.css")).toBe(final.trim());
  const before = await view(ctx, id);
  expect(before.itemChains).toHaveLength(1);
  expect(before.itemChains[0]!.entries.filter((e) => e.kind === "request")).toHaveLength(input.route === "two" ? 3 : input.route ? 1 : 2);
  const run = observe(ctx, id, input.support ? [...paths, "contrast.test.ts"] : input.added ? [...paths, "extra.css"] : paths);
  const appStarts = ctx.bridge.started.length,
    appSends = ctx.bridge.sent.length;
  const start = performance.now();
  await run.queue();
  await run.poll();
  const source = message<Snapshot>(run.bridge);
  const answer = readControls(source);
  if (repair) {
    totals.malformed++;
    await run.answer("Malformed response");
  }
  await run.answer(answer);
  const middle = performance.now();
  totals.passes++;
  if (run.job().state !== "applied") totals.invalidAfterRepair++;
  else if (repair) totals.repaired++;
  expect(run.job().state, run.job().problem ?? "").toBe("applied");
  await run.poll();
  const accounts = message<Accounts>(run.bridge);
  if (input.added)
    expect(accounts.origins).toEqual([{ id: "padding", origin: input.added === "assignment" ? "assignment" : "pre-existing" }]);
  if (input.extra)
    expect(accounts.origins).toEqual([
      { id: "padding", origin: input.extra === "original" ? "pre-existing" : input.extra === "side effect" ? "assignment" : "unknown" },
    ]);
  if (input.route === "editor" || input.route === "external")
    expect(accounts.origins).toEqual(
      ["radius", "background"].map((id) => ({ id, origin: input.route === "editor" ? "manual" : "external" })),
    );
  if (input.token) expect(accounts.items.find((i) => i.id === "buttons")?.approved).toBeDefined();
  if (input.review === "broad") {
    expect(before.files.find((f) => f.path === "input.css")?.coverage?.gaps).toEqual([]);
    expect(accounts.items.map((i) => i.id)).not.toContain("radius");
  }
  await run.answer(compareControls(accounts));
  const end = performance.now();
  totals.passes++;
  if (run.job().state !== "applied") totals.invalidAfterRepair++;
  expect(run.job().state, run.job().problem ?? "").toBe("applied");
  const observed = accounts.inventory.effects.map((e) => e.id);
  const raised = run.record().findings!.map((f) => f.kind + ":" + f.subject);
  totals.executed++;
  totals.effects += effects.length;
  totals.missed += effects.filter((e) => !observed.includes(e)).length;
  totals.extraEffects += observed.filter((e) => !effects.includes(e)).length;
  totals.expectedFindings += alerts.length;
  totals.missedFindings += alerts.filter((a) => !raised.includes(a)).length;
  totals.falseAlarms += raised.filter((a) => !alerts.includes(a)).length;
  if (!alerts.length) {
    totals.clean++;
    if (raised.length) totals.cleanWithAlarms++;
  }
  totals.calls += run.bridge.started.length;
  totals.inputCharacters += run.bridge.started.reduce((n, c) => n + c.message.length, 0);
  elapsed.push(end - start);
  inventoryTime.push(middle - start);
  compareTime.push(end - middle);
  expect(observed.sort()).toEqual([...effects].sort());
  expect(raised.sort(), JSON.stringify(run.record().findings)).toEqual([...alerts].sort());
  expect(run.bridge.started.length).toBe(repair ? 3 : 2);
  expect(run.bridge.sent).toHaveLength(0);
  expect(rows(ctx, "SELECT count(*) AS n FROM review_decision")).toEqual([{ n: 1 }]);
  const after = await view(ctx, id);
  totals.extraPrompts += (after.attention ?? []).filter((a) => !before.attention?.some((b) => b.id === a.id)).length;
  totals.extraAppStarts += ctx.bridge.started.length - appStarts;
  totals.extraAppSends += ctx.bridge.sent.length - appSends;
  expect(after).toEqual(before);
  expect([totals.extraAppStarts, totals.extraAppSends]).toEqual([0, 0]);
});

afterAll(() => {
  console.log(
    "Scripted contract replay only. No live calibration.",
    JSON.stringify({
      ...totals,
      correctionCalls: totals.calls - totals.passes,
      p95Ms: { total: p95(elapsed), inventory: p95(inventoryTime), comparison: p95(compareTime) },
      providerCalls: 0,
      spend: 0,
      pilotAssignments: 0,
    }),
  );
});
