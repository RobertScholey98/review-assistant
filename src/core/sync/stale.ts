import { digest } from "../decisions/ranges";
import { fail, type Failure, type GitState, type ItemId, type Stale, type StaleReason, type UserAction, type WorkspaceMark } from "../types";

type Refusal<E extends Failure = Failure> = { readonly ok: false; readonly error: E };

/** How many characters of the token each part takes. */
const PART = 16;

/** What each part of the token says moved, in the order the parts are written and compared. */
const PARTS: readonly StaleReason[] = ["item_rewritten", "code_changed", "decided_elsewhere", "check_needed"];

const part = (values: unknown): string => digest(values).slice(0, PART);

/**
 * The token an item is decided against. A client reads it with the item and sends it back as `expected`, and to the
 * client it is one opaque string. The parts are for the server only: each is the start of a hash of one thing a
 * decision rests on, so a token that is no longer current says which of them moved. In order, they are the item's
 * words, the three commits of the comparison, the item's decisions so far, and the requests and conversations there are
 * to check on it.
 */
export function itemToken(
  item: { readonly id: ItemId; readonly revision: number; readonly hash: string },
  git: Pick<Extract<GitState, { kind: "ok" }>, "baseSha" | "mergeBase" | "tipSha">,
  sequence: number,
  feedback: string | undefined,
): string {
  return [
    part([item.id, item.revision, item.hash]),
    part([git.baseSha, git.mergeBase, git.tipSha]),
    part([item.id, sequence]),
    part([item.id, feedback]),
  ].join("");
}

/**
 * What moved between the token a client sent and the current one: the first part that differs. A token that is not this
 * item's at all differs in the first part, and the user has to read the item again, which is what that part says.
 * Null when nothing can be said: the tokens are the same, or there is no current one to compare with.
 */
export function whatMoved(sent: string, current: string | null | undefined): StaleReason | null {
  if (typeof current !== "string" || sent === current) return null;
  const at = PARTS.findIndex((_, i) => sent.slice(i * PART, (i + 1) * PART) !== current.slice(i * PART, (i + 1) * PART));
  return PARTS[at] ?? "item_rewritten";
}

/** What happened and what to do about it. Each is true of an approval, a reopening and any other decision. */
const SAYS: Record<StaleReason, string> = {
  item_rewritten: "This item was rewritten after you read it. Read it as it is now, then decide again.",
  code_changed: "The code changed after you read it. Check the current code, then decide again.",
  decided_elsewhere: "A decision here was made or undone after you read it. Check how it stands now, then decide again.",
  check_needed: "The questions, requests or code to check on this item changed, or were not checked. Check them as they are now, then decide again.",
};

/**
 * Refuses a decision because what it rested on moved, and says where things stand now. `nothing` is what the caller
 * asked for and did not get: an approval, or any other change, such as a reopening.
 */
export function stale(
  reason: StaleReason,
  now: { readonly revision: number | null; readonly token: string | null; readonly check?: string | undefined },
  nothing: "approved" | "changed" = "approved",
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
    },
  };
}

/**
 * For a caller that must say what it read: refuses a decision sent without it, and answers null for anything else.
 * An approval and a reopening are decided against `expected`. A file or block approval is decided against `previous`,
 * the selection the user saw, and one without it already decides nothing for any caller, so this only names the mistake
 * before git is read. A round sent again is left out: its `expected` is compared as an empty list when missing, so it
 * is refused whenever the round has anything to compare. A note is left out too: it is not a decision.
 */
export function missingExpected(action: UserAction | WorkspaceMark): Refusal | null {
  if (action.kind === "approve" && action.expected === undefined)
    return fail("usage", "an approval is sent with `expected`, the decision token read with the item");
  if (action.kind === "unapprove" && action.expected === undefined)
    return fail("usage", "a reopening is sent with `expected`, the decision token read with the item");
  if (action.kind === "file" && action.previous === undefined)
    return fail("usage", "a file decision is sent with `previous`, the changes that were checked when it was made");
  return null;
}
