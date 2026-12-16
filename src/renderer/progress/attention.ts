import type { ReviewView } from "../../core/types";
import { progressLabel, roles, sessionStatus, sessionTitle } from "./labels";
import { mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { workSummary, workTitle } from "./work";

type Destination = Target | { kind: "agent" | "overview" | "application" | "tests" }
  | { kind: "item"; id: ReviewView["items"][number]["id"] } | { kind: "file"; path: string };
type Row = { key: string; title: string; detail: string; to: Destination };

/** Status and notifications describe the same sessions and work. Count each decision once. */
export function attentionRows(review: ReviewView): Row[] {
  const rows: Row[] = [];
  const sessions = sessionsOf(review);
  const attention = review.attention ?? [];
  const setup = review.agentSetup;
  const writer = attention.find((e) => e.id.startsWith("writer/"));
  if (writer || setup?.retry) {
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
    if (!s.pending && attention.some(a => a.target?.kind === "release" && a.target.sessionKey === s.key)) continue;
    const reported = attention.some((event) => event.id === "session/" + s.key + "/" + s.at);
    if (!s.pending && !reported && s.status !== "unknown" && !(s.status === "unreachable" && s.agent?.access !== "read-only")) continue;
    rows.push({ key: "s/" + s.key, title: roles[s.role] + " · " + (s.pending ? "Respond in Activity" : sessionStatus(s)),
      detail: sessionTitle(review, s), to: { kind: "session", key: s.key } });
  }
  const assignments = review.coordination?.assignments ?? [];
  for (const a of assignments) {
    const reading = review.coordination?.writers[a.id];
    if (!needsInput(a, reading)) continue;
    const thread = a.attempts.at(-1)?.thread;
    if (a.state === "working" && thread != null && sessions.some((s) => s.thread === thread && s.pending)) continue;
    rows.push({ key: "a/" + a.id, title: workTitle(review, a), detail: workSummary(review, a), to: { kind: "assignment", id: a.id } });
  }
  const changed = new Set(review.files.filter((file) => file.coverage?.changed).map((file) => file.path));
  for (const event of attention) {
    if (event.id.startsWith("release/") || event.id.startsWith("writer/") || event.id.startsWith("session/") || event.kind === "assignment") continue;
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
