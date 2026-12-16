import { describe, expect, it } from "vitest";
import type { BlobHash, ItemContent, ItemId, ReviewId, ReviewSummary, StoredImage, WireFile } from "../src/core/types";
import { contentHash, diveHash, emitWorkingCopy, GUIDE, imagesOf, manifestReview, ownedByPull, parseDive, parseWorkingCopy } from "../src/core/workingCopy";

const REVIEW = "r_8f2k3a" as ReviewId;
const blob = (n: number) => String(n).repeat(64).slice(0, 64) as BlobHash;

const manifest = (extra: Record<string, unknown> = {}): WireFile => ({
  text: JSON.stringify({ format: 1, review: REVIEW, chapters: [{ n: 1, title: "Foundations", blurb: "Tokens." }], items: ["colours"], ...extra }),
});
const item = (fields: Record<string, unknown> = {}): WireFile => ({
  text: JSON.stringify({ chapter: 1, title: "Colours by job", summary: "Each colour is named for what it does.", files: ["src/colors.css"], ...fields }),
});

function parsed(files: Record<string, WireFile>, expect_: ReviewId | null = REVIEW) {
  const result = parseWorkingCopy(files, expect_);
  if (!result.ok) throw new Error(result.issues.map((i) => `${i.file}: ${i.code}: ${i.message}`).join("\n"));
  return result.value;
}
function issuesOf(files: Record<string, WireFile>) {
  const result = parseWorkingCopy(files, REVIEW);
  if (result.ok) throw new Error("expected the working copy to be refused");
  return result.issues.map((i) => ({ code: i.code, file: i.file, pointer: i.pointer }));
}

