import type { LearnN } from "../../core/learning/types";
import type { ChainN, ChainView, ItemId, ReviewView } from "../../core/types";
import type { WorkTarget } from "../../core/verification/types";
import type { Page } from "../ReviewWorkspace";
import { commentLabel } from "../progress/work";
import { privateLabel } from "./copy";
import { exactQuestions } from "../feedback/conversation";
import { replyRequests } from "../feedback/evidence";
import { returnedWork } from "./handback";
import { overview, record, strings } from "./state";

type Attention = NonNullable<ReviewView["attention"]>[number];
type Kind = Attention["kind"] | "reply" | "failure";
export type Target = {
  page: Page;
  chain?: ChainN;
  seq?: number;
  status?: boolean;
  activity?: boolean;
  learn?: LearnN;
  work?: WorkTarget;
  file?: string;
  verify?: "tests" | "application";
  /** Back from inspecting another review's writer reopens the interrupted test suite. */
  returnToTests?: boolean;
};
export type Fact = { key: string; at?: string; previousKey?: string; kind: Kind; title: string; detail: string; target: Target; origin?: string; comment?: string; question?: string };
export type Group = Omit<Fact, "key"> & { keys: string[]; choices?: Fact[] };

const labels: Record<Kind, string> = {
  question: "questions", failure: "problems starting work", reply: "replies waiting", fix: "proposed fixes",
  changed: "changes to reassess", request: "requests", test: "test updates", assignment: "assignment updates",
};

/** A reply is recognisable by what was asked. A Needs you response can
 * be as short as “I don’t know”, so keep the original prompt in that case. */
function replyQuestion(review: ReviewView, chain: Pick<ChainView, "n" | "anchor" | "entries"> & Partial<Pick<ChainView, "ask">>, seq: number) {
  const reply = chain.entries.find(e => e.seq === seq);
  if (reply?.kind !== "reply") return;
  const prompts = reply.by.kind === "ask" ? exactQuestions(reply, chain) : replyRequests(review, chain.n, reply);
  if (prompts.length === 1 && prompts[0]?.seq !== chain.entries[0]?.seq) return privateLabel(prompts[0]!.text);
  if (chain.anchor.kind === "section" && chain.anchor.section === "needs") return privateLabel(chain.anchor.quote);
  if (prompts.length === 1) return privateLabel(prompts[0]!.text);
}

/** Only event identities are persisted. Text and destinations come from the current review. */
export function statusFacts(review: ReviewView): Fact[] {
  return collectFacts(review, "status");
}

/** A notification names one event. Conversation history survives subsequent
 * answers and decisions. Operational notices last while their source exists. */
export function activityFacts(review: ReviewView): Fact[] {
  return collectFacts(review, "activity");
}

