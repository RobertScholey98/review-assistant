import { describe, expect, it } from "vitest";
import { afterTitle, linesOf, median, rulesOf, screenOf, type Block, type Measures } from "../scripts/lib/reading.mjs";

/** A paragraph laid out as the given lines, each 20 px below the last and 18 px tall. */
const laidOut = (...lines: string[]) => lines.flatMap((line, i) => [...line].map((ch) => ({ ch, top: 100 + i * 20, height: 18 })));

const block = (id: string, y: number, inside: string | null = null): Block => ({ id, heading: id, y, inside });

const measures = (fields: Partial<Measures> = {}): Measures => ({
  blocks: [block("title", 0), block("summary", 60), block("why", 140), block("evidence", 240)],
  view: { height: 860 },
  firstParagraph: { lines: [70, 66, 20] },
  why: { lines: [62, 58] },
  sizes: { "13": 120, "17": 40, "22": 9 },
  sideways: false,
  ...fields,
});

const said = (m: Measures, ...names: Parameters<typeof rulesOf>[1]) => rulesOf(m, names).map((r) => [r.rule, r.holds, r.says]);

describe("linesOf", () => {
  it("splits a paragraph where its characters drop to the next line, and trims each line", () => {
    expect(linesOf(laidOut("The form keeps ", "what you typed."))).toEqual(["The form keeps", "what you typed."]);
  });

  it("keeps a code chip on its line when its padding nudges it down a few pixels", () => {
    const chars = [...laidOut("Calls "), ...[..."get()"].map((ch) => ({ ch, top: 103, height: 20 })), ...laidOut(" once")];
    expect(linesOf(chars)).toEqual(["Calls get() once"]);
  });

  it("gives no lines for no characters", () => {
    expect(linesOf([])).toEqual([]);
  });
});

describe("screenOf", () => {
  const view = { top: 100, bottom: 1000 };

  it("counts the words in view and the words set at each size, rounding sizes to a pixel", () => {
    const texts = [
      { top: 120, bottom: 150, px: 22, words: 9 },
      { top: 160, bottom: 400, px: 14, words: 80 },
      { top: 410, bottom: 430, px: 13.4, words: 5 },
      { top: 990, bottom: 1100, px: 13, words: 30 },
    ];
    expect(screenOf(texts, view)).toEqual({ words: 124, sizes: { "13": 35, "14": 80, "22": 9 } });
  });

  it("leaves out text above the view, below it, and with no height", () => {
    const texts = [
      { top: 0, bottom: 100, px: 13, words: 4 },
      { top: 1000, bottom: 1020, px: 13, words: 4 },
      { top: 300, bottom: 300, px: 13, words: 4 },
    ];
    expect(screenOf(texts, view)).toEqual({ words: 0, sizes: {} });
  });
});

describe("afterTitle", () => {
  it("lists the blocks after the title that no other block holds", () => {
    const blocks = [block("title", 0), block("tags", 40), block("summary", 80), block("shot", 200, "evidence"), block("evidence", 190)];
    expect(afterTitle(blocks).map((b) => b.id)).toEqual(["tags", "summary", "evidence"]);
  });

  it("lists nothing on a page with no title", () => {
    expect(afterTitle([block("summary", 60), block("why", 140)])).toEqual([]);
  });
});

describe("rulesOf", () => {
  it("holds every rule on a page that leads with the what, the why and the evidence", () => {
    expect(said(measures(), "lead", "line", "sizes", "sideways")).toEqual([
      ["lead", true, "summary, why, evidence lead the page"],
      ["line", true, "the first paragraph runs 66 to 70 characters a line, against 55 to 80"],
      ["sizes", true, "the first screen has 3 font sizes (13, 17, 22 px), against at most 5"],
      ["sideways", true, "the page does not scroll sideways"],
    ]);
  });

  it("names what comes after the title when the what, the why and the evidence do not lead", () => {
    const blocks = [block("title", 0), block("tags", 50), block("written", 80), block("summary", 110), block("shot", 220)];
    expect(said(measures({ blocks }), "lead")).toEqual([["lead", false, "after the title come tags, written, summary, not summary, why, evidence"]]);
  });

  it("fails the lead when one of the three starts below the first screen", () => {
    const blocks = [block("title", 0), block("summary", 60), block("why", 400), block("evidence", 900)];
    expect(said(measures({ blocks }), "lead")).toEqual([["lead", false, "evidence starts below the first screen"]]);
  });

  it("fails lines that run past 80 characters or fall short of 55, but not a short last line", () => {
    expect(said(measures({ firstParagraph: { lines: [101, 99, 12] } }), "line")).toEqual([["line", false, "the first paragraph runs 99 to 101 characters a line, against 55 to 80"]]);
    expect(said(measures({ firstParagraph: { lines: [70, 40, 12] } }), "line")).toEqual([["line", false, "the first paragraph runs 40 to 70 characters a line, against 55 to 80"]]);
  });

  it("holds a one-line paragraph that runs at most 80 characters, however short", () => {
    expect(said(measures({ firstParagraph: { lines: [30] } }), "line")).toEqual([["line", true, "the first paragraph runs 30 characters a line, against 55 to 80"]]);
  });

  it("fails the line rule on a page with no first paragraph", () => {
    expect(said(measures({ firstParagraph: null }), "line")).toEqual([["line", false, "the page has no first paragraph"]]);
  });

  it("holds the why to the same lines as the first paragraph", () => {
    expect(said(measures(), "why")).toEqual([["why", true, "the why runs 62 characters a line, against 55 to 80"]]);
    expect(said(measures({ why: { lines: [84, 90, 30] } }), "why")).toEqual([["why", false, "the why runs 84 to 90 characters a line, against 55 to 80"]]);
    expect(said(measures({ why: null }), "why")).toEqual([["why", false, "the page has no why"]]);
    // A full line that runs short fails, though the last line may be as short as it likes.
    expect(said(measures({ why: { lines: [70, 40, 12] } }), "why")).toEqual([["why", false, "the why runs 40 to 70 characters a line, against 55 to 80"]]);
    // A why of one line is held only to the most a line may run.
    expect(said(measures({ why: { lines: [30] } }), "why")).toEqual([["why", true, "the why runs 30 characters a line, against 55 to 80"]]);
    expect(said(measures({ why: { lines: [86] } }), "why")).toEqual([["why", false, "the why runs 86 characters a line, against 55 to 80"]]);
  });

  it("fails a first screen with six font sizes, and a page that scrolls sideways", () => {
    const sizes = { "11": 1, "12": 1, "13": 1, "14": 1, "17": 1, "22": 1 };
    expect(said(measures({ sizes, sideways: true }), "sizes", "sideways")).toEqual([
      ["sizes", false, "the first screen has 6 font sizes (11, 12, 13, 14, 17, 22 px), against at most 5"],
      ["sideways", false, "the page scrolls sideways"],
    ]);
  });
});

describe("median", () => {
  it("takes the middle value, or the mean of the two middles", () => {
    expect([median([40, 10, 30]), median([40, 10, 30, 20])]).toEqual([30, 25]);
  });
});
