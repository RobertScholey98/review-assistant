/**
 * The catalog of sections an item's agent may add to its page, as `item.json` writes them, and what each one asks of the
 * item it is in. `AddedSection` in `./types` is the shape; this file is where it is read and checked.
 */
import { z } from "zod";
import { addedSectionId, SECTION_KEY_PATTERN, type AddedSection, type AddedSectionType, type FoldId, type ItemContent, type SectionId } from "./types";

const words = z.string().trim().min(1, "must not be empty");
const key = z.string().regex(SECTION_KEY_PATTERN, "a key is lower-case letters, digits and hyphens, starting with a letter, at most 32 characters");

export const addedSection = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("Costs"), key, cons: z.array(z.number().int().min(0)).min(1).nullable().default(null) }),
  z.strictObject({ type: z.literal("BeforeAfter"), key, title: words, before: words, after: words }),
  z
    .strictObject({ type: z.literal("Table"), key, title: words, columns: z.array(words).min(2).max(3), rows: z.array(z.array(words)).min(1) })
    .superRefine((table, ctx) =>
      table.rows.forEach((row, i) => {
        if (row.length !== table.columns.length) ctx.addIssue({ code: "custom", path: ["rows", i], message: `this row has ${row.length} cells, and the table has ${table.columns.length} columns` });
      }),
    ),
  z.strictObject({ type: z.literal("Points"), key, title: words, points: z.array(words).min(1) }),
  z.strictObject({ type: z.literal("Diagram"), key }),
  z.strictObject({ type: z.literal("Ruling"), key }),
  z.strictObject({ type: z.literal("History"), key }),
  z.strictObject({ type: z.literal("Note"), key, title: words, text: words }),
]);

/**
 * The types that draw on the item's own fields: the fields they draw on, whether the item has anything there, and the
 * section id of the field's row of Also on file, which the type keeps so a comment or a dive made there stays put.
 */
export const DRAWS_ON: Readonly<Partial<Record<AddedSectionType, { readonly field: string; readonly has: (c: ItemContent<unknown>) => boolean; readonly id: FoldId }>>> = {
  Costs: { field: "cons", has: (c) => c.cons.length > 0, id: "risk" },
  Diagram: { field: "arch", has: (c) => c.arch !== null, id: "arch" },
  Ruling: { field: "quotes and notRuled", has: (c) => c.quotes.length > 0 || c.notRuled.length > 0, id: "ruling" },
  History: { field: "history", has: (c) => c.history !== null, id: "history" },
};

/** The section id an added section is drawn, commented on and dived in under: its field's, or `page:<key>`. */
export const sectionIdOf = (section: AddedSection): SectionId => DRAWS_ON[section.type]?.id ?? addedSectionId(section.key);

/** What an item's sections get wrong about the item they are in, each with its path from `/sections`. */
export function sectionProblems(content: ItemContent<unknown>): { readonly path: (string | number)[]; readonly message: string }[] {
  const problems: { path: (string | number)[]; message: string }[] = [];
  const keys = new Map<string, number>();
  const types = new Map<AddedSectionType, number>();
  content.sections.forEach((section, i) => {
    const sameKey = keys.get(section.key);
    if (sameKey === undefined) keys.set(section.key, i);
    else problems.push({ path: [i, "key"], message: `the key ${section.key} is already the section at /sections/${sameKey}; give each section its own` });
    const drawn = DRAWS_ON[section.type];
    if (drawn === undefined) return;
    const sameType = types.get(section.type);
    if (sameType === undefined) types.set(section.type, i);
    else problems.push({ path: [i, "type"], message: `a ${section.type} section is already at /sections/${sameType}; an item has one` });
    if (!drawn.has(content)) problems.push({ path: [i, "type"], message: `a ${section.type} section shows the item's ${drawn.field}, and the item has none` });
    if (section.type === "Costs") {
      const named = section.cons ?? [];
      named.forEach((n, j) => {
        const first = named.indexOf(n);
        if (first !== j) problems.push({ path: [i, "cons", j], message: `cons ${n} is already at /sections/${i}/cons/${first}; name each once` });
        else if (n >= content.cons.length) problems.push({ path: [i, "cons", j], message: `the item has ${content.cons.length} cons, counted from 0, so it has no cons ${n}` });
      });
    }
  });
  return problems;
}

/** The words a section carries of its own, each with its JSON pointer from the section. A type that draws on a field has none. */
export function sectionWords(section: AddedSection): { readonly pointer: string; readonly text: string }[] {
  switch (section.type) {
    case "BeforeAfter":
      return [
        { pointer: "/title", text: section.title },
        { pointer: "/before", text: section.before },
        { pointer: "/after", text: section.after },
      ];
    case "Table":
      return [
        { pointer: "/title", text: section.title },
        ...section.columns.map((text, i) => ({ pointer: `/columns/${i}`, text })),
        ...section.rows.flatMap((row, i) => row.map((text, j) => ({ pointer: `/rows/${i}/${j}`, text }))),
      ];
    case "Points":
      return [{ pointer: "/title", text: section.title }, ...section.points.map((text, i) => ({ pointer: `/points/${i}`, text }))];
    case "Note":
      return [
        { pointer: "/title", text: section.title },
        { pointer: "/text", text: section.text },
      ];
    case "Costs":
    case "Diagram":
    case "Ruling":
    case "History":
      return [];
  }
}
