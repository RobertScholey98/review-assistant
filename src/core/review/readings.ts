import { Reconciliation } from "./reconcile";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { type Coverage, decisionToken } from "../coverage";
import { importIndex } from "../history/definitions";
import type { ImportIndex } from "../history/types";
import { changeFor, digest, identityAt, metadataFor, type Comparison } from "../decisions/ranges";
import type { ItemDecision, Recorded } from "../decisions/history";
import { fingerprint } from "../git";
import { scopeOf as approvalScope,scopeChange } from "../decisions/scope";
import { approvalOf, freshnessOf, touchedItems, isOpen, itemStatus, readingPath, syncWork, threadPhase } from "../machines";
import type { ChainRow, ItemRow, ProjectRow, RevisionMeta, ThreadRow } from "../store";
import {
  fail,
  reason,
  ok,
  type AgentContext,
  type BranchWork,
  type ChainN,
  type EditorFiles,
  type FileChange,
  type FileDiff,
  type Freshness,
  type GitState,
  type ItemContent,
  type ItemChainStand,
  type ItemId,
  type ItemListing,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type StoredImage,
  type SyncWork,
  type ThreadN,
  type ThreadPhase,
  type ThreadScope,
  type ThreadView,
  type TightenWork,
} from "../types";
import { prStanding, voiceIssues } from "../voice";
import type { ReviewContext } from "./context";

/** How long one reading of a review's refs, diff and branches serves, so a burst of requests asks git once. */
const LIVE_TTL_MS = 1500;
/** How often the tracker looks for a branch that moved in a review someone is watching. */
const GIT_WATCH_MS = 5000;
/** A review counts as watched for this long after the window last read it. */
const WATCHED_MS = 120_000;
/** What git says about a review right now. Everything in it is read, never stored. */
export type Live = {
  readonly git: GitState;
  readonly files: readonly FileChange[];
  readonly baseBlobs: ReadonlyMap<string, string>;
  readonly tipBlobs: ReadonlyMap<string, string> | null;
  /** Local branches and their commits. */
  readonly heads: ReadonlyMap<string, string>;
  /** Only a named, checked-out target branch may receive edits or fixes. */
  readonly tipCheckout: string | null;
  /** A literal commit can also be verified in an exact checkout, including a detached HEAD. */
  readonly pinnedCheckout?: { path: string; branch: string };
};

export type Loaded = { readonly row: ItemRow; readonly content: ItemContent<StoredImage> };

/** A thread as it reads now: its row, what git says of its branch, and the phase that follows from both. */
type ThreadNow = { readonly row: ThreadRow; readonly work: BranchWork | null; readonly phase: ThreadPhase };

const NO_GIT = (reason: string): Live => ({ git: { kind: "unavailable", reason }, files: [], baseBlobs: new Map(), tipBlobs: null, heads: new Map(), tipCheckout: null });
/** Why a settled review has no git reading, as its `GitState` says it. */
const SETTLED = "settled";
/** What a sync round asks for, from the review's items and their freshness in the same order. It carries why git can't be read, when it can't. */
export const syncOf = (items: readonly Loaded[], fresh: readonly { readonly freshness: Freshness }[], live: Live): SyncWork =>
  syncWork(
    items.map((item, i) => ({ id: item.row.id, freshness: fresh[i]?.freshness ?? "unknown", files: item.content.files })),
    live.files,
    live.git.kind === "ok" ? null : live.git.reason,
  );

/** What a stored chain says of its item, for `commentedItems`. A chain about the whole review says nothing. */
export const standOf = ({ anchor, goneAt, facts }: ChainRow): ItemChainStand[] => (anchor.kind === "review" ? [] : [{ item: anchor.item, gone: goneAt !== null, approved: facts.approvedAt !== null }]);
/** The review's items' titles, by id. */
export const titlesOf = (items: readonly Loaded[]): ReadonlyMap<ItemId, string> => new Map(items.map(({ row, content }) => [row.id, content.title]));
/** The review's items' words, by id. */
export const contentsOf = (items: readonly Loaded[]): ReadonlyMap<ItemId, ItemContent<StoredImage>> => new Map(items.map(({ row, content }) => [row.id, content]));
const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return norm(a) === norm(b);
};
/** Whether a thread is starting or started: open, and not a start that failed. */
export const underWay = (thread: ThreadNow): boolean => thread.phase.kind === "starting" || thread.phase.kind === "started";
/**
 * The revisions of an item that an approval with no decision may have been given for. `revisions` and `decisions` are all
 * the item has, newest first.
 *
 * Every approval has stored a decision since decisions exist, and one that comes with an import does now. So this one is
 * older than the item's first decision, and was given for the revision named there or an earlier one. Of those it was given
 * for the one that was current at its time. An earlier import gave its approval and the first revision one time, and
 * stored no decision. Where two fit, both may be the one.
 *
 * The times are those of the hosts that wrote the rows, and a clock can have gone back. The order the rows were written in
 * is known without them: the review's own row comes before any revision of its items, revisions are numbered, decisions
 * have their sequence, and an approval names the revision it was made on. An undo comes right after the approval it takes
 * back, though it can name an earlier revision. Where the times don't rise in that order, they don't say which revision
 * was current, and any may be the one. `madeAt` is when the review was made.
 */
