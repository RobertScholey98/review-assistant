/**
 * Reads a review guide published before the app existed into a working copy. The guide is one HTML page: an index of
 * chapters and items in `<script id="gi">`, and each chapter's detail in `<script id="d-chNN">`. Its baked diffs and
 * line counts are left behind, since the app reads both from git. Each item keeps the files the guide's file map gave it.
 *
 * `readArtifact` is pure. It names each image by where the guide keeps it, and the CLI reads the bytes and uploads them.
 */
import { z } from "zod";
import { storySchema, type Story } from "./reading";
import {
  IMAGE_TYPES,
  ITEM_ID_PATTERN,
  NOT_WRITTEN,
  type ArtifactReview,
  type Chapter,
  type ChapterN,
  type Diagram,
  type DiagramSide,
  type Excerpt,
  type ImportFile,
  type ItemContent,
  type ItemId,
  type Quote,
  type ReviewId,
  type ReviewManifest,
  type Shot,
  type TestRef,
} from "./types";

/** The review id a guide's `review.json` carries until the CLI knows the real one. */
export const PLACEHOLDER_REVIEW = "r_import" as ReviewId;

const FALLBACK_TITLE = "Imported review";

const maybeText = z.string().nullish();
const list = <T extends z.ZodType>(of: T) =>
  z
    .array(of)
    .nullish()
    .transform((v) => v ?? []);

const indexShape = z.looseObject({
  base: z.string().min(1),
  tip: z.string().min(1),
  m1: maybeText,
  chapters: z
    .array(
      z.looseObject({
        n: z.number().int().positive(),
        title: z.string().min(1),
        blurb: maybeText,
        ready: z.boolean().optional(),
        files: z.number().optional(),
      }),
    )
    .min(1),
  items: z.array(
    z.looseObject({
      id: z.string().min(1),
      ch: z.number().int().positive(),
      title: z.string().min(1),
      visible: z.boolean(),
      ruling: z.enum(["ruled", "attributed", "not-ruled"]),
      partly: z.boolean(),
      rev: maybeText,
    }),
  ),
  files: z.array(z.unknown()).optional(),
});

const sideShape = z.looseObject({ light: maybeText, dark: maybeText, src: maybeText });

const detailShape = z.looseObject({
  summary: z.string(),
  history: maybeText,
  quotes: list(z.looseObject({ question: maybeText, answer: maybeText, date: maybeText, source: maybeText })),
  notRuled: list(z.string()),
  pros: list(z.string()),
  cons: list(z.string()),
  open: list(z.string()),
  excerpts: list(z.looseObject({ file: z.string().min(1), caption: maybeText, before: maybeText, after: maybeText })),
  tests: list(z.looseObject({ file: z.string().min(1), name: z.string().min(1), kind: maybeText, proves: z.string(), mutation: maybeText })),
  arch: z.looseObject({ caption: maybeText, before: sideShape.nullish(), after: sideShape.nullish() }).nullish(),
  shots: list(z.looseObject({ label: maybeText, before: maybeText, after: maybeText, same: z.boolean().nullish(), note: maybeText })),
  noShots: maybeText,
  /** `[path, added, removed, set]`. Only the path is kept: git gives the rest. */
  files: list(z.tuple([z.string().min(1)], z.unknown())),
  /** Read with `storySchema` per item, so one bad story is dropped with a warning instead of failing the import. */
  story: z.unknown().optional(),
});

const chapterShape = z.looseObject({ items: z.record(z.string(), detailShape) });

type Detail = z.infer<typeof detailShape>;
type Side = z.infer<typeof sideShape>;

/** The keys each shape gives a home. Anything else in the guide is reported, not dropped in silence. */
const KNOWN = {
  index: ["base", "tip", "m1", "chapters", "items", "files"],
  chapter: ["n", "title", "blurb", "ready", "files"],
  listing: ["id", "ch", "title", "visible", "ruling", "partly", "rev"],
  item: ["summary", "story", "history", "quotes", "notRuled", "pros", "cons", "open", "excerpts", "tests", "arch", "shots", "noShots", "files"],
  quote: ["question", "answer", "date", "source"],
  excerpt: ["file", "caption", "before", "after"],
  test: ["file", "name", "kind", "proves", "mutation"],
  diagram: ["caption", "before", "after"],
  "diagram side": ["light", "dark", "src"],
  screenshot: ["label", "before", "after", "same", "note"],
} as const;

type Kind = keyof typeof KNOWN;

