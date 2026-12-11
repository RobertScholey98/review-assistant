import { describe, expect, it } from "vitest";
import type { BlobHash, ChainAnchor, ChainN, ChainView, ChapterN, DiveN, DiveView, FileChange, ItemContent, ItemId, ItemView, SectionId, Shot, StoredImage, ThreadN } from "../../src/core/types";
import { pageOf } from "../../src/renderer/sections";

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
    expect(page.evidence).toMatchObject({ lead: "shots", meta: "2 pictures · 1 file", none: null, parts: ["pictures", "files"], open: null, steps: null });
    expect(page.evidence.files).toEqual([{ path: "src/orders/OrderForm.tsx", change: change("src/orders/OrderForm.tsx", 10, 2), listed: true, note: null, shownBy: null, excerpts: [], tests: [] }]);
  });

  it("says why nothing shows an item that has none of the four kinds, and keeps its file rows", () => {
    const page = pageOf(view({ noEvidence: "The harness can't fail a request.", files: ["src/pages/Dashboard.tsx"] }), false);
    expect(page.evidence).toMatchObject({ lead: null, none: "The harness can't fail a request.", parts: ["files"], meta: "1 file", open: null });
    expect(pageOf(view({ files: ["src/pages/Dashboard.tsx"] }), false).evidence.none).toBe("Nothing shows this item.");
  });

  it("puts the lead kind's part first, and opens the row of the lead excerpt or test", () => {
    const all = { shots: [shot("The banner.")], steps, excerpts: [excerpt(FILES[0]!)], tests: [test(FILES[1]!)], files: FILES };
    const lead = (evidenceLead: ItemContent<StoredImage>["evidenceLead"]) => {
      const { evidence } = pageOf(view({ ...all, evidenceLead }), false);
      return [evidence.lead, evidence.parts.join(" "), evidence.open];
    };
    expect(lead("shots")).toEqual(["shots", "pictures steps files", null]);
    expect(lead("steps")).toEqual(["steps", "steps pictures files", null]);
    expect(lead("code")).toEqual(["code", "files pictures steps", FILES[0]]);
    expect(lead("tests")).toEqual(["tests", "files pictures steps", FILES[1]]);
    // With no choice, the page leads with the first kind the item has, in the order shots, code, tests and steps.
    expect(lead(null)).toEqual(["shots", "pictures steps files", null]);
    expect(pageOf(view({ tests: [test(FILES[1]!)], steps, files: FILES }), false).evidence).toMatchObject({ lead: "tests", parts: ["files", "steps"], open: FILES[1] });
  });

  it("follows the first kind the item has when its lead names a kind it no longer has", () => {
    expect(pageOf(view({ evidenceLead: "shots", tests: [test(FILES[1]!)], files: FILES }), false).evidence).toMatchObject({ lead: "tests", open: FILES[1] });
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
    expect(page.evidence.holds).toEqual(["excerpts", "tests"]);
  });

  it("counts the pictures by the sides they have, and the steps", () => {
    const half = { ...shot("New screen."), before: null };
    expect(pageOf(view({ shots: [shot("The banner."), half], steps, tests: [test(FILES[1]!)], files: FILES }), false).evidence.meta).toBe("3 pictures · 2 steps · 1 test · 3 files");
  });

  it("draws pictures for the reason an item has none, and the more pictures for a dive in them", () => {
    expect(pageOf(view({ noShots: "Motion shows nothing in a still." }), false).evidence).toMatchObject({ parts: ["pictures"], first: null, reason: "Motion shows nothing in a still.", showMore: false });
    expect(pageOf(view({ shots: [shot("The banner.")] }, { dives: [landed(1, "shots")] }), false).evidence).toMatchObject({ parts: ["pictures"], more: [], showMore: true });
  });

  it("keeps a part alive for its dive alone", () => {
    expect(pageOf(view({}, { dives: [landed(1, "steps")] }), false).evidence.parts).toEqual(["steps"]);
    expect(pageOf(view({}, { dives: [landed(1, "tests")] }), false).evidence.parts).toEqual(["files"]);
    expect(pageOf(view({}, { dives: [landed(1, "shot")] }), false).evidence.parts).toEqual(["pictures"]);
  });
});

describe("pageOf: Needs you and Also on file", () => {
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
      { id: "risk", heading: "What it costs", preview: "3 costs", empty: false, asking: false },
      { id: "weigh", heading: "What speaks for it", preview: "2 reasons", empty: false, asking: false },
      { id: "ruling", heading: "What you ruled", preview: "2 quotes · 2 decided without a ruling", empty: false, asking: false },
      { id: "history", heading: "How it got here", preview: "The first version kept the toast. · 1 earlier version", empty: false, asking: false },
      { id: "arch", heading: "How it fits together", preview: "The form keeps the failure and draws it.", empty: false, asking: false },
    ]);
  });

  it("leaves out every row of an item with nothing for them, and a diagram with nothing to draw", () => {
    expect(pageOf(view({ arch: { caption: null, before: null, after: null } }), false).onFile).toEqual([]);
  });

  it("keeps a row the item gives nothing for while a dive or a comment is in it, and counts them", () => {
    const page = pageOf(view({ cons: ["No end-to-end test fails a save."] }, { dives: [landed(1, "risk"), landed(2, "risk", 1), asking(3, "ruling")], chains: [chain(1, on("weigh")), chain(2, on("risk"))] }), false);
    expect(page.onFile).toEqual([
      { id: "risk", heading: "What it costs", preview: "1 cost · 2 dives · 1 comment", empty: false, asking: false },
      { id: "weigh", heading: "What speaks for it", preview: "1 comment", empty: true, asking: false },
      { id: "ruling", heading: "What you ruled", preview: "1 dive · 1 waiting on you", empty: true, asking: true },
    ]);
  });

  it("keeps no evidence part alive for a comment, so the comment shows at the top of Comments", () => {
    const page = pageOf(view({}, { chains: [chain(1, on("shot")), chain(2, on("steps"))] }), false);
    expect(page.evidence.parts).toEqual([]);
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
});