function revisionsApproved(at: string, revisions: readonly RevisionMeta[], decisions: readonly { readonly revision: number; readonly at: string }[], madeAt: string | undefined): readonly number[] {
  let n = 0;
  const decided = decisions.toReversed().map((d) => ({ n: (n = Math.max(n, d.revision)), at: d.at }));
  const [first] = decided;
  const written = [...(madeAt === undefined ? [] : [{ n: 0, at: madeAt }]), ...revisions.toReversed(), ...decided].sort((a, b) => a.n - b.n);
  const inOrder = written.every((row, i) => i === 0 || written[i - 1]!.at <= row.at) && (!first || at <= first.at);
  const possible = revisions.filter((r) => !first || r.n <= first.n);
  const current = inOrder ? possible.filter((r, i) => r.at <= at && (i === 0 || at <= possible[i - 1]!.at)) : [];
  return (current.length > 0 ? current : possible).map((r) => r.n);
}

/**
 * Whether the fingerprint of these paths at the tip says what each file holds there. It has no blob for a path the tip
 * lacks. So it says nothing of a file that the comparison carries under another name, unless that name is listed too.
 * Nor of a path that neither side has: its file was deleted or was given another name, and the base has taken that in
 * since. Nothing stored says which, so nothing says what such a file holds now.
 */
function fingerprintCovers(files: readonly string[], live: Comparison): boolean {
  return files.every((path) => {
    if (live.tipBlobs?.has(path)) return true;
    const moved = changeFor(live, path);
    return moved !== undefined && (moved.path === path || files.includes(moved.path));
  });
}

export const scopeOf = (row: ThreadRow): ThreadScope => (row.item !== null ? { kind: "item", item: row.item } : { kind: "review", purpose: row.purpose ?? "general" });

/** What a second look at a review's refs found. See `ReviewReadings.lookAgain`. */
export type Look = "same" | "moved" | "unread";

/** Owns live comparisons, revision caches and the Git watcher shared by review reads and writes. */
export class ReviewReadings {
  readonly reconciliation:Reconciliation;
  readonly #ctx: ReviewContext;
  readonly #coverage: Coverage;
  readonly #live = new Map<ReviewId, { readonly at: number; readonly key: string; readonly value: Promise<Live> }>();
  readonly #contents = new Map<string, ItemContent<StoredImage>>();
  readonly #watched = new Map<ReviewId, number>();
  readonly #signatures = new Map<ReviewId, { at: number; signature: string }>();
  #ticking = false;

  constructor(ctx: ReviewContext, coverage: Coverage) {
    this.#ctx = ctx;
    this.reconciliation=new Reconciliation(ctx.store, ctx.git, coverage);
    this.#coverage = coverage;
  }

