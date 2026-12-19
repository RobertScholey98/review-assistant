import { storySections, storyHeading } from "../core/reading";
import { sectionIdOf } from "../core/addedSections";
import { EVIDENCE_KINDS, FOLD_SECTIONS, HAS_EVIDENCE, NO_EVIDENCE, SECTION_IDS, sectionHeading, type AddedSection, type ChainN, type EvidenceKind, type Excerpt, type FileChange, type FixedSectionId, type FoldId, type ItemView, type SectionId, type Shot, type Steps, type StoredImage, type TestRef } from "../core/types";
import { plainProse } from "../core/voice";
import { aboutWhole, chainSection } from "./chainPage";
import { opensQuestion } from "./needsPage";
import { diveCounts } from "./divePage";

/**
 * Where the page draws a fixed section's words. The what, the why and the evidence are numbered blocks on every item. The
 * excerpts and tests sit in the rows of the files they show, inside Evidence. Needs you is a block when the item asks.
 * Also on file is one quiet list of rows, and a section the item's agent added takes the row of the field it draws on.
 */
type Place = "what" | "why" | "evidence" | "file rows" | "needs" | "on file";

/** The one table of where each fixed section is drawn. */
export const PLACE: Readonly<Record<FixedSectionId, Place>> = {
  summary: "what",
  why: "why",
  evidence: "evidence",
  shot: "evidence",
  shots: "evidence",
  steps: "evidence",
  files: "evidence",
  excerpts: "file rows",
  tests: "file rows",
  needs: "needs",
  risk: "on file",
  weigh: "on file",
  ruling: "on file",
  history: "on file",
  arch: "on file",
};

/** The sections drawn in the files' rows. A row can be shut, so their chains sit at the files' top while it is, and their dives at the files' foot. */
export const IN_FILE_ROWS: readonly FixedSectionId[] = SECTION_IDS.filter((id) => PLACE[id] === "file rows");

/** One row of Also on file, as it reads while it is shut. */
export type Fold = {
  readonly id: FoldId;
  readonly heading: string;
  readonly preview: string;
  /** The item has nothing of its own under it, and it is on the page for its dives or its comments. */
  readonly empty: boolean;
  /** A dive in it asks the user a question. */
  readonly asking: boolean;
  /** The row draws its section's dives. A row whose section an added one draws too leaves them to that one. */
  readonly dives: boolean;
};

/** A section the item's agent added, as the page draws it: its section id, its heading and the agent's entry. */
export type AddedView = { readonly id: SectionId; readonly heading: string; readonly section: AddedSection };

/** The item's costs by index: those its `Costs` section shows, and the rest, which Also on file shows. */
export type Costs = { readonly shown: readonly number[]; readonly onFile: readonly number[] };

/** The heading of the row of costs that a `Costs` section naming some of them leaves on file. */
export const OTHER_COSTS = "Other costs";

/** One of the item's files in Evidence: what changed in it, and the excerpts and tests that show it. */
export type FileRow = {
  readonly path: string;
  /** Its lines added and removed on the review's diff, or null when git gives none for it. */
  readonly change: FileChange | null;
  /** The item names it in `files`. An excerpt or a test can show a file the item doesn't name. */
  readonly listed: boolean;
  readonly note: string | null;
  /** What shows the file, as "an excerpt" or "2 tests", or null when nothing does. */
  readonly shownBy: string | null;
  readonly excerpts: readonly Excerpt[];
  readonly tests: readonly TestRef[];
};

/** The parts Evidence draws, each a kind of evidence or the files. */
export type EvidencePart = "pictures" | "steps" | "files";

