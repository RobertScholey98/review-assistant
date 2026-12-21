import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { Study, summarise, type OfflineModel, type Options } from "../src/core/assessment/study";
import { score, type Labels, type Adjudication } from "../src/core/assessment/retrospective";
import { ReviewContext } from "../src/core/review/context";
import { dbFile } from "../src/server/appData";
import { controls, paths, readControls, compareControls } from "./assessmentFixtures";
import { act, gate, rows, view, seeded, setup, ui, good } from "./httpHarness";
import { git } from "./helpers";

const config: Options = {
  caseId: "fixture",
  cohort: "held-out",
  provider: "claudeAgent",
  model: "replay-v1",
  effort: "high",
  paths,
  corrections: 2,
  calls: 4,
  ceilingMicros: 400,
  maxCallMicros: 100,
};
const human: Labels = {
  decisions: ["border", "radius", "shadow"].map((id) => ({
    id,
    description: "Human: " + id,
    critical: id === "shadow",
    unchanged: id === "border",
    cosmetic: id === "border",
  })),
  findings: [{ id: "miss", description: "Human: missed shadow", critical: true }],
  interventions: ["split manually"],
  extraPrompts: 1,
};
const links: Adjudication = {
  decisions: ["border", "radius"].map((id) => ({ human: id, observed: id })),
  findings: [],
  dismissals: [{ observed: "f1", reason: "Reviewed in an adjacent description" }],
  reopened: ["border"],
  approvalLosses: [],
};
const sessions = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of sessions) await close();
});
async function fixture(options: Partial<Options> = {}, respond?: (n: number) => Promise<string | undefined>, price = 55) {
  const { ctx, id } = await controls({ review: "broad" });
  const starts: string[] = [];
  const model: OfflineModel = {
    id: "test",
    scripted: true,
    async reply({ message, agent, maximumMicros }) {
      expect(agent).toEqual({ provider: "claudeAgent", model: "replay-v1", effort: "high", access: "read-only" });
      expect(maximumMicros).toBe(100);
      starts.push(message);
      const forced = await respond?.(starts.length);
      if (forced !== undefined) return { text: forced, simulatedMicros: price };
      const data = JSON.parse(message.split("\nCorrect these")[0]!.split("\n").at(-1)!);
      return { text: JSON.stringify("inventory" in data ? compareControls(data) : readControls(data)), simulatedMicros: price };
    },
  };
  const open = () => {
    const core = new ReviewContext({ dbPath: dbFile(ctx.home), sharedCase: true });
    const study = new Study(core, id, { ...config, ...options }, model);
    const close = async () => {
      if (sessions.delete(close)) {
        await study.close();
        core.close();
        core.store.close();
      }
    };
    sessions.add(close);
    return { core, study, close };
  };
  return { ctx, id, starts, open, ...open() };
}
it("binds consent to the selected model, paths and comparison, with no writes or starts during planning", async () => {
  const { ctx, id, study, core, starts } = await fixture();
  const plan = await study.plan();
  expect(plan).toMatchObject({ maximumCalls: 4, files: paths, scope: { model: "replay-v1" } });
  expect(plan.disclosure).toContain("prose");
  await expect(study.run("")).rejects.toThrow();
  await expect(study.run("different")).rejects.toThrow();
  ctx.repo.write("input.css", "new content");
  ctx.repo.commit("Move tip");
  await expect(study.run(plan.consent)).rejects.toThrow();
  expect(starts).toHaveLength(0);
  expect(core.store.records.all(id, "observation")).toHaveLength(0);
  expect(rows(ctx, "SELECT * FROM reader_job WHERE role='inventory'")).toEqual([]);
  expect(
    () =>
      new Study(
        core,
        id,
        { ...config, paths: [".private.ts"] },
        {
          scripted: true,
          id: "test",
          reply: async () => {
            throw Error();
          },
        },
      ),
  ).toThrow();
});
it("seals independent labels, aligns after reveal and preserves denominators and costs across restart", async () => {
  const { ctx, id, study, open, close, starts } = await fixture({}, async (n) => (n === 1 ? "bad" : undefined));
  const plan = await study.plan(),
    before = await view(ctx, id);
  const metrics = await study.run(plan.consent);
  expect(metrics).toMatchObject({
    calls: 3,
    repairs: 1,
    reservedMicros: 300,
    simulatedMicros: 165,
    actualSpendMicros: 0,
    state: "complete",
    cohort: "held-out",
    scripted: true,
  });
  expect(JSON.stringify(metrics)).not.toMatch(/missing|radius|WRITER/);
  expect(() => study.reveal()).toThrow();
  expect(() => study.adjudicate(links)).toThrow();
  expect(starts.slice(0, 2).join()).not.toMatch(/WRITER|AUTHOR|Human:/);
  expect(starts[2]).toContain("WRITER-CLAIM");
  await study.record(human);
  await close();
  const resumed = open().study;
  await expect(resumed.record(human)).rejects.toThrow();
  expect(resumed.reveal().findings).toMatchObject([{ subject: "radius", id: "f1" }]);
  expect(() => resumed.adjudicate({ ...links, dismissals: [] })).toThrow();
  expect(() => resumed.adjudicate({ ...links, decisions: [...links.decisions, links.decisions[0]!] })).toThrow();
  expect(resumed.adjudicate(links)).toMatchObject({
    decisions: { expected: 3, matched: 2, criticalMisses: ["shadow"], extras: ["background"] },
    findings: { matched: 0, missed: ["miss"] },
    falseAlarms: links.dismissals,
    unchanged: 1,
    reopened: 1,
    cosmetic: 1,
    approvalLosses: 0,
    extraPrompts: 1,
  });
  expect(() => resumed.adjudicate(links)).toThrow();
  expect((await resumed.run(plan.consent)).calls).toBe(3);
  expect(starts).toHaveLength(3);
  expect(await view(ctx, id)).toEqual(before);
  const outcome = resumed.outcome();
  const other = {
    ...outcome,
    caseId: "lost",
    changeSet: "another diff",
    calls: 1,
    state: "lost",
    validatedPasses: 0,
    repairs: 0,
    simulatedMicros: null,
    usableMs: null,
    comparison: null,
  };
  expect(summarise([outcome, other])).toMatchObject({
    cases: 2,
    adjudicated: 1,
    usable: 1,
    calls: 4,
    repairs: 1,
    startedPasses: 3,
    validatedPasses: 2,
    simulatedMicros: null,
    decisions: { criticalMisses: 1 },
    findings: { extras: 1 },
    medianExtraPrompts: 1,
    unscored: [{ caseId: "lost", state: "lost" }],
  });
  expect(() => summarise([outcome, outcome])).toThrow();
  expect(() => summarise([outcome, { ...outcome, caseId: "copy" }])).toThrow(/distinct.*change sets/);
  expect(() => summarise([outcome, { ...other, cohort: "development" }])).toThrow();
  expect(resumed.report().comparison.interventions).toEqual(["split manually"]);
});
it.each([{ calls: 1 }, { ceilingMicros: 199 }, { ceilingMicros: 0 }])(
  "enforces reservations on repairs across restart %j",
  async (options) => {
    const { study, starts, open, close } = await fixture(options, async () => "bad");
    const { consent, maximumCalls } = await study.plan();
    const result = await study.run(consent);
    expect(result.state).toBe("failed");
    expect(result.exhausted).toBe(true);
    expect(result.invalidAfterRepair).toBe(false);
    expect(summarise([study.outcome()])).toMatchObject({ invalidAfterRepair: 0, exhausted: 1 });
    expect(result.calls).toBe(maximumCalls);
    await close();
    await open().study.run(consent);
    expect(starts).toHaveLength(maximumCalls);
  },
);
it("stopping from another process fences late answers and further reservations", async () => {
  const pause = gate();
  const { study, open, starts, ctx, id } = await fixture({}, async () => {
    await pause.wait();
    return "bad";
  });
  const { consent } = await study.plan();
  const before = await view(ctx, id);
  const pending = study.run(consent);
  await pause.asked;
  const { study: other, core } = open();
  expect(other.metrics().reservedMicros).toBe(100);
  await expect(other.run(consent)).rejects.toThrow(/in progress/);
  await holdWriter(ctx.home);
  Study.stopCase(core, id);
  pause.letGo();
  expect(await pending).toMatchObject({ state: "stopped", calls: 1 });
  await expect(other.run(consent)).rejects.toThrow();
  expect(starts).toHaveLength(1);
  expect(() => other.reveal()).toThrow();
  expect(await view(ctx, id)).toEqual(before);
});

