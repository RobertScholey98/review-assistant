import { describe, expect, it } from "vitest";
import { FOLD_SECTIONS, SECTION_IDS, type BlobHash, type ChainAnchor, type ChainN, type ChainView, type ChapterN, type DiveN, type DiveView, type FileChange, type ItemContent, type ItemId, type ItemView, type SectionId, type Shot, type StoredImage, type ThreadN } from "../../src/core/types";
import { IN_FILE_ROWS, pageOf, plainHeading, PLACE } from "../../src/renderer/sections";

const ITEM = "order-save-banner" as ItemId;
const image = (name: string): StoredImage => ({ blob: "0".repeat(64) as BlobHash, name });
const shot = (label: string): Shot<StoredImage> => ({ label, before: image("before.png"), after: image("after.png"), same: false, note: null });
const change = (path: string, added: number, removed: number): FileChange => ({ path, added, removed, status: "modified", binary: false, from: null });
const excerpt = (file: string) => ({ file, caption: "The catch block.", before: "reset();", after: "setFailure(error);" });
const test = (file: string) => ({ file, name: "keeps the form", kind: "unit", proves: "The fields stay.", mutation: null });
const steps = { setup: "npm run dev", do: ["Open Orders.", "Press Save."], see: "A banner above Save." };

/** An item with nothing optional in it, and whatever `content` and `fields` add. Every file it names reads as changed. */
const view = (content: Partial<ItemContent<StoredImage>> = {}, fields: Partial<ItemView> = {}): ItemView => {
  const files = content.files ?? [];
  return {
    id: ITEM,
    content: {
      chapter: 1 as ChapterN,
      title: "A failed save shows on the order form",
      visible: false,
      ruling: "not-ruled",
      partly: false,
      summary: "The form keeps what you typed.",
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
      why: "A toast is gone in four seconds.",
      steps: null,
      evidenceLead: null,
      noEvidence: null,
      fileNotes: {},
      sections: [],
      files,
      ...content,
    },
    revision: { n: 1, at: "2026-01-01T00:00:00.000Z", thread: null, note: null },
    history: [],
    approval: { state: "none" },
    freshness: "current",
    status: "none",
    files: files.map((path) => ({ path, change: change(path, 10, 2) })),
    threads: [],
    dives: [],
    lastDive: null,
    chains: [],
    changedFor: [],
    ...fields,
  };
};

const T0 = "2026-01-01T00:00:00.000Z";
const landed = (n: number, section: SectionId, parent: number | null = null): DiveView => ({
  n: n as DiveN,
  section,
  parent: parent as DiveN | null,
  quote: "keeps the form",
  diff: null,
  againOf: null,
  link: null,
  createdAt: T0,
  state: "landed",
  topic: "What keeps the form",
  answer: "The catch block no longer calls reset.",
  detail: null,
  snippets: [],
  stale: false,
  landedAt: T0,
});
const asking = (n: number, section: SectionId): DiveView => ({
  n: n as DiveN,
  section,
  parent: null,
  quote: "keeps the form",
  diff: null,
  againOf: null,
  link: null,
  createdAt: T0,
  state: "open",
  phase: { kind: "asked", question: { seq: 1, number: 1, text: "Which failure do you mean?", options: [] }, busy: false },
  turns: [{ kind: "question", seq: 1, number: 1, text: "Which failure do you mean?", options: [] }],
  since: T0,
});
const chain = (n: number, anchor: ChainAnchor): ChainView => ({ n: n as ChainN, anchor, state: "open", entries: [], round: null, ask: null, discuss: { kind: "none" }, createdAt: T0, alsoChanged: [] });
const on = (section: SectionId): ChainAnchor => ({ kind: "section", item: ITEM, section, quote: "keeps the form" });

const FILES = ["src/orders/OrderForm.tsx", "src/orders/OrderForm.test.tsx", "src/orders/saveFailure.ts"];