describe("parseWorkingCopy", () => {
  it("accepts the short writer example with evidence and no trade-offs, questions or extra sections", () => {
    const example = GUIDE.match(/`{3}json\n(\{\n  "chapter"[\s\S]+?)\n`{3}/)?.[1];
    if (!example) throw new Error("Missing short example");
    const copy = parsed({ "review.json": manifest(), "items/colours/item.json": { text: example } });
    expect(copy.items[0]?.content).toMatchObject({ pros: [], cons: [], open: [], sections: [], excerpts: [{ after: "resetFilters()" }] });
  });

  it("reads a review.json and an item.json that start with a byte order mark, as Windows PowerShell 5.1 writes one", () => {
    const marked = (file: WireFile): WireFile => ("text" in file ? { text: `﻿${file.text}` } : file);
    const copy = parsed({ "review.json": marked(manifest()), "items/colours/item.json": marked(item()) });
    expect([copy.order, copy.items[0]?.content.title]).toEqual([["colours"], "Colours by job"]);
  });

  it("fills in everything an item may leave out", () => {
    const copy = parsed({ "review.json": manifest(), "items/colours/item.json": item(), ".gitignore": { text: "*\n" }, "GUIDE.md": { text: "x" } });
    expect(copy.chapters).toEqual([{ n: 1, title: "Foundations", blurb: "Tokens." }]);
    expect(copy.order).toEqual(["colours"]);
    expect(copy.items).toHaveLength(1);
    expect(copy.items[0]?.content).toEqual({
      chapter: 1,
      title: "Colours by job",
      visible: false,
      ruling: "not-ruled",
      partly: false,
      summary: "Each colour is named for what it does.",
      history: null,
      quotes: [],
      notRuled: [],
      pros: [],
      cons: [],
      open: [],
      excerpts: [],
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
      files: ["src/colors.css"],
    });
    expect(copy.warnings).toEqual([]);
  });

  it("turns the images an item names into stored blobs, and warns about one it doesn't name", () => {
    const copy = parsed({
      "review.json": manifest(),
      "items/colours/item.json": item({
        shots: [{ label: "Home in dark", before: "before.png", after: "after.webp" }],
        arch: { caption: "How it fits", before: { kind: "svg", light: "arch.light.svg" }, after: { kind: "text", src: "a -> b" } },
      }),
      "items/colours/before.png": { blob: blob(1) },
      "items/colours/after.webp": { blob: blob(2) },
      "items/colours/arch.light.svg": { blob: blob(3) },
      "items/colours/stray.png": { blob: blob(4) },
    });
    const content = copy.items[0]?.content as ItemContent<StoredImage>;
    expect(content.shots).toEqual([{ label: "Home in dark", before: { blob: blob(1), name: "before.png" }, after: { blob: blob(2), name: "after.webp" }, same: false, note: null }]);
    expect(content.arch).toEqual({ caption: "How it fits", before: { kind: "svg", light: { blob: blob(3), name: "arch.light.svg" }, dark: null }, after: { kind: "text", src: "a -> b" } });
    expect([...copy.blobs].sort()).toEqual([blob(1), blob(2), blob(3)]);
    expect(copy.warnings.map((w) => [w.code, w.file, w.severity])).toEqual([["unused_image", "items/colours/stray.png", "warning"]]);
    expect(imagesOf(content).map((i) => i.name)).toEqual(["arch.light.svg", "before.png", "after.webp"]);
  });

  it("normalises file paths, drops repeats, and warns about an item with no files", () => {
    const copy = parsed({ "review.json": manifest(), "items/colours/item.json": item({ files: ["./src\\colors.css", "src/colors.css", "tailwind.config.ts"] }) });
    expect(copy.items[0]?.content.files).toEqual(["src/colors.css", "tailwind.config.ts"]);
    const empty = parsed({ "review.json": manifest(), "items/colours/item.json": item({ files: [] }) });
    expect(empty.warnings.map((w) => w.code)).toEqual(["no_files"]);
  });

  it("warns about an item's length and voice, and still takes the item", () => {
    const copy = parsed({
      "review.json": manifest(),
      "items/colours/item.json": item({
        summary: "Each colour has a job. The job names it. Dark has its own values. Light kept its greys. Nothing else moved.",
        cons: ["No test checks contrast.", "The old names are gone \u2014 no alias catches them."],
        excerpts: [{ file: "src/colors.css", caption: "The tokens.", before: "--indigo: #4f46e5; /* \u2014 */", after: "--accent: #4f46e5;" }],
      }),
    });
    expect(copy.items.map((i) => i.id)).toEqual(["colours"]);
    expect(copy.warnings).toEqual([
      { code: "over_limit", severity: "warning", message: "the summary is 5 sentences, over the limit of 3; cut it, or split the item", file: "items/colours/item.json", pointer: "/summary" },
      { code: "style", severity: "warning", message: "an em dash (\u2014); use a full stop or a comma", file: "items/colours/item.json", pointer: "/cons/1" },
    ]);
  });

  it("warns about a chapter's voice in its title and its blurb, and still takes the chapters", () => {
    const chapters = [
      { n: 1, title: "Foundations", blurb: "Tokens." },
      { n: 2, title: "A vibrant new look", blurb: "Buttons and cards \u2014 and the spinner." },
      // A chapter is held to no length, and what sits between backticks is code.
      { n: 3, title: "T".repeat(120), blurb: "One. Two. Three. Four. It calls `leverage()`." },
    ];
    const copy = parsed({ "review.json": manifest({ chapters }), "items/colours/item.json": item() });
    expect(copy.warnings).toEqual([
      { code: "style", severity: "warning", message: '"vibrant" is a banned word; use a plain one', file: "review.json", pointer: "/chapters/1/title" },
      { code: "style", severity: "warning", message: "an em dash (\u2014); use a full stop or a comma", file: "review.json", pointer: "/chapters/1/blurb" },
    ]);
    expect(copy.chapters).toEqual(chapters);
    expect(copy.items.map((i) => i.id)).toEqual(["colours"]);
  });

  it("reports every problem at once, each keyed by its file", () => {
    expect(
      issuesOf({
        "review.json": manifest({ review: "r_other1" }),
        "items/colours/item.json": item({ chapter: 7, shots: [{ label: "x", before: "gone.png" }] }),
        "items/Bad_Id/item.json": item(),
        "items/empty/readme.txt": { text: "hi" },
        "items/typo/item.json": item({ sumary: "oops" }),
        "items/broken/item.json": { text: "{ not json" },
        "items/escape/item.json": item({ files: ["../outside.ts"] }),
        "notes.md": { text: "mine" },
      }),
    ).toEqual([
      { code: "unexpected_file", file: "items/empty/readme.txt", pointer: null },
      { code: "unexpected_file", file: "notes.md", pointer: null },
      { code: "review_mismatch", file: "review.json", pointer: "/review" },
      { code: "invalid_item", file: "items/Bad_Id/item.json", pointer: null },
      { code: "invalid_json", file: "items/broken/item.json", pointer: null },
      { code: "unknown_chapter", file: "items/colours/item.json", pointer: "/chapter" },
      { code: "missing_image", file: "items/colours/item.json", pointer: null },
      { code: "invalid_item", file: "items/empty/item.json", pointer: null },
      { code: "invalid_item", file: "items/escape/item.json", pointer: "/files/0" },
      { code: "invalid_item", file: "items/typo/item.json", pointer: "" },
    ]);
  });

  it("refuses a copy with no manifest, a repeated chapter, and an image sent as text", () => {
    expect(issuesOf({ "items/colours/item.json": item() })).toEqual([{ code: "invalid_manifest", file: "review.json", pointer: null }]);
    expect(issuesOf({ "review.json": manifest({ chapters: [{ n: 1, title: "A" }, { n: 1, title: "B" }] }), "items/colours/item.json": item() })).toEqual([
      { code: "invalid_manifest", file: "review.json", pointer: "/chapters/1/n" },
    ]);
    expect(issuesOf({ "review.json": manifest(), "items/colours/item.json": item({ shots: [{ label: "x", after: "a.svg" }] }), "items/colours/a.svg": { text: "<svg/>" } })).toEqual([
      { code: "bad_image", file: "items/colours/a.svg", pointer: null },
    ]);
  });

  it("says once that review.json could not be read, and nothing about each item's chapter", () => {
    const items = { "items/colours/item.json": item(), "items/banner/item.json": item({ title: "A banner on a failed save" }) };
    expect(issuesOf({ "review.json": { text: "{ not json" }, ...items })).toEqual([{ code: "invalid_json", file: "review.json", pointer: null }]);
    expect(issuesOf({ "review.json": manifest({ path: [{ why: "Colours", items: ["Not An Id"] }] }), ...items })).toEqual([{ code: "invalid_manifest", file: "review.json", pointer: "/path/0/items/0" }]);
    expect(issuesOf({ "review.json": manifest({ chapters: [] }), ...items })).toEqual([
      { code: "unknown_chapter", file: "items/banner/item.json", pointer: "/chapter" },
      { code: "unknown_chapter", file: "items/colours/item.json", pointer: "/chapter" },
    ]);
  });

  it("takes any review's manifest for an import", () => {
    expect(parsed({ "review.json": manifest({ review: "whatever" }), "items/colours/item.json": item() }, null).items).toHaveLength(1);
  });
});

