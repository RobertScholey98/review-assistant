import { existsSync } from "node:fs";
import type { HomeReviews, V1Archive } from "../home";
import { fail, ok, type Result, type ReviewId, type ReviewListing, type ReviewSummary } from "../types";
import type { ReviewSessions } from "../bridge/registry";
import { sessionBusy } from "../bridge/choices";
import { commentedItems, mergedIntoBase, tally } from "../machines";
import type { ReviewContext } from "./context";
import { underWay, type ReviewReadings } from "./readings";
import { projectIdOf } from "./projects";

type Host = {
  readonly sessions: Pick<ReviewSessions, "list">;
};

/** Home, project listings and the legacy review archive. */
export class ReviewIndex {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  async home(archive?: V1Archive): Promise<Result<HomeReviews>> {
    const list = await this.list({ includeCheckout: true });
    if (!list.ok) return list;
    if (!archive) return ok({ reviews: list.data });
    const decisions = this.#ctx.store.v1Resolutions();
    const reviews = archive.reviews.flatMap(review => {
      const decision = decisions.get(review.id);
      if (decision?.replacement) return [];
      return [decision ? { ...review, settledAt: decision.settledAt } : review];
    });
    return ok({ reviews: list.data, legacy: { ...archive, reviews } });
  }

  settleV1(source: ReviewId): Result<null> {
    this.#ctx.store.resolveV1(source, this.#ctx.at(), null);
    this.#ctx.emit({ kind: "reviews" });
    return ok(null);
  }

  async list({ includeCheckout = false }: { includeCheckout?: boolean } = {}): Promise<Result<ReviewListing[]>> {
    const listings: ReviewListing[] = [];
    for (const review of this.#ctx.store.reviews()) {
      const listing = await this.#listing(review, includeCheckout);
      if (listing !== null) listings.push(listing);
    }
    return ok(listings.sort((a, b) => (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0)));
  }

  async #listing(review: ReviewSummary, includeCheckout: boolean): Promise<ReviewListing | null> {
    const project = this.#ctx.store.project(review.projectId);
    if (project === null) return null;
    const live = await this.#reads.liveUnlessSettled(review, project);
    const items = this.#reads.items(review.id);
    const threads = await this.#reads.threads(review.id, project.repoPath, live, true);
    const listings = await this.#reads.listings(review.id, project.repoPath, live, items, threads, commentedItems(this.#ctx.store.itemChainStands(review.id)));
    const moments = [review.createdAt, this.#ctx.store.latestRevisionAt(review.id), ...threads.map((t) => t.row.activeAt), ...[...this.#ctx.store.verdicts(review.id).values()].map((v) => v.at)];
    const counts = tally(listings);
    const sessions = this.#host.sessions.list(review.id);
    const busy = sessions?.filter(sessionBusy);
    return {
      ...review,
      ...(busy && { activity: { active: busy.length, waiting: busy.filter((s) => s.pending || s.status === "unreachable").length } }),
      projectName: project.name,
      ...(includeCheckout && {
        checkoutPath: this.#ctx.store.local<{ checkout?: string }>(review.id, "settings", "plan")?.checkout ?? project.repoPath,
      }),
      tally: counts,
      threads: { open: threads.filter(underWay).length, failed: threads.filter((t) => t.phase.kind === "start_failed").length },
      generating: items.length === 0 && (sessions?.some((s) => s.role === "writer")
        ? !!busy?.some((s) => s.role === "writer") : threads.some((t) => underWay(t) && t.row.purpose === "generate")),
      merged: mergedIntoBase(review.settledAt !== null, live.git, counts),
      activeAt: moments.reduce<string>((latest, at) => (at !== null && at > latest ? at : latest), review.createdAt),
    };
  }

  /** Reviews in the project a folder is in, or every review when no folder is given. */
  async listReviews(path: string | null): Promise<Result<ReviewListing[]>> {
    const all = await this.list();
    if (!all.ok || path === null) return all;
    const repo = existsSync(path) ? await this.#ctx.git.repoOf(path) : null;
    if (repo === null) return fail("not_found", `${path} is not inside a git repository`);
    const project = projectIdOf(repo.gitDir);
    return ok(all.data.filter((r) => r.projectId === project));
  }
}
