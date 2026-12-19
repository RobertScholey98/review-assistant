/** What is left of an assignment once its writer is gone, and the reply the app writes for a commit that has none. Pure. */
import { commentTrailer } from "../machines";
import type { ChainN, ReviewId } from "../types";
import type { Commit } from "./checkout";
import { accountedFor, type AssignmentView, type Recovery, type RequestRef } from "./types";

/** What a recovered reply opens with, so that nobody takes it for the writer's own words. */
export const RECOVERED = "Recovered by Review Assistant";
/** How many of a commit's files a recovered reply names. */
const FILES_SHOWN = 8;

/** The reply for a chain whose writer committed and stopped without one. It says what git shows and claims nothing more. */
export function recoveredReply(review: ReviewId, chain: ChainN, commits: readonly Commit[]): string {
  return [
    `${RECOVERED}. The writer committed this and stopped before it replied, so these are not its words.`,
    "",
    ...commits.map(({ sha, subject, files }) => {
      const names = files.slice(0, FILES_SHOWN).map((file) => `\`${file.path}\` (${file.change})`).join(", ");
      const more = files.length > FILES_SHOWN ? ` and ${files.length - FILES_SHOWN} more` : "";
      return `- Commit \`${sha}\`: ${subject.trim()}${names === "" ? "" : `. Files: ${names}${more}`}`;
    }),
    "",
    `${commits.length === 1 ? "The commit carries" : "Each commit carries"} the trailer \`${commentTrailer(review, chain)}\`. The app hasn't checked that the change does all you asked, so look at it before you approve.`,
  ].join("\n");
}

const refOf = ({ review, chain, seq }: RequestRef): RequestRef => ({ review, chain, seq });

export function recoveryOf({ state, requests, attempts, hold }: AssignmentView): Recovery {
  const open = requests.filter((r) => !accountedFor(r.outcome));
  const replies = open.filter((r) => r.outcome === "committed").map(refOf);
  const work = open.filter((r) => r.outcome !== "committed").map(refOf);
  const writer = state === "unknown" ? "unconfirmed" : state === "dispatching" || state === "working" ? "active" : attempts.some((a) => a.result !== "not sent") ? "stopped" : "none";
  const rests = state === "held" || state === "unsent" || state === "attention";
  const retry =
    state === "unknown" ? "confirm_first"
    : !rests || hold?.kind === "conflict" || open.length === 0 ? "none"
    : work.length === 0 ? "reply"
    : replies.length === 0 ? "send" : "reply_and_send";
  return { writer, attempt: attempts.at(-1)?.n ?? null, replies, work, retry };
}
