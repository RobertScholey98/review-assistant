import type { AgentRuntime } from "../agentRuntime";
import { digest } from "../decisions/ranges";
import { scopeOf } from "../decisions/scope";
import { fingerprint } from "../git";
import { holdsKey } from "../learning/sourceRules";
import { READER_INPUT_LIMIT, type Job, type Task } from "../requests/journal";
import type { ReviewContext } from "../review/context";
import { Reader } from "../review/reader";
import type { AgentChoice, ReviewId, ThreadId } from "../types";
import { findings, prompt, validate, type Accounts, type Comparison, type Finding, type Inventory } from "./contract";
import { permitted, snapshot, type Snapshot } from "./evidence";

import { origins } from "./origin";

const version = 4;
export type ScriptedRuntime = Pick<AgentRuntime, "start" | "answer" | "status"> & {
  readonly scripted: true;
  /** Throw to roll back the claim. This runs in the journal transaction. */
  reserve?(job: Job, message: string): void;
};
type Policy = { scope?: string; agent: AgentChoice; paths: readonly string[]; corrections?: 0 | 1 | 2 };
export type ObservationRecord = {
  first: number;
  reused?: number;
  unchecked?: string;
  second?: number;
  previous?: number;
  waiting?: number;
  stopped?: "stale" | "cancelled";
  findings?: Finding[];
};

function isolated(runtime: ScriptedRuntime) {
  return {
    start(_review: ReviewId, { cwd, title, message, agent }: Parameters<AgentRuntime["start"]>[0]) {
      if (!runtime.scripted || agent?.access !== "read-only") throw Error("Observation requires a scripted reader.");
      return runtime.start({ agent, cwd, title, message, worktree: null });
    },
    async result(_review: ReviewId, thread: ThreadId, run?: string) {
      const wrong = { kind: "failed" as const, error: "No matching assessment run." };
      if (!run) return wrong;
      const status = await runtime.status(thread);
      if (status.kind === "unreachable") return null;
      if (status.kind === "gone" || status.status.latestRunId !== run) return wrong;
      if (status.status.activeRunId || status.status.pending || status.status.background) return null;
      const answer = await runtime.answer(thread, run);
      const check = await runtime.status(thread);
      if (check.kind === "unreachable") return null;
      if (
        check.kind !== "ok" ||
        check.status.latestRunId !== run ||
        check.status.activeRunId ||
        check.status.pending ||
        check.status.background
      )
        return wrong;
      return answer.ok ? answer.data : answer.error.code === "not_found" ? wrong : null;
    },
  };
}