it("owns the case before the first reservation, across separate database connections", async () => {
  const { study, core, id, open, starts } = await fixture();
  const other = open().study;
  const { consent } = await study.plan();
  const pause = gate();
  const state = core.git.state.bind(core.git);
  core.git.state = async (...args) => {
    if (core.store.records.get(id, "observationStudy", "case")?.calls.length === 0) await pause.wait();
    return state(...args);
  };
  const pending = study.run(consent);
  await pause.asked;
  try {
    expect(starts).toHaveLength(0);
    await expect(other.run(consent)).rejects.toThrow(/in progress/);
  } finally {
    pause.letGo();
    expect(await pending).toMatchObject({ state: "complete", calls: 2 });
  }
  expect(starts).toHaveLength(2);
});

it("records an over-limit replay price and stops without treating it as a valid result", async () => {
  const { study, starts } = await fixture({}, undefined, 101);
  const { consent } = await study.plan();
  const result = await study.run(consent);
  expect(result).toMatchObject({
    state: "over-limit",
    waiting: false,
    overLimit: true,
    simulatedMicros: 101,
    reservedMicros: 100,
    actualSpendMicros: 0,
    calls: 1,
  });
  expect(summarise([study.outcome()])).toMatchObject({ overLimit: 1, validatedPasses: 0 });
  await study.run(consent);
  expect(starts).toHaveLength(1);
});

