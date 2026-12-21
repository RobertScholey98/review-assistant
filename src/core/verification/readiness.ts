/** Whether a review is complete, from facts alone. Pure, and free of Node, so the server and the window can both ask. */
import type { ChainN, ChainView, ItemId, ListedChain, ReviewView, WorkspaceMark } from "../types";
import type { Blocker, BlockerCode, OpenWork, Readiness, StaleReason, VerificationView } from "./types";

export type ReadinessFacts = {
  readonly review: Pick<ReviewView, "attention" | "git" | "impacts" | "items" | "files" | "threads" | "rounds" | "chains" | "itemChains" | "sync" | "tighten">;
  readonly marks: readonly WorkspaceMark[];
  /** Null when the review has no checkout to verify in. */
  readonly verification: Pick<VerificationView, "target" | "checkout" | "planProblem" | "tests"> | null;
  readonly outstanding?: readonly { chain: ChainN; message: string }[];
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
export const staleWords = (stale: readonly StaleReason[]): string => stale.map((s) => STALE[s]).join(" and ");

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
  for (const { path, fingerprint, coverage,gap } of review.files) {
    if(gap && !gap.treatment) blockers.push({key:"explain:"+gap.key,code:"unexplained",path,message:path+" · "+gap.reason+" Inspect it and record a decision, or update the explanation."});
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
  const message = chain.ask?.clarification ? "Reply to the clarification or resolve this conversation." : `Conversation ${n} ${CONVERSATION_WORDS[state]}.`;
  return [{ key: `chain:${n}`, code: CONVERSATION[state], chain: n, message, ...(shown ? { item: anchor.item } : {}) }];
}

function openWork({ review, work = [], outstanding = [] }: ReadinessFacts): Blocker[] {
  const round = (n: Blocker["round"], what: string, status: string): Blocker => ({ key: `round:${n}`, code: "round_open", round: n, message: `${what} ${n} isn't over: ${status}.` });
  const covered = new Set(work.map(w => w.round).filter(n => n !== undefined));
  const sameAction = (target: NonNullable<Blocker["target"]>) => work.some(({ target: t }) => {
    if (!t || t.kind !== target.kind) return false;
    if (t.kind === "session" && target.kind === "session") return t.key === target.key;
    if (t.kind === "release" && target.kind === "release") return t.operation === target.operation;
    return t.kind === "assignment" && target.kind === "assignment" && t.id === target.id;
  });
  const conversations = [...review.chains, ...review.itemChains].flatMap(conversation);
  const coveredChains = new Set(conversations.map(b => b.chain));
  const requests = new Map((review.rounds.open ?? []).map(r => [r.chain, "Send or withdraw the pending request."]));
  for (const r of outstanding) requests.set(r.chain, r.message);
  return [
    ...conversations,
    ...[...requests].flatMap(([chain, message]): Blocker[] => coveredChains.has(chain) ? [] :
      [{ key: `request:${chain}`, chain, message, code: "conversation_open" }]),
    ...review.rounds.underway.filter(r => !covered.has(r.n)).map((r) => round(r.n, "Round", r.status.kind)),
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
    ...(review.attention ?? []).filter((a) => a.kind !== "changed" && a.kind !== "test" && !a.chain && !(a.target && sameAction(a.target)))
      .map((a): Blocker => ({ key: `attention:${a.id}`, code: "attention", message: a.title, item: a.item, target: a.target })),
    ...work.map((w): Blocker => ({ key: `work:${w.id}`, code: "work_open", message: w.title, item: w.item, target: w.target })),
  ];
}

/**
 * A required command must have passed on the very commit the review shows. Any other needn't run, but once it has, a
 * run that is active, that didn't pass on this code, or whose failure nothing has answered since is a fact as well.
 */
function tests({ review, verification }: ReadinessFacts): Blocker[] {
  const one = (code: BlockerCode, message: string, plan?: string): Blocker => ({ key: plan === undefined ? "tests" : `tests:${plan}`, code, message, ...(plan === undefined ? {} : { plan }) });
  if (verification === null) return [one("tests_unavailable", "No checkout has the review's branch out, so its tests can't be checked.")];
  const { checkout, target, planProblem } = verification;
  if (checkout.kind === "unavailable") return [one("tests_unavailable", checkout.reason)];

  const missing = verification.tests.some((t) => t.required && t.offered) ? [] : [one("tests_missing", planProblem ?? "The project offers no test command.")];
  return [...missing, ...verification.tests.flatMap(({ plan, offered, required, run, stale, failure }): Blocker[] => {
    const elsewhere = run !== null && ([run.revision.head, target.head].some((head) => review.git.kind === "ok" && head !== review.git.tipSha) || checkout.reason !== null);
    const moved = stale.length > 0 || elsewhere;
    const unresolved = failure === null ? "" : `"${plan}" ${failure.outcome === "timed_out" ? "timed out" : "failed"} on ${failure.head.slice(0, 10)} and hasn't passed on a commit since.`;
    if (run?.outcome === "running") return [one("tests_running", `"${plan}" is running.${moved ? " It started on other code, so this code needs a run of its own." : ""}`, plan)];
    if (!offered) {
      // With no usable manifest nothing is offered, which is said once above.
      if (planProblem !== null || (!required && failure === null)) return [];
      return [one("tests_missing", `${required ? `"${plan}" is required, but` : `${unresolved} Now`} the project no longer offers it. Restore the script, or say that it's no longer needed.`, plan)];
    }
    if (!required) {
      if (run !== null && !moved && run.outcome !== "passed") return [one("tests_failed", run.detail ?? `"${plan}" didn't pass.`, plan)];
      return failure === null ? [] : [one("tests_failed", `${unresolved} Run it again.`, plan)];
    }
    if (run === null) return [one("tests_not_run", `"${plan}" hasn't run.`, plan)];
    if (moved) return [one("tests_stale", `"${plan}" last ran on ${staleWords(stale.length > 0 ? stale : ["commit"])}.${failure === null ? "" : ` ${unresolved}`}`, plan)];
    if (run.outcome !== "passed") return [one("tests_failed", run.detail ?? `"${plan}" didn't pass.`, plan)];
    const { uncommitted } = run.revision;
    return uncommitted === 0 ? [] : [one("tests_uncommitted", `"${plan}" passed with ${uncommitted} uncommitted ${uncommitted === 1 ? "file" : "files"}, which the review doesn't show.`, plan)];
  })];
}

/**
 * A review is ready when every current file and item is approved, nothing is parked, unresolved or underway, and the
 * required tests passed on the commit it shows. Each fact that isn't so is a blocker of its own. Private notes and archiving
 * play no part.
 */
export function readiness(facts: ReadinessFacts): Readiness {
  const blockers = [...decisions(facts), ...openWork(facts), ...tests(facts)];
  return { ready: blockers.length === 0, blockers };
}
