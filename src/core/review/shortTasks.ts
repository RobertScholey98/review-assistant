import type { AgentChoice, ChainN, ReviewId } from "../types";
import { digest } from "../decisions/ranges";
import { branchHead, commitsBetween, reportCommits } from "../coordination/checkout";
import { headingPrompt, checkHeadings, type Subject } from "../requests/headings";
import type { Job } from "../requests/journal";
import { reportPrompt, validateReport, type ReportInput } from "../requests/report";
import type { ReviewContext } from "./context";
import type { ReviewSettings } from "./settings";

type Repair = {
  assignment: number;
  run: string;
  chain: ChainN;
  source: string;
  input: ReportInput;
  head: string;
};

// Only correct the envelope of an existing report. A model may not move a
// quote, commit or outcome from one ID to another or fill in a missing claim.
function corrected(data: Repair, text: string) {
  const parsed = validateReport(text, data.input);
  // A wrapper can be corrected. A different attempt, contradictory rows
  // or a missing result cannot be repaired by choosing a subset of claims.
  const source = data.source;
  const original = validateReport(source.slice(source.indexOf("{"), source.lastIndexOf("}") + 1), data.input);
  if (original.errors.length) parsed.errors.push("The original report is ambiguous or incomplete. Inspect it directly.");
  for (const row of parsed.valid) {
    if (!original.valid.some((p) => p.key === row.key && digest(p) === digest(row)))
      parsed.errors.push(row.key + " must retain the complete original result.");
  }
  return parsed;
}

/** Scheduling optional text work never holds a checkout or a send. */
export class ShortTasks {
  readonly #ctx: ReviewContext;
  readonly #settings: Pick<ReviewSettings, "current" | "textAgent">;
  constructor(ctx: ReviewContext, settings: Pick<ReviewSettings, "current" | "textAgent">) {
    this.#ctx = ctx;
    this.#settings = settings;
  }

  #titles(id: ReviewId) {
    if (this.#ctx.recovery.disableHeadings) return null;
    const selected = this.#settings.current().settings.textProvider;
    return selected && selected !== "review" ? this.#settings.textAgent(id) : null;
  }

