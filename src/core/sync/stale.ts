import { digest } from "../decisions/ranges";
import { fail, type Failure, type GitState, type ItemId, type RoundN, type Stale, type StaleReason, type UserAction, type WorkspaceMark } from "../types";
import type { VerificationAction } from "../verification/types";

type Refusal<E extends Failure = Failure> = { readonly ok: false; readonly error: E };

/** How many characters of the token each part takes. */
const PART = 16;

/** What each part of the token says moved, in the order the parts are written and compared. */
const PARTS: readonly StaleReason[] = ["item_rewritten", "code_changed", "decided_elsewhere", "check_needed"];

const part = (values: unknown): string => digest(values).slice(0, PART);

type Row = { readonly id: ItemId; readonly revision: number; readonly hash: string };
type Commits = Pick<Extract<GitState, { kind: "ok" }>, "baseSha" | "mergeBase" | "tipSha">;

/**
 * The token an item is decided against. A client reads it with the item and sends it back as `expected`, and to the
 * client it is one opaque string. The parts are for the server only: each is the start of a hash of one thing a
 * decision rests on, so a token that is no longer current says which of them moved. In order, they are the item's
 * words, the three commits of the comparison, the item's decisions so far, and the requests and conversations there are
 * to check on it.
 */
export function itemToken(item: Row, git: Commits, sequence: number, feedback: string | undefined): string {
  return [
    part([item.id, item.revision, item.hash]),
    part([git.baseSha, git.mergeBase, git.tipSha]),
    part([item.id, sequence]),
    part([item.id, feedback]),
  ].join("");
}

/**
 * The token as it was before it had parts: one hash of the same things, also 64 hex characters. A page that was loaded
 * before revdoc was updated still sends it. A finished review's saved token hashes it for each item (`decisionDigest`
 * in `src/core/coverage.ts`), so what it answers must never change.
 */
export function itemDigest(item: Row, git: Commits, sequence: number, feedback: string | undefined): string {
  return digest([item.id, item.revision, item.hash, git.baseSha, git.mergeBase, git.tipSha, sequence, feedback]);
}

/** What the current token of an item was made from. */
export type TokenSource = { readonly git: GitState; readonly item: Row; readonly sequence: number; readonly feedback: string | undefined };

/**
 * What moved between the token a client sent and the current one: the first part that differs. A token that is not this
 * item's at all differs in the first part, and the user has to read the item again, which is what that part says.
 * Null when nothing can be said: the tokens are the same, or there is no current one to compare with.
 *
 * With `source`, one token is told apart first: the old single hash of the item exactly as it stands. Nothing moved
 * under it, and the answer is `read_again`. An old token for an item that has changed since cannot be told from any
 * other token that differs. It is one hash, so it differs in the first part, and it is answered as `item_rewritten`
 * whatever moved.
 */
export function whatMoved(sent: string, current: string | null | undefined, source?: TokenSource): StaleReason | null {
  if (typeof current !== "string" || sent === current) return null;
  if (source?.git.kind === "ok" && sent === itemDigest(source.item, source.git, source.sequence, source.feedback)) return "read_again";
  const at = PARTS.findIndex((_, i) => sent.slice(i * PART, (i + 1) * PART) !== current.slice(i * PART, (i + 1) * PART));
  return PARTS[at] ?? "item_rewritten";
}

/** What happened and what to do about it. Each is true of an approval, a reopening and any other decision. */
const SAYS: Record<StaleReason, string> = {
  item_rewritten: "This item was rewritten after you read it. Read it as it is now, then decide again.",
  code_changed: "The code changed after you read it. Check the current code, then decide again.",
  decided_elsewhere: "A decision here was made or undone after you read it. Check how it stands now, then decide again.",
  check_needed: "The questions, requests or code to check on this item changed, or were not checked. Check them as they are now, then decide again.",
  read_again: "You read this before revdoc was updated. Read it as it is now, then decide again.",
  round_sent: "More than one round of this kind was sent after the one you saw. Check how the review stands now, then send it again if it is still needed.",
  tests_run: "These tests were run more than once after the run you saw. Check the latest result, then run them again if it is still needed.",
};

