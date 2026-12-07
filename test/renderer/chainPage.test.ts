import { describe, expect, it } from "vitest";
import type { ChainEntry, ChainN, ItemId, RoundN, ThreadN } from "../../src/core/types";
import { anchorOf, chainLayout, chainName, chainSection, draftKey, entryWho, findQuote, indexWords, stack } from "../../src/renderer/chainPage";

const item = "colour-tokens" as ItemId;
const T0 = "2026-01-01T00:00:00.000Z";

describe("indexWords", () => {
  it("keeps every character but whitespace, with the text and offset it came from", () => {
    expect(indexWords(["a b", " c"])).toEqual({
      words: "abc",
      at: [
        { text: 0, offset: 0 },
        { text: 0, offset: 2 },
        { text: 1, offset: 1 },
      ],
    });
  });

  it("indexes no texts as no words", () => {
    expect(indexWords([])).toEqual({ words: "", at: [] });
  });
});

describe("findQuote", () => {
  const find = (texts: readonly string[], quote: string) => findQuote(indexWords(texts), quote);

  it("finds a quote inside one text, from its first character to its last", () => {
    expect(find(["Anything that still reads --indigo gets nothing."], "still reads")).toEqual({ start: { text: 0, offset: 14 }, end: { text: 0, offset: 24 } });
  });

  it("finds a quote that runs across texts, with the line break a selection puts between two blocks", () => {
    expect(find(["First cost.", "Second ", "cost here."], "cost.\nSecond cost")).toEqual({ start: { text: 0, offset: 6 }, end: { text: 2, offset: 3 } });
  });

  it("finds a quote whose blocks the page draws with no space between them", () => {
    expect(find(["one", "two"], "one\ntwo")).toEqual({ start: { text: 0, offset: 0 }, end: { text: 1, offset: 2 } });
  });

  it("starts at the first character that is not a space", () => {
    expect(find(["a   ", "  bold move"], "bold move")).toEqual({ start: { text: 1, offset: 2 }, end: { text: 1, offset: 10 } });
  });

  it("matches a quote cut with an ellipsis on the words before it", () => {
    expect(find(["The whole sentence goes on and on."], "The whole sentence goes…")).toEqual({ start: { text: 0, offset: 0 }, end: { text: 0, offset: 22 } });
  });

  it("gives null for a quote the section no longer has, and for an empty one", () => {
    expect(find(["The words were rewritten."], "The old words")).toBe(null);
    expect(find(["Anything"], " \n ")).toBe(null);
    expect(find([], "Anything")).toBe(null);
  });

  it("finds the first place a quote occurs", () => {
    expect(find(["no end", "no end"], "no end")).toEqual({ start: { text: 0, offset: 0 }, end: { text: 0, offset: 5 } });
  });

  it("finds every chain of a section in one index", () => {
    const index = indexWords(["First cost.", "Second cost."]);
    expect([findQuote(index, "First"), findQuote(index, "Second cost.")]).toEqual([
      { start: { text: 0, offset: 0 }, end: { text: 0, offset: 4 } },
      { start: { text: 1, offset: 0 }, end: { text: 1, offset: 11 } },
    ]);
  });
});

describe("anchorOf", () => {
  it("makes a selection on the item page a chain about its section", () => {
    expect(anchorOf(item, { section: "risk", diff: null, quote: "It has no reduced-motion variant yet." })).toEqual({ kind: "section", item: "colour-tokens", section: "risk", quote: "It has no reduced-motion variant yet." });
  });

  it("makes a selection in the diff a chain about the diff, whatever section the page draws it in", () => {
    const diff = { file: "src/app.ts", lines: { side: "after" as const, from: 2, to: 4 } };
    expect(anchorOf(item, { section: "files", diff, quote: "return 42;" })).toEqual({ kind: "diff", item: "colour-tokens", diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 4 } }, quote: "return 42;" });
  });
});

