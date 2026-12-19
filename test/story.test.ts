import { describe, expect, it } from "vitest";
import { readArtifact } from "../src/core/importArtifact";
import { anchorHeading, sectionText } from "../src/core/machines";
import { storyKey, storySection, storySections, type Story, type StoryBlock } from "../src/core/reading";
import { parseSectionId, type ChapterN, type ImportFile, type ItemContent, type ItemId, type ReviewId, type WireFile } from "../src/core/types";
import { voiceIssues } from "../src/core/voice";
import { parseWorkingCopy } from "../src/core/workingCopy";

const paragraph: StoryBlock = { kind: "paragraph", text: "The form keeps what you typed after a failed save." };
const concern: StoryBlock = { kind: "concern", text: "A retry repeats the request without a delay.", fix: "Wait a second before retrying." };
const named: StoryBlock = { kind: "detail", key: "retry-policy", title: "How retries work", text: "Each retry waits twice as long as the last." };
const excerpt: StoryBlock = { kind: "excerpt", index: 0 };

const item = (fields: Partial<ItemContent<string>> = {}): ItemContent<string> => ({
  chapter: 1 as ChapterN,
  title: "A failed save shows on the order form",
  visible: true,
  ruling: "not-ruled",
  partly: false,
  summary: "The form keeps what you typed.",
  history: null,
  quotes: [],
  notRuled: [],
  pros: [],
  cons: [],
  open: [],
  excerpts: [{ file: "src/orders/saveFailure.ts", caption: "The reason is read here", before: null, after: "return reasonOf(error);" }],
  tests: [],
  arch: null,
  shots: [],
  noShots: null,
  why: null,
  steps: null,
  evidenceLead: null,
  noEvidence: null,
  fileNotes: {},
  sections: [],
  files: ["src/orders/OrderForm.tsx"],
  ...fields,
});