describe("a reading order in review.json", () => {
  const copyWith = (path: unknown): Record<string, WireFile> => ({
    "review.json": manifest({ items: ["colours", "banner"], ...(path === undefined ? {} : { path }) }),
    "items/colours/item.json": item(),
    "items/banner/item.json": item({ title: "A banner on a failed save" }),
  });

  it("is kept as written, trimmed, and is null when review.json gives none", () => {
    expect(
      parsed(
        copyWith([
          { why: "  Colour tokens by job ", items: ["colours"] },
          { why: "Failed saves", items: ["banner"] },
        ]),
      ).path,
    ).toEqual([
      { why: "Colour tokens by job", items: ["colours"] },
      { why: "Failed saves", items: ["banner"] },
    ]);
    expect(parsed(copyWith(undefined)).path).toBeNull();
    expect(parsed(copyWith([])).path).toEqual([]);
  });

  it("refuses each rule a group breaks, with a pointer to the place", () => {
    const result = parseWorkingCopy(
      copyWith([
        { why: "   ", items: ["colours"] },
        { why: "Six words is one too many", items: [] },
        { why: "Failed saves", items: ["banner", "banner"] },
        { why: "Five words are just enough", items: ["colours"] },
      ]),
      REVIEW,
    );
    expect(result.ok ? [] : result.issues.map((i) => [i.code, i.file, i.pointer, i.message])).toEqual([
      ["invalid_path", "review.json", "/path/0/why", "this group has no why; say in at most 5 words why its items belong together"],
      ["invalid_path", "review.json", "/path/1/why", "the why is 6 words, over the limit of 5; cut it"],
      ["invalid_path", "review.json", "/path/1/items", "this group has no items; name at least one, or delete the group"],
      ["invalid_path", "review.json", "/path/2/items/1", "banner is named twice in this group; name it once"],
      ["invalid_path", "review.json", "/path/3/items/0", "colours is already in the group at /path/0; an item belongs in one group"],
    ]);
  });

  it("refuses an id that could not name an item, as it does in items", () => {
    const about = issuesOf(copyWith([{ why: "Failed saves", items: ["Bad_Id"] }])).filter((i) => i.file === "review.json");
    expect(about).toEqual([{ code: "invalid_manifest", file: "review.json", pointer: "/path/0/items/0" }]);
  });

  it("checks a why against the voice rules, and still takes the path", () => {
    const copy = parsed(
      copyWith([
        { why: "Vibrant `colour` tokens", items: ["colours"] },
        { why: "Failed saves", items: ["banner"] },
      ]),
    );
    expect(copy.path).toHaveLength(2);
    expect(copy.warnings.map((w) => [w.code, w.severity, w.file, w.pointer])).toEqual([["style", "warning", "review.json", "/path/0/why"]]);
  });
});