describe("chainLayout", () => {
  const at = (column: number) => chainLayout({ column, page: 920, card: 320, gap: 16 });

  it("puts chains in the margin when the gutter right of the page holds a card and its gap", () => {
    expect(at(1648)).toBe("margin");
  });

  it("puts chains in the margin when the gutter holds them exactly", () => {
    expect(at(1592)).toBe("margin");
  });

  it("folds chains to markers when the gutter is a pixel short", () => {
    expect(at(1591)).toBe("markers");
  });

  it("folds chains to markers in the column a 1440 px window gives with the sidebar open", () => {
    expect(at(1088)).toBe("markers");
  });

  it("folds chains to markers when the page fills its column", () => {
    expect(chainLayout({ column: 700, page: 700, card: 320, gap: 16 })).toBe("markers");
  });
});

describe("stack", () => {
  const want = (key: number, top: number, height = 24) => ({ key, top, height });

  it("leaves each where it wants when none overlap", () => {
    expect([...stack([want(1, 0), want(2, 100)], 4)]).toEqual([
      [1, 0],
      [2, 100],
    ]);
  });

  it("pushes one down past the one above it, a gap apart", () => {
    expect([...stack([want(2, 10), want(1, 0)], 4)]).toEqual([
      [1, 0],
      [2, 28],
    ]);
  });

  it("puts two that want one top in key order, and a third under both", () => {
    expect([...stack([want(3, 50), want(5, 50), want(4, 60)], 2)]).toEqual([
      [3, 50],
      [5, 76],
      [4, 102],
    ]);
  });

  it("uses each one's own height", () => {
    expect([...stack([want(1, 0, 200), want(2, 50, 24)], 8)]).toEqual([
      [1, 0],
      [2, 208],
    ]);
  });
});

describe("chainSection", () => {
  it("is the section of a selection, and Files for a selection in the diff", () => {
    expect(chainSection({ kind: "section", item, section: "risk", quote: "x" })).toBe("risk");
    expect(chainSection({ kind: "diff", item, diff: { file: "src/a.ts", lines: null }, quote: "x" })).toBe("files");
  });
});

describe("chainName", () => {
  const request: ChainEntry = { kind: "request", seq: 1, text: "Give the chart bars a token of their own, so dark mode stops borrowing the text colour.", round: null, at: T0 };

  it("names a chain on a selection by its quote, cut to one short line", () => {
    expect(chainName({ anchor: { kind: "section", item, section: "risk", quote: "Anything that still reads\n--indigo gets nothing." }, entries: [request] })).toBe('comment on "Anything that still reads --indigo gets nothing."');
  });

  it("names a chain about the whole item by its first words", () => {
    expect(chainName({ anchor: { kind: "item", item }, entries: [request] })).toBe('comment "Give the chart bars a token of their own, so dark mode stop…"');
  });
});

describe("entryWho", () => {
  it("says who wrote each kind of entry", () => {
    const at = { seq: 1, text: "x", at: T0 };
    expect(
      [
        entryWho({ kind: "comment", ...at }),
        entryWho({ kind: "ask", ...at }),
        entryWho({ kind: "request", ...at, round: 2 as RoundN }),
        entryWho({ kind: "reply", ...at, thread: 3 as ThreadN }),
        entryWho({ kind: "reply", ...at, thread: null }),
      ],
    ).toEqual(["You", "You asked", "You asked for a change", "Thread 3 replied", "The agent replied"]);
  });
});

describe("draftKey", () => {
  it("keeps the words of one selection apart from the same words elsewhere", () => {
    const risk = draftKey({ kind: "section", item, section: "risk", quote: "no alias catches it" });
    expect(risk).toBe("section colour-tokens risk no alias catches it");
    expect(draftKey({ kind: "section", item, section: "weigh", quote: "no alias catches it" })).not.toBe(risk);
  });

  it("keeps a selection in the diff by its file and lines", () => {
    expect(draftKey({ kind: "diff", item, diff: { file: "src/a.ts", lines: { side: "after", from: 2, to: 4 } }, quote: "x" })).toBe("diff colour-tokens src/a.ts after 2-4 x");
    expect(draftKey({ kind: "diff", item, diff: { file: "src/a.ts", lines: null }, quote: "x" })).toBe("diff colour-tokens src/a.ts file x");
  });

  it("keeps a chain's next words by its number, and the whole item's by the item", () => {
    expect([draftKey({ kind: "chain", n: 7 as ChainN }), draftKey({ kind: "item", item })]).toEqual(["chain 7", "item colour-tokens"]);
  });
});
