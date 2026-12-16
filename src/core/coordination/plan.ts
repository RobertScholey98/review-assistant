/**
 * Which requests share a writer, which say the same thing, and which can't both be done. Pure, and deliberately plain:
 * it reads anchors, files and a few opposite words, and holds only what it can show the user a reason for. The writer is
 * told to look for the conflicts this misses.
 */
import { requestKey, type PlannedRequest, type RequestRef } from "./types";

/** The most requests one writer is given, so that a file many items list doesn't pull a whole review into one context. */
export const GROUP_MAX = 6;

export type Conflict = { readonly a: RequestRef; readonly b: RequestRef; readonly why: string };
export type Group<R> = { readonly requests: readonly R[]; readonly grouping: string; readonly conflicts: readonly Conflict[] };
export type Plan<R> = { readonly groups: readonly Group<R>[]; readonly duplicates: ReadonlyMap<string, RequestRef> };

const itemOf = ({ anchor }: PlannedRequest): string | null => (anchor.kind === "review" ? null : anchor.item);
const sameChain = (a: RequestRef, b: RequestRef): boolean => a.review === b.review && a.chain === b.chain;
const sameItem = (a: PlannedRequest, b: PlannedRequest): boolean => a.review === b.review && itemOf(a) !== null && itemOf(a) === itemOf(b);
export const sharedFiles = (a: PlannedRequest, b: PlannedRequest): string[] => (a.files === null || b.files === null ? [] : a.files.filter((file) => b.files?.includes(file)));

/** Whether two requests point at the same place: the same lines, the same selection, the same item or the same review. */
function sameTarget(a: PlannedRequest, b: PlannedRequest): boolean {
  if (sameChain(a, b)) return true;
  const [x, y] = [a.anchor, b.anchor];
  if (x.kind === "diff" && y.kind === "diff") {
    if (x.diff.file !== y.diff.file) return false;
    const [m, n] = [x.diff.lines, y.diff.lines];
    return m === null || n === null ? x.quote === y.quote : m.side === n.side && m.from <= n.to && n.from <= m.to;
  }
  if (a.review !== b.review) return false;
  if (x.kind === "section" && y.kind === "section") return x.item === y.item && x.section === y.section && (x.quote.includes(y.quote) || y.quote.includes(x.quote));
  if (x.kind === "item" && y.kind === "item") return x.item === y.item;
  return x.kind === "review" && y.kind === "review";
}

const wordsIn = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}_]+/gu) ?? [];
const normal = (text: string): string => wordsIn(text).join(" ");

/** Verbs that undo one another. Each row's two sides can't both be done to one thing. */
const OPPOSITES: readonly (readonly [readonly string[], readonly string[]])[] = [
  [["add", "keep", "restore", "retain", "preserve", "introduce"], ["remove", "delete", "drop"]],
  [["enable", "allow", "show"], ["disable", "forbid", "block", "hide", "disallow"]],
  [["increase", "raise", "extend"], ["decrease", "reduce", "lower", "shorten"]],
  [["split", "extract"], ["merge", "inline", "combine"]],
];
const VERBS: ReadonlySet<string> = new Set(OPPOSITES.flat(2));
const NEGATIONS: ReadonlySet<string> = new Set(["dont", "not", "never", "stop", "avoid", "without"]);
const FILLER: ReadonlySet<string> = new Set("the this that these those and for with from into its but are was can could should would please here there instead also just all any now then when where which what use make code file line".split(" "));

/** The side of each row of `OPPOSITES` the words take. "Don't remove" takes the side against removing. */
function sides(words: readonly string[]): Map<number, Set<0 | 1>> {
  const taken = new Map<number, Set<0 | 1>>();
  words.forEach((word, i) => {
    OPPOSITES.forEach((row, n) => {
      const side = row[0].includes(word) ? 0 : row[1].includes(word) ? 1 : null;
      if (side === null) return;
      const negated = words.slice(Math.max(0, i - 2), i).some((before) => NEGATIONS.has(before));
      (taken.get(n) ?? taken.set(n, new Set()).get(n)!).add(negated ? (side === 0 ? 1 : 0) : side);
    });
  });
  return taken;
}

