import { randomUUID } from "node:crypto";
import { digest } from "../decisions/ranges";
import { holdsKey } from "../learning/sourceRules";
import type { ReviewContext } from "../review/context";
import { unread } from "../sync/operations";
import { fail, ok, type Result, type ReviewId } from "../types";
import { changes, permitted, snapshot, type Snapshot } from "./evidence";
import { readGuide } from "./experiment";
import { prepareReading, replay, type Receipt, type Receipts } from "./lab/workflow";
import type {
  AdvisoryAction,
  AdvisoryEntry,
  AdvisoryReport,
  AdvisoryRun,
  AdvisoryService,
  AdvisoryView,
  Assessor,
} from "./advisoryTypes";

type Job = ReturnType<typeof prepareReading>;
type Reading = ReturnType<typeof replay>;
export type AdvisoryRecord = AdvisoryRun & { basis: string; comparison: string; owner: number; pending: boolean };
export class AdvisoryError extends Error {}
export type ReadOnlyAssessor = (input: {
  job: Job;
  model: Assessor;
  signal: AbortSignal;
  beforeSend: () => Promise<void>;
}) => Promise<Receipt>;

function report(data: Snapshot, r: Reading): AdvisoryReport {
  const citations = new Map<string, AdvisoryEntry["files"][number]>();
  for (const file of data.files) {
    const path = file.path;
    if (file.metadata) citations.set(file.metadata.id, { path, location: "file change" });
    if (file.source) citations.set(file.source.id, { path, location: "source" });
    for (const b of file.blocks) {
      const span = b.after ?? b.before;
      const location = span
        ? (b.after ? "" : "before ") + span.first + (span.first === span.last ? "" : "–" + span.last)
        : "diff";
      citations.set(b.id, { path, location });
    }
  }
  const files = (ids: string[]) => ids.flatMap((id) => citations.get(id) ?? []);
  const reference = (id: string) => {
    const item = r.claims.find((c) => c.id === id);
    return item ? id + " · " + item.guide.title + " — " + item.guide.summary : id;
  };
  const edits = new Map(r.ledger.observations.map((x) => [x.subject, x]));
  const warnings = r.shown.map((w) => ({
    slot: w.slot,
    title: "Warning " + w.slot,
    reason: w.reason,
    files: files(w.evidence),
    references: w.subjects.map((s) => {
      const row = edits.get(s);
      return row && "change" in row ? row.change : reference(s.slice("claim/".length));
    }),
  }));
  const part = (p: Reading["ledger"]["gaps"][number]) => ({
    title: p.change,
    reason: p.reason,
    files: files(p.evidence),
    references: p.items.map(reference),
  });
  return {
    warnings,
    gaps: r.ledger.gaps.map(part),
    claims: r.claims.flatMap((c) =>
      c.verdict?.state === "supported"
        ? []
        : [
            {
              title: reference(c.id),
              reason: c.verdict?.reason ?? "Guide claim unverified.",
              files: files(c.verdict?.evidence ?? []),
            },
          ],
    ),
    unchecked: [
      ...r.first.unread.map((id) => ({
        title: "Unread change",
        reason: "The independent reading could not be verified.",
        files: files([id]),
      })),
      ...r.first.reading.unchecked.map((x) => ({ title: "Unchecked change", reason: x.reason, files: files([x.id]) })),
      ...r.ledger.unchecked.map(part),
      ...r.ledger.unverified.map((x) => ({ title: "Unverified observation", reason: x.reason, files: files(x.evidence) })),
    ],
    links: r.ledger.links.map(part),
    limitations: [
      ...data.limitations,
      ...r.issues.filter((issue) => !issue.startsWith("Unverified effect ") && !issue.startsWith("Unverified guide claim ")),
    ],
  };
}

// Only the RC creates this service. No session registration, review events,
// checkout access, automatic resumption or writer permissions.
export class Advisory implements AdvisoryService {
  readonly #ctx: ReviewContext;
  readonly #assess: ReadOnlyAssessor;
  readonly #active = new Map<ReviewId, AbortController>();
  readonly #plans = new Map<ReviewId, { token: string; pin: string }>();
  constructor(ctx: ReviewContext, assess: ReadOnlyAssessor) {
    this.#ctx = ctx;
    this.#assess = assess;
  }

