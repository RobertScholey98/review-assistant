import type { RobAction } from "../core/types";

/** A failure notice: what Rob tried, then why it didn't happen. A success one says what it did, for a step whose result shows nowhere else. */
export type Notice = { readonly title: string; readonly detail: string; readonly tone?: "success" };

type Step = "list" | "load" | "item" | "diff" | "new_review" | "skill" | "repo";

const STEP: Record<Step, string> = {
  list: "Couldn't refresh the reviews",
  load: "Couldn't load the review",
  item: "Couldn't load the item",
  diff: "Couldn't load the diff",
  new_review: "Couldn't start the review",
  skill: "Couldn't reinstall the skill",
  repo: "Couldn't read that folder",
};

/** The step that failed, named as Rob took it, so a notice that came while he looked elsewhere still says what was lost. */
export function failedTitle(action: RobAction | Step): string {
  if (typeof action === "string") return STEP[action];
  switch (action.kind) {
    case "approve":
      return "Couldn't approve the item";
    case "unapprove":
      return "Couldn't take the approval back";
    case "start_thread":
      return "Couldn't start the thread";
    case "send":
      return "Couldn't send the follow-up";
    case "retry_start":
      return "Couldn't start the thread again";
    case "close_thread":
      return "Couldn't close the thread";
    case "reopen_thread":
      return "Couldn't reopen the thread";
    case "check":
      return "Couldn't check the threads";
    case "set_draft":
      return "Couldn't keep the draft";
    case "set_refs":
      return "Couldn't change the branches";
    case "rename":
      return "Couldn't rename the review";
    case "archive":
      return action.archived ? "Couldn't archive the review" : "Couldn't bring the review back";
  }
}
