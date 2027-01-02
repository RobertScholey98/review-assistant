import { requestState, reviewRequests } from "./requests";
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
import type { Origin } from "../sync/client";
import type { ActionKept } from "../sync/operations";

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
    if (entries.some((e) => e.kind === "ask")) {
      if (this.#host.asks.status(review, chain)?.kind !== "answered") return "a question on it is waiting for an answer.";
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
          accepted: own ? accepted : this.#ctx.store.records.get(id, FIX_NAMESPACE, String(c.n)),
        };
      });
    const threads = await this.#reads.threads(id, repo, live, true);
    const busy = this.#host.rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state)) ?? false;
    const range = prior?.comparison.tipSha === undefined ? null : await Promise.all([
      isAncestor(repo, prior.comparison.tipSha, git.tipSha),
      commitRange(repo, prior.comparison.tipSha, git.tipSha),
    ]).then(([ancestor, commits]) => ({ ancestor, commits }), () => null);
    const requests = reviewRequests(this.#ctx.store, id);
    const { delivery, outstanding, open: parts } = requestState(this.#ctx.store, chain);
    const record = delivery[0]?.record;
    // A retry can retain a previous reply and add a later commit. The legacy
    // journal cannot prove they came from the same attempt.
    const unique = this.#ctx.store.parts.forChain(id,n).length===1 &&
      !this.#ctx.store.parts.all(id).some(p=>p.key!==parts[0]?.key && p.evidenceCommits?.some(sha=>shown.some(c=>c.sha===sha)));
    const verified = unique && parts.length === 1 && parts[0]!.targets.length === 1 && parts[0]!.targets[0]!.item === item &&
      delivery.length === 1 && delivery[0]?.attempt === 1 && record?.outcome === "changed" && record.claim === "change" &&
      !record.recovered && record.replySeq === seq && delivery[0]?.state === "done" &&
      shown.length > 0 && shown.length === record.commits.length &&
      shown.every(c => c.parents.length === 1 && c.files.length && c.trailers.length === 1 && record.commits.includes(c.sha));
    const competing = busy || threads.some(t => t.row.item === item && isOpen(t.phase.kind)) ||
      chains.some(c => !c.approved) || requests.outstanding.some(r=>r.chain!==n);
    const blocked = outstanding ?? (chain.facts.approvedAt || !verified || competing
      ? "Inspect the changes directly and settle outstanding work before resolving this conversation." : undefined);
    const restore = blocked ? { kind: "manual" as const, reason: blocked } : restoreDecision({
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
    const token = fixToken({ review: id, item, revision: row.revision, chain: n, seq, commits: shown.map((c) => c.sha), git, restore: restore.kind, sequence, requests: requests.version, blocked });
    const later = laterFixChanges(branch, shown, git.tipSha);
    const preview: FixPreview = {
      token, item, seq, tip: git.tipSha, restore, blocked,
      ...(!blocked && {request:{key:parts[0]!.key,quote:parts[0]!.quote}}),
      commits: shown.map(({ sha, subject, files }) => ({ sha, subject, files })),
      ...(later && { later }),
    };
    const itemThreads = threads.filter(t => t.row.item === item).map(t => t.row);
    return ok({ requests, itemThreads, preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open: chains.find((c) => c.n === n)?.open ?? null });
  }

  /** Accept exactly the commits the preview showed. Restore the approval only when the preview proves it, or leave the item stale. */
  async acceptFix(review: ReviewSummary, project: ProjectRow, n: ChainN, token: string, origin?: Origin): Promise<Result<FixAccepted>> {
    const id = review.id;
    const read = await this.#fixRead(review, project, n);
    if (!read.ok) return read;
    const { preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open } = read.data;
    if (preview.token !== token) {
      this.#ctx.changed(id);
      return fail("invalid_action", "This fix changed. Check the latest commits before accepting.");
    }
    if (preview.blocked) return fail("invalid_action", preview.blocked);
    if (open !== null) return fail("invalid_action", `This fix can't be accepted yet: ${open}`);
    let reason = preview.restore.kind === "manual" ? preview.restore.reason : null;
    const evidence = reason === null ? await this.#host.coverage.approve(project.repoPath, id, live, { row, content }, this.#ctx.store.workspace(id)).catch(() => null) : null;
    if (reason === null && !evidence) reason = "Couldn't verify the code for this item. Approve it yourself.";
    // The preview used effective thread phases. Keeping those same rows and
    // verifying their branch heads preserves the merged/open distinction.
    if (!await this.#reads.stillCurrent(review, project, live, true))
      return fail("invalid_action", "The review changed while you were accepting this fix. Check the latest version.");
    const at = this.#ctx.at();
    const answer: FixAccepted = { chain: n, item: row.id, restored: reason === null, ...(reason !== null && { reason }) };
    // The decisions, the mark on the operation's row and what this answers land together. A host that dies after them
    // has the answer in the row, and the same request sent again is answered and stores nothing.
    const saved = this.#ctx.store.effect(origin, () => {
      const itemThreads = this.#ctx.store.threads(id).filter(t => t.item === row.id);
      if (JSON.stringify(itemThreads) !== JSON.stringify(read.data.itemThreads) ||
          reviewRequests(this.#ctx.store, id).version !== read.data.requests.version ||
          this.#ctx.store.item(id, row.id)?.revision !== row.revision ||
          this.#ctx.store.decisions.sequence(id, "item", row.id) !== sequence) return false;
      this.#ctx.store.parts.resolve(id,n,at);
      for(const part of this.#ctx.store.parts.forChain(id,n)) if(part.state==="resolved" && part.at===at) this.#reads.reconciliation.resolved(id,part,live);
      if (chain.facts.approvedAt === null) this.#ctx.store.setChainApproved(id, n, at);
      this.#ctx.store.records.set(id, FIX_NAMESPACE, String(n), { ...accepted, at });
      if (reason !== null || !evidence) return true;
      this.#ctx.store.setVerdict(id, row.id, fingerprint(content.files, tipBlobs), at);
      const shown = { comparison: git, revision: row.revision, hash: row.hash, token };
      this.#ctx.store.decisions.record(id, git, at, { ...evidence.decision, ...(prior?.confirmed && { confirmed: prior.confirmed }) }, { read: shown, origin });
      for (const file of evidence.files) this.#ctx.store.decisions.record(id, git, at, file, { read: { ...shown, hash: file.fingerprint }, origin });
      return true;
    }, (): ActionKept => ({ fixAccepted: answer }));
    if (!saved) return fail("invalid_action", "The review changed. Inspect the fix again.");
    this.#ctx.changed(id);
    await this.#ctx.pins.hold(id);
    return ok(answer);
  }
}