describe("a PR description in review.json", () => {
  const SUMMARY: ReviewSummary = { id: REVIEW, projectId: "p_000000000000" as never, title: "Storefront", base: "main", tip: "ui/refresh", createdAt: "t", settledAt: null };
  const PR = { title: "Name each colour for its job", body: "Each colour token is named for what it does, so a theme swaps them in one place.\n\n- Checked with `npm test`." };
  const copyWith = (pr: unknown): Record<string, WireFile> => ({ "review.json": manifest(pr === undefined ? {} : { pr }), "items/colours/item.json": item() });
  const warnings = (pr: unknown) => parsed(copyWith(pr)).warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);

  it("is kept as written inside, trimmed at its ends, and is null when review.json gives none", () => {
    expect(parsed(copyWith({ title: `  ${PR.title} `, body: `\n${PR.body}\n\n` })).pr).toEqual(PR);
    expect(parsed(copyWith(undefined)).pr).toBeNull();
    expect(warnings(PR)).toEqual([]);
  });

  it("refuses a title with a line break, an empty part and a field it doesn't know", () => {
    const refused = (pr: unknown) => {
      const result = parseWorkingCopy(copyWith(pr), REVIEW);
      return result.ok ? [] : result.issues.map((i) => [i.code, i.file, i.pointer, i.message]);
    };
    expect(refused({ ...PR, title: "Name each colour\nfor its job" })).toEqual([["invalid_manifest", "review.json", "/pr/title", "the title is one line; put the rest in body"]]);
    expect(refused({ ...PR, body: "   " }).map(([code, , pointer]) => [code, pointer])).toEqual([["invalid_manifest", "/pr/body"]]);
    expect(refused({ title: PR.title }).map(([code, , pointer]) => [code, pointer])).toEqual([["invalid_manifest", "/pr/body"]]);
    expect(refused({ ...PR, url: "https://example.com" }).map(([code]) => code)).toEqual(["invalid_manifest"]);
  });

  it("warns over_limit past 72 characters of title and 150 words of body, and takes the description", () => {
    const title = "t".repeat(73);
    const body = Array.from({ length: 151 }, () => "word").join(" ");
    expect(warnings({ title: "t".repeat(72), body: Array.from({ length: 150 }, () => "word").join(" ") })).toEqual([]);
    expect(warnings({ title, body })).toEqual([
      ["over_limit", "warning", "review.json", "/pr/title", "the PR title is 73 characters, over the limit of 72; cut it"],
      ["over_limit", "warning", "review.json", "/pr/body", "the PR body is 151 words, over the limit of 150; say what the branch does and why, then how it was checked"],
    ]);
    expect(parsed(copyWith({ title, body })).pr).toEqual({ title, body });
  });

  it("counts no word of fenced code, and checks the rest against the voice rules", () => {
    const fenced = `One line of prose.\n\n\`\`\`\n${Array.from({ length: 200 }, () => "code").join(" ")}\n\`\`\``;
    expect(warnings({ title: "A title", body: fenced })).toEqual([]);
    expect(warnings({ title: "We leverage colours", body: "A tapestry of `tokens`." }).map(([code, , , pointer]) => [code, pointer])).toEqual([
      ["style", "/pr/title"],
      ["style", "/pr/body"],
    ]);
  });

  it("is written into review.json by a pull, and left out when there is none", () => {
    const source = parsed(copyWith(PR));
    const files = emitWorkingCopy({ review: SUMMARY, chapters: source.chapters, order: ["colours" as ItemId], path: null, pr: PR, items: source.items });
    expect(JSON.parse((files["review.json"] as { text: string }).text).pr).toEqual(PR);
    expect(parsed(files).pr).toEqual(PR);
    const none = emitWorkingCopy({ review: SUMMARY, chapters: source.chapters, order: ["colours" as ItemId], path: null, pr: null, items: source.items });
    expect("pr" in JSON.parse((none["review.json"] as { text: string }).text)).toBe(false);
  });
});

