import { describe, expect, it } from "vitest";
import type { BlobHash, ChapterN, DiveN, DiveView, FileChange, ItemContent, ItemId, ItemView, SectionId, Shot, StoredImage } from "../../src/core/types";
import { foldsOf, riskOf, skimShot } from "../../src/renderer/sections";

const image = (name: string): StoredImage => ({ blob: "0".repeat(64) as BlobHash, name });
const shot = (label: string): Shot<StoredImage> => ({ label, before: image("before.png"), after: image("after.png"), same: false, note: null });
const change = (path: string, added: number, removed: number): FileChange => ({ path, added, removed, status: "modified", binary: false, from: null });

/** An item with nothing optional in it, and whatever `content` and `fields` add. */
const view = (content: Partial<ItemContent<StoredImage>> = {}, fields: Partial<ItemView> = {}): ItemView => ({
  id: "order-save-banner" as ItemId,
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
    why: null,
    steps: null,
    evidenceLead: null,
    noEvidence: null,
    fileNotes: {},
    sections: [],
    files: [],
    ...content,
  },
  revision: { n: 1, at: "2026-01-01T00:00:00.000Z", thread: null, note: null },
  history: [],
  approval: { state: "none" },
  freshness: "current",
  status: "none",
  files: [],
  threads: [],
  dives: [],
  lastDive: null,
  chains: [],
  changedFor: [],
  ...fields,
});