describe("story block section ids", () => {
  it("keeps a block's id when blocks are reordered", () => {
    const before = [paragraph, concern, named];
    const after = [named, concern, paragraph];
    for (const block of before) expect(storySection(block, before)).toBe(storySection(block, after));
  });

  it("uses an authored key as is, and makes a page: id that the section id parser accepts", () => {
    expect(storySection(named, [named])).toBe("page:retry-policy");
    for (const { id } of storySections({ blocks: [paragraph, concern, named, excerpt] })) expect(parseSectionId(id)).toBe(id);
  });

  it("gives the same id to equal content whatever order its fields arrive in", () => {
    const reordered = JSON.parse('{"fix":"Wait a second before retrying.","text":"A retry repeats the request without a delay.","kind":"concern"}') as StoryBlock;
    expect(storyKey(reordered, [reordered])).toBe(storyKey(concern, [concern]));
  });

  it("tells identical unkeyed blocks apart by their order, and changes an unkeyed block's id when its words change", () => {
    const twin = { ...paragraph };
    const ids = storySections({ blocks: [paragraph, twin] }).map((s) => s.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toBe(`${ids[0]}-2`);
    expect(storyKey({ ...paragraph, text: "Other words." }, [])).not.toBe(storyKey(paragraph, []));
  });
});

describe("a story block as a section", () => {
  const story: Story = { blocks: [paragraph, concern, named, excerpt] };
  const content = item({ story });
  const id = (block: StoryBlock) => storySection(block, story.blocks ?? []);

  it("gives sectionText the block's own words", () => {
    expect(sectionText(content, id(paragraph))).toEqual(["The form keeps what you typed after a failed save."]);
    expect(sectionText(content, id(concern))).toEqual(["A retry repeats the request without a delay.", "Suggested fix: Wait a second before retrying."]);
    expect(sectionText(content, id(named))).toEqual(["Each retry waits twice as long as the last."]);
    expect(sectionText(content, id(excerpt))).toEqual(["The reason is read here (src/orders/saveFailure.ts)"]);
    expect(sectionText(item(), id(paragraph))).toEqual([]);
  });

  it("names a selection in a block by its title or its kind", () => {
    const about = (section: ReturnType<typeof id>) => ({ kind: "section", item: "save" as ItemId, section, quote: "x" }) as const;
    expect(anchorHeading(about(id(named)), content)).toBe("How retries work");
    expect(anchorHeading(about(id(concern)), content)).toBe("Concern");
  });
});

describe("voice checks on a story", () => {
  it("reads story prose with its pointer", () => {
    const issues = voiceIssues(item({ story: { blocks: [{ kind: "paragraph", text: "The form keeps what you typed \u2014 always." }] } }), "items/save/item.json");
    expect(issues.some((i) => i.pointer === "/story/blocks/0/text")).toBe(true);
  });

  it("warns when a block repeats the summary", () => {
    const issues = voiceIssues(item({ summary: "The form keeps what you typed after a failed save.", story: { blocks: [paragraph] } }), "items/save/item.json");
    expect(issues.some((i) => i.pointer === "/story/blocks/0/text" && /says again/.test(i.message))).toBe(true);
  });
});

describe("item.json story keys", () => {
  const REVIEW = "r_8f2k3a" as ReviewId;
  const manifest: WireFile = { text: JSON.stringify({ format: 1, review: REVIEW, chapters: [{ n: 1, title: "One", blurb: "." }], items: ["save"] }) };
  const copy = (fields: Record<string, unknown>) =>
    parseWorkingCopy(
      {
        "review.json": manifest,
        "items/save/item.json": { text: JSON.stringify({ chapter: 1, title: "Save", summary: "It saves.", files: ["src/a.ts"], noEvidence: "Nothing to show.", ...fields }) },
      },
      REVIEW,
    );
  const pointers = (fields: Record<string, unknown>) => {
    const result = copy(fields);
    return result.ok ? [] : result.issues.map((i) => i.pointer);
  };

  it("refuses a key used twice, a reserved key, and a key an added section has", () => {
    expect(pointers({ story: { blocks: [{ kind: "paragraph", key: "a", text: "One." }, { kind: "paragraph", key: "a", text: "Two." }] } })).toContain("/story/blocks/1/key");
    expect(pointers({ story: { blocks: [{ kind: "paragraph", key: "story-1", text: "One." }] } })).toContain("/story/blocks/0/key");
    expect(
      pointers({ sections: [{ type: "Note", key: "note", title: "A note", text: "Words." }], story: { blocks: [{ kind: "paragraph", key: "note", text: "One." }] } }),
    ).toContain("/story/blocks/0/key");
  });

  it("keeps the story and its keys", () => {
    const result = copy({ story: { blocks: [{ kind: "paragraph", key: "why-now", text: "One." }] } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.items[0]?.content.story?.blocks?.[0]).toEqual({ kind: "paragraph", key: "why-now", text: "One." });
  });
});

describe("importing a guide's stories", () => {
  const page = (detail: Record<string, unknown>): string =>
    [
      "<title>Guide</title>",
      `<script id="gi" type="application/json">${JSON.stringify({ base: "aaa1111", tip: "bbb2222", chapters: [{ n: 1, title: "Only", blurb: "One." }], items: [{ id: "save", ch: 1, title: "Save", visible: true, ruling: "not-ruled", partly: false }] })}</script>`,
      `<script type="application/json" id="d-ch01">${JSON.stringify({ items: { save: { summary: "It saves.", files: [["src/a.ts", 1, 0, "ch01"]], ...detail } } })}</script>`,
    ].join("\n");
  const storyOf = (file: ImportFile | undefined): unknown => (file !== undefined && "text" in file ? (JSON.parse(file.text) as { story?: unknown }).story : "no file");

  it("carries a valid story into item.json without a warning about it", () => {
    const review = readArtifact(page({ story: { blocks: [paragraph, named] } }));
    expect(storyOf(review.files["items/save/item.json"])).toEqual({ blocks: [paragraph, named] });
    expect(review.warnings.filter((w) => /story/.test(w))).toEqual([]);
  });

  it("drops an excerpt block that points past the item's excerpts, and a story of another shape, with warnings", () => {
    const dangling = readArtifact(page({ story: { blocks: [paragraph, { kind: "excerpt", index: 3 }] } }));
    expect(storyOf(dangling.files["items/save/item.json"])).toEqual({ blocks: [paragraph] });
    expect(dangling.warnings.some((w) => /excerpt the item lacks/.test(w))).toBe(true);
    const bad = readArtifact(page({ story: { blocks: [{ kind: "script", text: "alert(1)" }] } }));
    expect(storyOf(bad.files["items/save/item.json"])).toBeUndefined();
    expect(bad.warnings.some((w) => /story has another shape/.test(w))).toBe(true);
  });
});
