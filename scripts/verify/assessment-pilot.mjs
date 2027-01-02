// Offline only. Exercise the same queue, reservations and SDK gate with a fake session.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadCore } from "../pilot/core.mjs";
import { Ledger } from "../pilot/ledger.mjs";
import { audit } from "../pilot/audit.mjs";
import { packet } from "../pilot/packet.mjs";
import { history } from "../pilot/history.mjs";
import { fixtures } from "../pilot/cases.mjs";
import { assignments, label, reveal, rate, adjudicate, forAlignment } from "../pilot/blind.mjs";
import { agent, ask } from "../pilot/claude.mjs";
import { plan, rehearse, smoke } from "../pilot/runner.mjs";

const stage = mkdtempSync(join(tmpdir(), "revdoc-pilot-test-"));
const handles = [];
function db(name) {
  const handle = new Ledger(join(stage, name), "scripted");
  handles.push(handle);
  return handle;
}
try {
  const controller = new AbortController();
  const usage = {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: { extra_usage: { is_enabled: false }, spend: { enabled: false }, seven_day: { utilization: 10 } },
  };
  let sends = 0;
  const request = {
    message: "test",
    cwd: stage,
    signal: controller.signal,
    beforeSend: () => {
      sends++;
    },
  };
  const open =
    ({ otherModel = false, paid = false, effort = agent.effort, source = "none", weekly = 10, model = agent.model, tools = [] } = {}) =>
    ({ options, prompt }) => {
      assert.deepEqual(options.tools, []);
      assert.equal(options.title, "revdoc disposable assessment");
      assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
      assert.equal(options.effort, "high");
      assert.equal(options.model, "claude-opus-5-6");
      return {
        initializationResult: () => ({ fast_mode_state: "off", current_permission_mode: "dontAsk" }),
        accountInfo: () => ({ apiProvider: "firstParty", apiKeySource: source }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => ({
          ...usage,
          rate_limits: { ...usage.rate_limits, extra_usage: { is_enabled: paid }, seven_day: { utilization: weekly } },
        }),
        getSettings: () => ({ applied: { model, effort }, effective: options.settings }),
        mcpServerStatus: () => [],
        async *[Symbol.asyncIterator]() {
          const next = await prompt.next();
          assert.equal(next.value.message.content, request.message);
          yield { type: "system", subtype: "init", model, tools, mcp_servers: [], apiKeySource: "none" };
          yield {
            type: "result",
            subtype: "success",
            num_turns: 1,
            result: "yes",
            session_id: "run",
            modelUsage: { [model]: {}, ...(otherModel ? { "claude-haiku-5-5": {} } : {}) },
            usage: { input_tokens: 5, output_tokens: 6 },
          };
        },
        close() {},
      };
    };
  for (const bad of [{ paid: true }, { effort: "xhigh" }, { model: "other" }, { weekly: 60 }, { weekly: NaN }, { source: "user" }])
    await assert.rejects(ask(request, open(bad)));
  assert.equal(sends, 0);
  assert.equal((await ask(request, open())).text, "yes");
  assert.equal(sends, 1);
  await assert.rejects(ask(request, open({ tools: ["Read"] })));
  await assert.rejects(ask(request, open({ otherModel: true })), /Unexpected Claude result/);
  console.log("PASS subscription gate, effort, model, available usage, tool isolation");
  const core = await loadCore();
  const cases = await fixtures(core, 12);
  const trio = cases.slice(0, 3);
  const consent = plan("smoke", trio).consent;
  const paired = plan("paired", cases).consent;
  assert.equal(consent, plan("smoke", await fixtures(core)).consent);
  assert.throws(() => plan("paired", [...cases.slice(0, 11), cases[0]]), /distinct/);
  const shared = trio[2].data;
  assert(shared.files.find((f) => f.path === "palette.css").source.partial);
  assert(!JSON.stringify(shared).includes("--catalog-tone-200"));
  assert(shared.files.find((f) => f.path === "menu.css").source.text.includes("var(--action-height)"));
  assert(shared.limitations.length);
  const weekly = (w) => ({ weekly: w, extraUsage: false, paidSpend: false });
  const calls = [];
  const stub = async ({ message, beforeSend }) => {
    beforeSend(weekly(27));
    const original = message.split("\nFix only")[0];
    const data = JSON.parse(original.split("\n").at(-1));
    const snapshot = data.snapshot ?? data;
    const evidence = core.changes(snapshot);
    const items = ["first", "second"].map((title) => ({ title, summary: "writer_" + title, evidence }));
    const inventory = {
      effects: items.map((i) => ({ id: i.title, kind: "behaviour", reason: "changed", requests: [], evidence })),
      requests: [],
      unchecked: [],
    };
    let result;
    if (original.includes("Write a review guide.")) {
      calls.push("guide");
      result = { items };
    } else if (!data.items) {
      calls.push("inventory");
      assert(!message.includes("writer_"));
      assert(!data.inventory);
      assert(!data.reports);
      result = inventory;
    } else {
      const single = !data.inventory;
      calls.push(single ? "joint" : "comparison");
      if (!single) assert.deepEqual(data.inventory, inventory);
      const altered = data.items.length === 1;
      const comparison = {
        effects: inventory.effects.map((e, i) => ({
          id: e.id,
          items: altered && i === 0 ? [] : ["i" + (altered ? 1 : i + 1)],
          state: altered && i === 0 ? "missing" : "explained",
          reason: "guide match",
        })),
        reports: [],
        items: data.items.map((i) => ({
          id: i.id,
          state: altered || i.id === "i2" ? "unsupported" : "supported",
          reason: "test claim",
          evidence,
        })),
      };
      result = single ? { inventory, comparison } : comparison;
    }
    return { text: JSON.stringify(result), run: "fake-" + calls.length, input: 5, output: 6, durationMs: 1 };
  };
  const attempt = (ledger, fake = stub, pin = consent) => rehearse(core, ledger, "smoke", trio, pin, fake);
  const main = db("main");
  await assert.rejects(smoke(core, main, consent), /Subscription ledger/);
  await assert.rejects(attempt(main, stub, "wrong"), /receipt/);
  const move = structuredClone(trio);
  move[0].data.files[0].patch += "moved";
  await assert.rejects(rehearse(core, main, "smoke", move, consent, stub), /receipt/);
  assert.equal(main.status("smoke").reserved, 0);
  const done = await attempt(main, async (p) => {
    const r = await stub(p);
    return calls.length === 1 ? { ...r, text: "bad" } : r;
  });
  assert.equal(done.reserved, 10);
  assert.equal(done.repairs, 1);
  assert.equal(done.totalIncludingCalibration, 23);
  assert.equal(done.cases.flatMap((c) => c.missing).length, 0);
  assert.equal(done.tokens.input, 50);
  await assert.rejects(attempt(main), /closed/);
  assert.equal(db("main").status("smoke").reserved, 10);
  const invalid = db("invalid");
  const failure = await attempt(invalid, async (p) => {
    const r = await stub(p);
    return p.message.includes("Compare the saved") ? { ...r, text: "{}" } : r;
  });
  assert.deepEqual(
    failure.cases.map((c) => c.missing[0].reason),
    ["invalid after repair", "allowance exhausted", "allowance exhausted"],
  );
  assert.equal(failure.reserved, 10);
  console.log("PASS deterministic snapshot, context, changed consent, structural repair, per-stage allowance and continued evaluation");
  for (const [key, w] of [
    ["rise", 37],
    ["absolute", 60],
  ]) {
    const guard = db(key);
    let count = 0;
    await assert.rejects(
      attempt(guard, async (p) => {
        const r = await stub({ ...p, beforeSend: () => p.beforeSend(weekly(count === 0 ? (key === "rise" ? 27 : 55) : w)) });
        count++;
        return r;
      }),
      /Weekly/,
    );
    assert.equal(count, 1);
    assert.equal(db(key).status("smoke").state, "limit");
    assert.equal(guard.status("smoke").received, 1);
  }
  const stop = db("stop");
  await assert.rejects(
    attempt(stop, async (p) => {
      const r = await stub(p);
      assert.throws(() => db("stop").start("smoke", consent), /claimed/);
      execFileSync(process.execPath, [
        "--input-type=module",
        "-e",
        'import {Ledger} from "./scripts/pilot/ledger.mjs"; const db=new Ledger(process.argv[1],"scripted");db.stop("smoke");db.close();',
        join(stage, "stop"),
      ]);
      return r;
    }),
    /stopped/,
  );
  assert.equal(stop.status("smoke").received, 0);
  assert.equal(stop.status("smoke").state, "stopped");
  const interrupted = db("crash");
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import {Ledger} from "./scripts/pilot/ledger.mjs"; const db=new Ledger(process.argv[1],"scripted");db.start("smoke",process.argv[2]);db.reserve("smoke","x","guide",1,"text");db.close();',
    join(stage, "crash"),
    consent,
  ]);
  await assert.rejects(attempt(interrupted), /Unconfirmed/);
  console.log("PASS 10-point and absolute weekly stops, concurrency, interrupted start, cross-process stop and discarded late answer");
  calls.length = 0;
  const study = await rehearse(core, main, "paired", cases, paired, stub);
  assert.equal(study.reserved, 72);
  assert.equal(study.totalIncludingCalibration, 95);
  assert.equal(study.cases.flatMap((c) => c.missing).length, 0);
  assert.equal(calls.filter((v) => v === "joint").length, 24);
  assert.equal(calls.filter((v) => v === "inventory").length, 12);
  assert.equal(calls.filter((v) => v === "comparison").length, 24);
  assert.deepEqual(calls.slice(0, 12), Array(12).fill("guide"));
  assert(!JSON.stringify(study).includes("writer_"));
  assert.throws(() => reveal(main), /Seal/);
  const human = {
    decisions: ["first", "second"].map((id) => ({ id, description: id, critical: false, unchanged: false, cosmetic: false })),
    findings: [],
    interventions: [],
    extraPrompts: 0,
  };
  const align = {};
  for (const a of assignments(main)) {
    assert.throws(() => label(core, main, a.name, "stale", human), /stale/);
    label(core, main, a.name, a.pin, human);
    const match = {
      decisions: human.decisions.map((d) => ({ human: d.id, observed: d.id })),
      findings: [],
      dismissals: [],
      reopened: [],
      approvalLosses: [],
    };
    align[a.name] = { comparison: match, joint: match };
  }
  const shuffled = reveal(main);
  assert.deepEqual(shuffled, reveal(db("main")));
  assert.equal(shuffled.length, 72);
  assert(shuffled.every((c) => !c.arm && !c.subject));
  assert.throws(() => forAlignment(core, main), /Rate/);
  assert.throws(() => rate(core, main, []), /Rate/);
  const exposed = rate(
    core,
    main,
    shuffled.map((c) => ({
      id: c.id,
      reason: "scripted match",
      verdict: "noise",
      detected: [c.kinds.includes("missing") ? "omitted" : "contradicted"],
    })),
  );
  for (const [name, arms] of Object.entries(exposed)) {
    for (const [arm, details] of Object.entries(arms)) {
      align[name][arm] = { ...align[name][arm], dismissals: details.findings.map((f) => ({ observed: f.id, reason: "clean" })) };
    }
  }
  const scores = adjudicate(core, main, align);
  assert.equal(scores.comparison.detected, 24);
  assert.equal(scores.joint.detected, 24);
  assert.equal(scores.joint.noise, 12);
  assert.equal(scores.comparison.blind.length, 4);
  assert.throws(() => adjudicate(core, main, align), /UNIQUE/);
  const rehearsal = db("staged");
  const fixed = await history(core);
  const pinned = plan("paired", fixed).consent;
  assert.equal(fixed.length, 12);
  assert.equal(pinned, plan("paired", await history(core)).consent);
  assert(!JSON.stringify(fixed).includes("https://"));
  const edits = Object.fromEntries(fixed.map(({ name }) => [name, [0, 1, "writer_second", "Scripted contradiction."]]));
  const stageRun = (mode, changes = edits) => rehearse(core, rehearsal, "paired", fixed, pinned, stub, mode, changes);
  await assert.rejects(stageRun("run"), /first/);
  const prepared = await stageRun("prepare");
  assert.equal(prepared.state, "prepared");
  assert.equal(prepared.reserved, 12);
  assert.throws(() => reveal(rehearsal), /Seal/);
  await assert.rejects(stageRun("prepare"), /claimed/);
  await assert.rejects(stageRun("run", { ...edits, H01: [1, 1, "writer_second", "invalid"] }), /planted/);
  const completed = await stageRun("run");
  const [readings, context] = packet(rehearsal, stage).map((path) => readFileSync(path, "utf8"));
  for (const { name, snapshot } of assignments(rehearsal)) {
    assert(readings.includes("## " + name));
    for (const f of snapshot.files) {
      assert(readings.includes(f.patch.trimEnd()));
      assert(context.includes(f.source.text.trimEnd()));
    }
  }
  assert(!readings.includes("H05") && !context.includes("H05"));
  assert(!/writer_first|writer_second|Scripted contradiction/.test(readings + context));
  assert.deepEqual(await audit(core, rehearsal, edits), { promptsMatched: 72, distinctSessions: 72, cases: 12, unavailable: 0 });
  await assert.rejects(audit(core, rehearsal, { ...edits, H01: [0, 1, "writer_second", "Changed explanation"] }), /Changed prompt/);
  assert.equal(completed.reserved, 72);
  assert.equal(completed.byRole.guide.received, 12);
  assert.equal(completed.cases.flatMap((c) => c.missing).length, 0);
  await assert.rejects(stageRun("run", { ...edits, H01: [0, 1, "writer_second", "Moved"] }), /changed/);
  console.log("PASS screened historical pins, two phases, sealed variants, no duplicate guide calls or early reveal");
  const pauseAtUsage = async (handle) => {
    let n = 0;
    const go = (phase) =>
      rehearse(
        core,
        handle,
        "paired",
        fixed,
        pinned,
        async (p) => {
          const reply = await stub(p);
          return { ...reply, cacheWrite: ++n === 60 ? 1000000 : 0 };
        },
        phase,
        edits,
      );
    await go("prepare");
    await assert.rejects(go("run"), /token stop/);
    assert.equal(handle.status("paired").received, 60);
    assert.equal(handle.get("paired", "usageReview"), undefined);
    assert.throws(() => handle.acknowledge("old"), /receipt/);
    await assert.rejects(go("run"), /claimed/);
    return () => go("run");
  };
  const hold = db("hold");
  const finish = await pauseAtUsage(hold);
  const usageCheck = hold.checkpoint();
  assert.equal(usageCheck.remainingStarts, 20);
  assert.equal(hold.acknowledge(usageCheck.receipt).baseline, 27);
  assert.throws(() => hold.acknowledge(usageCheck.receipt), /eligible/);
  const final = await finish();
  assert.equal(final.received, 72);
  assert.equal((await audit(core, hold, edits)).promptsMatched, 72);
  const halted = db("manual");
  await pauseAtUsage(halted);
  const previous = halted.checkpoint();
  halted.stop("paired");
  assert.throws(() => halted.acknowledge(previous.receipt), /eligible/);
  assert.throws(() => interrupted.checkpoint(), /eligible/);
  console.log("PASS token checkpoint leaves baseline and call limits intact, blocks replay, respects Stop and reproduces offline");
  const shown = core.advisories({
    inventory: { effects: [{ kind: "support" }] },
    findings: [
      ...["impact", "missing", "impact"].map((kind) => ({ subject: "one", kind, reason: "same", evidence: ["b"] })),
      ...["two", "three", "four"].map((subject) => ({ subject, kind: "unsupported", reason: "missing", evidence: ["x"] })),
      { kind: "unchecked", subject: "withheld" },
    ],
  });
  assert.equal(shown.shown.length, 3);
  assert.equal(shown.overflow.length, 1);
  assert.equal(shown.support.length, 1);
  assert.equal(shown.unchecked.length, 1);
  assert.equal(shown.overflow[0].reasons.length, 1);
  const impact = { subject: "consumer", kind: "impact", reason: "shared height changed", evidence: ["b"] };
  const covered = { effects: [{ id: "consumer", state: "explained", items: ["i1"] }] };
  const review = (findings, comparison = covered) => core.displayExperiment({ inventory: { effects: [] }, findings }, comparison);
  assert.equal(review([impact]).shown.length, 0);
  assert.deepEqual(review([impact]).explainedImpacts[0].items, ["i1"]);
  assert.equal(review([impact, { ...impact, kind: "missing" }]).shown.length, 1);
  assert.equal(review([impact], { effects: [] }).shown.length, 1);
  const uncertain = {
    effects: [
      {
        id: "consumer",
        kind: "uncertain",
        reason: "distant consumers",
        requests: [],
        evidence: [...core.changes(shared), shared.git.tipSha],
      },
    ],
    requests: [],
    unchecked: [],
  };
  assert.throws(() => core.readInventory(shared, JSON.stringify(uncertain)), /unknown ID/);
  assert.match(core.independent(shared), /Never cite a Git SHA in an effect/);
  uncertain.effects[0].evidence.pop();
  assert.deepEqual(core.readInventory(shared, JSON.stringify(uncertain)), uncertain);
  assert.equal(failure.invalidAfterRepair, 1);
  console.log("PASS explained impacts stay inspectable, unresolved impacts stay visible and invalid effect citations are refused");
  console.log("PASS 12 scripted pairs, 24 planted defects, both arms, 4 sealed readings, shuffled ratings and independent scoring");
} finally {
  for (const db of handles) db.close();
  rmSync(stage, { recursive: true, force: true });
}