/**
 * Refuses a decision because what it rested on moved, and says where things stand now. `nothing` is what the caller
 * asked for and did not get: an approval, or any other change, such as a reopening, a round that was not sent or a
 * command that was not run.
 */
export function stale(
  reason: StaleReason,
  now: { readonly revision: number | null; readonly token: string | null; readonly check?: string | undefined; readonly round?: RoundN; readonly run?: string },
  nothing: "approved" | "changed" | "sent" | "run" = "approved",
): Refusal<Stale> {
  return {
    ok: false,
    error: {
      code: "stale",
      message: `${SAYS[reason]} Nothing was ${nothing}.`,
      reason,
      revision: now.revision,
      token: now.token,
      ...(now.check !== undefined && { check: now.check }),
      ...(now.round !== undefined && { round: now.round }),
      ...(now.run !== undefined && { run: now.run }),
    },
  };
}

/**
 * Refuses a decision because git could not be read at the last look before it would have been stored. Whether the code
 * moved is not known then, so this is no `stale` refusal and names no reason: it says what is known, and that nothing
 * was decided.
 */
export function gitUnread(nothing: "approved" | "changed" = "approved"): Refusal {
  return fail("git_unavailable", `Git couldn't be read just now, so it isn't known whether the code changed. Refresh the comparison and try again. Nothing was ${nothing}.`);
}

/**
 * Refuses a decision whose second look at the refs did not find the commits that were read: as `code_changed` when git
 * names other commits, and as unreadable when git did not answer. Nothing is at hand to send instead in either case.
 */
export function lookedAgain(look: "moved" | "unread", nothing: "approved" | "changed" = "changed"): Refusal {
  return look === "unread" ? gitUnread(nothing) : stale("code_changed", { revision: null, token: null }, nothing);
}

/**
 * For a caller that must say what it read: refuses a decision sent without it, and answers null for anything else.
 * An approval and a reopening are decided against `expected`. A file or block approval is decided against `previous`,
 * the selection the user saw, and one without it already decides nothing for any caller, so this only names the mistake
 * before git is read. A round sent again is left out: its `expected` is compared as an empty list when missing, so it
 * is refused whenever the round has anything to compare.
 *
 * A note and a reminder are no decisions, but they are words, and they are compared with `previous` only when it is
 * sent. One sent without it would be written over words its user never saw, so it is asked for too. A note says twice
 * what was read: its words, and in `previousNotes` the version of the code each of them is about, which can differ
 * under the same words.
 *
 * A Sync, a Tighten and a run of a test command decide nothing either, and each starts work. One sent again without
 * `previous` starts that work a second time once the first is over, so it is asked for too.
 */
export function missingExpected(action: UserAction | WorkspaceMark | VerificationAction): Refusal | null {
  if (action.kind === "approve" && action.expected === undefined)
    return fail("usage", "an approval is sent with `expected`, the decision token read with the item");
  if (action.kind === "unapprove" && action.expected === undefined)
    return fail("usage", "a reopening is sent with `expected`, the decision token read with the item");
  if (action.kind === "file" && action.previous === undefined)
    return fail("usage", "a file decision is sent with `previous`, the changes that were checked when it was made");
  if (action.kind === "note" && action.previous === undefined)
    return fail("usage", "a note is sent with `previous`, the note's text as it was read, which is empty when there was none");
  if (action.kind === "note" && action.previousNotes === undefined)
    return fail("usage", "a note is sent with `previousNotes`, the notes on the item as they were read, which is empty when there were none");
  if (action.kind === "park" && action.previous === undefined)
    return fail("usage", "a reminder is sent with `previous`, the reminder as it was read: null when the item was parked without one, false when it was not parked");
  if ((action.kind === "send_sync" || action.kind === "send_tighten") && action.previous === undefined)
    return fail("usage", "a sync or a tighten is sent with `previous`, the number of the review's last round of that kind as it was read, which is null when it had none");
  if (action.kind === "run_tests" && action.previous === undefined)
    return fail("usage", "a test run is sent with `previous`, the id of the command's last run as it was read, which is null when it had none");
  return null;
}
