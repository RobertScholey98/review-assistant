import { privateLabel } from "./navigation/copy";
import { UNASKED_CLASS } from "../core/machines";
import type { ItemId, ReviewId, ReviewView, UnaskedClass, UnaskedThread, UserAction } from "../core/types";

/**
 * A notice in the active window or dialog. A failure says what the user tried, then why it didn't happen, and stays until they
 * close it or the next step they take succeeds. A success says what the app did, for a step whose result shows nowhere
 * else, and goes by itself. News says what changed while they looked elsewhere, and goes after `ms` when it is given. The
 * window shows one such notice at a time, and the next takes its place. A standing notice, such as the news of a worktree
 * T3 gave unasked, sits apart from that one: it stays until it is closed. `action` is one way on from the notice, such as
 * Undo.
 */
export type Notice = {
  /** A transient action that belongs only to the workspace that issued it. */
  readonly review?: ReviewId;
  readonly title: string;
  readonly detail: string;
  readonly tone?: "success" | "info" | "warning";
  readonly action?: { readonly label: string; readonly run: () => void };
  /** How long it shows before it goes by itself. */
  readonly ms?: number;
};

export function approvalDetail(view: ReviewView, item: ItemId): string {
  const affected = view.files.filter(f => f.items.includes(item));
  if (!affected.length) return "No changed file is linked to this item.";
  let count = 0;
  let total = 0;
  for (const file of affected) {
    const coverage = file.coverage;
    if (coverage?.total == null) {
      const rest = affected.filter(f => !f.coverage?.approved).length;
      return rest === 0 ? "All linked files approved." : rest === 1 ? "One linked file still needs review." : `${rest} linked files still need review.`;
    }
    count += coverage.covered;
    total += coverage.total;
  }
  if (total && count === total) {
    if (total === 1) return "The linked change is approved.";
    return affected.length === 1 ? `All ${total} changes in the linked file approved.` : `${total} changes approved across ${affected.length} files.`;
  }
  return `${count} of ${total} ${total === 1 ? "change" : "changes"} approved in ${affected.length === 1 ? "the linked file" : "the linked files"}.`;
}

/** Display copy only. Keep actions and expiry attached to the original event. */
export function privateNotice(notice: Notice): Notice {
  return { ...notice, title: privateLabel(notice.title), detail: privateLabel(notice.detail) };
}

/** How long news that offers a way on shows: a dive's question, or a chain's reply. */
export const NEWS_MS = 8000;

const UNASKED: Record<UnaskedThread, string> = {
  ask: "an Ask's thread",
  disposable: "a discussion thread",
  dive: "a dive's thread",
  author: "the thread making your requested changes",
  tip: "a thread on the tip branch",
};

const SETTING =
  "T3's defaultThreadEnvMode setting is worktree, so it starts every thread in a new one. Set it to local, for this project or for every project in T3's preferences, and threads like this start in the project folder.";

/** What a worktree T3 gave unasked means for each class of thread: nothing lost for one that talks, and commits in the wrong place for one on the tip. */
const UNASKED_NEWS: Record<UnaskedClass, Pick<Notice, "detail" | "tone">> = {
  talk: { detail: `The app asked for no worktree, since this thread changes no code, and the thread works anyway. ${SETTING}`, tone: "info" },
  tip: {
    detail: `The app asked for no worktree, so this thread would work where the tip branch is checked out. Its commits may be on the worktree's branch and not on the tip, so look for them there. ${SETTING}`,
    tone: "warning",
  },
};

/**
 * The news that T3 gave a thread a worktree the app did not ask for, which the window shows once in a run of the app for
 * each class. It names the T3 setting that does it and the value that stops it, for someone who has never met the
 * setting. It stands until it is closed, since it asks the user to change something.
 */
export function worktreeNotice(thread: UnaskedThread): Notice {
  return { title: `T3 gave ${UNASKED[thread]} a worktree`, ...UNASKED_NEWS[UNASKED_CLASS[thread]] };
}

type Step = "list" | "load" | "item" | "diff" | "new_review" | "skill" | "repo" | "dive" | "comment" | "question" | "discussion" | "ask_again" | "update" | "check" | "download";

const STEP: Record<Step, string> = {
  list: "Couldn't refresh the reviews",
  load: "Couldn't load the review",
  item: "Couldn't load the item",
  diff: "Couldn't load the diff",
  new_review: "Couldn't start the review",
  skill: "Couldn't reinstall the skill",
  repo: "Couldn't read that folder",
  dive: "Couldn't start the dive",
  comment: "Couldn't add your comment",
  question: "Couldn't ask your question",
  discussion: "Couldn't start a thread to discuss your comment",
  ask_again: "Couldn't ask the dive again",
  update: "Couldn't restart into the update",
  check: "Couldn't check for updates",
  download: "Couldn't download the update",
};

/** The step that failed, named as the user took it, so a notice that came while they looked elsewhere still says what was lost. */
export function failedTitle(action: UserAction | Step): string {
  if (typeof action === "string") return STEP[action];
  switch (action.kind) {
    case "approve":
      return "Couldn't approve the item";
    case "unapprove":
      return "Couldn't take the approval back";
    case "retry_start":
      return "Couldn't start the thread again";
    case "close_thread":
      return "Couldn't close the thread";
    case "reopen_thread":
      return "Couldn't reopen the thread";
    case "check":
      return "Couldn't check git";
    case "set_refs":
      return "Couldn't change the branches";
    case "rename":
      return "Couldn't rename the review";
    case "settle":
      return action.settled ? "Couldn't settle the review" : "Couldn't bring the review back";
    case "answer_dive":
      return "Couldn't send your words to the dive";
    case "retry_dive":
      return "Couldn't retry the dive";
    case "drop_dive":
      return "Couldn't discard the dive";
    case "remove_dive":
      return "Couldn't remove the dive";
    case "restore_dive":
      return "Couldn't put the dive back";
    case "request_chain":
      return "Couldn't add your request";
    case "approve_chain":
      return "Couldn't approve the comment";
    case "withdraw_chain":
      return "Couldn't take the comment out of the round";
    case "send_round":
      return "Couldn't send the round";
    case "retry_round":
      return "Couldn't send the round again";
    case "send_sync":
      return "Couldn't send the sync";
    case "send_tighten":
      return "Couldn't send the request to tighten";
    case "ask_chain":
      return "Couldn't send your question";
    case "retry_ask":
      return "Couldn't send your question again";
    case "discuss_chain":
      return "Couldn't start a thread to discuss the comment";
  }
}