describe("pageOf: the evidence", () => {
  it("draws an old item with no why and no evidence fields from what it has", () => {
    const page = pageOf(view({ why: null, shots: [shot("The banner.")], files: ["src/orders/OrderForm.tsx"] }), false);
    expect(page.why).toBeNull();
    expect(page.evidence).toMatchObject({ meta: "2 pictures · 1 file", none: null, parts: ["pictures", "files"], open: null, steps: null });
    expect(page.evidence.files).toEqual([{ path: "src/orders/OrderForm.tsx", change: change("src/orders/OrderForm.tsx", 10, 2), listed: true, note: null, shownBy: null, excerpts: [], tests: [] }]);
  });

  it("says why nothing shows an item that has none of the four kinds, and keeps its file rows", () => {
    const page = pageOf(view({ noEvidence: "The harness can't fail a request.", files: ["src/pages/Dashboard.tsx"] }), false);
    expect(page.evidence).toMatchObject({ none: "The harness can't fail a request.", parts: ["files"], meta: "1 file", open: null });
    expect(pageOf(view({ files: ["src/pages/Dashboard.tsx"] }), false).evidence.none).toBe("Nothing shows this item.");
  });

  it("puts the lead kind's part first, and opens the row of the lead excerpt or test", () => {
    const all = { shots: [shot("The banner.")], steps, excerpts: [excerpt(FILES[0]!)], tests: [test(FILES[1]!)], files: FILES };
    const lead = (evidenceLead: ItemContent<StoredImage>["evidenceLead"]) => {
      const { evidence } = pageOf(view({ ...all, evidenceLead }), false);
      return [evidence.parts.join(" "), evidence.open];
    };
    expect(lead("shots")).toEqual(["pictures steps files", null]);
    expect(lead("steps")).toEqual(["steps pictures files", null]);
    expect(lead("code")).toEqual(["files pictures steps", FILES[0]]);
    expect(lead("tests")).toEqual(["files pictures steps", FILES[1]]);
    // With no choice, the page leads with the first kind the item has, in the order shots, code, tests and steps.
    expect(lead(null)).toEqual(["pictures steps files", null]);
    expect(pageOf(view({ tests: [test(FILES[1]!)], steps, files: FILES }), false).evidence).toMatchObject({ parts: ["files", "steps"], open: FILES[1] });
  });

  it("follows the first kind the item has when its lead names a kind it no longer has", () => {
    expect(pageOf(view({ evidenceLead: "shots", tests: [test(FILES[1]!)], files: FILES }), false).evidence).toMatchObject({ parts: ["files"], open: FILES[1] });
    // Code named and gone, with pictures and steps: the pictures lead, and no row starts open.
    expect(pageOf(view({ evidenceLead: "code", steps, shots: [shot("The banner.")], files: FILES }), false).evidence).toMatchObject({ parts: ["pictures", "steps", "files"], open: null });
    // Steps named and gone: the first kind the item has leads.
    expect(pageOf(view({ evidenceLead: "steps", tests: [test(FILES[1]!)], shots: [shot("The banner.")], files: FILES }), false).evidence).toMatchObject({ parts: ["pictures", "files"], open: null });
    expect(pageOf(view({ evidenceLead: "steps", excerpts: [excerpt(FILES[0]!)], files: FILES }), false).evidence).toMatchObject({ parts: ["files"], open: FILES[0] });
  });

  it("says what shows each file, a file no evidence names, and a file only an excerpt names", () => {
    const page = pageOf(
      view({
        excerpts: [excerpt(FILES[0]!), excerpt(FILES[0]!), excerpt("src/orders/Banner.tsx")],
        tests: [test(FILES[0]!), test(FILES[1]!)],
        fileNotes: { [FILES[2]!]: "The function that words the banner." },
        files: FILES,
      }),
      false,
    );
    expect(page.evidence.files.map((row) => [row.path, row.listed, row.shownBy, row.note, row.excerpts.length, row.tests.length])).toEqual([
      [FILES[0], true, "2 excerpts and a test", null, 2, 1],
      [FILES[1], true, "a test", null, 0, 1],
      [FILES[2], true, null, "The function that words the banner.", 0, 0],
      ["src/orders/Banner.tsx", false, "an excerpt", null, 1, 0],
    ]);
    expect(page.evidence.files[3]?.change).toBeNull();
    expect(IN_FILE_ROWS).toEqual(["excerpts", "tests"]);
  });

  it("gives a listed file the review's diff no longer changes no line counts", () => {
    const page = pageOf(view({ files: FILES }, { files: [{ path: FILES[0]!, change: change(FILES[0]!, 3, 1) }, { path: FILES[1]!, change: null }, { path: FILES[2]!, change: null }] }), false);
    expect(page.evidence.files.map((row) => [row.path, row.listed, row.change?.added ?? null])).toEqual([
      [FILES[0], true, 3],
      [FILES[1], true, null],
      [FILES[2], true, null],
    ]);
  });

  it("counts the pictures by the sides they have, and the steps", () => {
    const half = { ...shot("New screen."), before: null };
    const none = { ...shot("Lost."), before: null, after: null };
    expect(pageOf(view({ shots: [shot("The banner."), half, none], steps, tests: [test(FILES[1]!)], files: FILES }), false).evidence.meta).toBe("3 pictures · 2 steps · 1 test · 3 files");
    expect(pageOf(view({ shots: [none], files: FILES }), false).evidence.meta).toBe("3 files");
  });

  it("draws pictures for the reason an item with other evidence has none, and the more pictures for a dive in them", () => {
    expect(pageOf(view({ noShots: "Motion shows nothing in a still.", steps }), false).evidence).toMatchObject({ parts: ["steps", "pictures"], first: null, reason: "Motion shows nothing in a still.", showMore: false });
    expect(pageOf(view({ shots: [shot("The banner.")] }, { dives: [landed(1, "shots")] }), false).evidence).toMatchObject({ parts: ["pictures"], more: [], showMore: true });
  });

  it("says once that nothing shows an item, with no Pictures part for its reason unless a dive sits in the pictures", () => {
    const bare = { noEvidence: "The harness can't fail a request.", noShots: "Nothing on screen changes.", files: FILES };
    expect(pageOf(view(bare), false).evidence).toMatchObject({ none: "The harness can't fail a request.", parts: ["files"] });
    expect(pageOf(view(bare, { dives: [landed(1, "shot")] }), false).evidence).toMatchObject({ none: "The harness can't fail a request.", parts: ["pictures", "files"], reason: "Nothing on screen changes." });
    expect(pageOf(view(bare, { dives: [landed(1, "shots")] }), false).evidence.parts).toEqual(["pictures", "files"]);
  });

  it("keeps a part alive for its dive alone", () => {
    expect(pageOf(view({}, { dives: [landed(1, "steps")] }), false).evidence.parts).toEqual(["steps"]);
    expect(pageOf(view({}, { dives: [landed(1, "tests")] }), false).evidence.parts).toEqual(["files"]);
    expect(pageOf(view({}, { dives: [landed(1, "excerpts")] }), false).evidence.parts).toEqual(["files"]);
    expect(pageOf(view({}, { dives: [landed(1, "files")] }), false).evidence.parts).toEqual(["files"]);
    expect(pageOf(view({}, { dives: [landed(1, "shot")] }), false).evidence.parts).toEqual(["pictures"]);
  });

  it("draws the blocks every item has for a dive in them on an item with nothing for them", () => {
    const page = pageOf(view({ why: null }, { dives: [landed(1, "evidence"), landed(2, "why")] }), false);
    expect(page.why).toBeNull();
    expect(page.evidence).toMatchObject({ none: "Nothing shows this item.", parts: [] });
    expect(page.gone).toEqual([]);
  });
});