function collectFacts(review: ReviewView, purpose: "status" | "activity"): Fact[] {
  if (review.review.settledAt !== null) return [];
  const feed = purpose === "activity";
  const facts: Fact[] = [];
  const label = privateLabel;
  const items = new Map(review.items.map((item) => [item.id, item]));
  const chains = new Map([...review.chains, ...review.itemChains].map(chain => [chain.n, chain]));
  const files = new Set(review.files?.map(file => file.path));
  const work = returnedWork(review);
  const changed = new Set<ItemId>();
  const questions = new Set<ChainN>();
  const clarificationKeys = new Map<ChainN, string>();
  const destination = (id?: ItemId): Target => id && items.has(id)
    ? { page: { kind: "item", item: id } } : { page: overview, status: true };
  const conversation = (n: ChainN, seq?: number): Target => {
    const chain = chains.get(n);
    if (!chain) return { page: { kind: "comments", filter: "all" } };
    if (chain.anchor.kind === "review") return { page: overview, chain: n, ...(seq && { seq }) };
    if (("gone" in chain && chain.gone) || !items.has(chain.anchor.item)) {
      return { page: { kind: "comments", filter: chain.state === "waiting" ? "waiting" : "all", at: n } };
    }
    return { page: { kind: "item", item: chain.anchor.item }, chain: n, ...(seq && { seq }) };
  };
  const resolve = (event: Attention): Target => {
    if (event.chain) return conversation(event.chain, chains.get(event.chain)?.ask?.clarification?.reply);
    if (event.target) return { page: overview, work: event.target };
    if (event.kind === "test") return { page: overview, verify: event.id.startsWith("service/") ? "application" : "tests" };
    if (event.kind === "changed" && (!event.item || !items.has(event.item)) && files.has(event.detail)) {
      return { page: overview, file: event.detail };
    }
    return destination(event.item);
  };
  // Suppress only the stale-file notice proven to belong to this very fix.
  // If the branch moved again we must still surface those later edits.
  const covered = new Map<ItemId, Set<string>>();
  if (review.git?.kind === "ok") {
    const tip = review.git.tipSha;
    for (const [n, result] of work) {
      const anchor = chains.get(n)?.anchor;
      if (result.kind !== "fix" || !anchor || anchor.kind === "review" || !result.request.commits.includes(tip)) continue;
      const paths = covered.get(anchor.item) ?? new Set<string>();
      for (const path of result.request.commitFiles?.[tip] ?? []) paths.add(path);
      covered.set(anchor.item, paths);
    }
  }
  for (const event of review.attention ?? []) {
    if (event.kind === "changed" && event.item && covered.get(event.item)?.has(event.detail)) continue;
    if (event.kind === "changed" && event.item) changed.add(event.item);
    if (event.kind === "question" && event.chain) {
      const chain = chains.get(event.chain);
      // A clarification is already a reply, even after someone answers it.
      if (feed && chain?.entries.some(e => e.kind === "reply" && e.seq === chain.ask?.clarification?.reply)) {
        clarificationKeys.set(chain.n, JSON.stringify([event.kind, event.id, event.at]));
        continue;
      }
      questions.add(event.chain);
    }
    const target = resolve(event);
    const origin = target.page.kind === "item" ? items.get(target.page.item)?.title : undefined;
    if (feed && event.target) {
      const source = event.target;
      const session = source.kind === "session" && review.sessions?.find(s => s.key === source.key);
      const title = source.kind === "session" ? (session && session.pending ? "A session is waiting for a response" : "A session lost connection")
        : source.kind === "release" ? "A writer may still have access"
        : source.kind === "agent" ? "The writer stopped before publishing the review"
        : event.title === "Conflicting requests" ? event.title : "A request has an update";
      facts.push({
        key: JSON.stringify([event.kind, event.id, event.at]), kind: event.kind, at: event.at,
        title, detail: session ? label(session.title) : "Writer details", target,
      });
      continue;
    }
    facts.push({
      key: JSON.stringify([event.kind, event.id, event.at]), kind: event.kind, at: event.at,
      title: label(event.title), detail: target.file ?? label(event.detail), target,
      ...(origin && { origin: label(origin) }),
    });
  }
  for (const chain of chains.values()) {
    const id = chain.anchor.kind === "review" ? null : chain.anchor.item;
    const item = id && items.get(id);
    const returned = work.get(chain.n);
    const clarification = chain.ask?.clarification;
    const context = item ? label(item.title) : id ? "Comment on a removed item" : "Review discussion";
    if (feed) {
      for (const entry of chain.entries) {
        if (entry.kind !== "reply") continue;
        const result = returned?.request.replySeq === entry.seq ? returned : undefined;
        if (result?.kind === "working") continue;
        if (result?.kind === "fix" && id) changed.add(id);
        const kind = clarification?.reply === entry.seq ? "question" : result?.kind ?? "reply";
        const previousKey = kind === "question" && clarificationKeys.has(chain.n)
          ? clarificationKeys.get(chain.n) : kind !== "reply" ? JSON.stringify([kind, chain.n, entry.seq, entry.at]) : undefined;
        const text = label(entry.text.slice(0, 512)).replace(/\s+/g, " ").trim();
        const prompt = /^(?:done|fixed|yes|no|ok|okay)[.!]?$/i.test(text)
          ? result?.request.text ?? replyQuestion(review, chain, entry.seq) : undefined;
        facts.push({
          // Classification can change after a follow-up. The reply identity cannot.
          key: JSON.stringify(["reply", chain.n, entry.seq, entry.at]), previousKey, kind, at: entry.at,
          title: prompt ? text + " · “" + label(prompt.slice(0, 160)) + "”" : text || "New reply",
          detail: context, origin: context, target: conversation(chain.n, entry.seq),
        });
      }
      continue;
    }
    // Clarifications are waiting replies too. Dismissing one must not uncover a duplicate.
    if (questions.has(chain.n)) continue;
    if (!clarification && chain.state !== "waiting") continue;
    const latest = chain.entries.at(-1);
    if (returned?.kind === "working" && latest?.seq === returned.request.replySeq) continue;
    const kind = clarification ? "question" : returned?.kind === "working" ? "reply" : returned?.kind ?? "reply";
    const subject = returned?.kind === "fix" ? returned.request.text
      : returned?.kind === "question" ? chain.entries.find(e => e.seq === returned.request.replySeq)?.text : latest?.text;
    const preview = subject ? label(subject.slice(0, 200)).replace(/\s+/g, " ").trim() : "";
    if (kind === "fix" && id) changed.add(id);
    const returnedSeq = returned?.kind !== "working" ? returned?.request.replySeq : undefined;
    const seq = (latest?.kind === "reply") ? clarification?.reply ?? returnedSeq ?? latest.seq : undefined;
    const entry = seq ? chain.entries.find(e => e.seq === seq) : latest;
    if (returnedSeq && latest?.kind === "reply" && latest.seq > returnedSeq) {
      facts.push({
        key: JSON.stringify(["reply", chain.n, latest.seq, latest.at]), kind: "reply", title: "Reply waiting",
        origin: context, question: replyQuestion(review, chain, latest.seq),
        detail: label(latest.text.slice(0, 200)), target: conversation(chain.n, latest.seq),
      });
    }
    facts.push({
      key: JSON.stringify([kind, chain.n, clarification?.reply ?? entry?.seq, entry?.at]), kind,
      title: clarification ? "A clarification needs your reply" : kind === "question" ? "The writer has a question"
        : kind === "fix" ? (returned?.request.recovered ? "Recovered fix to check" : "Fix ready to review") : "Reply waiting",
      // Name the original request. The destination still points at its reply.
      ...(returned?.kind === "fix" && { comment: commentLabel(returned.request) }),
      ...(preview && { origin: context }), detail: preview || context,
      ...(kind === "reply" && seq && { question: replyQuestion(review, chain, seq) }),
      target: conversation(chain.n, seq),
    });
  }
  for (const item of review.items) {
    if (item.approval.state !== "stale" && !item.dive) continue;
    const target = destination(item.id);
    const detail = label(item.title);
    if (item.approval.state === "stale" && !changed.has(item.id)) {
      facts.push({ key: JSON.stringify(["stale", item.id, item.updatedAt, item.approval.at]), at: item.updatedAt, kind: "changed", title: "Changed since approval", detail, target });
    }
    if (item.dive) {
      const asking = item.dive === "asking";
      facts.push({ key: "learn:" + item.id + ":" + item.dive, at: item.updatedAt, kind: asking ? "question" : "failure", title: asking ? "Learn has a question" : "Learn needs attention", detail, target });
    }
  }
  for (const thread of review.threads) {
    if (thread.phase.kind !== "start_failed") continue;
    if ((review.agentSetup?.retry?.thread === thread.n) &&
        review.attention?.some(event => event.target?.kind === "agent" || event.target?.kind === "release")) continue;
    const item = thread.scope.kind === "item" && items.get(thread.scope.item);
    facts.push({
      key: "failed:" + thread.n, at: review.sessions?.find(s => s.thread === thread.n)?.at, kind: "failure", title: "A session couldn’t start", detail: label(item ? item.title : thread.title),
      target: thread.scope.kind === "item" ? destination(thread.scope.item) : { page: overview },
    });
  }
  return facts;
}

/** Groups belong only to "While you were away". */
export const inboxSections = [
  { name: "Needs your attention", kinds: ["question", "request", "assignment", "failure"] },
  { name: "Fixes", kinds: ["fix"] },
  { name: "Replies", kinds: ["reply"] },
  { name: "Other changes", kinds: ["changed"] },
  { name: "Verification", kinds: ["test"] },
] satisfies { name: string; kinds: Kind[] }[];

const priority = inboxSections.flatMap(section => section.kinds);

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
    const title = rows.length + " " + (kind === "fix" && rows.every(r => r.target.chain) ? "fixes to review" : labels[kind]);
    if (kind === "reply" && !facts.some(f => f.kind === "fix" || f.kind === "question")) {
      return [{ kind, title, keys, detail: rows.map(row => row.question || row.origin || row.detail).join(" · "), target: { page: { kind: "comments", filter: "waiting" } } }];
    }
    // One catch-up group per kind. A shared destination opens directly. Otherwise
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