/** The evidence block: its parts in the order the page draws them, and what each holds. */
export type EvidenceView = {
  /** What the block holds, as one line: "2 pictures · 3 steps · 2 tests · 4 files". */
  readonly meta: string;
  /** Why nothing shows the item, when it has none of the four kinds. */
  readonly none: string | null;
  readonly parts: readonly EvidencePart[];
  /** The first screenshot pair, or null. With `reason`, the item's word on why it has no picture, or no more. */
  readonly first: Shot<StoredImage> | null;
  readonly reason: string | null;
  /** The pairs after the first. */
  readonly more: readonly Shot<StoredImage>[];
  /** The page draws the pairs after the first, for themselves or for their dives. */
  readonly showMore: boolean;
  readonly steps: Steps | null;
  readonly files: readonly FileRow[];
  /** The row that starts open: the file of the lead excerpt or test. */
  readonly open: string | null;
};

/** A block the outline names, and the attribute that finds it on the page. */
export type OutlineEntry = { readonly target: string; readonly label: string };

/** An item's page as data: what each block holds and which blocks it has. `ItemPage` draws it. */
export type ItemPageView = {
  readonly why: string | null;
  readonly evidence: EvidenceView;
  /** The questions of Needs you, or null when the page has no Needs you. */
  readonly needs: readonly string[] | null;
  /** The sections the item's agent added, after Needs you in the agent's order. */
  readonly added: readonly AddedView[];
  readonly costs: Costs;
  readonly onFile: readonly Fold[];
  /** The chains on a selection whose section the page doesn't draw, which sit at the top of Comments. */
  readonly gone: readonly ChainN[];
  /** The sections of dives the page doesn't draw, whose dives sit at the top of Comments. */
  readonly goneDives: readonly SectionId[];
  /** The page draws Comments: while the review is open, or for a chain about the whole item or one whose section is gone. */
  readonly comments: boolean;
  readonly outline: readonly OutlineEntry[];
};

/** The attribute a section of the page is found by: by the dive layer, to place a selection, and by the verify scripts. */
export const sectionAttr = (id: SectionId): { readonly "data-section": SectionId } => ({ "data-section": id });

/** What a section is called where it shows as plain text, as a sentence or a notice does: an added section's title without its backticks. */
export const plainHeading = (id: SectionId, sections: readonly AddedSection[] | null, story?: ItemView["content"]["story"]): string => {
  const found = storySections(story).find(block => block.id === id);
  return plainProse(found ? storyHeading(found.block) : sectionHeading(id, sections));
};

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const parts = (...all: readonly (string | null)[]): string | null => all.filter((part) => part !== null).join(" · ") || null;
/** "an excerpt" for one, "2 excerpts" for more, null for none. */
const counted = (n: number, one: string, many: string): string | null => (n === 0 ? null : n === 1 ? one : `${n} ${many}`);

/** What each row of Also on file says of the item's own words while shut. Null means the item has nothing for it. */
const PREVIEW: { readonly [Id in FoldId]: (item: ItemView, costs: Costs) => string | null } = {
  risk: (_, costs) => (costs.onFile.length === 0 ? null : count(costs.onFile.length, "cost")),
  weigh: ({ content: c }) => (c.pros.length === 0 ? null : count(c.pros.length, "reason")),
  ruling: ({ content: c }) => parts(c.quotes.length > 0 ? count(c.quotes.length, "quote") : null, c.notRuled.length > 0 ? `${c.notRuled.length} decided without a ruling` : null),
  history: ({ content: c, history }) => parts(c.history === null ? null : plainProse(c.history), history.length > 0 ? count(history.length, "earlier version") : null),
  // A diagram with no caption and neither side has nothing to draw, so it gets no row.
  arch: ({ content: c }) => (c.arch === null || (c.arch.caption === null && c.arch.before === null && c.arch.after === null) ? null : c.arch.caption === null ? "Before and after diagrams" : plainProse(c.arch.caption)),
};

/** The kind the page leads with: the item's choice while it has that kind, or else the first kind it has. */
function leadOf(item: ItemView): EvidenceKind | null {
  const c = item.content;
  if (c.evidenceLead !== null && HAS_EVIDENCE[c.evidenceLead](c)) return c.evidenceLead;
  return EVIDENCE_KINDS.find((kind) => HAS_EVIDENCE[kind](c)) ?? null;
}

