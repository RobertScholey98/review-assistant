import type { ChainN, ItemId, ReviewView } from "../../core/types";
import { plainLabel, privateLabel } from "./copy";
import type { Page } from "../ReviewWorkspace";
import { overview, record, strings } from "./state";

type Attention = {
  id: string;
  title: string;
  detail: string;
  item?: ItemId;
  at: string;
  kind: "request" | "fix" | "question" | "test" | "changed" | "assignment";
};
type Kind = Attention["kind"] | "reply" | "failure";
export type Target = { page: Page; chain?: ChainN; status?: boolean; learn?: import("../../core/learning/types").LearnN };
export type Fact = { key: string; kind: Kind; title: string; detail: string; target: Target };
export type Group = { kind: Kind; title: string; detail: string; keys: string[]; target: Target };

const labels: Record<Kind, string> = {
  question: "questions", failure: "problems starting work", reply: "replies waiting", fix: "proposed fixes",
  changed: "changes to reassess", request: "requests", test: "test updates", assignment: "assignment updates",
};

/** Only event identities are persisted. The text and destinations always come from this review's current Status facts. */
export function statusFacts(review: ReviewView & { attention?: readonly Attention[] }): Fact[] {
  if (review.review.settledAt !== null) return [];
  const facts: Fact[] = [];
  const label = review.privateRuntime ? privateLabel : plainLabel;
  const items = new Map(review.items.map((item) => [item.id, item]));
  const destination = (id?: ItemId): Target => id && items.has(id)
    ? { page: { kind: "item", item: id } } : { page: overview, status: true };
  for (const event of review.attention ?? []) {
    facts.push({ key: JSON.stringify([event.kind, event.id, event.at]), kind: event.kind, title: label(event.title), detail: label(event.detail), target: destination(event.item) });
  }
  for (const chain of [...review.chains, ...review.itemChains]) {
    if (chain.state !== "waiting") continue;
    const latest = chain.entries.at(-1);
    const id = chain.anchor.kind === "review" ? null : chain.anchor.item;
    const item = id && items.get(id);
    const target: Target = item || id === null
      ? { page: item ? { kind: "item", item: item.id } : overview, chain: chain.n }
      : { page: { kind: "comments", filter: "waiting", at: chain.n } };
    facts.push({
      key: JSON.stringify(["reply", chain.n, latest?.seq, latest?.at]), kind: "reply", title: "Reply waiting",
      detail: item ? label(item.title) : id ? "Comment on a removed item" : "Review discussion", target,
    });
  }
  for (const item of review.items) {
    if (item.approval.state !== "stale" && !item.dive) continue;
    const target = destination(item.id);
    const detail = label(item.title);
    if (item.approval.state === "stale" && !review.attention?.some((e) => e.kind === "changed" && e.item === item.id)) {
      facts.push({ key: JSON.stringify(["stale", item.id, item.updatedAt, item.approval.at]), kind: "changed", title: "Changed since approval", detail, target });
    }
    if (item.dive) {
      const asking = item.dive === "asking";
      facts.push({ key: "learn:" + item.id + ":" + item.dive, kind: asking ? "question" : "failure", title: asking ? "Learn has a question" : "Learn needs attention", detail, target });
    }
  }
  for (const thread of review.threads) {
    if (thread.phase.kind !== "start_failed") continue;
    const item = thread.scope.kind === "item" && items.get(thread.scope.item);
    facts.push({
      key: "failed:" + thread.n, kind: "failure", title: review.privateRuntime ? "A session couldn’t start" : "A thread couldn’t start", detail: label(review.privateRuntime && item ? item.title : thread.title),
      target: thread.scope.kind === "item" ? destination(thread.scope.item) : { page: overview },
    });
  }
  return facts;
}

export function groupedFacts(facts: Fact[], dismissed: unknown): Group[] {
  const hidden = new Set(strings(dismissed));
  const groups = new Map<Kind, Group>();
  for (const fact of facts) {
    if (hidden.has(fact.key)) continue;
    const group = groups.get(fact.kind);
    if (!group) groups.set(fact.kind, { ...fact, keys: [fact.key] });
    else {
      group.keys.push(fact.key);
      group.title = group.keys.length + " " + labels[fact.kind];
      group.detail = fact.kind === "reply" ? "Open waiting comments" : "Open review status";
      group.target = fact.kind === "reply" ? { page: { kind: "comments", filter: "waiting" } } : { page: overview, status: true };
    }
  }
  return [...groups.values()];
}

export const AWAY_MS = 15 * 60_000;

export function catchUp(facts: Fact[], visit: unknown, dismissed: unknown, now: number): Group[] {
  const { at, keys } = record(visit);
  if (typeof at !== "number" || !Number.isFinite(at) || now - at < AWAY_MS || !Array.isArray(keys)) return [];
  return groupedFacts(facts, [...strings(dismissed), ...strings(keys)]);
}