describe("pageOf: Needs you and Also on file", () => {
  it("keeps writer questions in Comments in the pane workspace, including after Finish", () => {
    const open = ["Keep the old `xls` format?", "Is a notice required?"];
    const response: ChainView = {
      ...chain(1, { kind: "section", section: "needs", item: ITEM, quote: "Keep the old xls format?" }),
      entries: [{ kind: "request", seq: 1, at: T0, text: "Yes, for saved reports.", round: null }],
    };
    const item = view({ open }, { chains: [response] });
    for (const settled of [false, true]) {
      const page = pageOf(item, settled, true);
      expect(page.comments).toBe(true);
      expect(page.gone).toEqual([]);
      expect(page.outline.filter(row => row.target.includes("needs") || row.target === "[data-comments]"))
        .toEqual([{ label: "Comments · 3", target: "[data-comments]" }]);
    }
    expect(pageOf(view({ open }), true, true).comments).toBe(true);
    expect(pageOf(view(), true, true).comments).toBe(false);
  });

  it("draws Needs you for the item's questions, or a dive in it", () => {
    expect(pageOf(view({ open: ["Should the banner say to try again?"] }), false).needs).toEqual(["Should the banner say to try again?"]);
    expect(pageOf(view(), false).needs).toBeNull();
    expect(pageOf(view({}, { dives: [landed(1, "needs")] }), false).needs).toEqual([]);
  });

  it("lists every row of an item that has everything, in order, each with its preview", () => {
    const full = view(
      {
        history: "The first version kept the toast.",
        quotes: [
          { question: "Where should a failed save say so?", answer: "On the form.", date: "2026-11-03", source: "docs/decisions.md" },
          { question: "A failed save never clears the form.", answer: null, date: null, source: null },
        ],
        notRuled: ["The banner's wording.", "Dropping the toast."],
        pros: ["What you typed survives.", "One function words every failure."],
        cons: ["No end-to-end test fails a save.", "A failure with no reason says no why.", "An export has no caller left."],
        arch: { caption: "The form keeps the `failure` and draws it.", before: { kind: "text", src: "form -> toast" }, after: { kind: "text", src: "form -> banner" } },
      },
      { history: [{ n: 1, at: T0, thread: null, note: null }] },
    );
    expect(pageOf(full, false).onFile).toEqual([
      { id: "risk", heading: "What it costs", preview: "3 costs", empty: false, asking: false, dives: true },
      { id: "weigh", heading: "What speaks for it", preview: "2 reasons", empty: false, asking: false, dives: true },
      { id: "ruling", heading: "What you ruled", preview: "2 quotes · 2 decided without a ruling", empty: false, asking: false, dives: true },
      { id: "history", heading: "How it got here", preview: "The first version kept the toast. · 1 earlier version", empty: false, asking: false, dives: true },
      { id: "arch", heading: "How it fits together", preview: "The form keeps the failure and draws it.", empty: false, asking: false, dives: true },
    ]);
  });

  it("leaves out every row of an item with nothing for them, and a diagram with nothing to draw", () => {
    expect(pageOf(view({ arch: { caption: null, before: null, after: null } }), false).onFile).toEqual([]);
  });

  it("keeps a row for a dive in how it got here or how it fits together on an item with nothing for them", () => {
    expect(pageOf(view({}, { dives: [landed(1, "history"), asking(2, "arch")] }), false).onFile).toEqual([
      { id: "history", heading: "How it got here", preview: "1 dive", empty: true, asking: false, dives: true },
      { id: "arch", heading: "How it fits together", preview: "1 dive · 1 waiting on you", empty: true, asking: true, dives: true },
    ]);
  });

  it("draws the rows of Also on file in the order of FOLD_SECTIONS, which are the sections PLACE puts on file", () => {
    expect(SECTION_IDS.filter((id) => PLACE[id] === "on file")).toEqual([...FOLD_SECTIONS]);
  });

  it("keeps a row the item gives nothing for while a dive or a comment is in it, and counts them", () => {
    const page = pageOf(view({ cons: ["No end-to-end test fails a save."] }, { dives: [landed(1, "risk"), landed(2, "risk", 1), asking(3, "ruling")], chains: [chain(1, on("weigh")), chain(2, on("risk"))] }), false);
    expect(page.onFile).toEqual([
      { id: "risk", heading: "What it costs", preview: "1 cost · 2 dives · 1 comment", empty: false, asking: false, dives: true },
      { id: "weigh", heading: "What speaks for it", preview: "1 comment", empty: true, asking: false, dives: true },
      { id: "ruling", heading: "What you ruled", preview: "1 dive · 1 waiting on you", empty: true, asking: true, dives: true },
    ]);
  });

  it("keeps no evidence part alive for a comment, so the comment shows at the top of Comments", () => {
    const page = pageOf(view({}, { chains: [chain(1, on("shot")), chain(2, on("steps"))] }), false);
    expect(page.evidence.parts).toEqual([]);
    expect(page.gone).toEqual([1, 2]);
  });
});