describe("an item's why, evidence and added sections", () => {
  const steps = { setup: "npm run seed", do: ["Open the dashboard.", "Switch to dark."], see: "The cards keep their colours." };
  const sections = [
    { type: "Costs", key: "costs", cons: [1] },
    { type: "Table", key: "names", title: "Old and new names", columns: ["Old", "New"], rows: [["--indigo", "--accent"]] },
    { type: "Note", key: "aside", title: "One more thing", text: "The print stylesheet keeps its own colours." },
  ];
  const full = {
    why: "Two greys one step apart read as one colour. A token per job stops a component picking a near miss.",
    cons: ["Old names get nothing.", "No contrast test."],
    steps,
    evidenceLead: "steps",
    noEvidence: null,
    files: ["src/colors.css", "src/tokens.ts"],
    fileNotes: { "src/tokens.ts": "Each token gets a name a component can import." },
    sections,
  };
  const at = (fields: Record<string, unknown>) => issuesOf({ "review.json": manifest(), "items/colours/item.json": item(fields) }).map((i) => [i.code, i.pointer]);

  it("reads each new key as written", () => {
    const content = parsed({ "review.json": manifest(), "items/colours/item.json": item(full) }).items[0]?.content;
    expect(content && [content.why, content.steps, content.evidenceLead, content.noEvidence, content.fileNotes, content.sections]).toEqual([
      "Two greys one step apart read as one colour. A token per job stops a component picking a near miss.",
      steps,
      "steps",
      null,
      { "src/tokens.ts": "Each token gets a name a component can import." },
      sections,
    ]);
  });

  it("reads an item that leaves them out with each one empty", () => {
    const content = parsed({ "review.json": manifest(), "items/colours/item.json": item() }).items[0]?.content;
    expect(content && [content.why, content.steps, content.evidenceLead, content.noEvidence, content.fileNotes, content.sections]).toEqual([null, null, null, null, {}, []]);
  });

  it("refuses a fourth section, at the list", () => {
    expect(at({ ...full, sections: [...sections, { type: "Points", key: "more", title: "More", points: ["One."] }] })).toEqual([["invalid_item", "/sections"]]);
  });

  it("refuses a section type the catalog lacks, at its type", () => {
    expect(at({ sections: [{ type: "Chart", key: "bars" }] })).toEqual([["invalid_item", "/sections/0/type"]]);
  });

  it("refuses a key used twice, and a key that could not name a section", () => {
    expect(at({ ...full, sections: [sections[1], { ...sections[2], key: "names" }] })).toEqual([["invalid_item", "/sections/1/key"]]);
    expect(at({ ...full, sections: [{ ...sections[2], key: "Aside Two" }] })).toEqual([["invalid_item", "/sections/0/key"]]);
  });

  it("refuses a section that shows a field the item lacks, a cost it doesn't have, and a type twice", () => {
    expect(at({ sections: [{ type: "Diagram", key: "fit" }] })).toEqual([["invalid_item", "/sections/0/type"]]);
    expect(at({ ...full, sections: [{ type: "Costs", key: "costs", cons: [0, 2] }] })).toEqual([["invalid_item", "/sections/0/cons/1"]]);
    expect(at({ ...full, sections: [sections[0], { type: "Costs", key: "more-costs", cons: null }] })).toEqual([["invalid_item", "/sections/1/type"]]);
  });

  it("refuses a cost named twice, at its second place", () => {
    const result = parseWorkingCopy({ "review.json": manifest(), "items/colours/item.json": item({ ...full, sections: [{ type: "Costs", key: "costs", cons: [1, 0, 1] }] }) }, REVIEW);
    expect(!result.ok && result.issues.map((i) => [i.code, i.pointer, i.message])).toEqual([["invalid_item", "/sections/0/cons/2", "cons 1 is already at /sections/0/cons/0; name each once"]]);
  });

  it("refuses a table row that doesn't match its columns", () => {
    expect(at({ sections: [{ ...sections[1], rows: [["--indigo"]] }] })).toEqual([["invalid_item", "/sections/0/rows/0"]]);
  });

  it("refuses a note on a file the item doesn't list, and a lead it has none of", () => {
    expect(at({ ...full, fileNotes: { "src/app/main.ts": "Not one of the item's files." } })).toEqual([["invalid_item", "/fileNotes/src~1app~1main.ts"]]);
    expect(at({ evidenceLead: "tests" })).toEqual([["invalid_item", "/evidenceLead"]]);
  });

  it("reads a note's path as it reads the same path in files", () => {
    const content = parsed({ "review.json": manifest(), "items/colours/item.json": item({ files: ["./src/colors.css", "src\\tokens.ts"], fileNotes: { "./src/colors.css": "The greys.", "src\\tokens.ts": "The names." } }) }).items[0]?.content;
    expect(content && [content.files, content.fileNotes]).toEqual([
      ["src/colors.css", "src/tokens.ts"],
      { "src/colors.css": "The greys.", "src/tokens.ts": "The names." },
    ]);
  });

  it("hashes an item written before these fields as a build from then did, with them left out or written empty", () => {
    const before = parsed({ "review.json": manifest(), "items/colours/item.json": item() }).items[0]!;
    const empty = parsed({ "review.json": manifest(), "items/colours/item.json": item({ why: null, steps: null, evidenceLead: null, noEvidence: null, fileNotes: {}, sections: [] }) }).items[0]!;
    // The hash `contentHash` at commit f8fd3de gave this item.
    expect([before.hash, empty.hash]).toEqual(["4d2f645c445b45015e8fa8f5cc5eea015a28b15ae857f171d0d5f4d96079f2d3", "4d2f645c445b45015e8fa8f5cc5eea015a28b15ae857f171d0d5f4d96079f2d3"]);
    expect(parsed({ "review.json": manifest(), "items/colours/item.json": item({ why: "A reason." }) }).items[0]!.hash).not.toBe(before.hash);
  });
});

