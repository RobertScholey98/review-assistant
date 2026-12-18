import type { ChainN, ReviewView } from "../../core/types";
import { progressLabel, roles, sessionTitle } from "./labels";
import { mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { pendingNow, sessionSummary } from "./session";
import { workSummary, workTitle } from "./work";

type Destination = Target | { kind: "agent" | "overview" | "application" | "tests" }
  | { kind: "chain"; chain: ChainN }
  | { kind: "item"; id: ReviewView["items"][number]["id"] } | { kind: "file"; path: string };
type Row = { key: string; title: string; detail: string; to: Destination };

/** Status and notifications describe the same sessions and work. Count each decision once. */
export function attentionRows(review: ReviewView): Row[] {
  const rows: Row[] = [];
  const sessions = sessionsOf(review);
  const attention = review.attention ?? [];
  const setup = review.agentSetup;
  const writer = attention.find((e) => e.id.startsWith("writer/"));
  if (writer || (setup?.retry && !(setup.blocked && attention.some(e => e.target?.kind === "release")))) {
    const reason = setup?.retry?.blocked ?? setup?.blocked ?? setup?.retry?.reason ?? writer?.detail ?? "";
    rows.push({ key: "writer", title: "Review writer stopped · Check agent settings",
      detail: progressLabel(review, reason), to: { kind: "agent" } });
  }
  for (const lease of review.coordination?.leases ?? []) {
    if (!mayRelease(review, lease)) continue;
    const operation = lease.holder.id;
    rows.push({ key: "release/" + operation, title: "Check whether the session stopped", detail: lease.checkout, to: { kind: "release", operation } });
  }
  for (const s of sessions) {
    const pending = pendingNow(s);
    if (s.last?.state === "finished") continue;
    if (!pending && attention.some(a => a.target?.kind === "release" && a.target.sessionKey === s.key)) continue;
    const reported = attention.some((event) => event.id === "session/" + s.key + "/" + s.at);
    const offline = s.last ? s.last.connection === "offline" : s.status === "unreachable";
    const uncertain = s.last ? s.last.state === "unconfirmed" : s.status === "unknown";
    if (!pending && !uncertain && !(offline && s.agent?.access !== "read-only") && !(reported && !s.last)) continue;
    if (!pending && s.thread != null && review.coordination?.assignments.some(a =>
      a.attempts.at(-1)?.thread === s.thread && needsInput(a, review.coordination?.writers[a.id]))) continue;
    const respond = pending && s.last?.activity !== "limited" && s.last?.activity !== "unsupported";
    rows.push({ key: "s/" + s.key, title: roles[s.role] + " · " + (respond ? "Respond in Activity" : offline ? "Check connection" : sessionSummary(s)),
      detail: sessionTitle(review, s), to: { kind: "session", key: s.key } });
  }
  const assignments = review.coordination?.assignments ?? [];
  for (const a of assignments) {
    const reading = review.coordination?.writers[a.id];
    if (!needsInput(a, reading)) continue;
    const thread = a.attempts.at(-1)?.thread;
    if ((a.state === "working" || a.state === "unknown") && thread != null && sessions.some((s) => s.thread === thread && pendingNow(s))) continue;
    rows.push({ key: "a/" + a.id, title: workTitle(review, a), detail: workSummary(review, a), to: { kind: "assignment", id: a.id } });
  }
  const chains = [...review.chains, ...review.itemChains];
  const questions = new Set<ChainN>();
  for (const event of attention) {
    if (event.kind !== "question" || event.chain === undefined) continue;
    if (questions.has(event.chain) || chains.find(c => c.n === event.chain)?.state === "approved") continue;
    questions.add(event.chain);
    rows.push({ key: event.id, title: progressLabel(review, event.title), detail: progressLabel(review, event.detail),
      to: { kind: "chain", chain: event.chain } });
  }
  for (const chain of chains) {
    if (chain.state === "approved" || questions.has(chain.n)) continue;
    const clarification = chain.ask?.clarification;
    const last = chain.entries.at(-1);
    const followUp = last?.kind === "reply" && last.by.kind === "author" && assignments.some(a => a.requests.some(r =>
      r.review === review.review.id && r.chain === chain.n && r.replySeq === last.seq && (r.outcome === "asked" || r.claim === "question")));
    if (!clarification && !followUp) continue;
    const reply = clarification ? chain.entries.find(e => e.seq === clarification.reply) : last;
    rows.push({ key: "reply/" + chain.n, title: clarification ? "Reply to the clarification" : "Answer the writer’s question",
      detail: progressLabel(review, reply?.text ?? "Open the conversation"), to: { kind: "chain", chain: chain.n } });
  }
  const problem = review.service?.problems[0];
  if (problem) {
    const title = problem.fix === "check_route" ? "Check the application page" : problem.fix === "restart" ? "Review application restart"
      : problem.fix === "start" ? "Application stopped · Check before restarting" : "Check application access";
    rows.push({ key: "application", title, detail: problem.message, to: { kind: "application" } });
  }
  const changed = new Set(review.files.filter((file) => file.coverage?.changed).map((file) => file.path));
  for (const event of attention) {
    if (event.id.startsWith("release/") || event.id.startsWith("writer/") || event.id.startsWith("session/") || event.kind === "assignment") continue;
    if (event.kind === "question" && event.chain !== undefined) continue;
    if (problem && event.id.startsWith("service/")) continue;
    if (event.kind === "changed" && changed.has(event.detail)) continue;
    const to: Destination = event.kind === "test" ? { kind: event.id.startsWith("service/") ? "application" : "tests" }
      : event.item ? { kind: "item", id: event.item } : event.kind === "changed" ? { kind: "file", path: event.detail } : { kind: "overview" };
    rows.push({ key: event.id, title: progressLabel(review, event.title),
      detail: event.kind === "changed" ? event.detail : progressLabel(review, event.detail), to });
  }
  for (const item of review.items) {
    if (item.dive) rows.push({ key: "d/" + item.id, title: item.dive === "asking" ? "Learn has a question" : "Learn needs attention",
      detail: progressLabel(review, item.title), to: { kind: "item", id: item.id } });
  }
  return rows;
}
