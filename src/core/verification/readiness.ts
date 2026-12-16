/** Whether a review is complete, from facts alone. Pure, and free of Node, so the server and the window can both ask. */
import type { ChainView, ItemId, ListedChain, ReviewView, WorkspaceMark } from "../types";
import type { Blocker, BlockerCode, OpenWork, Readiness, StaleReason, VerificationView } from "./types";

export type ReadinessFacts = {
  readonly review: Pick<ReviewView, "attention" | "git" | "impacts" | "items" | "files" | "threads" | "rounds" | "chains" | "itemChains" | "sync" | "tighten">;
  readonly marks: readonly WorkspaceMark[];
  /** Null when the review has no checkout to verify in. */
  readonly verification: Pick<VerificationView, "target" | "checkout" | "planProblem" | "tests"> | null;
  readonly work?: readonly OpenWork[];
};

const STALE: Readonly<Record<StaleReason, string>> = {
  commit: "another commit",
  branch: "another branch",
  checkout: "another checkout",
  files: "other uncommitted files or settings",
  command: "an earlier version of the command",
  changed_during_run: "files that changed while they ran",
  unreadable: "a checkout that can't be read now",
};

function decisions({ review, marks }: ReadinessFacts): Blocker[] {
  const blockers: Blocker[] = [];
  if (review.git.kind !== "ok") blockers.push({ key: "comparison", code: "comparison_unavailable", message: review.git.reason });
  else if (review.items.length === 0 && review.files.length === 0) blockers.push({ key: "comparison", code: "nothing_to_review", message: "The review has no items and no changed files." });

  const parked = new Map<ItemId, boolean>();
  const whole = new Map<string, string>();
  for (const mark of marks) {
    if (mark.kind === "park") parked.set(mark.item, mark.value);
    if (mark.kind === "file" && mark.value === "all") whole.set(mark.path, mark.fingerprint);
  }
  for (const impact of review.impacts ?? []) {
    blockers.push({ key: "impact:" + impact.key, code: "dependency_check", path: impact.path,
      message: "Check how " + impact.path + " affects earlier approvals." });
  }
  for (const { id, title, approval, reviewCheck } of review.items) {
    if (reviewCheck) {
      const reason = reviewCheck.questions.length ? "has questions for you" : "needs you to check its latest code";
      blockers.push({ key: "check:" + id, code: "item_check", item: id, message: "“" + title + "” " + reason + "." });
    } else if (approval.state === "stale") blockers.push({ key: `item:${id}`, code: "item_changed", item: id, message: `"${title}" changed since it was approved.` });
    else if (approval.state === "none") blockers.push({ key: `item:${id}`, code: "item_unapproved", item: id, message: `"${title}" isn't approved.` });
    if (parked.get(id) === true) blockers.push({ key: `park:${id}`, code: "item_parked", item: id, message: `"${title}" is parked.` });
  }
  for (const { path, fingerprint, coverage } of review.files) {
    // Coverage already counts the marks. A server that sends none leaves only an exact whole-file mark to go by.
    if (coverage === undefined ? fingerprint !== undefined && whole.get(path) === fingerprint : coverage.approved) continue;
    blockers.push(
      coverage?.changed
        ? { key: `file:${path}`, code: "file_changed", path, message: `${path} changed since it was approved.` }
        : { key: `file:${path}`, code: "file_unapproved", path, message: `${path} isn't fully approved.` },
    );
  }
  return blockers;
}

const CONVERSATION = { open: "conversation_open", working: "conversation_working", waiting: "conversation_waiting" } as const;
const CONVERSATION_WORDS = { open: "has words no agent has taken up", working: "waits on an agent", waiting: "has a reply to look at" } as const;

/** Every conversation counts until the user resolves it, those about removed items too. */
function conversation(chain: ChainView | ListedChain): Blocker[] {
  const { n, state, anchor } = chain;
  if (state === "approved") return [];
  const shown = "item" in anchor && !("gone" in chain && chain.gone);
  return [{ key: `chain:${n}`, code: CONVERSATION[state], chain: n, message: `Conversation ${n} ${CONVERSATION_WORDS[state]}.`, ...(shown ? { item: anchor.item } : {}) }];
}

