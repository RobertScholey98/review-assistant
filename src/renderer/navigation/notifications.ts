import type { LearnN } from "../../core/learning/types";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import type { WorkTarget } from "../../core/verification/types";
import type { Page } from "../ReviewWorkspace";
import { plainLabel, privateLabel } from "./copy";
import { overview, record, strings } from "./state";

type Attention = NonNullable<ReviewView["attention"]>[number];
type Kind = Attention["kind"] | "reply" | "failure";
export type Target = {
  page: Page;
  chain?: ChainN;
  status?: boolean;
  learn?: LearnN;
  work?: WorkTarget;
  file?: string;
  verify?: "tests" | "application";
};
export type Fact = { key: string; kind: Kind; title: string; detail: string; target: Target; origin?: string };
export type Group = Omit<Fact, "key"> & { keys: string[]; choices?: Fact[] };

const labels: Record<Kind, string> = {
  question: "questions", failure: "problems starting work", reply: "replies waiting", fix: "proposed fixes",
  changed: "changes to reassess", request: "requests", test: "test updates", assignment: "assignment updates",
};

/** Only event identities are persisted. Text and destinations come from the current review. */
export function statusFacts(review: ReviewView): Fact[] {
  if (review.review.settledAt !== null) return [];
  const facts: Fact[] = [];
  const label = review.privateRuntime ? privateLabel : plainLabel;
  const items = new Map(review.items.map((item) => [item.id, item]));
  const chains = new Map([...review.chains, ...review.itemChains].map(chain => [chain.n, chain]));
  const files = new Set(review.files?.map(file => file.path));
  const changed = new Set<ItemId>();
  const questions = new Set<ChainN>();
  const destination = (id?: ItemId): Target => id && items.has(id)
    ? { page: { kind: "item", item: id } } : { page: overview, status: true };
  const conversation = (n: ChainN): Target => {
    const chain = chains.get(n);
    if (!chain) return { page: { kind: "comments", filter: "all" } };
    if (chain.anchor.kind === "review") return { page: overview, chain: n };
    if (("gone" in chain && chain.gone) || !items.has(chain.anchor.item)) {
      return { page: { kind: "comments", filter: chain.state === "waiting" ? "waiting" : "all", at: n } };
    }
    return { page: { kind: "item", item: chain.anchor.item }, chain: n };
  };
  const resolve = (event: Attention): Target => {
    if (event.chain) return conversation(event.chain);
    if (event.target) return { page: overview, work: event.target };
    if (event.kind === "test") return { page: overview, verify: event.id.startsWith("service/") ? "application" : "tests" };
    if (event.kind === "changed" && (!event.item || !items.has(event.item)) && files.has(event.detail)) {
      return { page: overview, file: event.detail };
    }
    return destination(event.item);
  };
  for (const event of review.attention ?? []) {
    if (event.kind === "changed" && event.item) changed.add(event.item);
    if (event.kind === "question" && event.chain) questions.add(event.chain);
    const target = resolve(event);
    const origin = target.page.kind === "item" ? items.get(target.page.item)?.title : undefined;
    facts.push({
      key: JSON.stringify([event.kind, event.id, event.at]), kind: event.kind,
      title: label(event.title), detail: target.file ?? label(event.detail), target,
      ...(origin && { origin: label(origin) }),
    });
  }
  for (const chain of chains.values()) {
    // Clarifications are waiting replies too. Dismissing one must not uncover a duplicate.
    if (questions.has(chain.n)) continue;
    const clarification = chain.ask?.clarification;
    if (!clarification && chain.state !== "waiting") continue;
    const latest = chain.entries.at(-1);
    const id = chain.anchor.kind === "review" ? null : chain.anchor.item;
    const item = id && items.get(id);
    const kind = clarification ? "question" : "reply";
    facts.push({
      key: JSON.stringify([kind, chain.n, clarification?.reply ?? latest?.seq, latest?.at]), kind,
      title: clarification ? "A clarification needs your reply" : "Reply waiting",
      detail: item ? label(item.title) : id ? "Comment on a removed item" : "Review discussion",
      target: conversation(chain.n),
    });
  }
  for (const item of review.items) {
    if (item.approval.state !== "stale" && !item.dive) continue;
    const target = destination(item.id);
    const detail = label(item.title);
    if (item.approval.state === "stale" && !changed.has(item.id)) {
      facts.push({ key: JSON.stringify(["stale", item.id, item.updatedAt, item.approval.at]), kind: "changed", title: "Changed since approval", detail, target });
    }
    if (item.dive) {
      const asking = item.dive === "asking";
      facts.push({ key: "learn:" + item.id + ":" + item.dive, kind: asking ? "question" : "failure", title: asking ? "Learn has a question" : "Learn needs attention", detail, target });
    }
  }
  for (const thread of review.threads) {
    if (thread.phase.kind !== "start_failed") continue;
    if (review.privateRuntime && review.agentSetup?.retry?.thread === thread.n &&
        review.attention?.some(event => event.target?.kind === "agent" || event.target?.kind === "release")) continue;
    const item = thread.scope.kind === "item" && items.get(thread.scope.item);
    facts.push({
      key: "failed:" + thread.n, kind: "failure", title: review.privateRuntime ? "A session couldn’t start" : "A thread couldn’t start", detail: label(review.privateRuntime && item ? item.title : thread.title),
      target: thread.scope.kind === "item" ? destination(thread.scope.item) : { page: overview },
    });
  }
  return facts;
}

const priority: Kind[] = ["question", "request", "assignment", "failure", "reply", "fix", "test", "changed"];

export function groupedFacts(facts: Fact[], dismissed: unknown): Group[] {
  const hidden = new Set(strings(dismissed));
  const buckets = new Map<Kind, Fact[]>();
  for (const fact of facts) {
    if (hidden.has(fact.key)) continue;
    hidden.add(fact.key);
    const bucket = buckets.get(fact.kind);
    if (bucket) bucket.push(fact);
    else buckets.set(fact.kind, [fact]);
  }
  return priority.flatMap((kind): Group[] => {
    const rows = buckets.get(kind);
    const first = rows?.[0];
    if (!rows || !first) return [];
    const keys = rows.map(row => row.key);
    if (rows.length === 1) return [{ ...first, keys }];
    const title = rows.length + " " + labels[kind];
    if (kind === "reply") {
      return [{ kind, title, keys, detail: "Open waiting conversations", target: { page: { kind: "comments", filter: "waiting" } } }];
    }
    // One batch, one notification. A shared destination opens directly. Otherwise
    // let the reviewer choose the exact task without searching the whole Status page.
    const destination = JSON.stringify(first.target);
    if (rows.every(row => JSON.stringify(row.target) === destination)) {
      const detail = first.origin ?? (first.target.verify === "tests" ? "Open tests" : first.detail);
      return [{ kind, title, detail, keys, target: first.target }];
    }
    return [{ kind, title, keys, detail: "Choose an update", choices: rows, target: { page: overview, status: true } }];
  });
}

export const AWAY_MS = 15 * 60_000;

export function catchUp(facts: Fact[], visit: unknown, dismissed: unknown, now: number): Group[] {
  const { at, keys } = record(visit);
  if (typeof at !== "number" || !Number.isFinite(at) || now - at < AWAY_MS || !Array.isArray(keys)) return [];
  return groupedFacts(facts, [...strings(dismissed), ...strings(keys)]);
}
