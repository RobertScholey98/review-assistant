/** A missing report stays visible until explicitly disposed of. */
import { accountedFor, type AssignmentView, type Recovery, type RequestRef } from "./types";

const refOf = ({ review, chain, seq }: RequestRef): RequestRef => ({ review, chain, seq });

export function recoveryOf({ state, requests, attempts, hold, inspectionOnly }: AssignmentView): Recovery {
  const open = requests.filter((r) => !accountedFor(r.outcome));
  const replies = open.filter((r) => r.outcome === "committed").map(refOf);
  const work = inspectionOnly ? [] : open.filter((r) => r.outcome !== "committed").map(refOf);
  const writer = state === "unknown" ? "unconfirmed" : state === "dispatching" || state === "working" ? "active" : attempts.some((a) => a.result !== "not sent") ? "stopped" : "none";
  const rests = state === "held" || state === "unsent" || state === "attention";
  const retry =
    state === "unknown" ? "confirm_first"
    : !rests || hold?.kind === "conflict" || open.length === 0 || inspectionOnly ? "none"
    : work.length === 0 ? "none"
    : replies.length === 0 ? "send" : "reply_and_send";
  return { writer, attempt: attempts.at(-1)?.n ?? null, replies, work, retry };
}