function openWork({ review, work = [] }: ReadinessFacts): Blocker[] {
  const round = (n: Blocker["round"], what: string, status: string): Blocker => ({ key: `round:${n}`, code: "round_open", round: n, message: `${what} ${n} isn't over: ${status}.` });
  return [
    ...[...review.chains, ...review.itemChains].flatMap(conversation),
    // The open round needs no entry of its own: each of its requests is an open conversation above.
    ...review.rounds.underway.map((r) => round(r.n, "Round", r.status.kind)),
    ...(review.sync.round === null ? [] : [round(review.sync.round.n, "Sync round", review.sync.round.status.kind)]),
    ...(review.tighten === null ? [] : [round(review.tighten.n, "Tighten round", review.tighten.status.kind)]),
    ...review.threads.flatMap(({ n, title, phase, scope, work: branch }): Blocker[] => {
      const why =
        phase.kind === "starting" ? "is starting"
        : phase.kind === "start_failed" ? "couldn't start"
        : phase.kind !== "started" ? null
        : branch?.state === "ahead" ? "has commits the review's tip lacks"
        : scope.kind === "item" ? "is open"
        // A review's author stays open between rounds, and the app can't see whether it works. Its rounds say that.
        : null;
      return why === null ? [] : [{ key: `thread:${n}`, code: "thread_open", thread: n, message: `Thread "${title}" ${why}.`, ...(scope.kind === "item" ? { item: scope.item } : {}) }];
    }),
    // Entries about changed code and tests restate what approvals and results say themselves.
    ...(review.attention ?? []).filter((a) => a.kind !== "changed" && a.kind !== "test").map((a): Blocker => ({ key: `attention:${a.id}`, code: "attention", message: a.title, ...(a.item === undefined ? {} : { item: a.item }) })),
    ...work.map((w): Blocker => ({ key: `work:${w.id}`, code: "work_open", message: w.title, ...(w.item === undefined ? {} : { item: w.item }) })),
  ];
}

function tests({ review, verification }: ReadinessFacts): Blocker[] {
  const one = (code: BlockerCode, message: string, plan?: string): Blocker => ({ key: plan === undefined ? "tests" : `tests:${plan}`, code, message, ...(plan === undefined ? {} : { plan }) });
  if (verification === null) return [one("tests_unavailable", "No checkout has the review's branch out, so its tests can't be checked.")];
  const { checkout, target } = verification;
  if (checkout.kind === "unavailable") return [one("tests_unavailable", checkout.reason)];
  const required = verification.tests.filter((t) => t.required);
  if (required.length === 0) return [one("tests_missing", verification.planProblem ?? "The project offers no test command.")];

  // An optional command needn't run, but a failure of it on this code is a fact like any other.
  const failing = verification.tests.filter((t) => !t.required && t.offered && t.stale.length === 0 && t.run?.outcome === "failed");
  return [...required, ...failing].flatMap(({ plan, run, stale }): Blocker[] => {
    if (run === null) return [one("tests_not_run", `"${plan}" hasn't run.`, plan)];
    const elsewhere = [run.revision.head, target.head].some((head) => review.git.kind === "ok" && head !== review.git.tipSha) || checkout.reason !== null;
    if (stale.length > 0 || elsewhere) return [one("tests_stale", `"${plan}" last ran on ${(stale.length > 0 ? stale : (["commit"] as const)).map((s) => STALE[s]).join(" and ")}.`, plan)];
    if (run.outcome === "running") return [one("tests_running", `"${plan}" is running.`, plan)];
    if (run.outcome !== "passed") return [one("tests_failed", run.detail ?? `"${plan}" didn't pass.`, plan)];
    const { uncommitted } = run.revision;
    return uncommitted === 0 ? [] : [one("tests_uncommitted", `"${plan}" passed with ${uncommitted} uncommitted ${uncommitted === 1 ? "file" : "files"}, which the review doesn't show.`, plan)];
  });
}

/**
 * A review is ready when every current file and item is approved, nothing is parked, unresolved or underway, and the
 * tests passed on the commit it shows. Each fact that isn't so is a blocker of its own. Private notes and archiving
 * play no part.
 */
export function readiness(facts: ReadinessFacts): Readiness {
  const blockers = [...decisions(facts), ...openWork(facts), ...tests(facts)];
  return { ready: blockers.length === 0, blockers };
}
