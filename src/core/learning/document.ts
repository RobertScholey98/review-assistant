import { linesOf } from "../evidence";
/**
 * A Learn document and what may be done to it. A version is never changed: each operation gives the next one. Nothing
 * here reads git or the database. `check` is handed the files.
 */
import { z } from "zod";
import { snippetInFile } from "../machines";
import { parseWith } from "../parse";
import { issue, type DiveContent, type Issue } from "../types";
import type { Citation, LearnDocument, LearnRevision, Passage, PassageId } from "./types";

export const LEARN_MAX = { title: 120, heading: 120, text: 8000, code: 8000, caption: 300, passages: 40, citations: 8, edits: 12, suggestions: 4, suggestion: 160 } as const;
const FILE = "answer";

const words = (max: number) => z.string().trim().min(1, "must not be empty").max(max, `must be at most ${max.toLocaleString("en-GB")} characters`);
const id = z.string().regex(/^p[1-9]\d*$/, "must be the id of a passage, such as p2").transform((raw) => raw as PassageId);
const citation = z.strictObject({
  file: words(1000),
  caption: words(LEARN_MAX.caption),
  // Code keeps its own whitespace, which the window draws.
  code: z.string().refine((code) => code.trim() !== "", "must not be empty").max(LEARN_MAX.code),
});
const passageFields = {
  heading: words(LEARN_MAX.heading).nullable().default(null),
  text: words(LEARN_MAX.text),
  aside: z.boolean().default(false),
  citations: z.array(citation).max(LEARN_MAX.citations).default([]),
};
const passage = z.strictObject(passageFields);
const whole = z.strictObject({ title: words(LEARN_MAX.title), passages: z.array(z.strictObject({ ...passageFields, id: id.optional() })).min(1).max(LEARN_MAX.passages) });
const revision = z.strictObject({
  title: words(LEARN_MAX.title).nullable().default(null),
  edits: z
    .array(z.discriminatedUnion("op", [z.strictObject({ op: z.literal("replace"), passage: id, with: passage }), z.strictObject({ op: z.literal("append"), after: id.nullable().default(null), with: passage })]))
    .min(1)
    .max(LEARN_MAX.edits),
});
const suggestions = z.strictObject({ questions: z.array(words(LEARN_MAX.suggestion)).min(1) });

export type Written = z.infer<typeof whole>;
export type Edits = z.infer<typeof revision>;
export type Draft = z.infer<typeof passage>;
type Parsed<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly issues: readonly Issue[] };

/** The one JSON object in a session's last message. Models wrap it in a fence or a sentence, which is taken off. */
function jsonIn(text: string): Parsed<unknown> {
  const bare = text.trim();
  for (const candidate of [bare, /^```(?:json)?\s*\n([\s\S]*)\n```$/.exec(bare)?.[1], bare.slice(bare.indexOf("{"), bare.lastIndexOf("}") + 1)]) {
    if (candidate === undefined || !candidate.trim().startsWith("{")) continue;
    try {
      return { ok: true, data: JSON.parse(candidate) };
    } catch {
      // The next way of reading it may do.
    }
  }
  return { ok: false, issues: [issue("invalid_dive", "the last message is not one JSON object", { file: FILE })] };
}
const read = <T>(schema: z.ZodType<T>, text: string): Parsed<T> => {
  const json = jsonIn(text);
  return json.ok ? parseWith(schema, json.data, "invalid_dive", { file: FILE }) : json;
};
export const readWritten = (text: string): Parsed<Written> => read(whole, text);
export const readEdits = (text: string): Parsed<Edits> => read(revision, text);
/** The questions a small model offers, with repeats and any past the limit left out. */
export function readSuggestions(text: string): Parsed<readonly string[]> {
  const parsed = read(suggestions, text);
  return parsed.ok ? { ok: true, data: [...new Set(parsed.data.questions)].slice(0, LEARN_MAX.suggestions) } : parsed;
}

/** The commit citations are checked at, which is the one the session was given, and its files. `text` null is a file that isn't there or can't be read as text. */
export type At = { readonly tip: string; readonly text: (file: string) => Promise<string | null> };

/** A drafted passage's citations with their place in the files, and what is wrong with those that aren't there. */
export async function cite(draft: Draft, at: At, pointer: string): Promise<{ readonly citations: readonly Citation[]; readonly issues: readonly Issue[] }> {
  const citations: Citation[] = [];
  const issues: Issue[] = [];
  for (const [i, { file, caption, code }] of draft.citations.entries()) {
    const text = await at.text(file);
    const where = { file: FILE, pointer: `${pointer}/citations/${i}` };
    if (text === null) issues.push(issue("invalid_dive", `${file} is not a text file at ${at.tip}`, where));
    else if (!snippetInFile(code, text)) issues.push(issue("invalid_dive", `these lines are not next to each other in ${file} at ${at.tip}`, where));
    else citations.push({ file, lines: linesOf(code, text), revision: at.tip, caption, code });
  }
  return { citations, issues };
}

/** What an operation gave: the next document, the passages it touched and the next free passage number. */
export type Change = { readonly document: LearnDocument; readonly added: readonly PassageId[]; readonly replaced: readonly PassageId[]; readonly next: number };
type Changed = { readonly ok: true; readonly change: Change } | { readonly ok: false; readonly error: string };

const same = (a: Passage, b: Passage): boolean => JSON.stringify([a.heading, a.text, a.aside, a.citations]) === JSON.stringify([b.heading, b.text, b.aside, b.citations]);

