import { z } from "zod";
import type { ReviewContext } from "../review/context";
import type { ReviewId, AgentChoice, ThreadId } from "../types";
import { ok, fail } from "../types";
import { digest } from "../decisions/ranges";
import { Observation, type ScriptedRuntime } from "./observation";
import { permitted } from "./evidence";
import { advisories, labels, score, show, type Labels, type Adjudication } from "./retrospective";
import type { Inventory } from "./contract";

const name = z.string().trim().min(1).max(150);
const limit = z.number().int().nonnegative().safe().max(1000000000);
export const options = z.strictObject({
  caseId: name,
  cohort: z.enum(["development", "held-out"]),
  model: name,
  provider: z.enum(["codex", "claudeAgent"]),
  effort: name,
  paths: z.array(z.string().refine(permitted)).min(1).max(100),
  calls: z.number().int().min(1).max(6),
  corrections: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  ceilingMicros: limit,
  maxCallMicros: limit,
});
export type Options = z.infer<typeof options>;
type Debit = {
  job: number;
  attempt: number;
  role: string;
  at: number;
  digest: string;
  characters: number;
  charge?: number;
  elapsedMs?: number;
};
export type StudyRecord = {
  signature: string;
  changeSet: string;
  pin: string;
  receipt: string;
  options: Options;
  started: number;
  owner?: number;
  stopped?: boolean;
  finished?: number;
  calls: Debit[];
  human?: Labels;
  revealed?: boolean;
  matches?: Adjudication;
};
export type OfflineModel = {
  readonly id: string;
  readonly scripted: true;
  hasReply?(promptDigest: string): boolean;
  reply(input: { message: string; agent: AgentChoice; maximumMicros: number }): Promise<{ text: string; simulatedMicros: number }>;
};
const disclosure =
  "Offline replay only. Read-only local Git patches and committed source for the selected files, delivered request words, then review items, excerpts, approval scope, report prose and prior observations. Prose may name other files. Local private journal retains prompts and results. No writer session, checkout, agent token or review action. No network or live billing.";
const missingReply = "No matching recorded input";

function clock(ctx: ReviewContext) {
  return ctx.now().getTime();
}

// Probe process liveness without sending a signal. If a PID was reused or
// cannot be inspected, stop explicitly rather than stealing a live claim.
function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** One explicitly authorised snapshot per disposable review. No provider
 * discovery, environment activation, timers or writer bridge. */
