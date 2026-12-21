/**
 * A review's working copy in both directions: what `review pull` writes for an agent, and what `review commit` reads
 * back. This is the only file that knows the layout, `item.json`'s shape and how an item's content is hashed.
 */
import { storySchema, authorGuide, storySections } from "./reading";
import { createHash } from "node:crypto";
import { z } from "zod";
import { addedSection, sectionProblems } from "./addedSections";
import { parseWith, zBranded } from "./parse";
import {
  addedSectionId,
  EVIDENCE_KINDS,
  HAS_EVIDENCE,
  IMAGE_NAME_PATTERN,
  imageType,
  issue,
  NOT_WRITTEN,
  parseBlobHash,
  parseChapterN,
  parseItemId,
  parseReviewId,
  type BlobHash,
  type Chapter,
  type DiagramSide,
  type DiveContent,
  type Issue,
  type ItemContent,
  type ItemId,
  type PathGroup,
  type PrDescription,
  type ReviewId,
  type ReviewSummary,
  type StoredImage,
  type WireFile,
  type WireFiles,
  ITEM_ID_PATTERN,
} from "./types";
import type { ItemRoute, ReviewGuide } from "./planning/types";
import { chapterVoiceIssues, LIMITS, prIssues, styleFindings, voiceIssues, WHY_WORDS, wordCount } from "./voice";

export const MANIFEST_FILE = "review.json";
export const GUIDE_FILE = "GUIDE.md";
export const BASIS_FILE = ".revdoc-basis.json";
const IGNORE_FILE = ".gitignore";
/** Files `pull` writes for the agent's benefit, which a commit skips. */
const IGNORED = new Set([GUIDE_FILE, IGNORE_FILE]);

// ---- images inside an item ----

/** An item's content with each image renamed by `f`: file names to stored blobs on a commit, and back on a pull. */
export function mapImages<A, B>(content: ItemContent<A>, f: (image: A) => B): ItemContent<B> {
  const side = (s: DiagramSide<A> | null): DiagramSide<B> | null =>
    s === null ? null : s.kind === "text" ? s : { kind: "svg", light: f(s.light), dark: s.dark === null ? null : f(s.dark) };
  return {
    ...content,
    arch: content.arch === null ? null : { caption: content.arch.caption, before: side(content.arch.before), after: side(content.arch.after) },
    shots: content.shots.map((s) => ({ ...s, before: s.before === null ? null : f(s.before), after: s.after === null ? null : f(s.after) })),
  };
}

export function imagesOf<A>(content: ItemContent<A>): A[] {
  const images: A[] = [];
  mapImages(content, (image) => {
    images.push(image);
    return image;
  });
  return images;
}

// ---- hashing ----

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

/**
 * The hash of everything an item says, its images' own hashes included, so a commit that changes nothing writes nothing.
 * A field of `NOT_WRITTEN` still empty is left out, so an item written before those fields hashes as it did then.
 */
export function contentHash(content: ItemContent<StoredImage>): string {
  const said = Object.entries(content).filter(([field, value]) => !(Object.hasOwn(NOT_WRITTEN, field) && JSON.stringify(value) === JSON.stringify(NOT_WRITTEN[field as keyof typeof NOT_WRITTEN])));
  return createHash("sha256").update(JSON.stringify(stable(Object.fromEntries(said)))).digest("hex");
}

// ---- item.json and review.json ----

/** Text that may be left out: missing, null and blank all read as null. */
const optionalText = z
  .string()
  .nullable()
  .optional()
  .transform((v) => (v === undefined || v === null || v.trim() === "" ? null : v));
const text = z.string().trim().min(1, "must not be empty");
const lines = z.array(text).default([]);
const imageName = z.string().regex(IMAGE_NAME_PATTERN, "an image is a bare file name ending .png, .webp, .jpg, .gif or .svg");

/** A path inside the repo, as git prints it: forward slashes, no leading slash, no `..`. */
const repoPath = z
  .string()
  .trim()
  .min(1)
  .transform((p) => p.replaceAll("\\", "/").replace(/^\.\//, ""))
  .refine((p) => !/^(?:[A-Za-z]:|\/)/.test(p) && !p.split("/").includes("..") && !p.endsWith("/"), "a repo-relative file path, such as src/app/main.ts");

const quote = z.strictObject({ question: optionalText, answer: optionalText, date: optionalText, source: optionalText });
const excerpt = z.strictObject({
  file: repoPath,
  caption: z.string().default(""),
  // Keep the stored spelling of blank sides stable across a pull and commit.
  before: z.string().nullable().default(null),
  after: z.string().nullable().default(null),
});
const testRef = z.strictObject({ file: repoPath, name: text, kind: optionalText, proves: z.string().default(""), mutation: optionalText });
const diagramSide = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("svg"), light: imageName, dark: imageName.nullable().default(null) }),
  z.strictObject({ kind: z.literal("text"), src: z.string() }),
]);
const diagram = z.strictObject({ caption: optionalText, before: diagramSide.nullable().default(null), after: diagramSide.nullable().default(null) });
const shot = z.strictObject({
  label: text,
  before: imageName.nullable().default(null),
  after: imageName.nullable().default(null),
  same: z.boolean().default(false),
  note: optionalText,
});

const steps = z.strictObject({ setup: optionalText, do: z.array(text).min(1, "give at least one step"), see: text });