/** The item and its sidebar use the same order, including paths only an excerpt or test names. */
export function evidencePaths(c: Pick<ItemView["content"], "files" | "excerpts" | "tests">) {
  return [...new Set([...c.files, ...c.excerpts.map(x => x.file), ...c.tests.map(t => t.file)])];
}

function fileRows(item: ItemView): FileRow[] {
  const c = item.content;
  const changes = new Map(item.files.map((f) => [f.path, f.change]));
  return evidencePaths(c).map((path) => {
    const excerpts = c.excerpts.filter((x) => x.file === path);
    const tests = c.tests.filter((t) => t.file === path);
    const by = [counted(excerpts.length, "an excerpt", "excerpts"), counted(tests.length, "a test", "tests")].filter((x) => x !== null);
    return { path, change: changes.get(path) ?? null, listed: c.files.includes(path), note: c.fileNotes[path] ?? null, shownBy: by.length === 0 ? null : by.join(" and "), excerpts, tests };
  });
}

function evidenceOf(item: ItemView, has: (id: SectionId) => boolean): EvidenceView {
  const c = item.content;
  const lead = leadOf(item);
  const files = fileRows(item);
  const reason = c.noShots;
  // An item nothing shows says so once, in its own words, so its word on why it has no picture is not said again.
  const pictures = c.shots.length > 0 || (reason !== null && lead !== null) || has("shot") || has("shots");
  const steps = c.steps !== null || has("steps");
  const order: readonly EvidencePart[] = lead === "steps" ? ["steps", "pictures", "files"] : lead === "code" || lead === "tests" ? ["files", "pictures", "steps"] : ["pictures", "steps", "files"];
  const shownBy = lead === "code" ? c.excerpts[0]?.file : lead === "tests" ? c.tests[0]?.file : undefined;
  const sides = c.shots.reduce((n, shot) => n + (shot.before === null ? 0 : 1) + (shot.after === null ? 0 : 1), 0);
  return {
    meta:
      parts(
        sides > 0 ? count(sides, "picture") : null,
        c.steps === null ? null : count(c.steps.do.length, "step"),
        c.tests.length > 0 ? count(c.tests.length, "test") : null,
        files.length > 0 ? count(files.length, "file") : null,
      ) ?? "",
    none: lead === null ? (c.noEvidence ?? NO_EVIDENCE) : null,
    parts: order.filter((part) => (part === "pictures" ? pictures : part === "steps" ? steps : files.length > 0 || has("files") || IN_FILE_ROWS.some(has))),
    first: c.shots[0] ?? null,
    reason,
    more: c.shots.slice(1),
    showMore: c.shots.length > 1 || has("shots"),
    steps: c.steps,
    files,
    open: shownBy ?? null,
  };
}

/** The sections the page draws, from what each block holds. */
function drawnOf(evidence: EvidenceView, needs: readonly string[] | null, added: readonly AddedView[], onFile: readonly Fold[]): ReadonlySet<SectionId> {
  const drawn = new Set<SectionId>(["summary", "why", "evidence", ...added.map((view) => view.id), ...onFile.map((fold) => fold.id)]);
  if (needs !== null) drawn.add("needs");
  if (evidence.parts.includes("pictures")) {
    drawn.add("shot");
    if (evidence.showMore) drawn.add("shots");
  }
  if (evidence.parts.includes("steps")) drawn.add("steps");
  if (evidence.parts.includes("files")) for (const id of ["files", ...IN_FILE_ROWS] as const) drawn.add(id);
  return drawn;
}

/** The costs a `Costs` section shows, and the rest. With no `Costs` section every cost stays on file. */
function costsOf(c: ItemView["content"]): Costs {
  const all = c.cons.map((_, i) => i);
  const placed = c.sections.find((section) => section.type === "Costs");
  const shown = placed === undefined ? [] : (placed.cons ?? all).filter((i) => i < c.cons.length);
  return { shown, onFile: all.filter((i) => !shown.includes(i)) };
}