  #headings() {
    const { store } = this.#ctx;
    const rows = store.parts.eligibleHeadings();
    const id = rows[0]?.review;
    if (!id) return;
    const agent = this.#titles(id);
    if (!agent) return;
    const subjects = rows.filter((r) => r.review === id).map(({ chain, text }) => ({ chain, text }));
    store.transaction(() => {
      const job = store.readers.add(
        id,
        {
          role: "heading",
          version: 1,
          title: "Name discussions",
          data: subjects,
          message: headingPrompt(subjects),
          comparison: "independent",
          document: "independent",
          targets: digest(subjects),
          exclusions: ["private", "pending", "attachments", "peer", "code"],
        },
        agent,
        this.#ctx.at(),
      );
      for (const { chain } of subjects) store.parts.headingTask(id, chain, job);
    });
  }

  #version(review: ReviewId, keys: string[]) {
    return digest(keys.map((key) => this.#ctx.store.parts.get(review, key)?.expected));
  }

  async schedule() {
    const { store } = this.#ctx;
    if (this.#settings.current().settings.textProvider && this.#settings.current().settings.textProvider !== "review") this.#headings();
    const ledger = store.coordination.ledger;
    for (const row of ledger.pending()) {
      const review = row.review_id as ReviewId,
        id = Number(row.assignment),
        attempt = Number(row.attempt);
      const assignment = store.coordination.assignment(id),
        last = store.coordination.attempts(id).at(-1);
      if (!assignment || !last?.endedAt || last.n !== attempt || last.run !== row.run || store.review(review)?.settledAt !== null) continue;
      const head = String(row.head);
      const commits = await reportCommits(assignment.checkout, last.head, head).catch(() => null);
      if (this.#ctx.closed) break;
      if (!commits || ledger.previous(id, attempt)?.job != null || !store.review(review)) continue;
      const input = ledger.input(
        id,
        attempt,
        store.items(review).map((i) => i.id),
        commits.map((c) => c.sha),
      );
      const data: Repair = { assignment: id, run: last.run!, chain: row.chain_n as ChainN, source: String(row.raw), input, head };
      // A known attribution failure cannot be fixed by a reader. Avoid
      // dispatching a repair at all when the original facts are incomplete.
      const original = data.source.slice(data.source.indexOf("{"), data.source.lastIndexOf("}") + 1);
      if (validateReport(original, input).errors.length) {
        ledger.skipRepair(id, attempt);
        continue;
      }
      const message = reportPrompt(input, data.source, JSON.parse(String(row.errors_json)));
      const agent = JSON.parse(String(row.agent_json)) as AgentChoice;
      store.transaction(() => {
        const job = store.readers.add(
          review,
          {
            role: "report",
            version: 1,
            data,
            title: "Check writer report",
            message,
            comparison: head,
            document: digest(store.records.get(review, "settings", "documentVersion")),
            targets: this.#version(review, input.keys),
            exclusions: ["private", "unrelated commits", "session history", "repository"],
          },
          agent,
          this.#ctx.at(),
        );
        ledger.attach(id, attempt, job);
      });
    }
  }

  current(job: Job) {
    const { store } = this.#ctx,
      { review, task } = job;
    if (store.records.get(review, "settings", "ownership") === "peer" || store.review(review)?.settledAt !== null) return false;
    if (task.role === "heading") {
      const choice = this.#titles(review);
      return (
        !!choice &&
        digest({ ...choice, access: "read-only" }) === digest(job.budget.agent) &&
        (task.data as Subject[]).some((s) => !store.parts.heading(review, s.chain))
      );
    }
    const { assignment, run, input } = task.data as Repair;
    const last = store.coordination.attempts(assignment).at(-1);
    return (
      !!last?.endedAt &&
      last.n === input.attempt &&
      last.run === run &&
      store.coordination.ledger.previous(assignment, last.n)?.job === job.id &&
      task.targets === this.#version(review, input.keys) &&
      task.document === digest(store.records.get(review, "settings", "documentVersion"))
    );
  }

  errors(job: Job, text: string) {
    const { task } = job;
    if (task.role === "heading") {
      const errors: string[] = [];
      checkHeadings(text, task.data as Subject[], errors);
      return errors;
    }
    return corrected(task.data as Repair, text).errors;
  }

  async finish(job: Job) {
    const { store } = this.#ctx;
    const { review, task, result } = job;
    if (job.state !== "answered" || !result) return;
    if (task.role === "heading") {
      const titles = checkHeadings(result, task.data as Subject[]);
      if (!titles) return;
      store.transaction(() => {
        if (store.readers.set(job, "applied", this.#ctx.at(), null, result))
          for (const row of titles) store.parts.title(review, row.chain as ChainN, row.heading, false);
      });
      this.#ctx.changed(review);
      return;
    }
    const data = task.data as Repair;
    const { assignment, input, source, head, chain, run } = data;
    const a = store.coordination.assignment(assignment);
    const commits = a?.sentHead ? await commitsBetween(a.checkout, a.sentHead, head).catch(() => null) : null;
    if (this.#ctx.closed || !a) return;
    const current = await branchHead(a.checkout, a.branch).catch(() => null);
    if (this.#ctx.closed) return;
    store.transaction(() => {
      const eligible = store.coordination.ledger.input(assignment, input.attempt, input.items, input.commits);
      if (current !== head || !commits || digest(eligible) !== digest(input) || !this.current(job)) {
        store.readers.set(job, "stale", this.#ctx.at(), "The original attempt or its evidence changed.");
        return;
      }
      const repaired = corrected(data, result);
      if (repaired.errors.length || !store.readers.set(job, "applied", this.#ctx.at(), null, result)) return;
      const submission = {
        review,
        assignment,
        attempt: input.attempt,
        run,
        chain,
        raw: source,
        head,
        agent: job.budget.agent,
        ...repaired,
      };
      store.coordination.ledger.save(submission, null, this.#ctx.at(), true);
      store.coordination.reported(submission, null);
      store.coordination.reconcile(assignment, commits, new Set());
    });
    this.#ctx.changed(review);
  }
}