// Explicit offline entry point. No constructor, startup scan, timer, session
// registration or event subscription in Reviews. Only step the named review.
export class Observation {
  readonly #ctx: ReviewContext;
  readonly #runtime: ScriptedRuntime;
  readonly #reader: Reader;
  readonly #policy: Policy;
  readonly #busy = new Set<ReviewId>();
  constructor(ctx: ReviewContext, runtime: ScriptedRuntime, policy: Policy) {
    if (!runtime.scripted || ![0, 1, 2].includes(policy.corrections ?? 2))
      throw Error("Expected a scripted reader with at most two corrections.");
    this.#ctx = ctx;
    this.#runtime = runtime;
    this.#policy = {
      scope: policy.scope,
      corrections: policy.corrections ?? 2,
      agent: { ...policy.agent, access: "read-only" },
      paths: [...new Set(policy.paths.filter(permitted))].sort(),
    };
    this.#reader = new Reader(ctx, isolated(runtime), {
      current: (job) => this.#matches(job),
      verify: (job) => this.#fresh(job),
      starting: (job, message) => {
        runtime.reserve?.(job, message);
        ctx.store.records.set(job.review, "observationInput", job.id + "/" + (job.n + 1), {
          digest: digest(message),
          characters: message.length,
          correction: job.n ? message.slice(job.task.message.length) : undefined,
        });
      },
      errors: (job, text) => validate(job.task.data as Snapshot | Accounts, text),
      finish: (job) => this.#finish(job),
    });
  }

  record(id: ReviewId) {
    return this.#ctx.store.records.get(id, "observation", "current");
  }
  #save(id: ReviewId, record: ObservationRecord) {
    this.#ctx.store.records.set(id, "observation", "current", record);
    this.#ctx.store.records.set(id, "observation", String(record.first), record);
    if (record.findings) this.#ctx.store.records.set(id, "observation", "last", record);
  }
  #basis(id: ReviewId) {
    const { store } = this.#ctx;
    const found = this.#ctx.found(id);
    if (!found || found.review.settledAt !== null || store.records.get(id, "settings", "ownership") === "peer") return;
    const requests = store.parts.deliveredWords(id);
    const keys = new Set(requests.map((r) => r.key));
    // Reuse a validated inventory only inside the same authority and
    // policy, and only if the entire first prompt is byte-identical.
    const targets = digest([
      this.#policy,
      requests,
      found.project.repoPath,
      found.review.id,
      store.records.get(id, "settings", "authorityEpoch"),
    ]);
    const history = store.parts.observationHistory(id);
    const edits = store.records.all(id, "edits");
    const document = digest([
      store.parts
        .all(id)
        .filter((p) => keys.has(p.key))
        .map((p) => p.expected),
      history,
      [...edits],
      found,
      store.records.get(id, "settings", "documentVersion"),
      store.records.get(id, "settings", "decisionVersion"),
      store.records.get(id, "settings", "authorityEpoch"),
      store.decisions.version(id),
      store.items(id),
    ]);
    return { repo: found.project.repoPath, review: found.review, targets, document, requests, history, edits };
  }
  #matches(job: Job) {
    const { review, task } = job,
      record = this.record(review);
    if (!record || record.stopped || record.findings || (record.second ?? record.first) !== job.id || task.version !== version)
      return false;
    const basis = this.#basis(review);
    return (
      !!basis &&
      job.budget.attempts === 1 + (this.#policy.corrections ?? 2) &&
      task.document === basis.document &&
      task.targets === basis.targets &&
      digest(job.budget.agent) === digest(this.#policy.agent)
    );
  }
  async #fresh(job: Job) {
    const found = this.#ctx.found(job.review);
    if (!found) return false;
    const git = await this.#ctx.git.state(found.project.repoPath, found.review.base, found.review.tip);
    return git.kind === "ok" && digest(git) === job.task.comparison;
  }
  #add(id: ReviewId, data: Snapshot | Accounts, stamp: Pick<Task, "comparison" | "targets" | "document" | "predecessor">) {
    const { store } = this.#ctx;
    const compare = "inventory" in data;
    const message = prompt(data);
    const withheld = holdsKey(Buffer.from(message));
    const tooLarge = message.length > READER_INPUT_LIMIT - 4096;
    const job = store.readers.add(
      id,
      {
        ...stamp,
        sourcePaths: this.#policy.paths,
        role: compare ? "comparison" : "inventory",
        version,
        title: compare ? "Compare independent findings" : "Read changes independently",
        exclusions: [
          "private",
          "pending",
          "checkout",
          "attachments",
          "peer",
          "instructions",
          ...(!compare ? ["reports", "explanations", "headings"] : []),
        ],
        data: tooLarge || withheld ? { omitted: digest(data) } : data,
        message: tooLarge || withheld ? "" : message,
      },
      this.#policy.agent,
      this.#ctx.at(),
      this.#policy.corrections,
    );
    if (tooLarge || withheld) {
      const queued = store.readers.get(job)!;
      if (queued.state === "queued")
        store.readers.set(
          queued,
          "failed",
          this.#ctx.at(),
          withheld
            ? "Potential key material in assessment input. Inspect directly."
            : "Input exceeds the assessment budget. Inspect directly.",
        );
    }
    return job;
  }
  /** Only a completed response that exhausted structural repairs is eligible.
   * An interrupted or unacknowledged start is never a retry signal. */
  retryComparison(id: ReviewId, failed: number) {
    return this.#queue(id, failed);
  }
  queue(id: ReviewId, authorise?: (pin: string, changeSet: string) => void) {
    return this.#queue(id, undefined, authorise);
  }
  async preview(id: ReviewId) {
    const prepared = await this.#prepare(id);
    if (!prepared) return;
    const { data, pin } = prepared;
    return { pin, git: data.git, requests: data.requests.length, files: data.files.map((f) => f.path), limitations: data.limitations };
  }
  async #prepare(id: ReviewId) {
    const ctx = this.#ctx,
      { store } = ctx;
    if (ctx.closed || ctx.recovery.pauseRequests) return;
    const basis = this.#basis(id);
    if (!basis) return;
    const { repo, review, requests, document, targets } = basis;
    const git = await ctx.git.state(repo, review.base, review.tip);
    if (git.kind !== "ok") throw Error("No current Git comparison. Assessment unavailable.");
    const { data, changeSet } = await snapshot(ctx.git, repo, git, this.#policy.paths, requests);
    const comparison = digest(git);
    if (ctx.closed || comparison !== digest(await ctx.git.state(repo, review.base, review.tip)) || ctx.closed) return;
    return { data, changeSet, comparison, document, targets, pin: digest([id, version, document, targets, data]) };
  }
  /** Recheck Git and source before sealing labels, then check the document
   * again under the same write lock as the seal. No new reader is queued. */
  async withCurrentPin(id: ReviewId, apply: (pin: string) => void) {
    const prepared = await this.#prepare(id);
    if (!prepared || this.#ctx.closed) throw Error("Snapshot unavailable");
    this.#ctx.store.transaction(() => {
      const current = this.#basis(id);
      if (!current || prepared.document !== current.document || prepared.targets !== current.targets) throw Error("Snapshot changed");
      apply(prepared.pin);
    });
  }
  async #queue(id: ReviewId, retry?: number, authorise?: (pin: string, changeSet: string) => void) {
    const ctx = this.#ctx,
      { store } = ctx;
    const prepared = await this.#prepare(id);
    if (!prepared || ctx.closed) return;
    const { data, comparison, document, targets, pin } = prepared;
    return store.transaction(() => {
      const current = this.#basis(id);
      if (!current || document !== current.document || targets !== current.targets) return;
      authorise?.(pin, prepared.changeSet);
      const old = this.record(id);
      const inventory = old && store.readers.get(old.first);
      const task = inventory?.task;
      const latest = old && store.readers.get(old.second ?? old.first);
      const same = task?.version === version && task.comparison === comparison && task.targets === targets && task.document === document;
      if (retry !== undefined) {
        if (
          !same ||
          inventory?.task.message !== prompt(data) ||
          !old ||
          old.stopped ||
          old.second !== retry ||
          latest?.state !== "failed" ||
          latest.n !== latest.budget.attempts ||
          !latest.errors.length ||
          inventory?.state !== "applied"
        )
          return;
        const second = this.#add(id, latest.task.data as Accounts, { comparison, targets, document, predecessor: retry });
        this.#save(id, { ...old, second, unchecked: undefined });
        return second;
      }
      if (old && same && old.stopped !== "stale" && latest?.state !== "stale") {
        if (old.stopped || latest?.state === "lost" || latest?.state === "failed") return;
        // Transient blob reads may recover without a ref or document change.
        if (!old.findings || task.message === prompt(data)) return old.first;
      }
      // A→B→A needs its own receipt. A stale job cannot be resumed and a
      // completed reading may now have a different predecessor for reverts.
      const waiting = old ? this.#stop(id, old, "stale") : undefined;
      const previous = store.records.get(id, "observation", "last")?.first;
      const first = this.#add(id, data, { comparison, targets, document, predecessor: old?.first });
      const queued = store.readers.get(first)!;
      const reuse =
        inventory?.state === "applied" &&
        inventory.result &&
        task?.version === version &&
        task.targets === targets &&
        task.comparison === comparison &&
        task.message === queued.task.message &&
        queued.state === "queued" &&
        store.readers.set(queued, "applied", ctx.at(), null, inventory.result);
      this.#save(id, { first, previous, waiting, reused: reuse ? (old?.reused ?? inventory.id) : undefined });
      return first;
    });
  }

  #stop(id: ReviewId, record: ObservationRecord, state: "stale" | "cancelled") {
    if (record.findings || record.stopped) return record.waiting;
    const { store } = this.#ctx;
    const job = store.readers.get(record.second ?? record.first)!;
    if (!["applied", "lost", "failed", "stale", "cancelled"].includes(job.state)) store.readers.set(job, state, this.#ctx.at());
    // Polling after restart can mark a claimed start stale before its
    // missing acknowledgement is diagnosed. The attempt still counts.
    const waiting = ["starting", "running", "lost"].includes(job.state) || (job.state === "stale" && job.n > 0) ? job.id : record.waiting;
    this.#save(id, { ...record, stopped: state, waiting });
    return waiting;
  }
  cancel(id: ReviewId, onCancel?: () => void) {
    this.#ctx.store.transaction(() => {
      onCancel?.();
      const record = this.record(id);
      if (record) this.#stop(id, record, "cancelled");
    });
  }

  async #compare(job: Job) {
    // Load the committed inventory before projecting *any* author text.
    const ctx = this.#ctx,
      { store } = ctx,
      { review: id } = job;
    const data = job.task.data as Snapshot;
    const inventory = JSON.parse(job.result!) as Inventory;
    const basis = this.#basis(id);
    if (!basis) {
      ctx.store.transaction(() => {
        const current = this.record(id);
        if (current?.first === job.id) this.#stop(id, current, "stale");
      });
      return;
    }
    if (!this.#matches(job)) {
      store.transaction(() => {
        const current = this.record(id);
        if (current?.first === job.id && !current.second) this.#stop(id, current, "stale");
      });
      return;
    }
    const attribution = await origins(ctx.git, basis.repo, data, inventory, basis.history, basis.edits);
    if (ctx.closed) return;
    const blobs = await ctx.git.blobs(basis.repo, data.git.tipSha);
    if (ctx.closed) return;
    const fresh = await this.#fresh(job);
    if (ctx.closed) return;
    return store.transaction(() => {
      const record = this.record(id);
      if (!record || record.first !== job.id || record.second || record.stopped || record.findings) return;
      if (!fresh || !this.#matches(job)) {
        this.#stop(id, record, "stale");
        return;
      }
      const limitations: string[] = [];
      const included = new Set(data.files.map((f) => f.path));
      const items: Accounts["items"] = [];
      let excluded = false;
      for (const row of store.items(id)) {
        const content = store.content(id, row.id, row.revision);
        if (!content || content.files.some((p) => !included.has(p)) || content.excerpts.some((e) => !included.has(e.file))) {
          excluded = true;
          limitations.push("A review item is outside permitted evidence.");
          continue;
        }
        const { title, summary, files, excerpts } = content;
        const approved = store.decisions.item(id, row.id);
        if (!row.describedRev || row.describedRev !== fingerprint(files, blobs))
          limitations.push(row.id + " has a stale or unverified description.");
        items.push({
          id: row.id,
          revision: row.revision,
          describedRev: row.describedRev,
          title,
          summary,
          files,
          excerpts,
          scope: scopeOf(content),
          approved: approved?.approved
            ? { revision: approved.revision, scope: approved.scope, tip: approved.comparison.tipSha }
            : undefined,
        });
      }
      const reports = data.requests.flatMap((r) => {
        const report = r.message === null ? undefined : store.parts.get(id, r.key)?.report;
        if (report) {
          if (!report.reply) limitations.push("Unconfirmed report for " + r.key);
          return [report];
        }
        limitations.push("No structured report for " + r.key);
        return [];
      });
      let prior: Accounts["prior"];
      if (record.previous) {
        const last = store.records.get(id, "observation", String(record.previous));
        if (last?.second) {
          const priorData = store.readers.get(last.second)?.task.data as Accounts;
          // A scope reduction or withdrawal must not reintroduce old text.
          if (
            priorData.snapshot.requests.every((r) => data.requests.some((n) => n.key === r.key && n.message === r.message)) &&
            priorData.snapshot.files.every((f) => included.has(f.path)) &&
            priorData.items.every(
              (i) => i.files.every((p) => this.#policy.paths.includes(p)) && i.excerpts.every((e) => this.#policy.paths.includes(e.file)),
            )
          ) {
            prior = {
              git: priorData.snapshot.git,
              inventory: priorData.inventory,
              items: priorData.items.map(({ id, scope }) => ({ id, scope })),
            };
            if (prior.git.baseSha !== data.git.baseSha)
              limitations.push("The base changed since the previous assessment. Recheck earlier evidence.");
          } else limitations.push("Previous assessment is outside current scope.");
        }
      }
      const accounts: Accounts = { snapshot: data, inventory, origins: attribution, items, reports, prior, limitations };
      const { comparison, targets, document } = job.task;
      const second = this.#add(id, accounts, { comparison, targets, document, predecessor: job.id });
      const next = { ...record, second };
      this.#save(id, next);
      const queued = store.readers.get(second)!;
      if (!items.length && !reports.length && !prior && queued.state === "queued") {
        const result: Comparison = {
          effects: inventory.effects.map((e) => ({
            id: e.id,
            items: [],
            state: e.kind === "support" ? "support" : excluded ? "uncertain" : "missing",
            reason: excluded ? "Some review items were withheld." : "No corresponding review item.",
          })),
          items: [],
          reports: [],
        };
        store.readers.set(queued, "applied", ctx.at(), null, JSON.stringify(result));
        this.#save(id, { ...next, findings: findings(accounts, result) });
      }
      return second;
    });
  }

  async #finish(job: Job) {
    if (job.state === "failed" || job.state === "lost") {
      this.#ctx.store.transaction(() => {
        const record = this.record(job.review);
        if (record && !record.stopped && !record.unchecked && (record.second ?? record.first) === job.id)
          this.#save(job.review, {
            ...record,
            unchecked: job.state === "lost" ? "Delivery uncertain. Inspect directly." : "No valid result. Inspect directly.",
          });
      });
      return;
    }
    if (job.state !== "answered") return;
    const ctx = this.#ctx,
      { store } = ctx;
    const fresh = await this.#fresh(job);
    if (ctx.closed) return;
    store.transaction(() => {
      if (!fresh || !this.#matches(job)) {
        store.readers.set(job, "stale", ctx.at(), "Assessment inputs changed.");
        return;
      }
      if (!store.readers.set(job, "applied", ctx.at(), null, job.result)) return;
      if (job.task.role === "comparison") {
        const result: Comparison = JSON.parse(job.result!);
        this.#save(job.review, { ...this.record(job.review)!, findings: findings(job.task.data as Accounts, result) });
      }
    });
  }

  async poll(id: ReviewId) {
    const ctx = this.#ctx;
    if (ctx.closed || ctx.recovery.pauseRequests || this.#busy.has(id)) return;
    this.#busy.add(id);
    try {
      const record = this.record(id);
      if (!record || record.stopped || record.findings) return;
      if (record.waiting) {
        const old = ctx.store.readers.get(record.waiting);
        if (!old?.thread) return;
        const status = await this.#runtime.status(old.thread);
        if (
          ctx.closed ||
          status.kind === "unreachable" ||
          (status.kind === "ok" && (status.status.activeRunId || status.status.pending || status.status.background))
        )
          return;
        const drained = ctx.store.transaction(() => {
          const current = this.record(id);
          if (current?.first !== record.first || current.stopped || current.waiting !== record.waiting) return false;
          this.#save(id, { ...current, waiting: undefined });
          return true;
        });
        if (!drained) return;
      }
      const job = ctx.store.readers.get(record.second ?? record.first);
      if (!job) return;
      if (job.state === "applied" && !record.second) {
        const second = await this.#compare(job);
        if (second) await this.#reader.step(second);
      } else await this.#reader.step(job.id);
    } finally {
      this.#busy.delete(id);
    }
  }

  close() {
    return this.#reader.close();
  }
}