export class Study {
  readonly #ctx: ReviewContext;
  readonly #id: ReviewId;
  readonly #config: Options;
  readonly #signature: string;
  readonly #worker: Observation;
  constructor(ctx: ReviewContext, id: ReviewId, config: Options, model: OfflineModel) {
    this.#ctx = ctx;
    this.#id = id;
    const c = (this.#config = options.parse(config));
    if (model.scripted !== true || !model.id) throw Error("Only offline replay models are supported");
    const signature = (this.#signature = digest([c, model.id, disclosure]));
    const agent: AgentChoice = { provider: c.provider, model: c.model, effort: c.effort, access: "read-only" };
    const results = new Map<ThreadId, { run: string; text: string }>();
    let debit: Debit | undefined;
    const runtime: ScriptedRuntime = {
      scripted: true,
      reserve: (job, message) => {
        const study = this.#read();
        if (!study || study.stopped || study.finished !== undefined || job.review !== id || digest(job.budget.agent) !== digest(agent))
          throw Error("Assessment stopped or not authorised");
        // A lost acknowledgement consumes the full reservation. No refunds,
        // including after restart. Each retry is a new debit.
        if (study.calls.length >= c.calls || (study.calls.length + 1) * c.maxCallMicros > c.ceilingMicros)
          throw Error("Assessment limit reached. Inspect directly.");
        const key = digest(message);
        if (model.hasReply && !model.hasReply(key)) throw Error(missingReply);
        debit = {
          job: job.id,
          attempt: job.n + 1,
          role: job.task.role,
          at: clock(ctx),
          digest: key,
          characters: message.length,
        };
        study.calls.push(debit);
        this.#save(study);
      },
      start: async ({ message, agent: requested }) => {
        const charge = debit;
        debit = undefined;
        if (!charge || digest(message) !== charge.digest || digest(requested) !== digest(agent) || this.#read()?.stopped !== false)
          throw Error("Missing active reservation");
        const result = await model.reply({ message, agent: { ...agent }, maximumMicros: c.maxCallMicros });
        const price = limit.parse(result.simulatedMicros);
        const thread = crypto.randomUUID() as ThreadId,
          run = crypto.randomUUID();
        ctx.store.transaction(() => {
          const saved = this.#read()!;
          const call = saved.calls.find((d) => d.job === charge.job && d.attempt === charge.attempt)!;
          call.charge = price;
          call.elapsedMs = clock(ctx) - call.at;
          this.#save(saved);
        });
        if (price > c.maxCallMicros) throw Error("Recorded charge exceeds the agreed maximum");
        results.set(thread, { run, text: result.text });
        return { kind: "started", thread, run };
      },
      status: async (thread) => {
        const answer = results.get(thread);
        return answer
          ? {
              kind: "ok",
              status: { latestRunId: answer.run, activeRunId: null, status: "completed", pending: 0, link: null, worktreePath: null },
            }
          : { kind: "gone" };
      },
      answer: async (thread, run) => {
        const result = results.get(thread);
        return result?.run === run ? ok({ kind: "text", text: result.text }) : fail("not_found", "No recorded answer");
      },
    };
    this.#worker = new Observation(ctx, runtime, { agent, scope: signature, paths: c.paths, corrections: c.corrections });
  }
  #read() {
    const item = this.#ctx.store.records.get(this.#id, "observationStudy", "case");
    if (item && item.signature !== this.#signature) throw Error("This review is already bound to a different study");
    return item;
  }
  #save(value: StudyRecord) {
    this.#ctx.store.records.set(this.#id, "observationStudy", "case", value);
  }
  async plan() {
    const preview = await this.#worker.preview(this.#id);
    if (!preview) throw Error("No eligible snapshot");
    const c = this.#config;
    return {
      ...preview,
      review: this.#id,
      scope: structuredClone(c),
      disclosure,
      expectedCalls: "1–2 plus corrections",
      maximumCalls: Math.min(2 * (1 + c.corrections), c.calls, c.maxCallMicros ? Math.floor(c.ceilingMicros / c.maxCallMicros) : c.calls),
      consent: digest([this.#signature, preview.pin]),
    };
  }
  async run(consent: string) {
    if (!consent) throw Error("Review the plan and pass explicit consent");
    const ctx = this.#ctx,
      id = this.#id;
    let authorised = false;
    const first = await this.#worker.queue(id, (pin, changeSet) => {
      authorised = true;
      if (consent !== digest([this.#signature, pin])) throw Error("Consent does not match current scope");
      const old = this.#read();
      if (old) {
        if (old.receipt !== consent || old.stopped) throw Error("Study stopped or scope changed");
        const record = this.#worker.record(id);
        const active = record && ctx.store.readers.get(record.second ?? record.first);
        if ((old.owner !== undefined && alive(old.owner)) || !active || ["starting", "running"].includes(active.state))
          throw Error("A start may still be in progress. Check status or stop.");
        this.#save({ ...old, owner: process.pid });
        return;
      }
      if (this.#worker.record(id)) throw Error("Use a fresh disposable review for each study");
      this.#save({
        signature: this.#signature,
        changeSet,
        receipt: consent,
        options: this.#config,
        pin,
        started: clock(ctx),
        owner: process.pid,
        stopped: false,
        calls: [],
      });
    });
    if (!authorised) throw Error("Assessment paused or snapshot unavailable");
    // Only this process can drive the two passes. The transaction above
    // excludes other drivers even before the first reservation. Stop stays available.
    try {
      if (first) {
        await this.#worker.poll(id);
        if (!this.#read()?.stopped) await this.#worker.poll(id);
      }
      ctx.store.transaction(() => {
        const record = this.#worker.record(id),
          saved = this.#read();
        if (saved && !saved.stopped && saved.finished === undefined && record?.findings) {
          saved.finished = clock(ctx);
          this.#save(saved);
        }
      });
      return this.metrics();
    } finally {
      ctx.store.transaction(() => {
        const saved = this.#read();
        if (saved?.owner === process.pid) this.#save({ ...saved, owner: undefined });
      });
    }
  }
  static stopCase(ctx: ReviewContext, id: ReviewId) {
    const saved = ctx.store.records.get(id, "observationStudy", "case");
    if (!saved) throw Error("No active study");
    const stopOnly: OfflineModel = {
      id: "stop",
      scripted: true,
      async reply() {
        throw Error("Stopped");
      },
    };
    const study = new Study(ctx, id, saved.options, stopOnly);
    study.stop();
  }
  stop() {
    this.#worker.cancel(this.#id, () => {
      const study = this.#ctx.store.records.get(this.#id, "observationStudy", "case");
      if (!study) throw Error("No active study");
      if (study.finished !== undefined) throw Error("Study already complete");
      this.#save({ ...study, stopped: true });
    });
  }
  metrics(includeUnstarted = false) {
    const study = this.#read();
    if (!study && !includeUnstarted) throw Error("No authorised run");
    const calls = study?.calls ?? [],
      c = this.#config,
      finished = study?.finished;
    const record = this.#worker.record(this.#id);
    const current = record && this.#ctx.store.readers.get(record.second ?? record.first);
    const exhausted = current?.problem?.includes("Assessment limit reached") ?? false;
    const overLimit = calls.some((d) => d.charge !== undefined && d.charge > c.maxCallMicros);
    const validated = new Set(calls.map((d) => d.job));
    const hostComparison = !!(record?.second && current?.state === "applied" && current.n === 0);
    const waiting = !study?.stopped && !overLimit && (!!record?.waiting || ["starting", "running", "lost"].includes(current?.state ?? ""));
    return {
      caseId: c.caseId,
      changeSet: study?.changeSet,
      cohort: c.cohort,
      scripted: true,
      adjudicated: !!study?.matches,
      policy: { calls: c.calls, corrections: c.corrections, ceilingMicros: c.ceilingMicros, maxCallMicros: c.maxCallMicros },
      signature: this.#signature,
      model: { provider: c.provider, model: c.model, effort: c.effort },
      providerCalls: 0,
      actualSpendMicros: 0,
      state: !study
        ? "not-run"
        : study.stopped
          ? "stopped"
          : overLimit
            ? "over-limit"
            : finished !== undefined
              ? "complete"
              : (record?.stopped ?? current?.state ?? "unavailable"),
      usableMs: !study || finished === undefined ? null : finished - study.started,
      calls: calls.length,
      repairs: calls.filter((d) => d.attempt > 1).length,
      invalidAfterRepair: !exhausted && current?.state === "failed" && current.n === current.budget.attempts && !!current.errors.length,
      waiting,
      recovery: waiting ? "If the start was interrupted or lost, stop and inspect directly. Use a fresh case." : undefined,
      overLimit,
      hostComparison,
      validatedPasses: [...validated].filter((job) => this.#ctx.store.readers.get(job)?.state === "applied").length,
      exhausted,
      replayMismatch: current?.problem === missingReply,
      reservedMicros: calls.length * c.maxCallMicros,
      simulatedMicros: calls.every((d) => d.charge !== undefined) ? calls.reduce((v, d) => v + d.charge!, 0) : null,
      passes: calls.map(({ role, attempt, characters, elapsedMs, charge }) => ({ role, attempt, characters, elapsedMs, charge })),
      extraPrompts: study?.human?.extraPrompts ?? null,
      sealed: !!study?.human,
      revealed: !!study?.revealed,
    };
  }
  record(human: Labels) {
    return this.#worker.withCurrentPin(this.#id, (pin) => {
      const saved = this.#read();
      if (!saved || saved.human || saved.revealed) throw Error("Human labels are absent or already sealed");
      if (saved.pin !== pin || saved.stopped) throw Error("Study stopped or snapshot changed. Labels were not saved.");
      this.#save({ ...saved, human: labels.parse(human) });
    });
  }
  #result() {
    const state = this.#worker.record(this.#id);
    if (!state?.findings) throw Error("No usable comparison");
    const inventory = JSON.parse(this.#ctx.store.readers.get(state.first)!.result!) as Inventory;
    return { inventory, findings: state.findings };
  }
  reveal() {
    return this.#ctx.store.transaction(() => {
      const saved = this.#read();
      if (!saved?.human || saved.finished === undefined || saved.stopped)
        throw Error("Complete the study and seal human labels before reveal");
      const result = this.#result(),
        record = this.#worker.record(this.#id)!;
      const second = this.#ctx.store.readers.get(record.second!)!;
      const accounts = second.task.data as import("./contract").Accounts;
      this.#save({ ...saved, revealed: true });
      return {
        ...show(result),
        advisory: advisories(result),
        origins: accounts.origins,
        git: accounts.snapshot.git,
        evidence: accounts.snapshot.files.map(({ path, blocks, source, metadata }) => ({ path, blocks, source: source?.id, metadata })),
        human: saved.human,
      };
    });
  }
  adjudicate(input: Adjudication) {
    return this.#ctx.store.transaction(() => {
      const saved = this.#read();
      if (!saved?.human || !saved.revealed || saved.stopped || saved.matches) throw Error("Reveal once before adjudication");
      const result = score(saved.human, this.#result(), input);
      this.#save({ ...saved, matches: input });
      return result;
    });
  }
  outcome() {
    const metrics = this.metrics(true);
    return { ...metrics, comparison: metrics.adjudicated ? this.report().comparison : null };
  }
  report() {
    const study = this.#read();
    if (!study?.human || !study.matches) throw Error("No adjudicated study");
    return { ...this.metrics(), comparison: score(study.human, this.#result(), study.matches) };
  }
  close() {
    return this.#worker.close();
  }
}

type Outcome = ReturnType<Study["outcome"]>;
/** Keep requests that never yielded usable output in the cost and failure
 * totals, separate from human-scored denominators. No automatic gate. */
export function summarise(cases: Outcome[]) {
  const first = cases[0];
  if (
    !first ||
    new Set(cases.map((c) => c.caseId)).size !== cases.length ||
    cases.some((c) => c.cohort !== first.cohort || digest([c.model, c.policy]) !== digest([first.model, first.policy]))
  )
    throw Error("Supply distinct cases in one cohort with the same model, effort and limits.");
  if (first.cohort === "held-out") {
    const started = cases.filter((c) => c.state !== "not-run");
    if (started.some((c) => !c.changeSet) || new Set(started.map((c) => c.changeSet)).size !== started.length)
      throw Error("Held-out cases require distinct, identified change sets.");
  }
  const rated = cases.flatMap((c) => (c.comparison ? [c.comparison] : []));
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const latency = cases.flatMap((c) => (c.usableMs === null ? [] : [c.usableMs])).sort((a, b) => a - b);
  const prompts = rated.map((c) => c.extraPrompts).sort((a, b) => a - b);
  const totals = (kind: "decisions" | "findings") => ({
    expected: sum(rated.map((c) => c[kind].expected)),
    matched: sum(rated.map((c) => c[kind].matched)),
    criticalMisses: sum(rated.map((c) => c[kind].criticalMisses.length)),
    extras: sum(rated.map((c) => c[kind].extras.length)),
  });
  return {
    scripted: true,
    providerCalls: 0,
    actualSpendMicros: 0,
    model: first.model,
    policy: first.policy,
    inputs: cases.map(({ caseId, signature, changeSet }) => ({ caseId, signature, changeSet })),
    cohort: first.cohort,
    cases: cases.length,
    usable: latency.length,
    adjudicated: rated.length,
    unscored: cases.filter((c) => !c.comparison).map(({ caseId, state }) => ({ caseId, state })),
    decisions: totals("decisions"),
    findings: totals("findings"),
    discoveries: sum(rated.map((c) => c.discoveries.length)),
    falseAlarms: sum(rated.map((c) => c.falseAlarms.length)),
    limitations: sum(rated.map((c) => c.limitations.length)),
    clean: rated.filter((c) => c.clean).length,
    cleanWithAlarms: rated.filter((c) => c.clean && c.falseAlarms.length).length,
    unchanged: sum(rated.map((c) => c.unchanged)),
    reopened: sum(rated.map((c) => c.reopened)),
    cosmetic: sum(rated.map((c) => c.cosmetic)),
    approvalLosses: sum(rated.map((c) => c.approvalLosses)),
    interventions: sum(rated.map((c) => c.interventions.length)),
    calls: sum(cases.map((c) => c.calls)),
    repairs: sum(cases.map((c) => c.repairs)),
    startedPasses: sum(cases.map((c) => c.calls - c.repairs)),
    hostComparisons: cases.filter((c) => c.hostComparison).length,
    validatedPasses: sum(cases.map((c) => c.validatedPasses)),
    overLimit: cases.filter((c) => c.overLimit).length,
    exhausted: cases.filter((c) => c.exhausted).length,
    replayMismatches: cases.filter((c) => c.replayMismatch).length,
    invalidAfterRepair: cases.filter((c) => c.invalidAfterRepair).length,
    reservedMicros: sum(cases.map((c) => c.reservedMicros)),
    simulatedMicros: cases.every((c) => c.simulatedMicros !== null) ? sum(cases.map((c) => c.simulatedMicros!)) : null,
    p95UsableMs: latency[Math.ceil(latency.length * 0.95) - 1] ?? null,
    medianExtraPrompts: prompts.length
      ? (prompts[Math.floor((prompts.length - 1) / 2)]! + prompts[Math.floor(prompts.length / 2)]!) / 2
      : null,
  };
}
