/**
 * What a request asks to be true, as far as plain words show it: a thing's value, or that a thing or a behaviour is there
 * or gone. Two requests clash when both can't be true of the same thing in the same cases. Pure. It reads instructions
 * one clause at a time and stays silent on what it can't read, since the writer is told to look for the rest.
 */
import { allPartsIn, isArticle, isValue, LITERAL, meant, type Token } from "./words";

const set = (words: string): ReadonlySet<string> => new Set(words.split(" "));

/** A word of what a request is about. `here` marks one that points at the commented place, as "failure" does in "this failure". */
type Word = { readonly text: string; readonly key: string; readonly literal: boolean; readonly here: boolean };
/** `points` is true for "it" or "this" on its own, which names nothing. */
type Thing = { readonly words: readonly Word[]; readonly points: boolean };
/** The cases a clause is about, as in "on mobile". */
type Scope = { readonly lead: string | null; readonly words: readonly Word[] };
type Fact = { readonly about: Thing; readonly scope: Scope; readonly yes: boolean } & (
  | { readonly kind: "value"; readonly act: string; readonly value: readonly Token[] }
  /** "Leave refresh as it is." */
  | { readonly kind: "fixed" }
  /** A thing is there or not, more or less of it, or in one piece or several. `keeps` is for what is there now, and `goes` for what is taken out. */
  | { readonly kind: "state"; readonly of: "presence" | "size" | "shape"; readonly keeps: boolean; readonly goes: boolean }
  /** A behaviour, named by its verb, and what it is done to. */
  | { readonly kind: "does"; readonly verb: Word }
);