/** A document from a landed dive's words. The dive keeps its own, so this copy can be revised freely. */
export async function fromDive(content: DiveContent, at: At | null): Promise<Change> {
  const citations: Citation[] = [];
  for (const { file, caption, code } of content.snippets) {
    const text = at === null ? null : await at.text(file);
    const held = at !== null && text !== null && snippetInFile(code, text);
    citations.push({ file, caption, code, lines: held ? linesOf(code, text) : null, revision: held ? at.tip : null });
  }
  const texts = [content.answer, ...(content.detail === null ? [] : [content.detail])];
  const passages = texts.map((text, i): Passage => ({ id: `p${i + 1}`, heading: null, text, aside: false, citations: i === texts.length - 1 ? citations : [] }));
  return { document: { title: content.topic, passages }, added: passages.map((one) => one.id), replaced: [], next: texts.length + 1 };
}

/**
 * A whole document from a session. `before` is the one it rebuilds, whose ids it may keep. An id that document doesn't
 * have, or one used twice, is given a new number, so a reader's place never jumps to other words.
 */
export function written(title: string, drafts: readonly (Omit<Passage, "id"> & { readonly id: PassageId | undefined })[], before: LearnDocument | null, next: number): Change {
  const old = new Map((before?.passages ?? []).map((one) => [one.id, one]));
  const [added, replaced, taken]: [PassageId[], PassageId[], Set<PassageId>] = [[], [], new Set()];
  let free = next;
  const passages = drafts.map(({ id: kept, ...words }): Passage => {
    const was = kept === undefined || taken.has(kept) ? undefined : old.get(kept);
    const now: Passage = { id: was?.id ?? `p${free++}`, ...words };
    taken.add(now.id);
    if (was === undefined) added.push(now.id);
    else if (!same(was, now)) replaced.push(now.id);
    return now;
  });
  return { document: { title, passages }, added, replaced, next: free };
}

export type Edit = { readonly op: "replace"; readonly passage: PassageId; readonly with: Omit<Passage, "id"> } | { readonly op: "append"; readonly after: PassageId | null; readonly with: Omit<Passage, "id"> };

/**
 * Where an answer to some quotes goes when it names no place: the last quoted passage still shown, or else the nearest
 * one that stood before a quoted passage in the version they were made on. Null when nothing of that place is left.
 */
export function nearQuotes(shown: LearnDocument, quoted: readonly PassageId[], on: LearnDocument | null): PassageId | null {
  const held = new Set(shown.passages.map((one) => one.id));
  const direct = shown.passages.findLast((one) => quoted.includes(one.id));
  if (direct !== undefined || on === null) return direct?.id ?? null;
  const last = on.passages.findLastIndex((one) => quoted.includes(one.id));
  return on.passages.slice(0, last + 1).findLast((one) => held.has(one.id))?.id ?? null;
}

/**
 * The passages of a new version that were kept from `parent` although the code they tell of has changed since. One that
 * cites code rests on those files, and one that cites none on everything the document is about. One already behind
 * stays so until it is written again.
 */
export function leftBehind(parent: LearnRevision, change: Pick<Change, "document" | "added" | "replaced">, blobs: LearnRevision["blobs"]): PassageId[] {
  const moved = (file: string): boolean => file in parent.blobs && file in blobs && parent.blobs[file] !== blobs[file];
  const touched = new Set([...change.added, ...change.replaced]);
  return change.document.passages.flatMap(({ id, citations }) => {
    if (touched.has(id)) return [];
    const files = citations.length > 0 ? citations.map((cited) => cited.file) : Object.keys(parent.blobs);
    return parent.tip === null || (parent.behind ?? []).includes(id) || files.some(moved) ? [id] : [];
  });
}

/**
 * Makes edits written against `base` to the document as it is `now`, which an undo may have changed meanwhile. A passage
 * that no longer reads as it did is left alone and the edits are refused whole, since they answer words nobody sees.
 * `near` is the last passage the user quoted, where an append that names no place goes.
 */
export function revised(now: LearnDocument, base: LearnDocument, title: string | null, edits: readonly Edit[], near: PassageId | null, next: number): Changed {
  const passages = [...now.passages];
  const [added, replaced]: [PassageId[], PassageId[]] = [[], []];
  const behind = new Map<PassageId, PassageId>();
  let free = next;
  for (const edit of edits) {
    const target = edit.op === "replace" ? edit.passage : (edit.after ?? near);
    const at = target === null ? passages.length - 1 : passages.findIndex((one) => one.id === target);
    const was = target === null ? null : base.passages.find((one) => one.id === target);
    if (at < 0 && target !== null) return { ok: false, error: was === undefined ? `The answer names passage ${target}, which the document doesn't have.` : "The document changed while this was written. Ask again." };
    if (edit.op === "replace") {
      const here = passages[at]!;
      if (added.includes(here.id) || replaced.includes(here.id)) return { ok: false, error: `The answer changes passage ${here.id} twice.` };
      if (was == null || !same(was, here)) return { ok: false, error: "The document changed while this was written. Ask again." };
      passages[at] = { id: here.id, ...edit.with };
      if (!same(here, passages[at])) replaced.push(here.id);
      continue;
    }
    const made: Passage = { id: `p${free++}`, ...edit.with };
    // Several passages appended in one place stay in the order they were written.
    const last = target === null ? undefined : behind.get(target);
    passages.splice((last === undefined ? at : passages.findIndex((one) => one.id === last)) + 1, 0, made);
    if (target !== null) behind.set(target, made.id);
    added.push(made.id);
  }
  if (passages.length > LEARN_MAX.passages) return { ok: false, error: `The document would pass ${LEARN_MAX.passages} passages. Rebuild it, or start another.` };
  if (added.length === 0 && replaced.length === 0 && (title === null || title === now.title)) return { ok: false, error: "The answer changed nothing in the document." };
  return { ok: true, change: { document: { title: title ?? now.title, passages }, added, replaced, next: free } };
}