describe("emitWorkingCopy", () => {
  const review: ReviewSummary = { id: REVIEW, projectId: "p_000000000000" as never, title: "Storefront", base: "main", tip: "ui/refresh", createdAt: "t", settledAt: null };

  it("round-trips through a commit with the same hash", () => {
    const source = parsed({
      "review.json": manifest(),
      "items/colours/item.json": item({ visible: true, ruling: "ruled", quotes: [{ question: "Keep the banner?", answer: "yes", date: "2026-10-31", source: "docs/brief.md" }], shots: [{ label: "Home", after: "after.png", same: true }] }),
      "items/colours/after.png": { blob: blob(5) },
    });
    const original = source.items[0]!;
    const files = emitWorkingCopy({ review, chapters: source.chapters, order: ["colours" as ItemId, "other" as ItemId], path: null, pr: null, items: [{ id: original.id, content: original.content }] });
    expect(Object.keys(files).sort()).toEqual([".gitignore", "GUIDE.md", "items/colours/after.png", "items/colours/item.json", "review.json"]);
    expect(files["items/colours/after.png"]).toEqual({ blob: blob(5) });
    expect(files["GUIDE.md"]).toEqual({ text: GUIDE });
    const manifestText = (files["review.json"] as { text: string }).text;
    expect(JSON.parse(manifestText)).toEqual({ format: 1, review: REVIEW, title: "Storefront", base: "main", tip: "ui/refresh", chapters: source.chapters, items: ["colours", "other"] });
    expect(manifestReview(manifestText)).toBe(REVIEW);
    const again = parsed(files);
    expect(again.items[0]?.hash).toBe(original.hash);
    expect(again.order).toEqual(["colours", "other"]);
    expect(again.path).toBeNull();
    expect(again.pr).toBeNull();
  });

  it("writes a reading order into review.json, and leaves the key out when there is none", () => {
    const source = parsed({ "review.json": manifest(), "items/colours/item.json": item() });
    const path = [{ why: "Colour tokens by job", items: ["colours" as ItemId] }];
    const files = emitWorkingCopy({ review, chapters: source.chapters, order: ["colours" as ItemId], path, pr: null, items: source.items });
    expect(JSON.parse((files["review.json"] as { text: string }).text).path).toEqual([{ why: "Colour tokens by job", items: ["colours"] }]);
    expect(parsed(files).path).toEqual(path);
    const none = emitWorkingCopy({ review, chapters: source.chapters, order: ["colours" as ItemId], path: null, pr: null, items: source.items });
    expect("path" in JSON.parse((none["review.json"] as { text: string }).text)).toBe(false);
  });

  it("hashes content whatever order its keys are written in, and differently when an image changes", () => {
    const a = parsed({ "review.json": manifest(), "items/colours/item.json": item({ shots: [{ label: "x", after: "a.png" }] }), "items/colours/a.png": { blob: blob(6) } }).items[0]!;
    const reordered = parsed({
      "review.json": manifest(),
      "items/colours/item.json": { text: JSON.stringify({ files: ["src/colors.css"], shots: [{ after: "a.png", label: "x" }], summary: "Each colour is named for what it does.", title: "Colours by job", chapter: 1 }) },
      "items/colours/a.png": { blob: blob(6) },
    }).items[0]!;
    const repainted = parsed({ "review.json": manifest(), "items/colours/item.json": item({ shots: [{ label: "x", after: "a.png" }] }), "items/colours/a.png": { blob: blob(7) } }).items[0]!;
    expect(reordered.hash).toBe(a.hash);
    expect(repainted.hash).not.toBe(a.hash);
    expect(contentHash(a.content)).toBe(a.hash);
  });

  it("writes every field of an item, the newer ones empty, in the order the guide gives them", () => {
    const source = parsed({ "review.json": manifest(), "items/colours/item.json": item() });
    const files = emitWorkingCopy({ review, chapters: source.chapters, order: ["colours" as ItemId], path: null, pr: null, items: source.items });
    const written = JSON.parse((files["items/colours/item.json"] as { text: string }).text) as Record<string, unknown>;
    expect(Object.keys(written)).toEqual([
      "chapter", "title", "visible", "ruling", "partly", "summary", "why", "history", "quotes", "notRuled", "pros", "cons", "open", "excerpts",
      "tests", "arch", "shots", "noShots", "steps", "evidenceLead", "noEvidence", "files", "fileNotes", "sections",
    ]);
    expect([written.why, written.steps, written.evidenceLead, written.noEvidence, written.fileNotes, written.sections]).toEqual([null, null, null, null, {}, []]);
    expect(parsed(files).items[0]?.hash).toBe("4d2f645c445b45015e8fa8f5cc5eea015a28b15ae857f171d0d5f4d96079f2d3");
  });

  it("knows which paths a pull replaces", () => {
    expect(["review.json", "GUIDE.md", ".gitignore", "items/a/item.json"].every(ownedByPull)).toBe(true);
    expect(["notes.md", "scratch/items/a.json"].some(ownedByPull)).toBe(false);
    expect(manifestReview("{ nope")).toBeNull();
    expect(manifestReview(undefined)).toBeNull();
  });
});

