/**
 * Which requests share a writer, which say the same thing, and which can't both be done. Pure, and deliberately plain:
 * it reads anchors, files and a few opposite words, and holds only what it can show the user a reason for. The writer is
 * told to look for the conflicts this misses.
 */
import type { Routing } from "./orchestrator";
import { addsUp, clash, compatibleQuantities } from "./intent";
import { requestKey, type Conflict, type PlannedRequest, type RequestRef } from "./types";
import { alike, GIVES, isPunctuation, isValue, meant, partsIn, tokensIn, wordsIn, type Token } from "./words";

/** The most requests one writer is given, so that a file many items list doesn't pull a whole review into one context. */
export const GROUP_MAX = 6;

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

const sameWords = (a: string, b: string): boolean => JSON.stringify(tokensIn(a)) === JSON.stringify(tokensIn(b));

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

/** Verbs that give one thing one value, which follows the first of `GIVES` after them. */
const SETTERS: ReadonlySet<string> = new Set("change set rename switch convert turn make move update bump increase raise decrease reduce lower extend shorten replace".split(" "));

/** Where the value starts in a request that gives one thing a value, as in "Change the offset to 5". Null in any other. */
function valueAt(parts: readonly Token[]): number | null {
  if (!SETTERS.has(parts[0]?.text.toLowerCase() ?? "")) return null;
  const gives = parts.findIndex((part) => !part.literal && GIVES.has(part.text.toLowerCase()));
  return gives < 0 || gives + 1 >= parts.length ? null : gives + 1;
}

/**
 * Whether two requests say the same but for a value: a number, a sign, an operator, a literal or its case. `about` is
 * what both give a value to, when they name it. Null when they differ in anything else.
 */
function differentValues(a: string, b: string): { readonly about: string[] } | null {
  const [x, y] = [partsIn(a), partsIn(b)];
  const [from, to] = [valueAt(x), valueAt(y)];
  const sets = from !== null && from === to && x.slice(0, from).every((part, i) => alike(part, y[i]!));
  // A quoted or numbered setting name can itself look like a value. Leave different prefixes to the intent matcher.
  if (from !== null && to !== null && !sets) return null;
  if (sets && compatibleQuantities(a, b)) return null;
  const about = sets ? x.slice(0, from).flatMap((part) => (part.literal ? [meant(part)] : wordsIn(part.text).filter((word) => word.length > 2 && !SETTERS.has(word) && !GIVES.has(word) && !FILLER.has(word)))) : [];
  // Two values differ, however either sentence goes on. "Change the loop to skip rows" gives it no value.
  if (sets && meant(x[from]!) !== meant(y[from]!) && (isValue(x[from]!) || isValue(y[from]!) || Math.min(x.length, y.length) === from + 1)) return { about };
  if (x.length !== y.length) return null;
  let differs = false;
  for (const [i, mine] of x.entries()) {
    const theirs = y[i]!;
    if (meant(mine) === meant(theirs)) continue;
    const given = sets && i >= from;
    if (isPunctuation(mine) && isPunctuation(theirs) ? given : isValue(mine) || isValue(theirs) || (given && alike(mine, theirs))) differs = true;
    else if (!alike(mine, theirs) && !(isPunctuation(mine) && isPunctuation(theirs))) return null;
  }
  return differs ? { about } : null;
}

/** Whether both requests point at lines of code, and at different ones. */
const apart = (a: PlannedRequest, b: PlannedRequest): boolean => a.anchor.kind === "diff" && b.anchor.kind === "diff" && a.anchor.diff.lines !== null && b.anchor.diff.lines !== null && !sameTarget(a, b);

const over = (about: readonly string[]): string => [...new Set(about)].slice(0, 3).join(", ");
const VALUES_HERE = "They ask for different values in the same place.";
const OPPOSITE_HERE = "They ask for opposite changes to the same place.";
const said = ({ why, about }: NonNullable<ReturnType<typeof clash>>): string =>
  why === "value" ? (about.length === 0 ? VALUES_HERE : `They ask for different values for ${over(about)}.`) : about.length === 0 ? OPPOSITE_HERE : `They ask for opposite changes to ${over(about)}.`;

