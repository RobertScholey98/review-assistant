import type { UserAction } from "../core/types";

/**
 * A notice at the foot of the page. A failure says what the user tried, then why it didn't happen, and stays until they close
 * it. A success says what the app did, for a step whose result shows nowhere else, and news says what changed while they
 * looked elsewhere. Those two go by themselves, after `ms` when it is given. `action` is one way on from the notice,
 * such as Undo.
 */
export type Notice = {
  readonly title: string;
  readonly detail: string;
  readonly tone?: "success" | "info";
  readonly action?: { readonly label: string; readonly run: () => void };
  /** How long it shows before it goes by itself. */
  readonly ms?: number;
};

/** How long news that offers a way on shows: a dive's question, or a chain's reply. */
export const NEWS_MS = 8000;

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
    case "start_thread":
      return "Couldn't start the thread";
    case "update_all":
      return "Couldn't start the threads";
    case "retry_start":
      return "Couldn't start the thread again";
    case "close_thread":
      return "Couldn't close the thread";
    case "reopen_thread":
      return "Couldn't reopen the thread";
    case "check":
      return "Couldn't check git";
    case "set_draft":
      return "Couldn't keep the draft";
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
    case "ask_chain":
      return "Couldn't send your question";
    case "retry_ask":
      return "Couldn't send your question again";
    case "discuss_chain":
      return "Couldn't start a thread to discuss the comment";
  }
}