/** The words with every value blanked, so "time out after 5s" and "time out after 10s" read alike. */
const skeleton = (text: string): string => normal(text.replace(/(["'`]).*?\1/g, " value ").replace(/\b\d[\w.]*/g, " value "));

/** Why two requests can't both be done as written, or null. */
function conflictOf(a: PlannedRequest, b: PlannedRequest): string | null {
  // The user's later words in a chain refine their earlier ones.
  if (sameChain(a, b) || normal(a.text) === normal(b.text)) return null;
  const target = sameTarget(a, b);
  if (!target && !sameItem(a, b) && sharedFiles(a, b).length === 0) return null;
  if (target && skeleton(a.text).includes("value") && skeleton(a.text) === skeleton(b.text)) return "They ask for different values in the same place.";
  const [x, y] = [wordsIn(a.text), wordsIn(b.text)];
  const [p, q] = [sides(x), sides(y)];
  const opposite = [...p].some(([row, mine]) => {
    const theirs = q.get(row);
    return mine.size === 1 && theirs?.size === 1 && !theirs.has([...mine][0]!);
  });
  if (!opposite) return null;
  const subject = x.filter((word) => word.length > 2 && !VERBS.has(word) && !NEGATIONS.has(word) && !FILLER.has(word) && y.includes(word));
  if (subject.length > 0) return `They ask for opposite changes to ${[...new Set(subject)].slice(0, 3).join(", ")}.`;
  return target && a.anchor.kind !== "review" && a.anchor.kind !== "item" ? "They ask for opposite changes to the same place." : null;
}

/** Why two requests belong with one writer, or null when they are independent. */
export function relationOf(a: PlannedRequest, b: PlannedRequest): string | null {
  if (sameChain(a, b)) return "the same conversation";
  if (sameItem(a, b)) return `item ${itemOf(a)}`;
  const [file] = sharedFiles(a, b);
  return file === undefined ? null : `shared file ${file}`;
}

/**
 * Splits `requests`, oldest first, into groups in the order they will run. `open` is every request the checkout still
 * has in hand, which a new one may repeat or contradict. Every request is in exactly one group.
 */
export function plan<R extends PlannedRequest>(requests: readonly R[], open: readonly PlannedRequest[]): Plan<R> {
  const duplicates = new Map<string, RequestRef>();
  const earlier: PlannedRequest[] = [...open];
  for (const request of requests) {
    const first = earlier.find((other) => normal(other.text) === normal(request.text) && sameTarget(other, request));
    if (first !== undefined) duplicates.set(requestKey(request), duplicates.get(requestKey(first)) ?? { review: first.review, chain: first.chain, seq: first.seq });
    earlier.push(request);
  }

  // A chain is never split, since one reply answers every request in it.
  const chains: R[][] = [];
  for (const request of requests) {
    const mine = chains.find(([first]) => first !== undefined && sameChain(first, request));
    if (mine === undefined) chains.push([request]);
    else mine.push(request);
  }
  const conflictsOf = (chain: readonly R[], others: readonly PlannedRequest[]): Conflict[] =>
    chain.flatMap((a) => others.flatMap((b): Conflict[] => {
      const why = conflictOf(a, b);
      return why === null ? [] : [{ a, b, why }];
    }));

  const groups: { chains: R[][]; reasons: Set<string>; conflicts: Conflict[] }[] = [];
  for (const chain of chains) {
    const conflicts = conflictsOf(chain, open);
    const against = groups.filter((group) => conflictsOf(chain, group.chains.flat()).length > 0);
    if (conflicts.length > 0 || against.length > 0) {
      // The chains that contradict each other wait together, and take none of their neighbours with them.
      const held = { chains: [chain], reasons: new Set<string>(), conflicts };
      for (const group of against) {
        const apart = group.conflicts.length > 0 ? group.chains : group.chains.filter((other) => conflictsOf(chain, other).length > 0);
        held.conflicts.push(...conflictsOf(chain, apart.flat()), ...group.conflicts);
        held.chains.unshift(...apart);
        group.chains = group.chains.filter((other) => !apart.includes(other));
      }
      groups.push(held);
      continue;
    }
    const size = chain.length;
    const near = groups
      .filter((group) => group.conflicts.length === 0 && group.chains.flat().length + size <= GROUP_MAX)
      .map((group) => ({ group, why: group.chains.flat().map((other) => relationOf(other, chain[0]!)).find((why) => why !== null) }))
      .find(({ why }) => why !== undefined);
    if (near === undefined) groups.push({ chains: [chain], reasons: new Set(), conflicts: [] });
    else {
      near.group.chains.push(chain);
      near.group.reasons.add(near.why ?? "");
    }
  }
  const made = groups
    .filter((group) => group.chains.length > 0)
    .map(({ chains: mine, reasons, conflicts }): Group<R> => ({
      requests: mine.flat(),
      conflicts,
      grouping: conflicts.length > 0 ? "conflicting requests" : reasons.size > 0 ? [...reasons].join(", ") : mine.flat().length > 1 ? "the same conversation" : "independent request",
    }));
  return { groups: made, duplicates };
}