describe("pageOf: the chains whose section is gone", () => {
  const fromDiff = (n: number): ChainView => chain(n, { kind: "diff", item: ITEM, diff: { file: FILES[0]!, side: "new", line: 1 }, quote: "keeps the form" } as unknown as ChainAnchor);

  it("finds a chain gone only when the page draws none of its section", () => {
    const item = view(
      { shots: [shot("The banner.")], files: FILES, excerpts: [excerpt(FILES[0]!)] },
      { chains: [chain(1, on("needs")), chain(2, on("shots")), chain(3, on("shot")), chain(4, on("excerpts")), chain(5, on("tests")), chain(6, on("risk")), chain(7, { kind: "item", item: ITEM }), fromDiff(8)] },
    );
    // Needs you is gone with no question, and the more pictures with one pair. A comment keeps its row of Also on file.
    expect(pageOf(item, false).gone).toEqual([1, 2]);
  });

  it("finds the excerpts, the tests, the files and the diff gone with the files' part", () => {
    const item = view({}, { chains: [chain(1, on("excerpts")), chain(2, on("tests")), chain(3, on("files")), fromDiff(4), chain(5, on("summary")), chain(6, on("why")), chain(7, on("evidence"))] });
    expect(pageOf(item, false).gone).toEqual([1, 2, 3, 4]);
  });

  it("draws Comments on a settled review for a gone chain, and lists it in the outline", () => {
    const settled = pageOf(view({}, { chains: [chain(1, on("needs"))] }), true);
    expect([settled.gone, settled.comments, settled.outline.at(-1)?.label]).toEqual([[1], true, "Comments"]);
    const none = pageOf(view({}, { chains: [chain(1, on("summary"))] }), true);
    expect([none.gone, none.comments, none.outline.at(-1)?.label]).toEqual([[], false, "Also on file"]);
  });
});