  liveOf(review: ReviewSummary, project: ProjectRow, fresh = false): Promise<Live> {
    const key = `${project.repoPath}\0${review.base}\0${review.tip}`;
    const hit = this.#live.get(review.id);
    if (!fresh && hit !== undefined && hit.key === key && Date.now() - hit.at < LIVE_TTL_MS) return hit.value;
    const value = this.readLive(review, project).then(async live=>{
      const {id}=review;
      if(this.#ctx.closed || this.#ctx.store.review(id)?.settledAt!==null) return live;
      const changes=await this.reconciliation.changes(id,project.repoPath,live);
      if((changes.edits.length || changes.lost.length) && !this.#ctx.closed && await this.stillCurrent(review,project,live) && !this.#ctx.closed) {
        const current=this.#ctx.store.review(id);
        if(current && !current.settledAt && current.base===review.base && current.tip===review.tip) {
          this.reconciliation.apply(id,changes,this.#ctx.at());
          this.#ctx.changed(id);
        }
      }
      return live;
    });
    this.#live.set(review.id, { at: Date.now(), key, value });
    return value;
  }

  async pinnedCheckout(review: ReviewSummary, project: ProjectRow, requested?: string) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(review.tip)) return undefined;
    const preferred = requested ?? this.#ctx.store.records.get(review.id, "settings", "plan")?.checkout ?? project.repoPath;
    const matches = (await this.#ctx.git.worktrees(project.repoPath)).filter((tree) => tree.head === review.tip);
    const target = matches.find((tree) => samePath(tree.path, preferred)) ?? (matches.length === 1 ? matches[0] : undefined);
    return target && { path: target.path, branch: target.branch ?? "(detached)" };
  }

  async readLive(review: ReviewSummary, project: ProjectRow, requested?: string): Promise<Live> {
    const repo = project.repoPath;
    try {
      if (!existsSync(repo)) return NO_GIT(`The repository at ${repo} is gone.`);
      const git = await this.#ctx.git.state(repo, review.base, review.tip);
      if (git.kind !== "ok") return { ...NO_GIT(""), git };
      const pinned = (review.tip === git.tipSha);
      const [files, baseBlobs, tipBlobs, heads, tipCheckout, pinnedCheckout] = await Promise.all([
        this.#ctx.git.changes(repo, git.mergeBase, git.tipSha),
        this.#ctx.git.blobs(repo, git.mergeBase),
        this.#ctx.git.blobs(repo, git.tipSha),
        this.#ctx.git.heads(repo),
        pinned ? null : this.#ctx.git.checkoutOf(repo, review.tip),
        pinned ? this.pinnedCheckout(review, project, requested) : undefined,
      ]);
      return { git, files, baseBlobs, tipBlobs, heads, tipCheckout, pinnedCheckout };
    } catch (e) {
      return NO_GIT(`Git couldn't read the repository at ${repo}: ${reason(e)}`);
    }
  }

  /**
   * What the window and an agent's `context` read of a review. A settled review is frozen, so git is not asked about
   * it: no thread's phase moves, no approval reads stale because code changed, and freshness is unknown.
   */
  liveUnlessSettled(review: ReviewSummary, project: ProjectRow, fresh = false): Promise<Live> {
    return review.settledAt === null ? this.liveOf(review, project, fresh) : Promise.resolve(NO_GIT(SETTLED));
  }

  /** A worktree thread's branch against the tip, or null when it has none to show. */
  async #work(repo: string, live: Live, row: ThreadRow): Promise<BranchWork | null> {
    if (row.mode !== "worktree" || row.branch === null || live.git.kind !== "ok" || row.threadId === null) return null;
    const branch = row.branch;
    const sha = live.heads.get(branch);
    if (sha === undefined) return { branch, state: "missing", head: null, ahead: 0, files: [] };
    try {
      const ahead = await this.#ctx.git.ahead(repo, live.git.tipSha, sha);
      if (ahead === 0) return { branch, state: row.startSha !== null && sha !== row.startSha ? "merged" : "empty", head: sha, ahead: 0, files: [] };
      const from = await this.#ctx.git.mergeBase(repo, live.git.tipSha, sha);
      return { branch, state: "ahead", head: sha, ahead, files: from === null ? [] : await this.#ctx.git.changes(repo, from, sha) };
    } catch {
      return null;
    }
  }

  /**
   * Every thread of a review as it reads now, newest first. Every reader takes a thread's phase from here, so none
   * decides from the stored state alone whether a thread is open, and nothing git says is written down. A reader that
   * needs the phases alone passes `phasesOnly`. Git is then asked about the rows stored as started and no others, since
   * it can change no other row's phase, and every other row has no `work`.
   */
  async threads(id: ReviewId, repo: string, live: Live, phasesOnly = false): Promise<ThreadNow[]> {
    return Promise.all(
      this.#ctx.store.threads(id).map(async (row): Promise<ThreadNow> => {
        const work = phasesOnly && row.state !== "started" ? null : await this.#work(repo, live, row);
        return { row, work, phase: threadPhase(row.state, row.error, work) };
      }),
    );
  }

  content(review: ReviewId, row: ItemRow): ItemContent<StoredImage> {
    const key = `${review}\0${row.id}\0${row.revision}`;
    const hit = this.#contents.get(key);
    if (hit !== undefined) return hit;
    const content = this.#ctx.store.content(review, row.id, row.revision);
    if (content === null) throw new Error(`item ${row.id} of ${review} has no revision ${row.revision}`);
    this.#contents.set(key, content);
    return content;
  }
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  itemContent(review: ReviewId, item: ItemId): ItemContent<StoredImage> | null {
    const row = this.#ctx.store.item(review, item);
    return row === null ? null : this.content(review, row);
  }

  /** Every item in the review's own order: by chapter, then as the agent ordered them. */
  items(review: ReviewId): Loaded[] {
    return this.#ctx.store
      .items(review)
      .map((row) => ({ row, content: this.content(review, row) }))
      .sort((a, b) => a.content.chapter - b.content.chapter || a.row.position - b.row.position);
  }

  /**
   * The threads whose code an item's words may describe, by number. That is the thread that wrote them. A tighten thread
   * reads no code, so words it rewrote with the fingerprint kept still describe what the writer before it read, back to
   * the first writer that was no tighten thread. A tighten thread that changed the item's files stamped the words
   * afresh, and the writers before it no longer count.
   */
  #describers(row: ItemRow, threads: readonly ThreadRow[]): ReadonlySet<ThreadN> {
    const writers = new Set<ThreadN>();
    const tightens = (n: ThreadN | null): boolean => n !== null && threads.some((t) => t.n === n && t.purpose === "tighten");
    if (row.threadN !== null) writers.add(row.threadN);
    const review = threads[0]?.review;
    if (review === undefined || !tightens(row.threadN)) return writers;
    for (const earlier of this.#ctx.store.revisions(review, row.id)) {
      if (earlier.n >= row.revision) continue;
      if (earlier.describedRev !== row.describedRev) break;
      if (earlier.threadN !== null) writers.add(earlier.threadN);
      if (!tightens(earlier.threadN)) break;
    }
    return writers;
  }

  /**
   * The fingerprints of an item's files on the branches its words may describe: that of the thread that wrote them, and
   * those of the item's own threads, which can say the words hold by committing the item unchanged. Each is a worktree
   * thread stored as started whose branch changed one of the files since it left the tip, which a merged branch has not.
   * A branch that only still has the code the words were written for means the tip moved on, not that work is waiting.
   * Read only when the words aren't current.
   */
  async #branchRevs(repo: string, live: Live, threads: readonly ThreadRow[], row: ItemRow, files: readonly string[]): Promise<string[]> {
    if (live.git.kind !== "ok") return [];
    const tip = live.git.tipSha;
    const revs: string[] = [];
    const describers = this.#describers(row, threads);
    for (const t of threads) {
      if (t.state !== "started" || t.mode !== "worktree" || t.branch === null || (!describers.has(t.n) && t.item !== row.id)) continue;
      const sha = live.heads.get(t.branch);
      if (sha === undefined) continue;
      try {
        const from = await this.#ctx.git.mergeBase(repo, tip, sha);
        if (from === null) continue;
        const rev = fingerprint(files, await this.#ctx.git.blobs(repo, sha));
        if (rev !== fingerprint(files, await this.#ctx.git.blobs(repo, from))) revs.push(rev);
      } catch {
        continue;
      }
    }
    return revs;
  }

  /**
   * An item's freshness, given the fingerprint of its files at the tip. It reads the threads' stored rows and no thread's
   * phase, so a reader that wants freshness alone asks git nothing about how a thread's branch reads.
   */
  async #freshness(repo: string, live: Live, threads: readonly ThreadRow[], { row, content }: Loaded, tipRev: string | null): Promise<Freshness> {
    const freshness = freshnessOf(row.describedRev, tipRev, []);
    return freshness === "behind" ? freshnessOf(row.describedRev, tipRev, await this.#branchRevs(repo, live, threads, row, content.files)) : freshness;
  }

  /** `commented` holds the items with an unapproved chain. */
  async listings(id: ReviewId, repo: string, live: Live, items: readonly Loaded[], threads: readonly ThreadNow[], commented: ReadonlySet<ItemId>): Promise<ItemListing[]> {
    const verdicts = this.#ctx.store.verdicts(id);
    const decisions = this.#ctx.store.decisions.latest(id, "item");
    const madeAt = this.#ctx.store.review(id)?.createdAt;
    const rows = threads.map((t) => t.row);
    const listings: ItemListing[] = [];
    for (const item of items) {
      const { row, content } = item;
      const tipRev = live.tipBlobs === null ? null : fingerprint(content.files, live.tipBlobs);
      const verdict = verdicts.get(row.id);
      let approval = approvalOf(verdict ?? null, tipRev);
      const decision = decisions.get(row.id);
      let description:string|undefined;
      if (verdict) {
        // An approval holds for the words it was given for. A decision names them. One from before decisions were
        // stored, or from an import of that time, has none, also after an undo put it back. It was given for the words
        // the item had at that time. Where the rows can't say which words those were, it stands only if it would for each.
        const given=decision?.approved ? decision : undefined;
        const written=given ? [] : this.#ctx.store.revisions(id,row.id);
        const revisions=given ? [given.revision] : revisionsApproved(verdict.at,written,
          decision ? this.#ctx.store.decisions.history(id,"item",row.id) as Recorded<ItemDecision>[] : [],madeAt);
        const wordsOf=(revision:number)=>revision===row.revision ? content : this.#ctx.store.content(id,row.id,revision);
        const changed=(revision:number)=>{
          const earlier=wordsOf(revision);
          return earlier ? scopeChange(approvalScope(earlier),content):"The previously approved explanation is unavailable.";
        };
        description=given?.scope ? scopeChange(given.scope,content) : revisions.filter(n=>n!==row.revision).map(changed).find(Boolean);
        // An approval with no decision has only the fingerprint of its files at the tip to say which code it was given
        // for. One stored while git could not be read has not even that. The words it was given for still name their
        // code: each revision holds the fingerprint of its files as they were when it was written. So it stands while the
        // code is as each revision it may have been given for described it, and never on the word of a later revision.
        const tipBlobs=live.tipBlobs;
        const asDescribed=(revision:number)=>{
          const described=written.find(r=>r.n===revision)?.describedRev;
          const earlier=wordsOf(revision);
          return !!described && !!earlier && !!tipBlobs && fingerprint(earlier.files,tipBlobs)===described;
        };
        const sameCode=verdict.rev!==null ? approval.state==="approved" : tipBlobs===null || revisions.every(asDescribed);
        // The scope needs no git. The code does, so without git it is never called changed.
        const valid = !given ? sameCode && (live.git.kind !== "ok" || fingerprintCovers(content.files, live))
          : live.git.kind !== "ok" || await this.#coverage.stillApproved(repo, live, item, given, approval.state === "approved").catch(() => false);
        approval = { state: valid && !description ? "approved" : "stale", at: verdict.at };
      }
      const freshness = await this.#freshness(repo, live, rows, item, tipRev);
      const expected = decisionToken(live, row, decision?.seq,this.#ctx.store.parts.decisionBasis(id,row.id));
      const outdated = freshness === "behind" || freshness === "pending";
      // No extra prompt when a still-approved item has retained all of its verified lines.
      // An edit to the wording invalidates a prior acknowledgement of the writer's questions.
      const checked = approval.state === "approved" && !description && !!decision?.confirmed;
      const checkWords = !checked && (content.open.length > 0 || (outdated && (approval.state !== "approved" || !decision?.approved)));
      const reviewCheck = (live.git.kind === "ok") && expected && (approval.state === "stale" || checkWords) ? {
        token: digest([expected, "review", content.open, outdated, approval]),
        tip: live.git.tipSha,
        questions: content.open,...(description && {description}),
        outdated, changed: approval.state === "stale", files: content.files,
      } : undefined;
      if (reviewCheck && approval.state === "approved") approval = { ...approval, state: "stale" };
      const open = threads.flatMap((t) => {
        const phase = t.phase.kind;
        return t.row.item === row.id && isOpen(phase) ? [{ n: t.row.n, phase }] : [];
      });
      listings.push({
        id: row.id, sourceRevision: row.revision,
        decisionToken: expected,
        ...(reviewCheck && { reviewCheck }),
        ...(content.route && { route: content.route }),
        ...((content.open.length > 0) && { writerQuestions: content.open }),
        chapter: content.chapter,
        title: content.title,
        visible: content.visible,
        ruling: content.ruling,
        partly: content.partly,
        approval,
        freshness,
        threads: open,
        commented: commented.has(row.id),
        status: itemStatus(
          approval,
          open.map((t) => t.phase),
          freshness,
          commented.has(row.id),
        ),
        ...({ readingLength: JSON.stringify({...content, files:undefined}).length }),
        files: content.files.length,
        updatedAt: row.createdAt,
        dive: null,
      });
    }
    return listings;
  }

  threadViews(review: ReviewSummary, threads: readonly ThreadNow[]): ThreadView[] {
    return threads.map(({ row, work, phase }) => ({
      n: row.n,
      scope: scopeOf(row),
      hasActivity: row.threadId !== null,
      thread: row.threadId,
      title: row.title,
      link: row.link,
      mode: row.mode,
      branch: row.mode === "worktree" ? row.branch : review.tip,
      settles: row.settles,
      phase,
      work,
    }));
  }

  /**
   * The items each chain's commits touched, with the item each chain is about, from the commits on the tip that the
   * base lacks. Git reads those once for each pair of commits, however many items and chains are read against them.
   * Nothing is touched while git isn't read, as on a settled review, or while the review has no chain, and git is then
   * not asked. A chain whose item was removed touches nothing. `chains` is every chain of the review.
   */
  async touched(id: ReviewId, repo: string, live: Live, items: readonly Loaded[], chains: readonly ChainRow[]) {
    const owners = new Map(chains.flatMap((c) => (c.goneAt === null ? [[c.n, c.anchor.kind === "review" ? null : c.anchor.item] as const] : [])));
    if (live.git.kind !== "ok" || owners.size === 0) return { owners, touched: new Map<ChainN, readonly ItemId[]>() };
    const commits = await this.#ctx.git.trailedCommits(repo, live.git.baseSha, live.git.tipSha);
    return { owners, touched: touchedItems(commits, id, owners, new Map(items.map(({ row, content }) => [row.id, content.files]))) };
  }

  /**
   * The item's files in the checkout that has the tip out, so an editor shows the tip's code. A file renamed since the
   * item was written goes by its new path, and a file the tip deleted, or one outside the checkout, is left out.
   */
  async editorFiles(id: ReviewId, itemId: ItemId): Promise<Result<EditorFiles>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt !== null) return fail("invalid_action", "This review is settled, so its files aren't opened. Bring it back first.");
    const row = this.#ctx.store.item(id, itemId);
    if (row === null) return fail("not_found", `review ${id} has no item ${itemId}`);
    const live = await this.liveOf(review, project);
    const folder = live.tipCheckout;
    if (folder === null) return fail("invalid_action", `No checkout has ${review.tip} out, so the tip's files aren't on disk to open.`);
    const renamed = new Map(live.files.flatMap((f) => (f.from === null ? [] : [[f.from, f.path] as const])));
    const root = resolve(folder);
    const files = [...new Set(this.content(id, row).files.map((path) => resolve(root, renamed.get(path) ?? path)))].filter(
      (file) => file.startsWith(root + sep) && existsSync(file),
    );
    if (files.length === 0) return fail("not_found", `None of the item's files are in ${folder}.`);
    return ok({ folder, files });
  }

  /** Only the revision actually shown, including unchanged files followed from it. */
  imports(id: ReviewId, path: string, revision: string): Promise<Result<ImportIndex>> {
    return this.#ctx.consistent<ImportIndex>(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      if ((review.settledAt !== null)) return fail("invalid_action", "Open an active private review to follow imports.");
      const { git } = await this.liveOf(review, project, true);
      if (git.kind !== "ok") return fail("git_unavailable", git.reason);
      if (git.tipSha !== revision) return fail("invalid_action", "This file is from an earlier revision. Refresh the review before following imports.");
      try {
        const index = await importIndex(this.#ctx.git, project.repoPath, git.tipSha, path);
        return index ? ok(index) : fail("invalid_action", "No readable JavaScript or TypeScript source at this revision.");
      } catch {
        return fail("git_unavailable", "Couldn’t read the imported files from Git. Try again after checking the repository.");
      }
    });
  }

  diff(id: ReviewId, path: string, threadN: ThreadN | null, full = false, fresh = false): Promise<Result<FileDiff>> {
    return this.#ctx.consistent(id, () => this.#diff(id, path, threadN, full, fresh));
  }

  async #diff(id: ReviewId, path: string, threadN: ThreadN | null, full: boolean, fresh: boolean): Promise<Result<FileDiff>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt !== null) return fail("invalid_action", "This review is settled, so its diffs are not read. Bring it back first.");
    const live = await this.liveOf(review, project, fresh);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    const repo = project.repoPath;
    try {
      if (threadN === null) {
        const change = live.files.find((f) => f.path === path || f.from === path);
        if (change === undefined) {
          // A pattern explained in the review may come from a file the change only uses.
          // Never resolve window input against the filesystem or pass it as a Git revision.
          const blob = full ? live.tipBlobs?.get(path) : undefined;
          if (blob) {
            const text = await this.#ctx.git.text(repo, blob);
            if (text === null) return fail("invalid_action", "This reference is binary, unreadable or larger than 1 MB.");
            return ok({ path, from: review.base, to: review.tip, text: null, plain: { text, revision: live.git.tipSha, fingerprint: identityAt(path, live) }, comparison: live.git });
          }
          return fail("not_found", `the review's diff doesn't change ${path}`);
        }
        const text = change.binary ? null : await this.#ctx.git.diff(repo, live.git.mergeBase, live.git.tipSha, change.path, change.from, full);
        const proof = await this.#coverage.proof(repo, live, change);
        const items = this.items(id).filter(({ content }) => content.files.some((path) => path === change.path || path === change.from));
        const listings = await this.listings(id, repo, live, items, [], new Set());
        const previous = this.#ctx.store.decisions.latest(id, "file").get(change.path);
        const changed = previous && previous.value.length > 0 && previous.fingerprint !== proof.version;
        const objects = text === null || change.oldMode === "160000" || change.newMode === "160000"
          ? await Promise.all([
            this.#ctx.git.fileObject(repo, live.git.mergeBase, change.from ?? change.path),
            this.#ctx.git.fileObject(repo, live.git.tipSha, change.path),
          ])
          : null;
        const after = objects?.[1];
        const whole = full && text === null && !change.binary && after && /^100/.test(after.mode) ? await this.#ctx.git.text(repo, after.oid) : null;
        return ok({
          path: change.path, text, from: review.base, to: review.tip, revision: live.git.tipSha, fingerprint: proof.version,
          comparison: live.git,
          ...(objects && { objects: { before: objects[0], after: objects[1] } }),
          ...(whole !== null && { whole }),
          metadata: metadataFor(change),
          annotations: this.#coverage.annotations(proof, live, items, new Map(listings.map((l) => [l.id, l.approval])), new Map(listings.map(l => [l.id, l.decisionToken]))),
          ...(changed ? { changedSinceApproval: true } : {}),
        });
      }
      const row = this.#ctx.store.thread(id, threadN);
      if (row === null) return fail("not_found", `review ${id} has no thread ${threadN}`);
      const work = await this.#work(repo, live, row);
      const sha = row.branch === null ? undefined : live.heads.get(row.branch);
      const change = work?.files.find((f) => f.path === path || f.from === path);
      if (work === null || sha === undefined || change === undefined) return fail("not_found", `thread ${threadN}'s branch doesn't change ${path}`);
      const from = await this.#ctx.git.mergeBase(repo, live.git.tipSha, sha);
      if (from === null) return fail("git_unavailable", `${work.branch} and ${review.tip} share no history`);
      const text = change.binary ? null : await this.#ctx.git.diff(repo, from, sha, change.path, change.from, full);
      // No fingerprint: the window offers approval where it finds one, and no decision is made on a writer's branch.
      return ok({ path: change.path, text, from: review.tip, to: work.branch, comparison: { kind: "ok", baseSha: live.git.tipSha, mergeBase: from, tipSha: sha } });
    } catch (e) {
      return fail("git_unavailable", reason(e));
    }
  }

  /** Recheck checkout identity. */
  async #sameCheckout(review: ReviewSummary, project: ProjectRow, live: Live): Promise<boolean> {
    if (live.git.kind !== "ok") return false;
    const pinned = review.tip === live.git.tipSha;
    // A checkout names its commit too, so one that lands on the tip after `stillCurrent` resolved it is seen here. A
    // branch that shares its name with a tag has no entry in `heads` under that name.
    const head = live.heads.get(review.tip);
    const checkout = pinned
      ? this.pinnedCheckout(review, project).then(now => JSON.stringify(now) === JSON.stringify(live.pinnedCheckout))
      : this.#ctx.git.worktrees(project.repoPath).then(trees => {
        const tree = trees.find(t => t.branch === review.tip);
        return (tree?.path ?? null) === live.tipCheckout && (!tree || head === undefined || tree.head === head);
      });
    return checkout;
  }

  /** Whether each branch that carries work on this review is at the commit `live` read it at. */
  async #sameBranches(review: ReviewSummary, project: ProjectRow, live: Live): Promise<boolean> {
    const branches = this.#ctx.store.threads(review.id).flatMap(t =>
      t.mode === "worktree" && t.branch && t.state !== "closed" ? [t.branch] : []);
    const heads = branches.length ? await this.#ctx.git.heads(project.repoPath) : live.heads;
    return branches.every(branch => heads.get(branch) === live.heads.get(branch));
  }

  /**
   * Looks at the refs again, just before something decided on `live` is stored. `same` means git still names the commits
   * that were read. `moved` means it names others now. `unread` means git could not say where the refs are: nothing is
   * known to have moved then, and nothing may be stored either, since the code that was read may no longer be the code.
   */
  async lookAgain(review: ReviewSummary, project: ProjectRow, live: Live, checkCheckout = false): Promise<Look> {
    const refs = async (): Promise<Look> => {
      // A git that throws has not answered, which is the same to a caller as one that says it can't read the repository.
      const now = await this.#ctx.git.state(project.repoPath, review.base, review.tip).catch(() => null);
      if (now?.kind !== "ok") return "unread";
      return live.git.kind === "ok" && live.git.tipSha === now.tipSha && live.git.baseSha === now.baseSha && live.git.mergeBase === now.mergeBase ? "same" : "moved";
    };
    // The branches that carry work on an item say whether its words are behind or its phase is merged.
    const all = async (): Promise<Look> => {
      const [look, branches] = await Promise.all([refs(), checkCheckout ? this.#sameBranches(review, project, live).catch(() => false) : true]);
      return look === "same" && !branches ? "moved" : look;
    };
    const [first, checkout] = await Promise.all([all(), checkCheckout ? this.#sameCheckout(review, project, live).catch(() => false) : true]);
    // A ref can move while the checkout is still being looked up. What the caller stores next is bound to them all, so
    // they are the last thing read.
    const look = first !== "same" ? first : !checkout ? "moved" : checkCheckout ? await all() : "same";
    if (look === "same") return look;
    this.#live.delete(review.id);
    this.#ctx.changed(review.id);
    return look;
  }

  /** Whether a second look finds the commits that were read. False also when git can't be read, which `lookAgain` tells apart. */
  async stillCurrent(review: ReviewSummary, project: ProjectRow, live: Live, checkCheckout = false): Promise<boolean> {
    return (await this.lookAgain(review, project, live, checkCheckout)) === "same";
  }

  async tick(): Promise<void> {
    if (this.#ticking || this.#ctx.closed) return;
    this.#ticking = true;
    try {
      const now = Date.now();
      const watching = new Set<ReviewId>(this.#ctx.store.reviewsWithStartedThreads());
      for (const [id, at] of this.#watched) {
        if (now - at < WATCHED_MS) watching.add(id);
        else this.#watched.delete(id);
      }
      for (const id of watching) await this.#watchGit(id, now);
    } finally {
      this.#ticking = false;
    }
  }

  async #watchGit(id: ReviewId, now: number): Promise<void> {
    const last = this.#signatures.get(id);
    if (last !== undefined && now - last.at < GIT_WATCH_MS) return;
    const found = this.#ctx.found(id);
    if (found === null || found.review.settledAt !== null || this.#ctx.closed) return;
    const live = await this.liveOf(found.review, found.project, true);
    if (this.#ctx.closed) return;
    const branches = this.#ctx.store
      .threads(id)
      .filter((t) => t.mode === "worktree" && t.branch !== null)
      .map((t) => `${t.branch}=${live.heads.get(t.branch ?? "") ?? "-"}`);
    const signature = [live.git.kind === "ok" ? `${live.git.baseSha}:${live.git.tipSha}` : live.git.reason, live.tipCheckout ?? live.pinnedCheckout?.path ?? "", live.pinnedCheckout?.branch ?? "", ...branches].join("|");
    this.#signatures.set(id, { at: now, signature });
    // The first look has nothing to compare with, and what moved before it may be on screen as it was, so it says so once.
    if (last === undefined || last.signature !== signature) this.#ctx.changed(id);
  }

  /** Each item with its freshness. Freshness is all an agent is told of an item's standing, so the threads are read as stored and git is asked nothing about how a branch reads. */
  async agentItems(id: ReviewId, project: ProjectRow, live: Live, items: readonly Loaded[]): Promise<AgentContext["items"][number][]> {
    const threads = this.#ctx.store.threads(id);
    const listed: AgentContext["items"][number][] = [];
    for (const item of items) {
      const tipRev = live.tipBlobs === null ? null : fingerprint(item.content.files, live.tipBlobs);
      listed.push({ id: item.row.id, chapter: item.content.chapter, title: item.content.title, freshness: await this.#freshness(project.repoPath, live, threads, item, tipRev) });
    }
    return listed;
  }

  /** What a sync round asks for, from a reading of git. It says why while git can't be read, and both lists are empty. */
  async syncWork(id: ReviewId, project: ProjectRow, live: Live, items: readonly Loaded[]): Promise<SyncWork> {
    return syncOf(items, await this.agentItems(id, project, live, items), live);
  }

  /** What a tighten round asks for, from the stored words alone. Null while the review has no items. */
  tightenWork(id: ReviewId, items: readonly Loaded[]): TightenWork | null {
    if (items.length === 0) return null;
    return {
      items: items.filter(({ row, content }) => voiceIssues(content, `items/${row.id}/item.json`).length > 0).map(({ row }) => row.id),
      hasPath: readingPath(
        this.#ctx.store.path(id),
        items.map((item) => item.row.id),
      ) !== null,
      pr: prStanding(this.#ctx.store.pr(id)),
    };
  }

  watch(id: ReviewId): void {
    this.#watched.set(id, Date.now());
  }

  invalidate(id: ReviewId): void {
    this.#live.delete(id);
  }

  resetWatch(id: ReviewId): void {
    this.#signatures.delete(id);
  }

  forget(id: ReviewId): void {
    this.invalidate(id);
    this.#watched.delete(id);
    this.resetWatch(id);
    for (const key of this.#contents.keys()) if (key.startsWith(`${id}\0`)) this.#contents.delete(key);
  }
}