/** Null for text that says nothing: missing, null or only white space. */
const said = (raw: string | null | undefined): string | null => (raw === undefined || raw === null || raw.trim() === "" ? null : raw);

/** A list's lines that say something. A review item holds no blank line. */
const spoken = (lines: readonly string[]): string[] => lines.filter((line) => line.trim() !== "");

/** Code keeps its white space; only a missing or empty side is "no code". */
const code = (raw: string | null | undefined): string | null => (raw === undefined || raw === null || raw === "" ? null : raw);

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };
const decode = (text: string): string => text.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, name: string) => ENTITIES[name] ?? "");

/** The JSON a `<script id="…">` block holds, or null when the page has no such block. */
function blockText(html: string, id: string): string | null {
  return new RegExp(`<script\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</script>`, "i").exec(html)?.[1] ?? null;
}

function parseBlock<T>(raw: string, shape: z.ZodType<T>, what: string): T {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new Error(`This page is not a review guide the importer can read: ${what} is not JSON (${e instanceof Error ? e.message : String(e)}).`);
  }
  const parsed = shape.safeParse(json);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.slice(0, 6).map((i) => `${i.path.length === 0 ? "it" : i.path.join(".")}: ${i.message}`);
  const more = parsed.error.issues.length > issues.length ? `, and ${parsed.error.issues.length - issues.length} more` : "";
  throw new Error(`This page is not a review guide the importer can read: ${what} has another shape (${issues.join("; ")}${more}).`);
}

/** A path beside the guide: plain folder and file names, forward slashes, no way up or out. */
const ASSET_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/;
const safeAsset = (path: string): boolean => ASSET_PATH.test(path) && path.split("/").every((part) => part !== "." && part !== "..");

const looksLikeSvg = (markup: string): boolean => /^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(markup);

const pad = (n: number): string => String(n).padStart(2, "0");
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * A published review guide as a working copy: `review.json`, and for each item its `item.json` and images. Throws when
 * the page is not a guide. What the guide holds that a review has no place for is listed in `warnings`.
 */