describe("pageOf: the outline", () => {
  const targets = (item: ItemView, settled = false) => pageOf(item, settled).outline.map((entry) => entry.label);

  it("names the three blocks every item has, then Also on file and Comments", () => {
    expect(targets(view())).toEqual(["What it does", "Why", "Evidence", "Also on file", "Comments"]);
    expect(pageOf(view(), false).outline[0]).toEqual({ target: '[data-section="summary"]', label: "What it does" });
  });

  it("adds Needs you and Threads when the item has them", () => {
    const thread = { n: 1 as ThreadN } as ItemView["threads"][number];
    expect(targets(view({ open: ["Should it say to try again?"], pros: ["It keeps what you typed."] }, { threads: [thread] }))).toEqual(["What it does", "Why", "Evidence", "Needs you", "Also on file", "Comments", "Threads"]);
  });

  it("leaves out Comments on a settled review with no comment about the whole item", () => {
    expect(targets(view(), true)).toEqual(["What it does", "Why", "Evidence", "Also on file"]);
    expect(targets(view({}, { chains: [chain(1, { kind: "item", item: ITEM })] }), true)).toEqual(["What it does", "Why", "Evidence", "Also on file", "Comments"]);
  });

  it("counts the entries of the conversation about the whole item in Comments, and not those on a selection", () => {
    const said = (seq: number): ChainView["entries"][number] => ({ kind: "request", seq, text: "Say why.", round: null, at: T0 });
    const whole = { ...chain(1, { kind: "item", item: ITEM }), entries: [said(1), said(2)] };
    const other = { ...chain(2, { kind: "item", item: ITEM }), entries: [said(1)] };
    const onWords = { ...chain(3, on("summary")), entries: [said(1)] };
    expect(targets(view({}, { chains: [whole, other, onWords] })).at(-1)).toBe("Comments · 3");
  });
});