/** The longest route an item may give. */
const ROUTE_MAX = 500;
/**
 * Where an item's behaviour is in the running app, on the app's own origin: a path that starts with one slash, with a
 * query and a fragment if it needs them. `:id` and its like stand for a value the reader fills in. Whatever a browser
 * would read as another site, or as a step out of the path, is refused.
 */
const route = z
  .string()
  .trim()
  .max(ROUTE_MAX, `a route is at most ${ROUTE_MAX} characters`)
  .refine(
    (path) => /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/.test(path) && !/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path.replace(/[?#].*$/, "")) && !/%(?:5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(path),
    "a route is a path in the app that starts with one slash, such as /vehicles/:id/settings?tab=tracking",
  );

const itemShape = z
  .strictObject({
    chapter: zBranded(z.number(), parseChapterN, "chapter number"),
    title: text,
    visible: z.boolean().default(false),
    ruling: z.enum(["ruled", "attributed", "not-ruled"]).default("not-ruled"),
    partly: z.boolean().default(false),
    summary: text,
    story: storySchema.optional(),
    why: optionalText,
    whySource: z.enum(["commit", "reviewer", "handoff", "pull-request", "linked-work", "inference", "unknown"]).optional(),
    whyCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Use the full commit id from the comparison.").optional(),
    history: optionalText,
    quotes: z.array(quote).default([]),
    notRuled: lines,
    pros: lines,
    cons: lines,
    open: lines,
    excerpts: z.array(excerpt).default([]),
    tests: z.array(testRef).default([]),
    arch: diagram.nullable().default(null),
    shots: z.array(shot).default([]),
    noShots: optionalText,
    steps: steps.nullable().default(null),
    evidenceLead: z.enum(EVIDENCE_KINDS).nullable().default(null),
    noEvidence: optionalText,
    files: z.array(repoPath).transform((paths) => [...new Set(paths)]),
    fileNotes: z.record(repoPath, text).default({}),
    sections: z.array(addedSection).max(LIMITS.sections, `an item adds at most ${LIMITS.sections} sections`).default([]),
    route: route.nullable().optional().transform(value => value ?? undefined),
  })
  .superRefine((item, ctx) => {
    for (const [i, block] of (item.story?.blocks ?? []).entries()) {
      if (block.kind === "excerpt" && !item.excerpts[block.index]) ctx.addIssue({ code:"custom", path:["story","blocks",i,"index"], message:"Reference a real zero-based entry of excerpts." });
    }
    // A story block and an added section share the page:<key> ids a comment or dive is anchored by.
    const addedKeys = new Set(item.sections.map((section) => addedSectionId(section.key)));
    storySections(item.story).forEach(({ block, id }, i) => {
      if (addedKeys.has(id)) ctx.addIssue({ code: "custom", path: ["story", "blocks", i, ...(block.key === undefined ? [] : ["key"])], message: `the block's section id ${id} is already an added section's; give the block a key of its own` });
    });
    if (item.whySource && !item.why) ctx.addIssue({ code: "custom", path: ["whySource"], message: "Give the reason in why before labelling its source." });
    if (item.whyCommit && item.whySource !== "commit") ctx.addIssue({ code: "custom", path: ["whyCommit"], message: "Only cite a commit for a reason stated in its message. Set whySource to commit or remove whyCommit." });
    for (const path of Object.keys(item.fileNotes)) {
      if (!item.files.includes(path)) ctx.addIssue({ code: "custom", path: ["fileNotes", path], message: `${path} is not in files; a note is about one of the item's files` });
    }
    if (item.evidenceLead !== null && !HAS_EVIDENCE[item.evidenceLead](item)) {
      ctx.addIssue({ code: "custom", path: ["evidenceLead"], message: `the item leads with ${item.evidenceLead}, and has none` });
    }
    for (const problem of sectionProblems(item)) ctx.addIssue({ code: "custom", path: ["sections", ...problem.path], message: problem.message });
  });
const ITEM_FIELDS = Object.keys(itemShape.shape) as (keyof ItemContent<string>)[];

const chapterShape = z.strictObject({ n: zBranded(z.number(), parseChapterN, "chapter number"), title: text, blurb: z.string().default("") });
const itemId = zBranded(z.string(), parseItemId, "item id");

/** The most a guide may hold. Each explainer is read in full by someone learning a shared pattern, so none is a document. */
export const GUIDE_MAX = { purpose: 1000, approach: 4000, attention: 2000, explainers: 40, title: 120, summary: 600, body: 12_000, files: 100 } as const;
const upTo = (max: number) => text.max(max, `must be at most ${max} characters`);
const explainerShape = z.strictObject({
  id: z.string().regex(ITEM_ID_PATTERN, "an explainer's id is lower-case letters, digits and hyphens, starting with a letter"),
  title: upTo(GUIDE_MAX.title),
  summary: upTo(GUIDE_MAX.summary),
  body: upTo(GUIDE_MAX.body),
  files: z.array(repoPath).max(GUIDE_MAX.files, `an explainer names at most ${GUIDE_MAX.files} files`).transform((paths) => [...new Set(paths)]).default([]),
  items: z.array(itemId).transform((ids) => [...new Set(ids)]).default([]),
});
const guideShape = z
  .strictObject({
    purpose: upTo(GUIDE_MAX.purpose),
    approach: upTo(GUIDE_MAX.approach).optional(),
    attention: upTo(GUIDE_MAX.attention).optional(),
    attentionItems: z.array(itemId).transform((ids) => [...new Set(ids)]).optional(),
    explainers: z.array(explainerShape).max(GUIDE_MAX.explainers, `a guide has at most ${GUIDE_MAX.explainers} explainers`).optional(),
  })
  .superRefine((guide, ctx) => {
    const seen = new Set<string>();
    guide.explainers?.forEach(({ id }, i) => {
      if (seen.has(id)) ctx.addIssue({ code: "custom", path: ["explainers", i, "id"], message: `${id} is the id of two explainers; give each its own` });
      seen.add(id);
    });
  });
/** A group's own rules are checked by `pathIssues`, so each break of one is an `invalid_path` with its pointer. */
const pathGroupShape = z.strictObject({ why: z.string().trim(), items: z.array(itemId) });
const prShape = z.strictObject({ title: text.refine((title) => !/[\r\n]/.test(title), "the title is one line; put the rest in body"), body: text });
const manifestShape = z.object({
  format: z.literal(1),
  review: z.string(),
  chapters: z.array(chapterShape).default([]),
  items: z.array(itemId).default([]),
  path: z.array(pathGroupShape).optional(),
  pr: prShape.optional(),
  guide: guideShape.optional(),
});

export type ParsedItem = { readonly id: ItemId; readonly content: ItemContent<StoredImage>; readonly hash: string };

export type ParsedCopy = {
  readonly chapters: readonly Chapter[];
  /** The order of the review's items that `review.json` gives, which may name items the working copy doesn't hold. */
  readonly order: readonly ItemId[];
  /**
   * The reading order `review.json` gives, or null when it leaves `path` out. An empty list says the review has none.
   * It may name items the working copy doesn't hold, and whether the review has each is for the caller to check.
   */
  readonly path: readonly PathGroup[] | null;
  /** The PR description `review.json` gives, or null when it leaves `pr` out. */
  readonly pr: PrDescription | null;
  /** The guide `review.json` gives, or null when it leaves `guide` out. `guideIssues` checks the items it names. */
  readonly guide: ReviewGuide | null;
  readonly items: readonly ParsedItem[];
  /** Every image the items name, for the server to check it holds. */
  readonly blobs: readonly BlobHash[];
  readonly warnings: readonly Issue[];
};

export type Parsed = { readonly ok: true; readonly value: ParsedCopy } | { readonly ok: false; readonly issues: readonly Issue[] };

function parseJson(file: string, body: WireFile): { ok: true; json: unknown } | { ok: false; issue: Issue } {
  if (!("text" in body)) return { ok: false, issue: issue("invalid_json", "this file must be sent as text", { file }) };
  try {
    // Windows PowerShell 5.1 starts a UTF-8 file with a byte order mark, which JSON.parse refuses.
    return { ok: true, json: JSON.parse(body.text.replace(/^﻿/, "")) };
  } catch (e) {
    return { ok: false, issue: issue("invalid_json", `not valid JSON: ${(e as Error).message}`, { file }) };
  }
}

/**
 * What a reading order gets wrong by itself, whichever items the review has: a `why` that is empty or too long, a
 * group with no items and an item named twice are errors, and a `why` that breaks a voice rule is a warning.
 */
function pathIssues(path: readonly PathGroup[]): Issue[] {
  const issues: Issue[] = [];
  const at = (pointer: string) => ({ file: MANIFEST_FILE, pointer });
  /** The group each item was first named in. */
  const seen = new Map<ItemId, number>();
  path.forEach((group, g) => {
    const words = wordCount(group.why);
    if (words === 0) issues.push(issue("invalid_path", `this group has no why; say in at most ${WHY_WORDS} words why its items belong together`, at(`/path/${g}/why`)));
    else if (words > WHY_WORDS) issues.push(issue("invalid_path", `the why is ${words} words, over the limit of ${WHY_WORDS}; cut it`, at(`/path/${g}/why`)));
    for (const finding of styleFindings(group.why)) issues.push(issue("style", finding.message, { ...at(`/path/${g}/why`), severity: "warning" }));
    if (group.items.length === 0) issues.push(issue("invalid_path", "this group has no items; name at least one, or delete the group", at(`/path/${g}/items`)));
    group.items.forEach((item, i) => {
      const first = seen.get(item);
      if (first === undefined) seen.set(item, g);
      else issues.push(issue("invalid_path", first === g ? `${item} is named twice in this group; name it once` : `${item} is already in the group at /path/${first}; an item belongs in one group`, at(`/path/${g}/items/${i}`)));
    });
  });
  return issues;
}

/** What in a guide breaks a voice rule. Each is a warning. */
function guideVoiceIssues(guide: ReviewGuide): Issue[] {
  const said: [string, string | undefined][] = [
    ["purpose", guide.purpose],
    ["approach", guide.approach],
    ["attention", guide.attention],
    ...(guide.explainers ?? []).flatMap((e, i): [string, string][] => [
      [`explainers/${i}/title`, e.title],
      [`explainers/${i}/summary`, e.summary],
      [`explainers/${i}/body`, e.body.replace(/^```[\s\S]*?^```$/gm, "")],
    ]),
  ];
  return said.flatMap(([field, words]) => styleFindings(words ?? "").map((finding) => issue("style", finding.message, { file: MANIFEST_FILE, pointer: `/guide/${field}`, severity: "warning" })));
}

/**
 * What a guide gets wrong against the review it is committed to: `items` are every item the review has once the commit
 * lands, and `paths` every file at the tip or in the diff. An unknown item is an error. An unknown file is a warning.
 */
export function guideIssues(guide: ReviewGuide, items: ReadonlySet<ItemId>, paths: ReadonlySet<string>): Issue[] {
  const at = (pointer: string, severity: Issue["severity"]) => ({ file: MANIFEST_FILE, pointer, severity });
  const cautions = (guide.attentionItems ?? []).flatMap((id, i) => items.has(id) ? []
    : [issue("invalid_manifest", "The review has no item " + id + ". Link the caution to an item in this review.", at("/guide/attentionItems/" + i, "error"))]);
  return cautions.concat((guide.explainers ?? []).flatMap((explainer, e) => [
    ...explainer.items.flatMap((id, i) => (items.has(id) ? [] : [issue("invalid_manifest", `the review has no item ${id}; name an item it has or that this copy adds`, at(`/guide/explainers/${e}/items/${i}`, "error"))])),
    ...explainer.files.flatMap((path, i) => (paths.has(path) ? [] : [issue("file_not_in_diff", `${path} is neither at the tip nor in the diff; correct the path, or take it out`, at(`/guide/explainers/${e}/files/${i}`, "warning"))])),
  ]));
}

/**
 * Reads a working copy. Every problem comes back at once, so an agent fixes them in one pass. `expect` is the review
 * being committed to; an import passes null, since its manifest names no review yet.
 */
export function parseWorkingCopy(files: WireFiles, expect: ReviewId | null): Parsed {
  const issues: Issue[] = [];
  const warnings: Issue[] = [];
  const itemJson = new Map<string, WireFile>();
  const images = new Map<string, Map<string, WireFile>>();
  const folders = new Set<string>();

  for (const [path, body] of Object.entries(files)) {
    if (IGNORED.has(path) || path === MANIFEST_FILE) continue;
    const m = /^items\/([^/]+)\/([^/]+)$/.exec(path);
    if (m === null) {
      issues.push(issue("unexpected_file", "a working copy holds only review.json and items/<item-id>/ folders; delete this file", { file: path }));
      continue;
    }
    const [, folder = "", name = ""] = m;
    folders.add(folder);
    if (name === "item.json") itemJson.set(folder, body);
    else if (IMAGE_NAME_PATTERN.test(name)) (images.get(folder) ?? images.set(folder, new Map()).get(folder)!).set(name, body);
    else issues.push(issue("unexpected_file", "an item's folder holds item.json and the images it names (png, webp, jpg, gif, svg); delete this file", { file: path }));
  }

  // review.json
  let chapters: Chapter[] = [];
  let order: ItemId[] = [];
  let path: readonly PathGroup[] | null = null;
  let pr: PrDescription | null = null;
  let guide: ReviewGuide | null = null;
  // An item's chapter is only checked against a review.json that was read. One that could not be has its own issue, and
  // every item would otherwise draw a second one for a chapter list nobody could see.
  let manifestRead = false;
  const manifestBody = files[MANIFEST_FILE];
  if (manifestBody === undefined) {
    issues.push(issue("invalid_manifest", "review.json is missing; run review pull to get it back", { file: MANIFEST_FILE }));
  } else {
    const json = parseJson(MANIFEST_FILE, manifestBody);
    if (!json.ok) issues.push(json.issue);
    else {
      const parsed = parseWith(manifestShape, json.json, "invalid_manifest", { file: MANIFEST_FILE });
      if (!parsed.ok) issues.push(...parsed.issues);
      else {
        manifestRead = true;
        if (expect !== null && parsed.data.review !== expect) {
          issues.push(issue("review_mismatch", `this working copy is of ${parsed.data.review}, not ${expect}; pull ${expect} into another directory`, { file: MANIFEST_FILE, pointer: "/review" }));
        }
        chapters = parsed.data.chapters.map((c) => ({ n: c.n, title: c.title, blurb: c.blurb }));
        order = [...new Set(parsed.data.items)];
        const seen = new Set<number>();
        chapters.forEach((c, i) => {
          if (seen.has(c.n)) issues.push(issue("invalid_manifest", `chapter ${c.n} is listed twice`, { file: MANIFEST_FILE, pointer: `/chapters/${i}/n` }));
          seen.add(c.n);
        });
        warnings.push(...chapterVoiceIssues(chapters, MANIFEST_FILE));
        path = parsed.data.path ?? null;
        for (const found of pathIssues(path ?? [])) (found.severity === "error" ? issues : warnings).push(found);
        pr = parsed.data.pr ?? null;
        if (pr !== null) warnings.push(...prIssues(pr, MANIFEST_FILE));
        guide = parsed.data.guide ?? null;
        if (guide !== null) warnings.push(...guideVoiceIssues(guide));
      }
    }
  }
  const chapterNs = new Set<number>(chapters.map((c) => c.n));

  // items
  const items: ParsedItem[] = [];
  const blobs = new Set<BlobHash>();
  for (const folder of [...folders].sort()) {
    const file = `items/${folder}/item.json`;
    const id = parseItemId(folder);
    if (id === null) {
      issues.push(issue("invalid_item", `"${folder}" is not an item id: lower-case letters, digits and hyphens, starting with a letter`, { file }));
      continue;
    }
    const body = itemJson.get(folder);
    if (body === undefined) {
      issues.push(issue("invalid_item", "this item's folder has no item.json", { file }));
      continue;
    }
    const json = parseJson(file, body);
    if (!json.ok) {
      issues.push(json.issue);
      continue;
    }
    const parsed = parseWith(itemShape, json.json, "invalid_item", { file });
    if (!parsed.ok) {
      issues.push(...parsed.issues);
      continue;
    }
    // An item with no route has no such key, so one written before routes keeps its hash.
    const { route: at, ...rest } = parsed.data;
    const named: ItemContent<string> & ItemRoute = { ...rest, ...(at ? { route: at } : {}) };
    if (manifestRead && chapterNs.size > 0 && !chapterNs.has(named.chapter)) {
      issues.push(issue("unknown_chapter", `chapter ${named.chapter} is not in review.json's chapters (${[...chapterNs].join(", ")})`, { file, pointer: "/chapter" }));
    } else if (manifestRead && chapterNs.size === 0) {
      issues.push(issue("unknown_chapter", `review.json lists no chapters; add chapter ${named.chapter} to it`, { file, pointer: "/chapter" }));
    }
    const folderImages = images.get(folder) ?? new Map<string, WireFile>();
    const used = new Set<string>();
    let broken = false;
    const stored = mapImages(named, (name): StoredImage => {
      used.add(name);
      const image = folderImages.get(name);
      const hash = image !== undefined && "blob" in image ? parseBlobHash(image.blob) : null;
      if (image === undefined) {
        issues.push(issue("missing_image", `item.json names ${name}, which is not in the item's folder`, { file }));
        broken = true;
      } else if (hash === null) {
        issues.push(issue("bad_image", `${name} must be uploaded as an image, not sent as text`, { file: `items/${folder}/${name}` }));
        broken = true;
      } else blobs.add(hash);
      return { blob: (hash ?? "") as BlobHash, name };
    });
    for (const name of folderImages.keys()) {
      if (!used.has(name)) warnings.push(issue("unused_image", "item.json doesn't name this image, so it is not kept", { file: `items/${folder}/${name}`, severity: "warning" }));
    }
    if (named.files.length === 0) warnings.push(issue("no_files", "this item lists no files, so the review can't tell when its code changes", { file, pointer: "/files", severity: "warning" }));
    warnings.push(...voiceIssues(named, file));
    if (!broken) items.push({ id, content: stored, hash: contentHash(stored) });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: { chapters, order, path, pr, guide, items, blobs: [...blobs], warnings } };
}

/** Simple changes can explain their purpose in the summary. New claims still need evidence or a named gap. */
export function itemChecks(content: ItemContent<unknown>, file: string, isNew: boolean): Issue[] {
  const at = (pointer: string, severity: Issue["severity"]) => ({ file, pointer, severity });
  const missing = isNew ? "error" : "warning";
  const issues: Issue[] = [];
  if (!EVIDENCE_KINDS.some((kind) => HAS_EVIDENCE[kind](content)) && content.noEvidence === null) {
    issues.push(issue("no_evidence", "nothing shows this item; give an excerpt, a test, a screenshot or steps, or say in noEvidence why nothing can", at("/noEvidence", missing)));
  }
  if (content.visible && content.steps === null) {
    issues.push(issue("no_steps", "a user would see this change, and the item gives no steps to see it; write steps a person can follow from a clean checkout, or leave this warning when the change can't be run from one", at("/steps", "warning")));
  }
  if (content.noEvidence === null) {
    const named = new Set([...content.excerpts, ...content.tests].map((evidence) => evidence.file));
    const bare = content.files.filter((path) => !named.has(path));
    if (bare.length > 0) {
      const list = `${bare.slice(0, 5).join(", ")}${bare.length > 5 ? ` and ${bare.length - 5} more` : ""}`;
      issues.push(issue("file_without_evidence", `no excerpt or test names ${list}; show what changed in each with an excerpt or a test`, at("/files", "warning")));
    }
  }
  return issues;
}

// ---- dive.json ----

/** The file a dive's agent lands, as issues name it. */
export const DIVE_FILE = "dive.json";

/** The most a dive may hold. Past these it is refused, which is far past where `over_limit` starts to warn. */
export const DIVE_MAX = { topic: 120, answer: 1000, detail: 8000, code: 8000, snippets: 8 } as const;

const atMost = (limit: number) => `must be at most ${limit.toLocaleString("en-GB")} characters`;
const diveSnippet = z.strictObject({
  file: repoPath,
  caption: text,
  // Code keeps its own whitespace, since its indentation is compared with the file's.
  code: z.string().refine((code) => code.trim() !== "", "must not be empty").max(DIVE_MAX.code, atMost(DIVE_MAX.code)),
});
const diveShape = z.strictObject({
  topic: text.max(DIVE_MAX.topic, atMost(DIVE_MAX.topic)),
  answer: text.max(DIVE_MAX.answer, atMost(DIVE_MAX.answer)),
  detail: z.string().max(DIVE_MAX.detail, atMost(DIVE_MAX.detail)).nullable().optional().pipe(optionalText),
  snippets: z.array(diveSnippet).max(DIVE_MAX.snippets, `a dive holds at most ${DIVE_MAX.snippets} snippets`).default([]),
});

/**
 * Reads the text of a `dive.json`. Every problem of its shape comes back at once, each with a pointer into the file.
 * Windows PowerShell 5.1 starts a file it writes with a byte order mark, which is no JSON, so one is taken off first.
 */
export function parseDive(body: string): { readonly ok: true; readonly content: DiveContent } | { readonly ok: false; readonly issues: readonly Issue[] } {
  const json = parseJson(DIVE_FILE, { text: body });
  if (!json.ok) return { ok: false, issues: [json.issue] };
  const parsed = parseWith(diveShape, json.json, "invalid_dive", { file: DIVE_FILE });
  return parsed.ok ? { ok: true, content: parsed.data } : parsed;
}

/** The hash of everything a dive says, so landing the same words twice writes once. */
export function diveHash(content: DiveContent): string {
  return createHash("sha256").update(JSON.stringify(stable(content))).digest("hex");
}

/**
 * The working copy `pull` writes: the manifest, each item's JSON with its images by name, and the generated guide.
 * `path` is the review's reading order, or null when it has none, and then the manifest has no `path`. `pr` is the same
 * for the PR description.
 */
export function emitWorkingCopy(input: {
  readonly review: ReviewSummary;
  readonly chapters: readonly Chapter[];
  readonly order: readonly ItemId[];
  readonly path: readonly PathGroup[] | null;
  readonly pr: PrDescription | null;
  /** Null or left out when the review has none. A link to an item the review no longer has is dropped. */
  readonly guide?: ReviewGuide | null;
  readonly items: readonly { readonly id: ItemId; readonly content: ItemContent<StoredImage> }[];
}): WireFiles {
  const known = new Set(input.order);
  const guide = input.guide ?? null;
  const files: Record<string, WireFile> = {
    [IGNORE_FILE]: { text: "*\n" },
    [GUIDE_FILE]: { text: GUIDE },
    [MANIFEST_FILE]: {
      text:
        JSON.stringify(
          {
            format: 1,
            review: input.review.id,
            title: input.review.title,
            base: input.review.base,
            tip: input.review.tip,
            chapters: input.chapters,
            items: input.order,
            ...(input.path === null ? {} : { path: input.path }),
            ...(input.pr === null ? {} : { pr: input.pr }),
            ...(guide === null ? {} : { guide: guide.explainers === undefined ? guide : { ...guide, explainers: guide.explainers.map((e) => ({ ...e, items: e.items.filter((id) => known.has(id)) })) } }),
          },
          null,
          2,
        ) + "\n",
    },
  };
  for (const item of input.items) {
    const named = mapImages(item.content, (image) => image.name);
    // In the order the guide gives, so an item written before the newer fields shows them where they belong.
    const ordered = Object.fromEntries(ITEM_FIELDS.map((field) => [field, named[field]]));
    files[`items/${item.id}/item.json`] = { text: JSON.stringify(ordered, null, 2) + "\n" };
    for (const image of imagesOf(item.content)) files[`items/${item.id}/${image.name}`] = { blob: image.blob };
  }
  return files;
}

/** Paths `pull` owns and replaces. Anything else in the directory is the agent's and stays. */
export const ownedByPull = (path: string): boolean => path === MANIFEST_FILE || IGNORED.has(path) || path.startsWith("items/");

/** The review a directory is a working copy of, read from its review.json, or null when it has none that says. */
export function manifestReview(manifestText: string | undefined): ReviewId | null {
  if (manifestText === undefined) return null;
  try {
    const review = (JSON.parse(manifestText) as { review?: unknown }).review;
    return typeof review === "string" ? parseReviewId(review) : null;
  } catch {
    return null;
  }
}

/** Whether a working copy path is an image, which travels as bytes; everything else travels as text. */
export const isImagePath = (path: string): boolean => imageType(path) !== null;

/** The format reference `pull` writes as GUIDE.md, complete enough to write an item from. */
export const GUIDE = `# Review working copy

This folder is a working copy of one review. Edit the files, then run \`review commit <review>\`.
\`review validate <review>\` checks without writing. Keep the generated .revdoc-basis.json beside this copy. Pull into a new folder to reconcile a stale draft.

## Layout

\`\`\`
review.json                   the review's chapters, its items in order, the order to read them in, the PR description and the guide
items/<item-id>/item.json     one item; the folder name is its id
items/<item-id>/<image>       screenshots and diagrams that item.json names
\`\`\`

A commit upserts. It writes the chapters, and each item here whose content differs from what the review has. Items that
are not in this folder are left alone, so a pull of one item (\`review pull <review> --item <id>\`) commits one item.
\`review remove <review> <item>\` deletes an item. Pull again after removal. If the comparison or document changes,
keep this draft and pull the affected items into another folder with \`--out\`. Reapply edits there and use \`--from\`.
Quote unique complete lines with their indentation from the before and after versions. A context-only excerpt
does not cover a change block.

## review.json

\`\`\`json
{
  "format": 1,
  "review": "r_8f2k3a",
  "title": "Storefront search",
  "base": "main",
  "tip": "search/back",
  "chapters": [ { "n": 1, "title": "Search", "blurb": "Results, filters and going back." } ],
  "items": [ "search-back-position", "search-empty-results" ],
  "path": [ { "why": "Back keeps your place", "items": [ "search-back-position", "search-empty-results" ] } ],
  "pr": { "title": "Keep the shopper's place in search results", "body": "Going back from a product now returns to the same row.\\n\\nChecked with the results tests and by hand." },
  "guide": {
    "purpose": "Shoppers keep their place when they look at a product and come back.",
    "approach": "The results page saves its place on leaving and restores it on return.",
    "attention": "Nothing says how long a saved place should last. The code keeps it until the tab closes.",
    "attentionItems": ["search-back-position"],
    "explainers": [
      { "id": "saved-place", "title": "Where the place is kept", "summary": "One store holds the scroll position for each search.", "body": "\`place.ts\` keys each position by the search's URL.", "files": [ "src/search/place.ts" ], "items": [ "search-back-position" ] }
    ]
  }
}
\`\`\`

- \`chapters\` is the whole list: a chapter you leave out is removed, and it can't be removed while an item is in it.
- \`items\` is the order of every item in the review, chapter by chapter. Add a new item's id where it belongs. An item
  you leave out keeps its place after the listed ones.
- \`path\` is the order to read the items in, as groups. A group has a \`why\` of at most ${WHY_WORDS} words, which says why its
  items belong together, and the \`items\` it holds, from any chapter. Put every item of the review in exactly one group.
  A \`why\` that is empty or too long, a group with no items, an item named twice and an id the review doesn't have are
  each an \`invalid_path\` error. An item no group names draws an \`unplaced_item\` warning.
- Leave \`path\` out and the review keeps the reading order it has. \`"path": []\` says it has none.
- \`pr\` is the PR description the user copies from the end of the overview: a \`title\` of one line, at most
  ${LIMITS.prTitle} characters, and a \`body\` of Markdown, at most ${LIMITS.prBodyWords} words. Write it last, from what the items say:
  what the branch does and why, in the user's terms, then how it was checked, with no list of files. Rewrite it when a
  round changes what the branch does. A title with a line break is an \`invalid_manifest\` error, and past a limit is an
  \`over_limit\` warning. A review with items and no \`pr\` draws a \`no_pr_description\` warning. Leave \`pr\` out and
  the review keeps the description it has.
- \`guide\` opens the overview, and only \`purpose\` is required in it: what the change sets out to do. \`approach\` is how it
  goes about it, and \`attention\` where the reader's judgement is needed. Leave either out when it adds nothing.
- \`guide.explainers\` explain code or a decision that several items rest on, once each. \`body\` is Markdown. \`files\` are repo
  paths, changed or not. \`items\` are the items that rest on it, and each of their pages links here, so an item doesn't
  name its explainers. An item the review doesn't have is an \`invalid_manifest\` error. An explainer covers no file: each
  file it names still needs an item of its own if the diff changes it.
- A guide holds at most ${GUIDE_MAX.explainers} explainers. \`purpose\` is at most ${GUIDE_MAX.purpose} characters, and a \`body\` at most ${GUIDE_MAX.body}.
- Leave \`guide\` out and the review keeps the one it has. A commit with a \`guide\` replaces it whole.
- \`title\`, \`base\` and \`tip\` are for you to read. A commit never changes them.

## item.json

${authorGuide}

An item is one behaviour or decision the user can say yes or no to. \`chapter\`, \`title\`, \`summary\` and \`files\` are
required. Include evidence or a specific gap. Use \`why\` only for a decision or rationale the summary leaves open.

\`\`\`json
{
  "chapter": 1,
  "title": "Keep the search term when clearing filters",
  "summary": "Clearing filters now leaves the search term in place.",
  "why": "The search term is stored separately from filters. I infer that users should be able to broaden a search without retyping it.",
  "files": ["src/search/filters.ts"],
  "excerpts": [{ "file": "src/search/filters.ts", "before": "resetAll()", "after": "resetFilters()" }]
}
\`\`\`

The full field reference follows. Choose only the details that matter here. Label inferred intent, check claims in
the handoff against the code, and keep the evidence close to the claim. Omit \`pros\` and \`cons\` unless there is
a specific trade-off worth reviewing. Either can stand alone. A chapter can have no concerns.

\`\`\`jsonc
{
  "chapter": 1,                    // one of review.json's chapters
  "title": "Going back from a product returns to the same place in the results",
  "visible": true,                 // a user of the reviewed app would see it; false (the default) is under the hood
  "ruling": "ruled",               // "ruled": the user's own words are quoted. "attributed": a record says they decided,
                                   // without their words. "not-ruled" (the default): nobody recorded a decision of theirs.
  "partly": true,                  // with "ruled": only part of the item was ruled on
  "summary": "What it does now and what it did before, in plain words.",
  "why": "The purpose, constraint or recorded decision. Label any inference.",
  "whySource": "inference",        // optional with why. One of commit, reviewer, handoff, pull-request, linked-work, inference or unknown
  // With whySource "commit" include "whyCommit" with its full id in the comparison. The reader can check the original message.
  "history": null,               // how it got here, when the change alone doesn't say
  "quotes": [                      // answer null: recorded as their decision, without their words
    { "question": "Should Back restore the scroll position or only the page number?", "answer": "The position. I lose my place every time.", "date": "2026-03-02", "source": "docs/decisions.md" }
  ],
  "notRuled": [ "Each choice made without a ruling." ],
  "pros": [ "What it gains." ],
  "cons": [ "What it costs, and what is still wrong with it." ],
  "open": [ "A question for the user." ],
  "excerpts": [                    // the few lines that carry the change; before null is new code, after null is code that went
    { "file": "src/search/results.ts", "caption": "The place is saved on leaving.", "before": "navigate(product.url);", "after": "remember(scrollY); navigate(product.url);" }
  ],
  "tests": [
    { "file": "test/results.test.ts", "name": "restores the place after going back", "kind": "unit",
      "proves": "Back lands on the row that was left.", "mutation": null }   // mutation: the change you put back to see it fail
  ],
  "arch": {                        // a diagram of how it fits together, before and after; null when there is none
    "caption": "Where the place is kept.",
    "before": { "kind": "svg", "light": "arch-before.light.svg", "dark": "arch-before.dark.svg" },   // dark may be null
    "after": { "kind": "text", "src": "results -> place -> history" }
  },
  "shots": [                       // a screen before and after; a side with no image is null
    { "label": "The results after going back.", "before": "results-before.webp", "after": "results-after.webp", "same": false, "note": null }
  ],
  "noShots": null,                 // why there are no screenshots, when a reader would expect some
  "steps": {                       // how to see it running from a clean checkout; null when it can't be seen
    "setup": "npm run seed",       // one line to run first, or null
    "do": [ "Search for lamp.", "Open the fourth result.", "Press Back." ],
    "see": "The fourth result is at the top of the list."
  },
  "evidenceLead": "steps",         // what the page leads with: "shots", "code", "tests" or "steps"; null leaves it to the page
  "noEvidence": null,              // one sentence on why nothing shows the item, when it has no excerpt, test, shot or steps
  "files": [ "src/search/results.ts", "src/search/place.ts" ],
  "fileNotes": { "src/search/place.ts": "New: holds the place while a product is open." },   // keyed by a path in files
  "sections": [                    // at most ${LIMITS.sections}, in the order the page shows them; see Added sections
    { "type": "Costs", "key": "costs", "cons": [ 0 ] }
  ],
  "route": "/search?q=lamp"         // where to see it in the running app; leave it out when there is nowhere
}
\`\`\`

- An item id is lower-case letters, digits and hyphens, starting with a letter, at most 64 characters.
- \`files\` are repo-relative paths with forward slashes. Line counts and diffs come from git, so don't write them. The
  review compares these files' contents to know when the item's code has changed since its words were written, and
  since the user approved it. A path the diff doesn't change draws a warning.
- An image is a file in the item's folder, named in item.json by its bare file name: png, webp, jpg, gif or svg. Every
  image item.json names must be there. An image nothing names draws a warning and isn't kept.
- \`route\` is a path in the app that starts with one slash, such as \`/vehicles/:id/settings?tab=tracking\`. Write \`:name\` for
  a value the reader has to fill in. A full URL, \`//host\`, a backslash, a space and \`..\` are refused.
- \`same: true\` on a shot says no pixel differs, which is worth showing when a reader would expect a change.
- A new item needs an excerpt, test, screenshot or steps, or a reason in \`noEvidence\`. Otherwise the app returns
  \`no_evidence\`. An existing item that changes gets a warning.
- A visible item with no \`steps\` draws a \`no_steps\` warning. A file that no excerpt and no test names draws a
  \`file_without_evidence\` warning, unless the item has a \`noEvidence\`. Each comes only for an item the commit creates
  or changes.
- Write for the user: plain words, what a user of the reviewed app sees first, no praise. Quote them only from a record
  you can name in \`source\`. If nobody recorded their decision, the item is "not-ruled" and the choices go in \`notRuled\`.
- Keep it short: a title of at most ${LIMITS.title} characters, a summary of at most ${LIMITS.summarySentences} sentences, a why of at most
  ${LIMITS.whySentences} sentences, at most ${LIMITS.open} \`open\` questions and at most ${LIMITS.excerpts} excerpts. Past those, validate and commit warn
  \`over_limit\`. They warn \`style\` for an em dash, an en dash used as a dash, a curly quote, a banned word such as
  "leverage", a bold label that opens a line, and a why or a section that repeats a sentence said above it. Neither
  warning blocks a commit. Text between backticks is code, and the checks skip it.
- The repeat check takes each sentence of four words or more in the why and in each section's own words, and compares
  it with the summary, the why and each section before it. A sentence matches only when it is the same once lower-cased
  and with its closing mark dropped, so a reworded sentence is not caught. Titles and table cells are left out.

## Added sections

Add a section only when it would change what the user decides or where they look. Each has a \`type\` from this catalog
and a \`key\` of lower-case letters, digits and hyphens, unique in the item. Keep a section's key when you rewrite it,
since comments and dives find their place by it.

\`\`\`jsonc
{ "type": "Costs", "key": "costs", "cons": null }      // the item's cons: those at the indexes in cons, or null for all
{ "type": "BeforeAfter", "key": "change", "title": "What Back does", "before": "Back opens page 1.", "after": "Back opens the same place." }
{ "type": "Table", "key": "codes", "title": "Each status", "columns": [ "Status", "Says" ], "rows": [ [ "404", "It is gone." ] ] }
{ "type": "Points", "key": "cases", "title": "Cases it covers", "points": [ "A result removed while you were away." ] }
{ "type": "Diagram", "key": "fit" }                    // the item's arch
{ "type": "Ruling", "key": "ruled" }                   // the item's quotes and notRuled
{ "type": "History", "key": "route" }                  // the item's history
{ "type": "Note", "key": "aside", "title": "One more thing", "text": "One or two sentences that fit nowhere else." }
\`\`\`

- A type that shows a field carries no words of its own, the field must have something in it, and an item has it once.
- A table has two or three columns, and each row is as long as \`columns\`.
- \`Costs\` names at least one index when \`cons\` is not null, each below the number of the item's \`cons\` and none twice.
- More than ${LIMITS.sections} sections, a type the catalog lacks, a key used twice, a type that shows a field used twice, a
  \`Costs\` index past the end or named twice, a table row of the wrong length, a \`fileNotes\` path not in \`files\` and
  an \`evidenceLead\` the item has none of are each an \`invalid_item\` error.
`;