describe("foldsOf", () => {
  it("lists all eight folds of an item that has everything, in page order, each with its preview", () => {
    const full = view(
      {
        ruling: "ruled",
        history: "The first version kept the toast.",
        quotes: [
          { question: "Where should a failed save say so?", answer: "On the form.", date: "2026-11-03", source: "docs/decisions.md" },
          { question: "A failed save never clears the form.", answer: null, date: null, source: null },
        ],
        notRuled: ["The banner's wording.", "Dropping the toast."],
        pros: ["What you typed survives.", "One function words every failure."],
        cons: ["No end-to-end test fails a save.", "A failure with no reason says no why.", "An export has no caller left."],
        open: ["Should the banner say to try again?"],
        excerpts: [
          { file: "src/orders/OrderForm.tsx", caption: "The catch block.", before: "reset();", after: "setFailure(error);" },
          { file: "src/orders/OrderForm.tsx", caption: "The banner.", before: null, after: "<Banner />" },
          { file: "src/orders/saveFailure.ts", caption: "The words.", before: null, after: "return reason;" },
        ],
        tests: [
          { file: "src/orders/OrderForm.test.tsx", name: "keeps the form", kind: "unit", proves: "The fields stay.", mutation: "Calling reset() again fails it." },
          { file: "src/orders/OrderForm.test.tsx", name: "lets Save be pressed again", kind: "unit", proves: "Save is enabled.", mutation: null },
        ],
        arch: { caption: "The form keeps the failure and draws it.", before: { kind: "text", src: "form -> toast" }, after: { kind: "text", src: "form -> banner" } },
        shots: [shot("The banner."), shot("The banner in dark."), shot("The form after a second failure.")],
        files: ["src/orders/OrderForm.tsx", "src/orders/OrderForm.test.tsx", "src/orders/saveFailure.ts", "docs/decisions.md"],
      },
      {
        files: [
          { path: "src/orders/OrderForm.tsx", change: change("src/orders/OrderForm.tsx", 1000, 20) },
          { path: "src/orders/OrderForm.test.tsx", change: change("src/orders/OrderForm.test.tsx", 100, 10) },
          { path: "src/orders/saveFailure.ts", change: change("src/orders/saveFailure.ts", 20, 0) },
          { path: "docs/decisions.md", change: null },
        ],
      },
    );
    expect(foldsOf(full)).toEqual([
      { id: "ruling", heading: "What you ruled", preview: "2 quotes · 2 decided without a ruling", empty: false, asking: false },
      { id: "shots", heading: "Before and after", preview: "2 more pairs", empty: false, asking: false },
      { id: "arch", heading: "How it fits together", preview: "The form keeps the failure and draws it.", empty: false, asking: false },
      { id: "excerpts", heading: "The code", preview: "3 excerpts in 2 files", empty: false, asking: false },
      { id: "weigh", heading: "For and against", preview: "2 for · 3 against", empty: false, asking: false },
      { id: "tests", heading: "Tests", preview: "2 tests · 1 checked by mutation", empty: false, asking: false },
      { id: "files", heading: "Files", preview: "4 files · +1,120 −30", empty: false, asking: false },
      { id: "history", heading: "How it got here", preview: "The first version kept the toast.", empty: false, asking: false },
    ]);
  });

  it("leaves out every fold of an item with nothing optional in it", () => {
    expect(foldsOf(view())).toEqual([]);
    // One screenshot pair is the skim layer's, an open question is Needs you's, and a ruling with no words is a tag's.
    expect(foldsOf(view({ ruling: "not-ruled", shots: [shot("The banner.")], open: ["Should it say to try again?"], noShots: "Only one state has a story." }))).toEqual([]);
  });

  it("writes each preview in the singular, and leaves out a part that counts nothing", () => {
    const previews = (content: Partial<ItemContent<StoredImage>>, fields: Partial<ItemView> = {}) => foldsOf(view(content, fields)).map((fold) => [fold.id, fold.preview]);
    expect(previews({ quotes: [{ question: null, answer: "On the form.", date: null, source: null }] })).toEqual([["ruling", "1 quote"]]);
    expect(previews({ notRuled: ["The banner's wording."] })).toEqual([["ruling", "1 decided without a ruling"]]);
    expect(previews({ shots: [shot("The banner."), shot("The banner in dark.")] })).toEqual([["shots", "1 more pair"]]);
    expect(previews({ arch: { caption: null, before: null, after: { kind: "text", src: "form -> banner" } } })).toEqual([["arch", "Before and after diagrams"]]);
    expect(previews({ arch: { caption: null, before: null, after: null } })).toEqual([]);
    expect(previews({ excerpts: [{ file: "src/orders/OrderForm.tsx", caption: "The catch block.", before: null, after: "setFailure(error);" }] })).toEqual([["excerpts", "1 excerpt in 1 file"]]);
    expect(previews({ pros: ["What you typed survives."] })).toEqual([["weigh", "1 for · 0 against"]]);
    expect(previews({ tests: [{ file: "src/orders/OrderForm.test.tsx", name: "keeps the form", kind: null, proves: "The fields stay.", mutation: null }] })).toEqual([["tests", "1 test"]]);
    // Git can't be read, so the file has no change to count.
    expect(previews({ files: ["src/orders/OrderForm.tsx"] }, { files: [{ path: "src/orders/OrderForm.tsx", change: null }] })).toEqual([["files", "1 file"]]);
    expect(previews({ files: ["src/orders/OrderForm.tsx"] }, { files: [{ path: "src/orders/OrderForm.tsx", change: change("src/orders/OrderForm.tsx", 1, 0) }] })).toEqual([["files", "1 file · +1 −0"]]);
  });

  it("takes the backticks off a preview made of an agent's words", () => {
    const item = view({ history: "The first version called `toast()`.", arch: { caption: "`OrderForm` keeps the failure.", before: null, after: { kind: "text", src: "form -> banner" } } });
    expect(foldsOf(item).map((fold) => [fold.id, fold.preview])).toEqual([
      ["arch", "OrderForm keeps the failure."],
      ["history", "The first version called toast()."],
    ]);
  });
});