describe("pageOf: the sections the agent added", () => {
  const FIELDS: Partial<ItemContent<StoredImage>> = {
    history: "The first version kept the toast.",
    quotes: [{ question: "Where should a failed save say so?", answer: "On the form.", date: "2026-11-03", source: "docs/decisions.md" }],
    cons: ["No end-to-end test fails a save.", "A failure with no reason says no why.", "An export has no caller left."],
    arch: { caption: "The form keeps the failure.", before: null, after: { kind: "text", src: "form -> banner" } },
  };
  const own: ItemContent<StoredImage>["sections"] = [
    { type: "BeforeAfter", key: "change", title: "On screen", before: "A toast.", after: "A banner." },
    { type: "Table", key: "statuses", title: "What each status says", columns: ["Status", "Says"], rows: [["401", "Signed out."]] },
    { type: "Points", key: "left-out", title: "Left out", points: ["403."] },
  ];
  const ids = (item: ItemView) => pageOf(item, false).added.map((added) => [added.id, added.heading]);
  const rows = (item: ItemView) => pageOf(item, false).onFile.map((fold) => [fold.id, fold.heading, fold.preview, fold.dives]);

  it("gives each type its id and heading, in the agent's order: a field's own id, or page: and the key with the title", () => {
    expect(ids(view({ ...FIELDS, sections: own }))).toEqual([
      ["page:change", "On screen"],
      ["page:statuses", "What each status says"],
      ["page:left-out", "Left out"],
    ]);
    const fromFields = view({
      ...FIELDS,
      sections: [
        { type: "Note", key: "where", title: "Where the words live", text: "In `errors.ts`." },
        { type: "History", key: "route" },
        { type: "Diagram", key: "fit" },
      ],
    });
    expect(ids(fromFields)).toEqual([
      ["page:where", "Where the words live"],
      ["history", "How it got here"],
      ["arch", "How it fits together"],
    ]);
    expect(ids(view({ ...FIELDS, sections: [{ type: "Ruling", key: "ruled" }, { type: "Costs", key: "costs", cons: null }] }))).toEqual([
      ["ruling", "What you ruled"],
      ["risk", "What it costs"],
    ]);
  });

  it("takes the row of each field a section draws on out of Also on file, and leaves the others", () => {
    expect(rows(view(FIELDS))).toEqual([
      ["risk", "What it costs", "3 costs", true],
      ["ruling", "What you ruled", "1 quote", true],
      ["history", "How it got here", "The first version kept the toast.", true],
      ["arch", "How it fits together", "The form keeps the failure.", true],
    ]);
    expect(rows(view({ ...FIELDS, sections: [{ type: "History", key: "route" }, { type: "Diagram", key: "fit" }] }))).toEqual([
      ["risk", "What it costs", "3 costs", true],
      ["ruling", "What you ruled", "1 quote", true],
    ]);
    expect(rows(view({ ...FIELDS, sections: [{ type: "Ruling", key: "ruled" }, { type: "Costs", key: "costs", cons: null }] }))).toEqual([
      ["history", "How it got here", "The first version kept the toast.", true],
      ["arch", "How it fits together", "The form keeps the failure.", true],
    ]);
    // A type with words of its own takes no row.
    expect(rows(view({ ...FIELDS, sections: own }))).toEqual(rows(view(FIELDS)));
  });

  it("shows the costs a Costs section names, and leaves the rest on file as Other costs, so no cost is drawn twice", () => {
    const named = pageOf(view({ ...FIELDS, sections: [{ type: "Costs", key: "costs", cons: [2, 0] }] }), false);
    expect(named.costs).toEqual({ shown: [2, 0], onFile: [1] });
    expect(named.onFile[0]).toEqual({ id: "risk", heading: "Other costs", preview: "1 cost", empty: false, asking: false, dives: false });
    expect(pageOf(view({ ...FIELDS, sections: [{ type: "Costs", key: "costs", cons: null }] }), false).costs).toEqual({ shown: [0, 1, 2], onFile: [] });
    expect(pageOf(view({ ...FIELDS, sections: [{ type: "Costs", key: "costs", cons: [0, 1, 2] }] }), false).onFile.map((fold) => fold.id)).toEqual(["ruling", "history", "arch"]);
    expect(pageOf(view(FIELDS), false).costs).toEqual({ shown: [], onFile: [0, 1, 2] });
  });

  it("keeps a chain and a dive on a field's id by the section that draws it, and gives them back to the row when the section goes", () => {
    const fields = { chains: [chain(1, on("ruling")), chain(2, on("risk")), chain(3, on("history")), chain(4, on("arch"))], dives: [landed(1, "ruling"), landed(2, "risk")] };
    const drawn = pageOf(view({ ...FIELDS, sections: [{ type: "Ruling", key: "ruled" }, { type: "Costs", key: "costs", cons: [0] }, { type: "History", key: "route" }] }, fields), false);
    expect([drawn.gone, drawn.goneDives]).toEqual([[], []]);
    // The row of other costs draws none of the dives on the costs, which the Costs section draws.
    expect(drawn.onFile.map((fold) => [fold.id, fold.preview, fold.dives])).toEqual([
      ["risk", "2 costs", false],
      ["arch", "The form keeps the failure. · 1 comment", true],
    ]);
    const removed = pageOf(view(FIELDS, fields), false);
    expect([removed.gone, removed.goneDives]).toEqual([[], []]);
    expect(removed.onFile.map((fold) => [fold.id, fold.preview])).toEqual([
      ["risk", "3 costs · 1 dive · 1 comment"],
      ["ruling", "1 quote · 1 dive · 1 comment"],
      ["history", "The first version kept the toast. · 1 comment"],
      ["arch", "The form keeps the failure. · 1 comment"],
    ]);
  });

  it("keeps a section's chains and dives while its key stays, and finds them gone once the agent removes it", () => {
    const fields = { chains: [chain(1, on("page:change")), chain(2, on("page:left-out"))], dives: [landed(1, "page:change")] };
    const kept = pageOf(view({ sections: own }, fields), true);
    expect([kept.gone, kept.goneDives, kept.comments]).toEqual([[], [], false]);
    const rewritten = pageOf(view({ sections: [{ type: "BeforeAfter", key: "change", title: "On screen", before: "A toast, for four seconds.", after: "A banner." }] }, fields), true);
    expect([rewritten.gone, rewritten.goneDives]).toEqual([[2], []]);
    const removed = pageOf(view({}, fields), true);
    expect([removed.gone, removed.goneDives, removed.comments, removed.outline.at(-1)?.label]).toEqual([[1, 2], ["page:change"], true, "Comments"]);
  });

  it("finds a section's chains and dives gone once the agent renames its key, and keeps none of them under the new key", () => {
    const fields = { chains: [chain(1, on("page:change"))], dives: [landed(1, "page:change")] };
    const renamed = pageOf(view({ sections: [{ type: "BeforeAfter", key: "on-screen", title: "On screen", before: "A toast.", after: "A banner." }] }, fields), false);
    expect(renamed.added.map((added) => added.id)).toEqual(["page:on-screen"]);
    expect([renamed.gone, renamed.goneDives]).toEqual([[1], ["page:change"]]);
  });

  it("keeps every fixed id an item could store drawn or gone, whichever sections the agent added", () => {
    const every = SECTION_IDS.map((id, i) => chain(i + 1, on(id)));
    const variants: readonly ItemContent<StoredImage>["sections"][] = [[], own, [{ type: "Ruling", key: "ruled" }, { type: "Costs", key: "costs", cons: [1] }, { type: "Diagram", key: "fit" }], [{ type: "History", key: "route" }, { type: "Costs", key: "costs", cons: null }]];
    // With the evidence and a question too, Needs you and every part of Evidence are drawn, so the sweep can fail for them.
    const evidence: Partial<ItemContent<StoredImage>> = { open: ["Should it say to try again?"], shots: [shot("The banner."), shot("The form after.")], steps, files: FILES, excerpts: [excerpt(FILES[0]!)], tests: [test(FILES[1]!)] };
    const seen = new Map<SectionId, Set<boolean>>();
    for (const sections of variants) {
      for (const more of [{}, evidence]) {
        const page = pageOf(view({ ...FIELDS, ...more, sections }, { chains: every }), false);
        const parts = page.evidence.parts;
        const drawn = new Set<SectionId>([
          "summary",
          "why",
          "evidence",
          ...page.added.map((added) => added.id),
          ...page.onFile.map((fold) => fold.id),
          ...(page.needs === null ? [] : (["needs"] as const)),
          ...(parts.includes("pictures") ? (["shot"] as const) : []),
          ...(parts.includes("pictures") && page.evidence.showMore ? (["shots"] as const) : []),
          ...(parts.includes("steps") ? (["steps"] as const) : []),
          ...(parts.includes("files") ? (["files", ...IN_FILE_ROWS] as const) : []),
        ]);
        for (const [i, id] of SECTION_IDS.entries()) {
          expect(drawn.has(id) !== page.gone.includes((i + 1) as ChainN), `${id} with ${sections.map((s) => s.type).join(", ")}`).toBe(true);
          seen.set(id, (seen.get(id) ?? new Set()).add(drawn.has(id)));
        }
      }
    }
    for (const id of ["needs", "shot", "shots", "steps", "files"] as const) expect([id, [...(seen.get(id) ?? [])].sort()]).toEqual([id, [false, true]]);
  });

  it("lists each added section in the outline by its title, after Needs you and before Also on file", () => {
    const page = pageOf(view({ ...FIELDS, open: ["Why?"], sections: [own[0]!, { type: "Costs", key: "costs", cons: [0] }, { type: "Note", key: "where", title: "Where `errors.ts` sits", text: "Here." }] }), false);
    expect(page.outline.map((entry) => entry.label)).toEqual(["What it does", "Why", "Evidence", "Needs you", "On screen", "What it costs", "Where errors.ts sits", "Also on file", "Comments"]);
    expect(page.outline.slice(4, 7).map((entry) => entry.target)).toEqual(['[data-section="page:change"]', '[data-section="risk"]', '[data-section="page:where"]']);
  });

  it("names an added section in plain text without the backticks of a code span in its title, as a sentence or a notice says it", () => {
    const sections: ItemContent<StoredImage>["sections"] = [{ type: "Note", key: "where", title: "Where `errors.ts` sits", text: "Here." }];
    expect(pageOf(view({ sections }), false).added[0]?.heading).toBe("Where `errors.ts` sits");
    expect(plainHeading("page:where", sections)).toBe("Where errors.ts sits");
    expect(plainHeading("page:gone", sections)).toBe("a section the agent added");
    expect(plainHeading("risk", sections)).toBe("What it costs");
  });
});