  #record(id: ReviewId) {
    return this.#ctx.store.records.get(id, "advisory", "current");
  }
  #save(id: ReviewId, record: AdvisoryRecord) {
    this.#ctx.store.records.set(id, "advisory", "current", record);
  }
  #basis(id: ReviewId) {
    if (this.#ctx.closed) return;
    const found = this.#ctx.found(id);
    const { store } = this.#ctx;
    if (!found || found.review.settledAt !== null || store.records.get(id, "settings", "ownership") === "peer") return;
    const { review, project } = found;
    // Reading progress, approvals, messages and writer state do not participate.
    const basis = digest([
      id,
      review.createdAt,
      project.repoPath,
      review.base,
      review.tip,
      store.records.get(id, "settings", "authorityEpoch"),
      store.records.get(id, "settings", "documentVersion"),
      store.items(id).map((row) => [row.id, row.revision]),
    ]);
    return { basis, review, repo: project.repoPath };
  }
  async #current(id: ReviewId, run: { basis: string; comparison: string }) {
    const b = this.#basis(id);
    if (!b || b.basis !== run.basis) return false;
    const state = await this.#ctx.git.state(b.repo, b.review.base, b.review.tip);
    return digest(state) === run.comparison && this.#basis(id)?.basis === run.basis;
  }
  async #prepare(id: ReviewId, model: Assessor) {
    const b = this.#basis(id);
    if (!b || this.#ctx.recovery.pauseRequests)
      throw new AdvisoryError("Advisory is unavailable for this review or requests are paused.");
    const { git, store } = this.#ctx;
    const state = await git.state(b.repo, b.review.base, b.review.tip);
    if (state.kind !== "ok") throw new AdvisoryError("Restore the Git comparison before checking the guide.");
    const files = await git.changes(b.repo, state.mergeBase, state.tipSha);
    const paths = files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path]));
    const { data } = await snapshot(git, b.repo, state, paths, [], "windows");
    const stamp = { basis: b.basis, comparison: digest(state) };
    if (!(await this.#current(id, stamp))) throw new AdvisoryError("The comparison changed. Preview again.");
    const rows = store.items(id);
    if (!rows.length || rows.length > 40 || !changes(data).length)
      throw new AdvisoryError("Advisory needs 1–40 published items and at least one readable source change.");
    const byPath = new Map(data.files.map((f) => [f.path, f]));
    const items = rows.map((row, i) => {
      const c = store.content(id, row.id, row.revision);
      const invalid = new AdvisoryError(
        "Guide item " +
          (i + 1) +
          " needs a permitted file with readable changes, 1–100 changed blocks or metadata entries, a title up to 100 characters and a summary up to 600 characters. No items were sent.",
      );
      if (!c) throw invalid;
      const named = new Set([...c.files, ...c.excerpts.map((e) => e.file)]);
      if (
        [...named].some(
          (p) => !permitted(p) || (paths.includes(p) && !byPath.has(p) && !files.some((f) => f.from === p && byPath.has(f.path))),
        )
      )
        throw invalid;
      const evidence = files
        .filter((f) => named.has(f.path) || (!!f.from && named.has(f.from)))
        .flatMap((f) => {
          const entry = byPath.get(f.path);
          return entry ? changes({ ...data, files: [entry] }) : [];
        });
      const item = { title: c.title, summary: c.summary, evidence };
      try {
        readGuide(data, JSON.stringify({ items: [item] }));
      } catch {
        throw invalid;
      }
      return item;
    });
    const guide = JSON.stringify({ items });
    if (holdsKey(Buffer.from(guide)) || guide.length > 65536 || JSON.stringify(data).length + guide.length > 112000 - 4096)
      throw new AdvisoryError("The guide exceeds the input limit or contains possible key material.");
    try {
      prepareReading(data);
      readGuide(data, guide);
    } catch {
      throw new AdvisoryError("The source or guide could not be safely prepared. No data was sent.");
    }
    const pin = digest([stamp, data, guide, model, this.#record(id)?.id]);
    return { data, guide, stamp, pin, items };
  }

  /**
   * A stop is stored before the run is read for the answer. Once it is, the stop is made whatever the reading does, so
   * a reading that fails answers that it was done, never as the stop's own failure.
   */
  async handle(id: ReviewId, action: AdvisoryAction): Promise<Result<AdvisoryView>> {
    const made = { stop: false };
    const answer = await this.#handle(id, action, made);
    if (answer.ok || !made.stop || this.#ctx.closed) return answer;
    this.#ctx.log(`review ${id}: an assessment was stopped, and it couldn't be read afterwards: ${answer.error.message}`);
    return unread("state");
  }

  async #handle(id: ReviewId, action: AdvisoryAction, made: { stop: boolean }): Promise<Result<AdvisoryView>> {
    const ctx = this.#ctx;
    try {
      if (!this.#basis(id)) return fail("invalid_action", "Advisory is available on your open reviews only.");
      if (action.kind === "preview" || action.kind === "start") {
        const { model } = action;
        const prepared = await this.#prepare(id, model);
        const { data, stamp, pin, items } = prepared;
        if (action.kind === "preview") {
          const token = randomUUID();
          this.#plans.set(id, { token, pin });
          return ok({
            preview: {
              token,
              model,
              tip: data.git.tipSha,
              base: data.git.mergeBase,
              files: data.files.map((f) => ({
                path: f.path,
                patch: f.patch,
                source: f.source?.text,
                metadata: f.metadata?.changes,
              })),
              guide: items.map(({ title, summary }) => ({ title, summary })),
              limitations: data.limitations,
            },
          });
        }
        const plan = this.#plans.get(id);
        if (!plan || plan.token !== action.token || plan.pin !== pin)
          return fail("invalid_action", "Preview expired or changed. Check the scope again.");
        this.#plans.delete(id);
        const controller = new AbortController();
        const record: AdvisoryRecord = {
          ...stamp,
          id: randomUUID(),
          owner: process.pid,
          pending: false,
          at: ctx.at(),
          model,
          tip: data.git.tipSha,
          starts: 0,
          stage: "inventory",
          state: "running",
          disagreed: [],
        };
        ctx.store.transaction(() => {
          if (this.#basis(id)?.basis !== stamp.basis || this.#record(id)?.state === "running" || this.#active.size)
            throw new AdvisoryError("An assessment is already running or the guide has changed. Refresh before trying again.");
          this.#save(id, record);
        });
        this.#active.set(id, controller);
        ctx.track(this.#drive(id, record, data, prepared.guide, controller));
        return ok({ run: this.#public(record) });
      }
      if (action.kind === "stop") {
        ctx.store.transaction(() => {
          const r = this.#record(id);
          if (!r || r.id !== action.run || r.state !== "running")
            throw new AdvisoryError("This assessment is no longer running.");
          this.#save(id, {
            ...r,
            state: "stopped",
            report: undefined,
            reason: "Stopped. Requests already sent may count towards usage.",
          });
        });
        made.stop = true;
        this.#active.get(id)?.abort();
      }
      const saved = this.#record(id);
      if (!saved) return ok({});
      const current = await this.#current(id, saved);
      if (ctx.closed) return fail("unavailable", "Review closed.");
      return ctx.store.transaction(() => {
        const r = this.#record(id);
        if (!r || r.id !== saved.id) return fail("invalid_action", "The assessment changed. Refresh it.");
        if (!current || this.#basis(id)?.basis !== r.basis) {
          if (r.state === "running") this.#stale(id, r);
          return ok({
            run: this.#public({
              ...r,
              state: "stale",
              report: undefined,
              reason: "The guide or comparison changed. Preview again for a new assessment.",
            }),
          });
        }
        if (r.state === "running" && !this.#active.has(id) && !alive(r.owner)) {
          r.state = "interrupted";
          r.reason = "Interrupted. An earlier request may have been sent. Nothing was retried.";
          this.#save(id, r);
        }
        if (action.kind === "disagree") {
          if (r.id !== action.run || r.state === "running" || !r.report?.warnings.some((w) => w.slot === action.slot))
            return fail("invalid_action", "That warning is no longer available.");
          const set = new Set(r.disagreed);
          if (action.value) set.add(action.slot);
          else set.delete(action.slot);
          r.disagreed = [...set];
          this.#save(id, r);
        }
        return ok({ run: this.#public(r) });
      });
    } catch (e) {
      return fail(
        "invalid_action",
        e instanceof AdvisoryError
          ? e.message
          : "Could not check the saved assessment and Git comparison. Refresh before trying again.",
      );
    }
  }
  #public(r: AdvisoryRecord): AdvisoryRun {
    const { basis, comparison, owner, pending, ...view } = r;
    return view;
  }
  #stale(id: ReviewId, r: AdvisoryRecord) {
    this.#save(id, { ...r, state: "stale", report: undefined, reason: "The guide or comparison changed. Preview again." });
    this.#active.get(id)?.abort();
  }
  async #drive(id: ReviewId, run: AdvisoryRecord, data: Snapshot, guide: string, controller: AbortController) {
    const { signal } = controller;
    const ctx = this.#ctx;
    const receipts: Receipts = {};
    const change = (save: (r: AdvisoryRecord) => void) => {
      signal.throwIfAborted();
      if (ctx.closed) throw Error();
      ctx.store.transaction(() => {
        const r = this.#record(id);
        if (!r || r.id !== run.id || r.state !== "running") throw Error();
        if (this.#basis(id)?.basis !== run.basis) {
          this.#stale(id, r);
          return;
        }
        save(r);
        this.#save(id, r);
      });
      signal.throwIfAborted();
    };
    const fresh = async () => {
      signal.throwIfAborted();
      if (!(await this.#current(id, run))) {
        change((r) => {
          r.state = "stale";
          r.report = undefined;
          r.reason = "The comparison changed. Preview again.";
        });
        throw Error();
      }
    };
    try {
      let job: Job | undefined = prepareReading(data);
      while (job) {
        const step: Job = job;
        const answer = await this.#assess({
          job: step,
          model: run.model,
          signal,
          beforeSend: async () => {
            await fresh();
            change((r) => {
              if (r.pending || r.stage !== step.stage || r.starts >= 3 || ctx.recovery.pauseRequests)
                throw new AdvisoryError("Assessment paused or start limit reached.");
              r.pending = true;
              r.starts++;
            });
          },
        });
        await fresh();
        receipts[step.stage] = answer;
        const result = replay(data, guide, receipts);
        const next = result.next;
        change((r) => {
          if (!r.pending || r.stage !== step.stage) throw Error();
          r.pending = false;
          r.report = report(data, result);
          if (next) r.stage = next.stage;
          else r.state = result.run === "unavailable" ? "failed" : result.run;
        });
        job = next;
      }
    } catch (e) {
      try {
        change((r) => {
          r.state = r.report ? "partial" : "failed";
          r.reason =
            e instanceof AdvisoryError
              ? e.message
              : r.pending
                ? "The reply could not be confirmed. Usage may count. Nothing was retried."
                : "Claude could not start. Check the local Claude installation and subscription.";
        });
      } catch {
        /* A stopped, deleted or superseded assessment cannot accept a late reply. */
      }
    } finally {
      this.#active.delete(id);
    }
  }
  close() {
    for (const [id, controller] of this.#active) {
      try {
        this.#ctx.store.transaction(() => {
          const r = this.#record(id);
          if (r?.state === "running" && r.owner === process.pid)
            this.#save(id, {
              ...r,
              state: "interrupted",
              reason: "Interrupted. An earlier request may have been sent. Nothing was retried.",
            });
        });
      } catch {
        /* A process crash leaves the durable start for inspection. */
      }
      controller.abort();
    }
    this.#plans.clear();
  }
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