describe("parseDive", () => {
  const SNIPPET = { file: "src/orders/saveFailure.ts", caption: "The fallback branch", code: "  return reason === null ? GENERIC : reason;\n" };
  const dive = (fields: Record<string, unknown> = {}): string =>
    JSON.stringify({ topic: "No-reason failures", answer: "The banner falls back to a generic message.", detail: "It reads the body first.", snippets: [SNIPPET], ...fields });
  /** The issues a refused file draws, as an agent reads them. */
  function refused(body: string) {
    const result = parseDive(body);
    if (result.ok) throw new Error("expected the dive to be refused");
    return result.issues.map((i) => [i.code, i.file, i.pointer, i.message]);
  }

  it("reads the contract's shape, keeps a snippet's code as written, and trims the prose", () => {
    expect(parseDive(dive({ topic: "  No-reason failures ", snippets: [{ ...SNIPPET, file: ".\\src\\orders\\saveFailure.ts" }] }))).toEqual({
      ok: true,
      content: {
        topic: "No-reason failures",
        answer: "The banner falls back to a generic message.",
        detail: "It reads the body first.",
        snippets: [{ file: "src/orders/saveFailure.ts", caption: "The fallback branch", code: "  return reason === null ? GENERIC : reason;\n" }],
      },
    });
  });

  it("fills in the detail and the snippets a dive leaves out", () => {
    expect(parseDive(JSON.stringify({ topic: "No-reason failures", answer: "It falls back." }))).toEqual({ ok: true, content: { topic: "No-reason failures", answer: "It falls back.", detail: null, snippets: [] } });
    expect(parseDive(dive({ detail: "  ", snippets: [] }))).toEqual({ ok: true, content: { topic: "No-reason failures", answer: "The banner falls back to a generic message.", detail: null, snippets: [] } });
    expect(parseDive(dive({ detail: null }))).toMatchObject({ ok: true, content: { detail: null } });
  });

  it("refuses a file that is not JSON", () => {
    expect(refused("{ topic: ")).toEqual([["invalid_json", "dive.json", null, expect.stringMatching(/^not valid JSON/)]]);
  });

  it("reads a file that starts with a byte order mark, as Windows PowerShell 5.1 writes one", () => {
    expect(parseDive(`\uFEFF${dive()}`)).toEqual({
      ok: true,
      content: {
        topic: "No-reason failures",
        answer: "The banner falls back to a generic message.",
        detail: "It reads the body first.",
        snippets: [{ file: "src/orders/saveFailure.ts", caption: "The fallback branch", code: "  return reason === null ? GENERIC : reason;\n" }],
      },
    });
    // One mark is taken off. A second one is not JSON.
    expect(refused(`\uFEFF\uFEFF${dive()}`)).toEqual([["invalid_json", "dive.json", null, expect.stringMatching(/^not valid JSON/)]]);
  });

  it("refuses each fault of the shape, with a pointer to the place", () => {
    expect(refused(JSON.stringify({ topic: "No-reason failures" }))).toEqual([["invalid_dive", "dive.json", "/answer", 'missing "answer"']]);
    expect(refused(dive({ answer: "  " }))).toEqual([["invalid_dive", "dive.json", "/answer", "must not be empty"]]);
    expect(refused(dive({ topic: "" }))).toEqual([["invalid_dive", "dive.json", "/topic", "must not be empty"]]);
    expect(refused(dive({ question: "Which part?" }))).toEqual([["invalid_dive", "dive.json", "", 'Unrecognized key: "question"']]);
    expect(refused(dive({ snippets: [{ file: SNIPPET.file, caption: SNIPPET.caption }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/0/code", 'missing "code"']]);
    expect(refused(dive({ snippets: [{ ...SNIPPET, code: " \n" }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/0/code", "must not be empty"]]);
    expect(refused(dive({ snippets: [{ file: SNIPPET.file, code: SNIPPET.code }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/0/caption", 'missing "caption"']]);
    expect(refused(dive({ snippets: [SNIPPET, { ...SNIPPET, file: "../outside.ts" }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/1/file", "a repo-relative file path, such as src/app/main.ts"]]);
    expect(refused(dive({ snippets: [{ ...SNIPPET, line: 12 }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/0", 'Unrecognized key: "line"']]);
  });

  it("takes each field at its cap, and refuses it one over", () => {
    const code = (length: number) => "x".repeat(length);
    expect(parseDive(dive({ topic: code(120), answer: code(1000), detail: code(8000), snippets: Array.from({ length: 8 }, () => ({ ...SNIPPET, code: code(8000) })) })).ok).toBe(true);
    expect(refused(dive({ topic: code(121) }))).toEqual([["invalid_dive", "dive.json", "/topic", "must be at most 120 characters"]]);
    expect(refused(dive({ answer: code(1001) }))).toEqual([["invalid_dive", "dive.json", "/answer", "must be at most 1,000 characters"]]);
    expect(refused(dive({ detail: code(8001) }))).toEqual([["invalid_dive", "dive.json", "/detail", "must be at most 8,000 characters"]]);
    expect(refused(dive({ snippets: [{ ...SNIPPET, code: code(8001) }] }))).toEqual([["invalid_dive", "dive.json", "/snippets/0/code", "must be at most 8,000 characters"]]);
    expect(refused(dive({ snippets: Array.from({ length: 9 }, () => SNIPPET) }))).toEqual([["invalid_dive", "dive.json", "/snippets", "a dive holds at most 8 snippets"]]);
  });

  it("reports every fault at once", () => {
    expect(refused(dive({ topic: "", answer: "x".repeat(1001), snippets: [{ ...SNIPPET, file: "/etc/passwd" }] })).map(([code, , pointer]) => [code, pointer])).toEqual([
      ["invalid_dive", "/topic"],
      ["invalid_dive", "/answer"],
      ["invalid_dive", "/snippets/0/file"],
    ]);
  });

  it("hashes a dive by what it says, whatever order its keys are written in", () => {
    const one = parseDive(dive());
    const reordered = parseDive(JSON.stringify({ snippets: [{ code: SNIPPET.code, caption: SNIPPET.caption, file: SNIPPET.file }], detail: "It reads the body first.", answer: "The banner falls back to a generic message.", topic: "No-reason failures" }));
    const other = parseDive(dive({ answer: "The banner falls back to a generic message, always." }));
    if (!one.ok || !reordered.ok || !other.ok) throw new Error("expected each dive to parse");
    expect(diveHash(one.content)).toBe(diveHash(reordered.content));
    expect(diveHash(one.content)).not.toBe(diveHash(other.content));
    expect(diveHash(one.content)).toMatch(/^[0-9a-f]{64}$/);
  });
});
