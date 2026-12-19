import type { Asks } from "../asks";
import type { Coverage } from "../coverage";
import {
  chainCommits,
  commitRange,
  FIX_NAMESPACE,
  fixToken,
  isAncestor,
  laterFixChanges,
  restoreDecision,
  type AcceptedFix,
  type ChainStand,
  type FixAccepted,
  type FixPreview,
} from "../decisions/fixes";
import { SETTLED_REFUSAL } from "../conversation";
import { fingerprint } from "../git";
import { isOpen } from "../machines";
import type { Rounds } from "../rounds";
import type { ChainRow, ProjectRow } from "../store";
import { fail, ok, type ChainN, type Result, type ReviewId, type ReviewSummary } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";

type Host = {
  readonly coverage: Pick<Coverage, "approve">;
  readonly rounds: Pick<Rounds, "coordination">;
  readonly asks: Pick<Asks, "clarification" | "status">;
};

/** Previews and accepts changes from a comment chain. */
export class ReviewFixes {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  /** What accepting a chain's fix shows and would do. It writes nothing. */
  async fixPreview(id: ReviewId, chain: ChainN): Promise<Result<FixPreview>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const read = await this.#fixRead(found.review, found.project, chain);
    return read.ok ? ok(read.data.preview) : read;
  }

  /** Why a chain still needs the user. The chain being accepted is resolved by accepting, so only a missing reply or an open question holds it. */
  #chainOpen(review: ReviewSummary, chain: ChainRow, accepting: boolean): string | null {
    if (this.#host.asks.clarification(chain)) return "it has a clarification to answer.";
    const entries = chain.facts.entries;
    const last = entries.at(-1);
    if (entries.some((e) => e.kind === "ask")) {
      if (this.#host.asks.status(review, chain)?.kind !== "answered" || last?.kind !== "reply" || last.by.kind !== "ask") return "a question on it is waiting for an answer.";
      if (!accepting) return "it has an answered question to resolve.";
    }
    let request = -1;
    entries.forEach((e, i) => { if (e.kind === "request") request = i; });
    if (request < 0) return null;
    if (!accepting) return "its change request is unresolved.";
    return entries.slice(request + 1).some((e) => e.kind === "reply" && e.by.kind === "author") ? null : "its latest request has no reply yet.";
  }

  async #fixRead(review: ReviewSummary, project: ProjectRow, n: ChainN) {
    const id = review.id;
    const chain = this.#ctx.store.chain(id, n);
    if (chain === null) return fail("not_found", `review ${id} has no chain ${n}`);
    if (chain.anchor.kind === "review" || chain.goneAt !== null) return fail("invalid_action", "Only a fix on an item can restore its approval. Resolve this comment instead.");
    if (!chain.facts.entries.some((e) => e.kind === "request")) return fail("invalid_action", "This comment asked for no change. Resolve it instead.");
    const item = chain.anchor.item;
    const row = this.#ctx.store.item(id, item);
    if (row === null) return fail("not_found", `review ${id} has no item ${item}`);
    const live = await this.#reads.liveOf(review, project, true);
    const git = live.git;
    const tipBlobs = live.tipBlobs;
    if (git.kind !== "ok" || !tipBlobs) return fail("git_unavailable", "Reopen the comparison before accepting this fix.");
    const repo = project.repoPath;
    const branch = await commitRange(repo, git.mergeBase, git.tipSha).catch(() => null);
    if (branch === null) return fail("git_unavailable", "Couldn't read the commits for this fix.");
    const shown = chainCommits(branch, id, n);
    const seq = chain.facts.entries.at(-1)?.seq ?? null;
    const accepted: AcceptedFix = { item, seq, commits: shown.map((c) => c.sha), tip: git.tipSha, at: this.#ctx.at() };
    const content = this.#reads.content(id, row);
    const prior = this.#ctx.store.decisions.item(id, item);
    const chains = this.#ctx.store.reviewChains(id)
      .filter((c) => c.anchor.kind !== "review" && c.anchor.item === item && c.goneAt === null)
      .map((c): ChainStand => {
        const own = c.n === n;
        return {
          n: c.n,
          seq: c.facts.entries.at(-1)?.seq ?? null,
          approved: own || c.facts.approvedAt !== null,
          open: this.#chainOpen(review, c, own),
          accepted: own ? accepted : this.#ctx.store.local<AcceptedFix>(id, FIX_NAMESPACE, String(c.n)),
        };
      });
    const threads = await this.#reads.threads(id, repo, live, true);
    const busy = this.#host.rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state)) ?? false;
    const range = prior?.comparison.tipSha === undefined ? null : await Promise.all([
      isAncestor(repo, prior.comparison.tipSha, git.tipSha),
      commitRange(repo, prior.comparison.tipSha, git.tipSha),
    ]).then(([ancestor, commits]) => ({ ancestor, commits }), () => null);
    const restore = restoreDecision({
      item, revision: row.revision, prior,
      verdict: this.#ctx.store.verdicts(id).has(item),
      openQuestions: content.open.length,
      chains,
      activeWork: busy || threads.some((t) => t.row.item === item && isOpen(t.phase.kind)),
      live: git,
      paths: new Set([...content.files, ...(prior?.bindings.map((b) => b.path) ?? [])]),
      range,
    });
    const sequence = this.#ctx.store.decisions.sequence(id, "item", item);
    const token = fixToken({ review: id, item, revision: row.revision, chain: n, seq, commits: shown.map((c) => c.sha), git, restore: restore.kind, sequence });
    const later = laterFixChanges(branch, shown, git.tipSha);
    const preview: FixPreview = {
      token, item, seq, tip: git.tipSha, restore,
      commits: shown.map(({ sha, subject, files }) => ({ sha, subject, files })),
      ...(later && { later }),
    };
    return ok({ preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open: chains.find((c) => c.n === n)?.open ?? null });
  }

  /** Accept exactly the commits the preview showed. Restore the approval only when the preview proves it, or leave the item stale. */
  async acceptFix(review: ReviewSummary, project: ProjectRow, n: ChainN, token: string): Promise<Result<FixAccepted>> {
    const id = review.id;
    const read = await this.#fixRead(review, project, n);
    if (!read.ok) return read;
    const { preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open } = read.data;
    if (preview.token !== token) {
      this.#ctx.changed(id);
      return fail("invalid_action", "This fix changed. Check the latest commits before accepting.");
    }
    if (open !== null) return fail("invalid_action", `This fix can't be accepted yet: ${open}`);
    let reason = preview.restore.kind === "manual" ? preview.restore.reason : null;
    const evidence = reason === null ? await this.#host.coverage.approve(project.repoPath, id, live, { row, content }).catch(() => null) : null;
    if (reason === null && !evidence) reason = "Couldn't verify the code for this item. Approve it yourself.";
    const now = this.#ctx.store.chain(id, n);
    if (!await this.#reads.stillCurrent(review, project, live) || this.#ctx.store.item(id, row.id)?.revision !== row.revision ||
      this.#ctx.store.decisions.sequence(id, "item", row.id) !== sequence || !now || (now.facts.entries.at(-1)?.seq ?? null) !== seq || now.goneAt !== null)
      return fail("invalid_action", "The review changed while you were accepting this fix. Check the latest version.");
    const at = this.#ctx.at();
    this.#ctx.store.transaction(() => {
      if (chain.facts.approvedAt === null) this.#ctx.store.setChainApproved(id, n, at);
      this.#ctx.store.setLocal(id, FIX_NAMESPACE, String(n), { ...accepted, at });
      if (reason !== null || !evidence) return;
      this.#ctx.store.setVerdict(id, row.id, fingerprint(content.files, tipBlobs), at);
      this.#ctx.store.decisions.record(id, git, at, { ...evidence.decision, ...(prior?.confirmed && { confirmed: prior.confirmed }) });
      for (const file of evidence.files) this.#ctx.store.decisions.record(id, git, at, file);
      for (const t of this.#ctx.store.threads(id)) {
        if (t.item === row.id && t.state !== "closed") this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
      }
    });
    this.#ctx.changed(id);
    return ok({ chain: n, item: row.id, restored: reason === null, ...(reason !== null && { reason }) });
  }
}
