import { describe, expect, it } from "vitest";
import type { BlobHash, ChapterN, FileChange, ItemContent, ItemId, ItemView, Shot, StoredImage } from "../../src/core/types";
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
  draft: "",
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
      { id: "ruling", heading: "What you ruled", preview: "2 quotes · 2 decided without a ruling" },
      { id: "shots", heading: "Before and after", preview: "2 more pairs" },
      { id: "arch", heading: "How it fits together", preview: "The form keeps the failure and draws it." },
      { id: "excerpts", heading: "The code", preview: "3 excerpts in 2 files" },
      { id: "weigh", heading: "For and against", preview: "2 for · 3 against" },
      { id: "tests", heading: "Tests", preview: "2 tests · 1 checked by mutation" },
      { id: "files", heading: "Files", preview: "4 files · +1,120 −30" },
      { id: "history", heading: "How it got here", preview: "The first version kept the toast." },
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