/**
 * The page an item reads as. A section is drawn when the item has words for it, and also when a dive sits in it, since a
 * dive shows only where its section is drawn. A row of Also on file shows for a comment on it too. The sections the
 * item's agent added follow Needs you, and one that draws on a field takes that field's row out of Also on file, with
 * its comments and dives. `Costs` naming some costs leaves the rest in the row, as Other costs. A comment or a dive whose
 * section the page doesn't draw is gone, and shows at the top of Comments. The outline lists the blocks in page order.
 * Also on file is always there, since it holds the tags and who wrote the item. Comments shows while the review is open
 * or a chain sits in it, and Threads while the item has any.
 */
export function pageOf(item: ItemView, settled: boolean, questionsInComments = false): ItemPageView {
  const c = item.content;
  const diving = new Set(item.dives.map((dive) => dive.section));
  const has = (id: SectionId) => diving.has(id);
  const needs = c.open.length > 0 || has("needs") ? c.open : null;
  const added = c.sections.map((section): AddedView => {
    const id = sectionIdOf(section);
    return { id, heading: "title" in section ? section.title : sectionHeading(id, null), section };
  });
  const costs = costsOf(c);
  const onFile = FOLD_SECTIONS.filter((id) => PLACE[id] === "on file").flatMap((id): Fold[] => {
    const own = PREVIEW[id](item, costs);
    // Only Costs can leave some of its field on file.
    if (added.some((view) => view.id === id)) return id === "risk" && own !== null ? [{ id, heading: OTHER_COSTS, preview: own, empty: false, asking: false, dives: false }] : [];
    const dives = diveCounts(item.dives, id);
    const comments = item.chains.filter((chain) => !aboutWhole(chain.anchor) && chainSection(chain.anchor) === id).length;
    const preview = parts(own, dives.total > 0 ? count(dives.total, "dive") : null, dives.asking > 0 ? `${dives.asking} waiting on you` : null, comments > 0 ? count(comments, "comment") : null);
    return preview === null ? [] : [{ id, heading: sectionHeading(id, c.sections), preview, empty: own === null, asking: dives.asking > 0, dives: true }];
  });
  const evidence = evidenceOf(item, has);
  const story = storySections(c.story);
  const drawn = new Set([...drawnOf(evidence, needs, added, onFile), ...story.map(s => s.id)]);
  const gone = item.chains.flatMap((chain) => (aboutWhole(chain.anchor) || drawn.has(chainSection(chain.anchor)) ? [] : [chain.n]));
  const goneDives = [...diving].filter((id) => !drawn.has(id));
  const comments = !settled || gone.length > 0 || goneDives.length > 0 || (questionsInComments && needs !== null) || item.chains.some((chain) => aboutWhole(chain.anchor));
  const said = item.chains.reduce((sum, chain) => sum + (aboutWhole(chain.anchor) || (questionsInComments && opensQuestion(chain.anchor, item)) ? chain.entries.length : 0),
    questionsInComments ? c.open.length : 0);
  const block = (id: SectionId, label = sectionHeading(id, c.sections)): OutlineEntry => ({ target: `[data-section="${id}"]`, label: plainProse(label) });
  return {
    why: c.why,
    evidence,
    needs,
    added,
    costs,
    onFile,
    gone,
    goneDives,
    comments,
    outline: [
      block("summary"),
      block("why", "Why"),
      ...story.filter(s => s.block.kind === "detail" || s.block.kind === "example").map(s => block(s.id,storyHeading(s.block))),
      block("evidence"),
      ...(needs === null || questionsInComments ? [] : [block("needs")]),
      ...added.map((view) => block(view.id, view.heading)),
      { target: "[data-on-file]", label: "Also on file" },
      ...(comments ? [{ target: "[data-comments]", label: said === 0 ? "Comments" : `Comments · ${said}` }] : []),
      ...(item.threads.length > 0 ? [{ target: '[data-section="threads"]', label: "Threads" }] : []),
    ],
  };
}