/** Why two requests can't both be done as written, or null. */
function conflictOf(a: PlannedRequest, b: PlannedRequest): string | null {
  if (sameWords(a.text, b.text)) return null;
  if (sameChain(a, b)) {
    // Later words may add to earlier ones, narrow them or correct them. Two that can't both hold are the user's to settle.
    const [earlier, later] = a.seq < b.seq ? [a.text, b.text] : [b.text, a.text];
    const found = clash(earlier, later, true);
    return found !== null ? said(found) : differentValues(earlier, later) !== null && !addsUp(earlier, later) ? VALUES_HERE : null;
  }
  const target = sameTarget(a, b);
  if (!target && !sameItem(a, b) && sharedFiles(a, b).length === 0) return null;
  const values = differentValues(a.text, b.text);
  if (values !== null && target) return VALUES_HERE;
  // Two items, or two reviews, can list one file. The same named thing in it can't have both values.
  if (values !== null && values.about.length > 0 && !apart(a, b)) return `They ask for different values for ${over(values.about)}.`;
  const [x, y] = [wordsIn(a.text), wordsIn(b.text)];
  const [p, q] = [sides(x), sides(y)];
  const opposite = [...p].some(([row, mine]) => {
    const theirs = q.get(row);
    return mine.size === 1 && theirs?.size === 1 && !theirs.has([...mine][0]!);
  });
  if (opposite) {
    const subject = x.filter((word) => word.length > 2 && !VERBS.has(word) && !NEGATIONS.has(word) && !FILLER.has(word) && y.includes(word));
    if (subject.length > 0) return `They ask for opposite changes to ${over(subject)}.`;
    if (target && a.anchor.kind !== "review" && a.anchor.kind !== "item") return OPPOSITE_HERE;
  }
  // The same in other words, as "Set refresh to 90" and "Change refresh to 60" are. "This failure" is only one thing in one place.
  if (apart(a, b)) return null;
  const found = clash(a.text, b.text, false);
  const placed = target && (found?.about.length !== 0 || (a.anchor.kind !== "review" && a.anchor.kind !== "item"));
  return found !== null && (placed || (!target && !found.points)) ? said(found) : null;
}

/** Why two requests belong with one writer, or null when they are independent. */
export function relationOf(a: PlannedRequest, b: PlannedRequest): string | null {
  if (sameChain(a, b)) return "the same conversation";
  if (sameItem(a, b)) return `item ${itemOf(a)}`;
  const [file] = sharedFiles(a, b);
  return file === undefined ? null : `shared file ${file}`;
}

/**
 * The planner supplies group membership and dispatch order. Check for duplicates in
 * submission order and separate conflicts from otherwise runnable groups. Older
 * rounds without a plan retain local grouping.
 */
export function plan<R extends PlannedRequest>(requests: readonly R[], open: readonly PlannedRequest[], routing?: Routing): Plan<R> {
  const duplicates = new Map<string, RequestRef>();
  const earlier: PlannedRequest[] = [...open];
  for (const request of requests) {
    const first = earlier.find((other) => sameWords(other.text, request.text) && sameTarget(other, request));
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
  const rank = (r: R) => routing?.order.get(r.chain + "." + r.seq) ?? 0;
  const relation = (a: R, b: R) => {
    if (!routing) return relationOf(a, b);
    return rank(a) === rank(b) ? "grouped by the review orchestrator" : null;
  };
  const conflicts = new Map<string, string>();
  const pair = (a: RequestRef, b: RequestRef) => [requestKey(a), requestKey(b)].sort().join("|");
  if (routing) {
    chains.sort((a, b) => rank(a[0]!) - rank(b[0]!));
    for (const { a, b, why } of routing.conflicts) conflicts.set(pair(a, b), why);
  }
  const conflictsOf = (chain: readonly R[], others: readonly PlannedRequest[]): Conflict[] =>
    chain.flatMap((a) => others.flatMap((b): Conflict[] => {
      const why = conflicts.get(pair(a, b)) ?? conflictOf(a, b);
      return why === null ? [] : [{ a, b, why }];
    }));

  /** A conversation can contradict itself before it is sent. */
  const within = (chain: readonly R[]): Conflict[] => chain.flatMap((a, i) => conflictsOf([a], chain.slice(i + 1)));

  const groups: { chains: R[][]; reasons: Set<string>; conflicts: Conflict[] }[] = [];
  for (const chain of chains) {
    const conflicts = [...within(chain), ...conflictsOf(chain, open)];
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
      .map((group) => ({ group, why: group.chains.flat().map((other) => relation(other, chain[0]!)).find((why) => why !== null) }))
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