const lower = (part: Token | undefined): string => (part === undefined || part.literal ? "" : part.text.toLowerCase().replace(/[’']/g, ""));

const IRREGULAR: Readonly<Record<string, string>> = { kept: "keep", hidden: "hide", shown: "show", has: "have", done: "do" };
/** One key for a word's forms, so that "retries", "retried" and "retrying" read as "retry". It only has to agree with itself. */
function stem(word: string): string {
  const known = Object.hasOwn(IRREGULAR, word) ? IRREGULAR[word]! : word;
  if (!/^\p{L}+$/u.test(known)) return known;
  const cut = (from: string, end: RegExp, to = ""): string => {
    const rest = from.replace(end, to);
    return rest.length >= 3 && /[aeiouy]/.test(rest) ? rest : from;
  };
  const one = cut(known, /(ies|ied)$/, "y");
  const bare = one !== known ? one : /(ing|ed)$/.test(known) ? cut(known, /(ing|ed)$/) : cut(known, /(?<![sui])s$/);
  return cut(bare, /e$/).replace(/([^aeiou])\1$/, "$1");
}
const stems = (words: string): ReadonlySet<string> => new Set(words.split(" ").map(stem));

/** Verbs that give one thing one value. Those outside `SAME_ACT` each say something of their own, so "rename" never clashes with "move". */
const SETTERS = set("change set update make bump increase raise decrease reduce lower extend shorten switch convert turn cap limit rename move replace");
const OWN_ACT = set("rename move replace");
const CAPS = set("cap limit");
const GIVES = set("to with = as into");
const STATES = [
  { of: "presence", yes: stems("add keep restore retain preserve introduce enable allow show include require have"), no: stems("remove delete drop eliminate disable forbid block hide disallow skip omit exclude") },
  { of: "size", yes: stems("increase raise extend"), no: stems("decrease reduce lower shorten") },
  { of: "shape", yes: stems("split extract"), no: stems("merge inline combine") },
] as const;
const KEEPS = stems("keep restore retain preserve");
const GOES = stems("remove delete drop eliminate");

const MODALS = set("should must shall needs need has have ought shouldnt mustnt always never");
const NOT = set("not never dont stop avoid shouldnt mustnt cant cannot no");
/** Words between a clause's start or its modal and its verb that change nothing. */
const PASSING = set("to be do always only ever just also still longer then now so but and please actually sorry okay ok yes you we i");
const SCOPES = set("for on in when if while during unless under after before until except only everywhere elsewhere otherwise by");
const REASONS = set("because since so as");
const POINTERS = set("this that these those");
const PRONOUNS = set("it them here there");
const STOP = set("of is are at to a an the and or i we you my our your its do be again too also please instead now just any all from with altogether completely entirely");
/** Nouns that say what kind of thing a name is. "The refresh interval" is "refresh". */
const KINDS = stems("interval value setting logic loop code call behaviour behavior option policy block handling parameter param constant variable field property");
const ELSE = stems("else otherwise elsewhere other others rest remaining");

const NOTHING: Scope = { lead: null, words: [] };
const named = (part: Token, here: boolean): Word => {
  const text = meant(part);
  return { text, key: part.literal && /\s/.test(text) ? text : stem(text.toLowerCase().replace(/[’']s$|[’']/g, "")), literal: part.literal, here };
};

function thingOf(parts: readonly Token[]): Thing {
  const words: Word[] = [];
  let points = false;
  let here = false;
  for (const [i, part] of parts.entries()) {
    const word = lower(part);
    if (!part.literal && (STOP.has(word) || !/[\p{L}\p{N}]/u.test(part.text))) continue;
    if (PRONOUNS.has(word)) points = true;
    else if (POINTERS.has(word)) {
      if (parts.slice(i + 1).some((next) => next.literal || (/[\p{L}\p{N}]/u.test(next.text) && !STOP.has(lower(next))))) here = true;
      else points = true;
    } else words.push(named(part, here));
  }
  // "Retry count" and "retries" refer to one setting. Keep identifiers and other counts distinct.
  if (words.length === 2 && words[0]?.key === "retry" && words[1]?.key === "count" && words.every(w => !w.literal)) words.pop();
  const telling = words.filter((word) => word.literal || !KINDS.has(word.key));
  return { words: telling.length > 0 ? telling : words, points: points && words.length === 0 };
}

/** The parts a clause is about, up to its cases or its reason, and those cases. */
function cut(parts: readonly Token[], from = 0): { readonly head: readonly Token[]; readonly scope: Scope } {
  const ends = parts.findIndex((part, i) => i >= from && REASONS.has(lower(part)));
  const said = ends < 0 ? parts : parts.slice(0, ends);
  const at = said.findIndex((part, i) => i >= from && SCOPES.has(lower(part)));
  if (at < 0) return { head: said, scope: NOTHING };
  const lead = lower(said[at]);
  const own = ELSE.has(stem(lead)) ? at : at + 1;
  return { head: said.slice(0, at), scope: { lead, words: thingOf(said.slice(own)).words } };
}

const SWITCH: Readonly<Record<string, boolean>> = { on: true, off: false };
const UNCHANGED = /^(alone|unchanged|as (it )?(is|was)|as they are)$/;

/** What an instruction that opens with its verb asks. `yes` is false under a "don't". `who` is the subject of "this failure must retry". */
function factOf(parts: readonly Token[], yes: boolean, who: Thing | null, passive: boolean): Fact | null {
  const [first, ...rest] = parts;
  if (first === undefined) return null;
  const verb = lower(first);
  const key = stem(verb);
  const subject: Scope = who === null ? NOTHING : { lead: null, words: who.words };
  const inCase = (scope: Scope): Scope => (scope === NOTHING ? subject : scope);

  if (who === null && SETTERS.has(verb)) {
    const flip = rest.findIndex((part, i) => Object.hasOwn(SWITCH, lower(part)) && (i === 0 || i === rest.length - 1 || SCOPES.has(lower(rest[i + 1]))));
    if ((verb === "turn" || verb === "switch") && flip >= 0) {
      const { head, scope } = cut([...rest.slice(0, flip), ...rest.slice(flip + 1)]);
      return { kind: "state", of: "presence", keeps: false, goes: false, about: thingOf(head), scope, yes: SWITCH[lower(rest[flip])] === yes };
    }
    let gives = rest.findIndex((part) => GIVES.has(lower(part)));
    // "Set the timeout below 15s" and "set the timeout at most 15s" keep the bound.
    if (gives < 0 && verb === "set") {
      const bound = rest.findIndex((part, i) => i > 0 && BOUNDS.test(lower(part)));
      if (bound > 0) {
        const value = cut(rest.slice(bound), 1);
        if (quantityOf(value.head)) return { kind: "value", act: "give", about: thingOf(rest.slice(0, bound)), scope: value.scope, yes, value: value.head };
        if (lower(rest[bound]) === "at") gives = bound;
      }
    }
    // "Set refresh 90" needs no "to".
    if (gives < 0 && (verb === "set" || verb === "make") && rest.length > 1 && /\d/.test(rest.at(-1)!.text)) gives = rest.length - 2;
    const given = rest.slice(gives + 1);
    if (gives >= 0 && given.length > 0) {
      const target = rest.slice(0, GIVES.has(lower(rest[gives])) || lower(rest[gives]) === "at" ? gives : gives + 1);
      const from = target.findIndex((part) => lower(part) === "from");
      const { head, scope } = cut(from < 0 ? target : target.slice(0, from));
      const value = cut(given, 1);
      return { kind: "value", act: OWN_ACT.has(verb) ? verb : "give", about: thingOf(head), scope: value.scope === NOTHING ? scope : value.scope, yes, value: CAPS.has(verb) ? [{ text: "<=", literal: false }, ...value.head] : value.head };
    }
    if (!yes && verb !== "make") {
      const { head, scope } = cut(rest);
      return { kind: "fixed", about: thingOf(head), scope, yes: true };
    }
  }
  if (who === null && verb === "use" && rest[0] !== undefined && isPlainValue(rest[0])) {
    const link = rest.findIndex((part) => lower(part) === "for" || lower(part) === "as");
    return { kind: "value", act: "give", about: link < 0 ? { words: [], points: true } : thingOf(rest.slice(link + 1)), scope: NOTHING, yes, value: cut(rest, 1).head };
  }
  if (who === null && (verb === "keep" || verb === "leave")) {
    for (const [i, part] of rest.entries()) {
      const tail = rest.slice(i).map(lower).join(" ");
      if (i > 0 && UNCHANGED.test(tail)) return { kind: "fixed", about: thingOf(rest.slice(0, i)), scope: NOTHING, yes };
      const value = /^(at|to|=)$/.test(lower(part)) ? rest.slice(i + 1) : BOUNDS.test(lower(part)) ? rest.slice(i) : [];
      if (i === 0 || value.length === 0) continue;
      const { head, scope } = cut(value, 1);
      if (quantityOf(head) !== null) return { kind: "value", act: "give", about: thingOf(rest.slice(0, i)), scope, yes, value: head };
    }
  }
  if (verb === "return" && rest[0] !== undefined && isPlainValue(rest[0])) {
    const { head, scope } = cut(rest, 1);
    return { kind: "value", act: "give", about: { words: [named(first, false)], points: false }, scope: inCase(scope), yes, value: head };
  }
  const { head, scope } = cut(rest);
  const about = passive && who !== null ? who : thingOf(head);
  const where = passive ? scope : inCase(scope);
  const count = frequency(head);
  if (count && verb && !passive) {
    return { kind: "value", act: "give", about: thingOf([first]), scope: where, yes, value: count };
  }
  for (const { of, yes: more, no: less } of STATES) {
    if (!more.has(key) && !less.has(key)) continue;
    return { kind: "state", of, about, scope: where, yes: more.has(key) === yes, keeps: KEEPS.has(key) || (GOES.has(key) && !yes), goes: GOES.has(key) && yes };
  }
  return first.literal || !/\p{L}/u.test(first.text) ? null : { kind: "does", verb: named(first, false), about, scope: where, yes };
}

/** The words of one clause as a fact, with any "should", "must" or "don't" taken off its verb. */
function read(clause: readonly Token[]): Fact | null {
  const parts = clause.filter((part) => !isArticle(part));
  const strip = (from: number): { readonly at: number; readonly yes: boolean; readonly passive: boolean } => {
    let [at, yes, passive] = [from, true, false];
    for (; at < parts.length; at += 1) {
      const word = lower(parts[at]);
      if (NOT.has(word)) yes = !yes && word !== "never";
      else if (!PASSING.has(word)) break;
      if (word === "be") passive = true;
    }
    return { at, yes, passive };
  };
  const equals = parts.findIndex((part) => !part.literal && part.text === "=");
  if (equals > 0 && equals + 1 < parts.length && !SETTERS.has(lower(parts[0]))) {
    const { head, scope } = cut(parts.slice(equals + 1), 1);
    return { kind: "value", act: "give", about: thingOf(parts.slice(0, equals)), scope, yes: true, value: head };
  }
  // "No retries here" takes them out.
  if (lower(parts[0]) === "no" || lower(parts[0]) === "without") {
    const { head, scope } = cut(parts.slice(1));
    return { kind: "state", of: "presence", about: thingOf(head), scope, yes: false, keeps: false, goes: true };
  }
  const plain = strip(0);
  const verb = lower(parts[plain.at]);
  const modal = SETTERS.has(verb) || STATES.some((state) => state.yes.has(stem(verb)) || state.no.has(stem(verb))) ? -1 : parts.findIndex((part, i) => i > 0 && i >= plain.at && i < plain.at + 10 && MODALS.has(lower(part)));
  if (modal > 0) {
    const { at, yes, passive } = strip(modal + (NOT.has(lower(parts[modal])) ? 0 : 1));
    const next = parts[at];
    const who = thingOf(parts.slice(0, modal));
    if (next !== undefined && !SCOPES.has(lower(next))) {
      if (passive && (isPlainValue(next) || BOUNDS.test(lower(next)) || quantityOf(cut(parts.slice(at), 1).head) !== null)) {
        const { head, scope } = cut(parts.slice(at), 1);
        return { kind: "value", act: "give", about: who, scope, yes, value: head };
      }
      return factOf(parts.slice(at), yes, who, passive);
    }
  }
  return factOf(parts.slice(plain.at), plain.yes, null, false);
}

const OPENERS = set("the a an this that these those any all its my our your");
const LEADS = /^\W*((?:(?:please|and|also|then|now|so|ok|okay),?\s+)*)((can|could|would|will) you|lets|let's|let’s|make sure( that| to)?|ensure( that)?|i(['’]d)? (want|like|need)( you)? to)\s+(please\s+)?/i;
const ASKS_TO_DO = /^\W*((please|and|also|then|now|so|ok|okay),?\s+)*(can|could|would|will) (you|we)\b/i;

/** A request's sentences, without its questions, which ask for nothing. A sign inside code or quotes ends none. */
function sentencesIn(text: string): string[] {
  const literals: string[] = [];
  const masked = text.replace(LITERAL, (found) => `${literals.push(found) - 1}`)
    .replace(/(\d),(?=\d{3}(?:\b|(?:ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|days?)\b))/gi, "$1");
  return [...masked.matchAll(/([^\n]+?)(?:(?<=[^\s.])([.!?;]+)(?=\s|$)|(?=\n|$))/gu)]
    .filter(([, part = "", end = ""]) => !end.includes("?") || ASKS_TO_DO.test(part))
    .map(([, part = ""]) => part.replace(/(\d+)/gu, (_, n: string) => literals[Number(n)] ?? "").trim())
    .filter((part) => part !== "");
}

function factsIn(text: string): Fact[] {
  return sentencesIn(text).flatMap((sentence) => {
    let parts = allPartsIn(sentence.replace(LEADS, ""));
    let cases = NOTHING;
    const comma = parts.findIndex((part) => !part.literal && part.text === ",");
    if (SCOPES.has(lower(parts[0])) && comma > 0) {
      cases = cut(parts.slice(0, comma)).scope;
      parts = parts.slice(comma + 1);
    }
    const clauses: Token[][] = [[]];
    parts.forEach((part, i) => {
      const splits = /^(and|then|but|plus)$/.test(lower(part)) || (!part.literal && /^[,;]$/.test(part.text) && !GIVES.has(lower(parts[i - 1])));
      if (splits) clauses.push([]);
      else clauses.at(-1)!.push(part);
    });
    let lead: Token[] = [];
    return clauses.filter((clause) => clause.length > 0).flatMap((clause): Fact[] => {
      const opens = lower(clause[0]);
      // "Set refresh to 60, not 90" says the same thing twice.
      if (opens === "not") return [];
      const goesOn = OPENERS.has(opens) || /[^s]s$|ing$/.test(opens) || (clause.some((part) => GIVES.has(lower(part))) && !SETTERS.has(opens));
      const own = clause.some((part) => MODALS.has(lower(part)));
      // "Remove the cache and the retry" asks for both.
      const whole = goesOn && !own && lead.length > 0 ? [...lead, ...clause] : clause;
      if (whole === clause) {
        const verb = clause.findIndex((part) => !NOT.has(lower(part)) && !PASSING.has(lower(part)) && !isArticle(part));
        lead = own || OPENERS.has(opens) ? [] : clause.slice(0, verb + 1);
      }
      const fact = read(whole);
      return fact === null ? [] : [fact.scope === NOTHING ? { ...fact, scope: cases } : fact];
    });
  });
}

// ---- values ----

const isPlainValue = (part: Token): boolean => isValue(part) || /^(true|false|null|undefined|none|on|off|zero|one|two|three|four|five|six|seven|eight|nine|ten|minus|negative)$/.test(lower(part));
/** One that reads as a value though it is a word: a name with a capital or a sign in it. */
const isNamed = (part: Token): boolean => isPlainValue(part) || /\p{Lu}|[_$./]/u.test(part.text);

const BOUNDS = /^(at|no|under|below|over|above|up|less|more|<=|>=|<|>|≤|≥)$/;
const NUMBERS = "zero one two three four five six seven eight nine ten".split(" ");
const LEAST = "at least|no less than|no fewer than|over|above|more than|>=|>|≥";
const MOST = "at most|no more than|up to|under|below|less than|<=|<|≤";
const QUANTITY = new RegExp(`^(?:(${LEAST})|(${MOST})|exactly)?\\s*(minus |negative |[-−+])?\\s*(\\d+(?:\\.\\d+)?|\\.\\d+|(?:${NUMBERS.join("|")})\\b)\\s*([a-zA-Z%]*)$`, "i");
const TIME: Readonly<Record<string, number>> = { ms: 1, msec: 1, millisecond: 1, s: 1000, sec: 1000, second: 1000, m: 60_000, min: 60_000, minute: 60_000, h: 3_600_000, hr: 3_600_000, hour: 3_600_000, day: 86_400_000 };

type Quantity = { readonly n: number; readonly unit: string | null; readonly bound: "least" | "most" | null; readonly strict: boolean };
function quantityOf(value: readonly Token[]): Quantity | null {
  // Quoted labels and code are literal even when they look like quantities.
  if (value.some(part => part.literal)) return null;
  const found = QUANTITY.exec(value.map(meant).join(" ").trim());
  if (found === null) return null;
  const [, least, most, sign, digits = "", said = ""] = found;
  const word = NUMBERS.indexOf(digits.toLowerCase());
  // One letter's case tells "5m" from "5M".
  const unit = said.length <= 2 ? said : said.toLowerCase().replace(/(?<=.{2})s$/, "");
  const time = Object.hasOwn(TIME, unit) ? TIME[unit] : undefined;
  // Scale whole digits before dividing so 1.001s is exactly 1001ms. Leave identifiers
  // and values too large for an exact conversion to the literal comparison.
  const places = digits.split(".")[1]?.length ?? 0;
  const scaled = (word >= 0 ? word : Number(digits.replace(".", ""))) * (time ?? 1);
  if (!Number.isSafeInteger(scaled) || places > 15) return null;
  const n = scaled / 10 ** places * (sign === undefined || sign === "+" ? 1 : -1);
  const strict = /^(over|above|more than|>|under|below|less than|<)$/i.test(least ?? most ?? "");
  return { n, unit: unit === "" ? null : time === undefined ? unit : "time",
    bound: least !== undefined ? "least" : most !== undefined ? "most" : null, strict };
}

/** A frequency with no other object: "retry twice", "retry at least three times". */
function frequency(parts: readonly Token[]): Token[] | null {
  const last = lower(parts.at(-1));
  if (!["once", "twice", "time", "times"].includes(last)) return null;
  const value = parts.slice(0, -1);
  if (last === "once" || last === "twice") value.push({ text: last === "once" ? "1" : "2", literal: false });
  const q = quantityOf(value);
  return q && q.unit === null && Number.isSafeInteger(q.n) && q.n >= 0 ? value : null;
}

/** A different spelling alone is insufficient to hold two settings, e.g. one minute and 60s. */
export function compatibleQuantities(first: string, second: string): boolean {
  const [a, extraA] = factsIn(first);
  const [b, extraB] = factsIn(second);
  if (extraA || extraB || a?.kind !== "value" || b?.kind !== "value" || !a.yes || !b.yes ||
      a.act !== "give" || b.act !== "give" || !sameThing(a.about, b.about, false)) return false;
  const x = quantityOf(a.value), y = quantityOf(b.value);
  return !!x && !!y && (casesOf(a.scope, b.scope) === "apart" || !quantitiesDiffer(x, y));
}

function quantitiesDiffer(a: Quantity, b: Quantity): boolean {
  if (a.unit !== b.unit) return true;
  if (a.bound === b.bound) return a.n !== b.n || a.strict !== b.strict;
  const [low, high] = a.bound === "least" || b.bound === "most" ? [a, b] : [b, a];
  return low.n > high.n || (low.n === high.n && (low.strict || high.strict));
}

/** Whether a thing can't have both values. `later` may spell out the unit of `earlier` when one conversation has both. */
function differ(earlier: readonly Token[], later: readonly Token[], talk: boolean): boolean {
  const [a, b] = [quantityOf(earlier), quantityOf(later)];
  if (a !== null && b !== null) {
    if (a.unit === null && b.unit !== null && talk && quantityOf(later.map((part) => ({ ...part, text: meant(part).replace(/[a-zA-Z%]+$/, "") })).filter((part) => part.text !== ""))?.n === a.n) return false;
    return quantitiesDiffer(a, b);
  }
  const [x, y] = [earlier.map(meant), later.map(meant)];
  if (x.join(" ") === y.join(" ")) return false;
  if ((x.length === 1 && y.length === 1) || isNamed(earlier[0]!) || isNamed(later[0]!)) return true;
  // "Change the loop to skip empty rows" and "to log each row" give it no value, and both can be done.
  return x.length === y.length && x.every((word, i) => word === y[i] || word.toLowerCase() === y[i]!.toLowerCase() || isPlainValue(earlier[i]!) || isPlainValue(later[i]!));
}

// ---- two requests ----

const sameWord = (a: Word, b: Word): boolean => (a.literal && b.literal ? a.text === b.text : a.key === b.key);
const within = (a: readonly Word[], b: readonly Word[]): boolean => a.every((word) => b.some((other) => sameWord(word, other)));

/**
 * How the cases of a later clause stand to an earlier one's: the `same`, fewer (`narrower`), more (`wider`), others
 * altogether (`apart`), or ones that may meet (`unclear`), as admins and mobile do.
 */
function casesOf(a: Scope, b: Scope): "same" | "narrower" | "wider" | "apart" | "unclear" {
  if ([...a.words, ...b.words].some((word) => ELSE.has(word.key))) return "apart";
  const [inB, inA] = [within(a.words, b.words), within(b.words, a.words)];
  if (!inB && !inA) return a.lead !== null && b.lead !== null && a.lead !== b.lead ? "unclear" : "apart";
  const extra = (more: readonly Word[], less: readonly Word[]): boolean => more.some((word) => !word.here && !less.some((other) => sameWord(word, other)));
  return !inA && extra(b.words, a.words) ? "narrower" : !inB && extra(a.words, b.words) ? "wider" : "same";
}

/** Whether two things are one. In a conversation "it" is what was named before. */
function sameThing(a: Thing, b: Thing, talk: boolean): boolean {
  if (a.words.length === 0 || b.words.length === 0) return a.words.length === b.words.length || (talk && (a.points || b.points));
  return within(a.words, b.words) && within(b.words, a.words);
}

type Clash = { readonly why: "value" | "opposite"; readonly about: readonly Word[] };

function between(a: Fact, b: Fact, talk: boolean): Clash | null {
  const meets = (cases: ReturnType<typeof casesOf>): boolean => cases === "same" || (talk && (cases === "wider" || cases === "unclear"));
  const about = a.about.words.length > 0 ? a.about.words : b.about.words;
  if (a.kind === "does" || b.kind === "does") {
    const [act, other] = a.kind === "does" ? [a, b] : [b as Extract<Fact, { kind: "does" }>, a];
    if (act.yes === other.yes || !meets(casesOf(a.scope, b.scope))) return null;
    if (other.kind === "value" && !act.yes && act.about.words.length === 0 && sameThing({ words: [act.verb], points: false }, other.about, false)) {
      // Never doing this is incompatible with a positive count, but allows an upper bound alone.
      const q = quantityOf(other.value);
      return q && q.unit === null && q.bound !== "most" && (q.n > 0 || (q.strict && q.n === 0)) ? { why: "opposite", about } : null;
    }
    if (other.kind === "does") return sameWord(act.verb, other.verb) && meets(casesOf({ lead: null, words: a.about.words }, { lead: null, words: b.about.words })) ? { why: "opposite", about: [act.verb] } : null;
    // "Remove the retry" and "this must always retry" name one behaviour as a thing and as a verb.
    if (other.kind !== "state" || other.of !== "presence" || !sameThing({ words: [act.verb], points: false }, other.about, false)) return null;
    const object = { lead: null, words: act.about.words };
    return meets(other === a ? casesOf(NOTHING, object) : casesOf(object, NOTHING)) ? { why: "opposite", about: [act.verb] } : null;
  }
  if (!meets(casesOf(a.scope, b.scope))) return null;
  if (a.kind === "state" && b.kind === "state") {
    if (a.of !== b.of || a.yes === b.yes) return null;
    // Keeping a thing in some form can't follow from taking it out.
    const [kept, gone] = a.yes ? [a, b] : [b, a];
    const inside = kept.keeps && gone.goes && gone.about.words.length > 0 && within(gone.about.words, kept.about.words);
    return inside || sameThing(a.about, b.about, talk) ? { why: "opposite", about } : null;
  }
  if (!sameThing(a.about, b.about, talk)) return null;
  if (a.kind === "value" && b.kind === "value") {
    if (a.act !== b.act || (!a.yes && !b.yes)) return null;
    return differ(a.value, b.value, talk) === (a.yes && b.yes) ? { why: a.yes && b.yes ? "value" : "opposite", about } : null;
  }
  const [value, other] = a.kind === "value" ? [a, b] : [b, a];
  if (value.kind !== "value" || !value.yes) return null;
  return other.kind === "fixed" ? (other.yes ? { why: "opposite", about } : null) : other.kind === "state" && other.goes ? { why: "opposite", about } : null;
}

/** The user's own word that a later message replaces an earlier one, which settles the two. */
const CORRECTS = /^\W*(actually|sorry|correction|scratch that|never ?mind|on second thoughts?|i meant|make that|no,)(?![\p{L}\p{N}])|\b(ignore|forget|disregard|scratch) (that|this|my|what i|the (earlier|previous|first|last))\b/iu;
function corrects(earlier: readonly Fact[], text: string): boolean {
  if (CORRECTS.test(text)) return true;
  const said = ` ${allPartsIn(text).map(meant).join(" ")} `;
  return earlier.some((fact) => fact.kind === "value" && ["not", "instead of", "rather than"].some((word) => said.includes(` ${word} ${fact.value.map(meant).join(" ")} `)));
}

/** Verbs that can be done once for each thing they name, so "Log `a`" and "Log `b`" add up. */
const ADDS_UP = stems("add log test cover handle remove delete drop include export import document explain mention support check fix call skip ignore validate list name link show hide allow block rename move create write describe note cite see look");

/**
 * Why two requests can't both be done, or null. `talk` is for two of one conversation, `earlier` first: a later message
 * may then narrow an earlier one, spell it out or correct it. Otherwise only the same thing in the same cases clashes.
 */
export function clash(earlier: string, later: string, talk: boolean): { readonly why: "value" | "opposite"; readonly about: readonly string[]; readonly points: boolean } | null {
  const [mine, theirs] = [factsIn(earlier), factsIn(later)];
  if (talk && corrects(mine, later)) return null;
  for (const a of mine) {
    for (const b of theirs) {
      const found = between(a, b, talk);
      if (found === null) continue;
      const points = [...a.about.words, ...b.about.words, ...a.scope.words, ...b.scope.words].some((word) => word.here) || found.about.length === 0;
      return { why: found.why, about: [...new Set(found.about.map((word) => word.text))], points };
    }
  }
  return null;
}

/** Whether two like-worded messages that differ in a value each stand alone, or say what was read in full already. */
export function addsUp(earlier: string, later: string): boolean {
  const [a, b] = [factsIn(earlier), factsIn(later)];
  if (corrects(a, later) || [...a, ...b].some((fact) => fact.kind === "value")) return true;
  return a.some((fact) => fact.kind === "state" || (fact.kind === "does" && ADDS_UP.has(fact.verb.key)));
}