// A separate process can release the lock even while DatabaseSync is waiting.
async function holdWriter(home: string) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {DatabaseSync} from "node:sqlite";
    const db=new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("locked");
    setTimeout(()=>{db.exec("COMMIT"); db.close()},350);
  `,
      dbFile(home),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [data] = await once(child.stdout, "data");
  expect(String(data)).toBe("locked");
}
it("persists a just-acknowledged writer once despite a second process holding the case database", async () => {
  const ctx = await setup(undefined, undefined, true);
  const id = await seeded(ctx);
  const service = ctx.server.service;
  await good(
    ui(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", {
      about: { kind: "item", item: "app-constants" },
      now: true,
      access: "change",
      operation: crypto.randomUUID(),
      text: "Make the input borders lighter.",
    }),
  );
  await service.idle();
  const start = ctx.bridge.start.bind(ctx.bridge);
  let acknowledgements = 0;
  ctx.bridge.start = async (input) => {
    const ack = await start(input);
    await holdWriter(ctx.home);
    acknowledgements++;
    return ack;
  };
  ctx.bridge.finish(ctx.bridge.started[0]!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await service.pollAsks();
  await service.pollRounds();
  await service.idle();
  expect(acknowledgements).toBe(1);
  const attempts = rows(ctx, "SELECT run_id FROM coordination_attempt");
  expect(attempts).toEqual([{ run_id: expect.any(String) }]);
  expect(ctx.bridge.started).toHaveLength(2);
  expect(rows(ctx, "SELECT * FROM coordination_lease")).toHaveLength(1);
});
it("preserves the blind labels and counts discoveries separately from false alarms", async () => {
  const { study } = await fixture();
  const { consent } = await study.plan();
  await study.run(consent);
  await study.record({ ...human, findings: [] });
  const result = study.reveal();
  expect(result.findings).toHaveLength(1);
  const discoveries = [{ observed: "f1", reason: "Confirmed an omitted radius explanation after reveal" }];
  expect(() => study.adjudicate({ ...links, discoveries })).toThrow();
  expect(study.adjudicate({ ...links, dismissals: [], discoveries })).toMatchObject({
    findings: { expected: 0 },
    discoveries,
    falseAlarms: [],
    clean: false,
  });
  expect(study.reveal().human.findings).toEqual([]);
  const outcome = study.outcome();
  expect(summarise([outcome])).toMatchObject({ discoveries: 1, falseAlarms: 0, clean: 0 });
  expect(() => summarise([outcome, { ...outcome, caseId: "other", policy: { ...outcome.policy, calls: 1 } }])).toThrow();
});

it("refuses to seal labels against a changed Git tip or document without dispatching again", async () => {
  const { study, ctx, id, starts } = await fixture();
  const { consent } = await study.plan();
  await study.run(consent);
  const before = ctx.repo.sha("HEAD");
  ctx.repo.write("input.css", "input { color: blue; }\n");
  ctx.repo.commit("Different snapshot");
  await expect(study.record(human)).rejects.toThrow(/snapshot changed/);
  expect(study.metrics().sealed).toBe(false);
  git(ctx.repo.root, "reset", "--hard", before);
  const item = (await view(ctx, id)).items.find((i) => i.id === "buttons")!;
  await act(ctx, id, { kind: "unapprove", item: item.id });
  await expect(study.record(human)).rejects.toThrow(/snapshot changed/);
  expect(() => study.reveal()).toThrow();
  expect(starts).toHaveLength(2);
});

it("scores supporting edits without inventing a behavioural decision", () => {
  const result = score(
    { decisions: [], findings: [], interventions: [], extraPrompts: 0 },
    {
      inventory: {
        effects: [{ id: "test", kind: "support", reason: "Test only", evidence: ["fixture"], requests: [] }],
        requests: [],
        unchecked: [],
      },
      findings: [],
    },
    { decisions: [], findings: [], dismissals: [], reopened: [], approvalLosses: [] },
  );
  expect(result).toMatchObject({ decisions: { expected: 0, observed: 0, matched: 0 }, clean: true });
});