describe("foldsOf with dives", () => {
  const T0 = "2026-01-01T00:00:00.000Z";
  const common = (n: number, section: SectionId, parent: number | null) => ({ n: n as DiveN, section, parent: parent as DiveN | null, quote: "keeps the form", diff: null, againOf: null, link: null, createdAt: T0 });
  const landed = (n: number, section: SectionId, parent: number | null = null): DiveView => ({
    ...common(n, section, parent),
    state: "landed",
    topic: "What keeps the form",
    answer: "The catch block no longer calls reset.",
    detail: null,
    snippets: [],
    stale: false,
    landedAt: T0,
  });
  const working = (n: number, section: SectionId, parent: number | null = null): DiveView => ({ ...common(n, section, parent), state: "open", phase: { kind: "working", step: "running" }, turns: [], since: T0 });
  const asking = (n: number, section: SectionId, parent: number | null = null): DiveView => ({
    ...common(n, section, parent),
    state: "open",
    phase: { kind: "asked", question: { seq: 1, number: 1, text: "Which failure do you mean?", options: [] }, busy: false },
    turns: [{ kind: "question", seq: 1, number: 1, text: "Which failure do you mean?", options: [] }],
    since: T0,
  });
  const test = { file: "src/orders/OrderForm.test.tsx", name: "keeps the form", kind: "unit", proves: "The fields stay.", mutation: null };

  it("ends a preview with how many dives the section holds", () => {
    expect(foldsOf(view({ tests: [test, test] }, { dives: [landed(1, "tests")] }))).toEqual([{ id: "tests", heading: "Tests", preview: "2 tests · 1 dive", empty: false, asking: false }]);
  });

  it("lists a fold whose only content is a dive, and says it has nothing of its own", () => {
    expect(foldsOf(view({}, { dives: [landed(1, "tests")] }))).toEqual([{ id: "tests", heading: "Tests", preview: "1 dive", empty: true, asking: false }]);
  });

  it("counts the dives nested in a dive, and says how many wait on the user", () => {
    const dives = [landed(1, "tests"), landed(2, "tests", 1), asking(3, "tests", 2), working(4, "tests"), asking(5, "weigh")];
    expect(foldsOf(view({ tests: [test] }, { dives }))).toEqual([
      { id: "weigh", heading: "For and against", preview: "1 dive · 1 waiting on you", empty: true, asking: true },
      { id: "tests", heading: "Tests", preview: "1 test · 4 dives · 1 waiting on you", empty: false, asking: true },
    ]);
  });

  it("gives a dive in the skim layer no fold", () => {
    expect(foldsOf(view({ cons: ["No end-to-end test fails a save."] }, { dives: [landed(1, "risk"), asking(2, "summary")] }))).toEqual([
      { id: "weigh", heading: "For and against", preview: "0 for · 1 against", empty: false, asking: false },
    ]);
  });
});

describe("riskOf", () => {
  it("shows the first two costs, and says how many more the fold holds", () => {
    expect(riskOf(["Costliest.", "Second.", "Third."])).toEqual({ shown: ["Costliest.", "Second."], more: "1 more under For and against" });
    expect(riskOf(["Costliest.", "Second.", "Third.", "Fourth."]).more).toBe("2 more under For and against");
    expect(riskOf(["Costliest.", "Second."])).toEqual({ shown: ["Costliest.", "Second."], more: null });
    expect(riskOf(["Only."])).toEqual({ shown: ["Only."], more: null });
  });
});

describe("skimShot", () => {
  const first = shot("The banner.");

  it("shows the first pair, with the reason there are no more when the item gives one", () => {
    expect(skimShot(view({ shots: [first, shot("The banner in dark.")] }).content)).toEqual({ pair: first, reason: null });
    expect(skimShot(view({ shots: [first], noShots: "Only one state has a story." }).content)).toEqual({ pair: first, reason: "Only one state has a story." });
  });

  it("says why an item has no screenshot, and says so itself for a visible item that gives no reason", () => {
    expect(skimShot(view({ visible: true, noShots: "The harness can't fail a save." }).content)).toEqual({ pair: null, reason: "The harness can't fail a save." });
    expect(skimShot(view({ visible: true }).content)).toEqual({ pair: null, reason: "No screenshot was taken of this item." });
    expect(skimShot(view({ visible: false, noShots: "Nothing a user sees changed." }).content)).toEqual({ pair: null, reason: "Nothing a user sees changed." });
  });

  it("shows nothing for an item under the hood with no screenshot and no reason", () => {
    expect(skimShot(view({ visible: false }).content)).toBeNull();
  });
});