export function readArtifact(html: string): ArtifactReview {
  const rawIndex = blockText(html, "gi");
  if (rawIndex === null) {
    throw new Error('This page is not a review guide: it has no <script id="gi"> block listing chapters and items.');
  }
  const index = parseBlock(rawIndex, indexShape, "its index (the gi block)");

  const warnings: string[] = [];
  const files: Record<string, ImportFile> = {};

  /** Unknown keys by kind and name, with the first few places each was seen. */
  const extras = new Map<string, { kind: Kind; key: string; count: number; where: string[] }>();
  const extra = (kind: Kind, value: object, where: string): void => {
    for (const key of Object.keys(value)) {
      if ((KNOWN[kind] as readonly string[]).includes(key)) continue;
      const seen = extras.get(`${kind}\0${key}`) ?? { kind, key, count: 0, where: [] };
      seen.count += 1;
      if (seen.where.length < 3 && !seen.where.includes(where)) seen.where.push(where);
      extras.set(`${kind}\0${key}`, seen);
    }
  };

  extra("index", index, "the index");

  const chapters: Chapter[] = [];
  const chapterNs = new Set<number>();
  for (const c of index.chapters) {
    if (chapterNs.has(c.n)) throw new Error(`This page is not a review guide the importer can read: it lists chapter ${c.n} twice.`);
    chapterNs.add(c.n);
    extra("chapter", c, `chapter ${c.n}`);
    chapters.push({ n: c.n as ChapterN, title: c.title, blurb: said(c.blurb) ?? "" });
  }

  const listed = new Set<string>();
  for (const it of index.items) {
    if (listed.has(it.id)) throw new Error(`This page is not a review guide the importer can read: it lists item ${it.id} twice.`);
    if (!chapterNs.has(it.ch)) {
      throw new Error(`This page is not a review guide the importer can read: item ${it.id} is in chapter ${it.ch}, which it doesn't list.`);
    }
    listed.add(it.id);
    extra("listing", it, it.id);
  }

  const details = new Map<string, Detail>();
  for (const c of index.chapters) {
    const id = `d-ch${pad(c.n)}`;
    const raw = blockText(html, id);
    const expected = index.items.filter((it) => it.ch === c.n);
    if (raw === null) {
      if (expected.length > 0 && c.ready !== false) {
        throw new Error(`This page is not a review guide the importer can read: it lists ${plural(expected.length, "item")} in chapter ${c.n} and has no ${id} block for them.`);
      }
      warnings.push(`Chapter ${c.n}, "${c.title}", has no items yet in the guide. It comes over empty.`);
      continue;
    }
    const block = parseBlock(raw, chapterShape, `chapter ${c.n}'s detail (the ${id} block)`);
    for (const [itemId, detail] of Object.entries(block.items)) {
      if (!listed.has(itemId)) {
        warnings.push(`The ${id} block describes ${itemId}, which the guide's index doesn't list. It is left out.`);
        continue;
      }
      details.set(itemId, detail);
    }
    if (expected.length === 0) warnings.push(`Chapter ${c.n}, "${c.title}", has no items yet in the guide. It comes over empty.`);
  }

  // The guide's file map says which items cover each file, by the item's place in the index. An item's own list names
  // only the files its page showed, so the two are joined: without the map's files most of the diff would read as
  // covered by nothing.
  const mapped = new Map<number, string[]>();
  for (const row of index.files ?? []) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !Array.isArray(row[5])) continue;
    for (const at of row[5]) {
      if (typeof at === "number") mapped.set(at, [...(mapped.get(at) ?? []), row[0]]);
    }
  }

  const order: ItemId[] = [];
  for (const [at, it] of index.items.entries()) {
    const detail = details.get(it.id);
    if (detail === undefined) {
      warnings.push(`Item ${it.id} is listed in the guide and has no detail. It is left out.`);
      continue;
    }
    if (!ITEM_ID_PATTERN.test(it.id)) {
      warnings.push(`Item "${it.id}" has an id a review can't use (lower-case letters, digits and hyphens, starting with a letter). It is left out.`);
      continue;
    }
    if (said(detail.summary) === null) {
      warnings.push(`Item ${it.id} has no summary. It is left out.`);
      continue;
    }
    const id = it.id as ItemId;
    const folder = `items/${id}`;
    extra("item", detail, id);

    /** Names an image of this item and records where its bytes are. */
    const asset = (raw: string | null | undefined, stem: string, what: string): string | null => {
      const path = said(raw);
      if (path === null) return null;
      if (!safeAsset(path)) {
        warnings.push(`Item ${id}: ${what} is "${path.slice(0, 120)}", which is not a file beside the guide. It is left out.`);
        return null;
      }
      const extension = path.split(".").pop()?.toLowerCase() ?? "";
      if (path.indexOf(".") < 0 || IMAGE_TYPES[extension] === undefined) {
        warnings.push(`Item ${id}: ${what} is "${path}", which is not an image type a review holds. It is left out.`);
        return null;
      }
      const name = `${stem}.${extension}`;
      files[`${folder}/${name}`] = { asset: path };
      return name;
    };

    const itemShots: Shot<string>[] = [];
    detail.shots.forEach((s, k) => {
      extra("screenshot", s, id);
      const before = asset(s.before, `shot-${k + 1}-before`, `screenshot ${k + 1}'s before picture`);
      const after = asset(s.after, `shot-${k + 1}-after`, `screenshot ${k + 1}'s after picture`);
      if (before === null && after === null) {
        warnings.push(`Item ${id}: screenshot ${k + 1} has no picture on either side. It is left out.`);
        return;
      }
      itemShots.push({ label: said(s.label) ?? `Screenshot ${k + 1}`, before, after, same: s.same === true, note: said(s.note) });
    });

    const side = (raw: Side | null | undefined, which: "before" | "after"): DiagramSide<string> | null => {
      if (raw === undefined || raw === null) return null;
      extra("diagram side", raw, id);
      const light = said(raw.light);
      const dark = said(raw.dark);
      const src = said(raw.src);
      if (light !== null && looksLikeSvg(light)) {
        files[`${folder}/arch-${which}.light.svg`] = { svg: light };
        let darkName: string | null = null;
        if (dark !== null && looksLikeSvg(dark)) {
          darkName = `arch-${which}.dark.svg`;
          files[`${folder}/${darkName}`] = { svg: dark };
        } else if (dark !== null) {
          warnings.push(`Item ${id}: the ${which} diagram's dark drawing is not SVG. The light one is used in both themes.`);
        }
        return { kind: "svg", light: `arch-${which}.light.svg`, dark: darkName };
      }
      if (light !== null) warnings.push(`Item ${id}: the ${which} diagram's drawing is not SVG. It is left out.`);
      if (src !== null) return { kind: "text", src };
      if (light === null) warnings.push(`Item ${id}: the ${which} diagram has neither a drawing nor text. It is left out.`);
      return null;
    };

    let arch: Diagram<string> | null = null;
    if (detail.arch !== undefined && detail.arch !== null) {
      extra("diagram", detail.arch, id);
      const before = side(detail.arch.before, "before");
      const after = side(detail.arch.after, "after");
      const caption = said(detail.arch.caption);
      if (before !== null || after !== null || caption !== null) arch = { caption, before, after };
    }

    const quotes: Quote[] = detail.quotes.map((q) => {
      extra("quote", q, id);
      return { question: said(q.question), answer: said(q.answer), date: said(q.date), source: said(q.source) };
    });
    const excerpts: Excerpt[] = detail.excerpts.map((x) => {
      extra("excerpt", x, id);
      return { file: x.file, caption: said(x.caption) ?? "", before: code(x.before), after: code(x.after) };
    });
    const tests: TestRef[] = detail.tests.map((t) => {
      extra("test", t, id);
      return { file: t.file, name: t.name, kind: said(t.kind), proves: t.proves, mutation: said(t.mutation) };
    });

    let story: Story | undefined;
    if (detail.story !== undefined && detail.story !== null) {
      const read = storySchema.safeParse(detail.story);
      if (!read.success) {
        const first = read.error.issues[0];
        warnings.push(`Item ${id}: its story has another shape (${first === undefined ? "unreadable" : `${first.path.join(".") || "it"}: ${first.message}`}). It is left out.`);
      } else {
        // An excerpt block points into the item's own excerpts; one that points past them has nothing to show.
        const blocks = read.data.blocks?.filter((block) => block.kind !== "excerpt" || block.index < excerpts.length);
        if (blocks !== undefined && blocks.length < (read.data.blocks?.length ?? 0)) warnings.push(`Item ${id}: a story block points at an excerpt the item lacks. It is left out.`);
        story = { ...read.data, ...(blocks === undefined ? {} : { blocks }) };
      }
    }

    const content: ItemContent<string> = {
      ...(story === undefined ? {} : { story }),
      chapter: it.ch as ChapterN,
      title: it.title,
      visible: it.visible,
      ruling: it.ruling,
      partly: it.partly,
      summary: detail.summary,
      history: said(detail.history),
      quotes,
      notRuled: spoken(detail.notRuled),
      pros: spoken(detail.pros),
      cons: spoken(detail.cons),
      open: spoken(detail.open),
      excerpts,
      tests,
      arch,
      shots: itemShots,
      noShots: said(detail.noShots),
      ...NOT_WRITTEN,
      files: [...new Set([...detail.files.map((f) => f[0]), ...(mapped.get(at) ?? [])])],
    };
    files[`${folder}/item.json`] = { text: `${JSON.stringify(content, null, 2)}\n` };
    order.push(id);
  }

  const title = said(decode(/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "")) ?? FALLBACK_TITLE;
  const manifest: ReviewManifest = { format: 1, review: PLACEHOLDER_REVIEW, title: title.trim(), base: index.base, tip: index.tip, chapters, items: order };
  files["review.json"] = { text: `${JSON.stringify(manifest, null, 2)}\n` };

  // What the guide holds that a review has no place for.
  const third = said(index.m1);
  if (third !== null) {
    warnings.push(`The guide names a third commit, ${third} (m1). A review compares two refs, so it is not carried over.`);
  }
  const diffBlocks = html.match(/<script\b[^>]*\bid=["']x-[^"']+["']/gi)?.length ?? 0;
  const fileRows = index.files?.length ?? 0;
  if (diffBlocks > 0 || fileRows > 0) {
    warnings.push(
      `The guide's baked diffs (${plural(diffBlocks, "block")}) and the line counts in its file map (${plural(fileRows, "file")}) are left out. The app reads diffs and line counts from git; each item keeps the files the map gave it.`,
    );
  }
  if (index.items.some((it) => said(it.rev) !== null)) {
    warnings.push(`Each item's "rev" fingerprint is left out. The app works out its own from git, so "changed since you approved" starts from the import.`);
  }
  for (const { kind, key, count, where } of extras.values()) {
    warnings.push(`The guide has "${key}" on ${plural(count, kind)} (such as ${where.join(", ")}), which a review has no field for. It is left out.`);
  }

  return { title: manifest.title, baseSha: index.base, tipSha: index.tip, files, items: order.length, warnings };
}
