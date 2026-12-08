import { describe, expect, it } from "vitest";
import type { ChainEntry, ChainN, ChainView, ItemId, RoundChain, RoundN, RoundStatus, RoundView, ThreadN } from "../../src/core/types";
import {
  anchorOf,
  chainLayout,
  chainName,
  chainRoundLine,
  chainSection,
  draftKey,
  entryWho,
  findQuote,
  foldsInMargin,
  indexWords,
  repliedChains,
  repliedTitle,
  replyNews,
  roundBlocked,
  roundGroups,
  roundsLook,
  sendBlocked,
  shiftReport,
  stack,
  underwayLine,
} from "../../src/renderer/chainPage";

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

describe("shiftReport", () => {
  it("puts the page in its place with no glide on the layer's first measure", () => {
    expect(shiftReport(null, 92, "chains")).toEqual({ px: 92, glide: false });
  });

  it("tells the page nothing on a first measure that leaves it centred", () => {
    expect(shiftReport(null, 0, "width")).toBeNull();
  });

  it("tells the page nothing when the shift is unchanged", () => {
    expect(shiftReport(92, 92, "chains")).toBeNull();
  });

  it("jumps the page to a shift the column's width changed", () => {
    expect(shiftReport(92, 122, "width")).toEqual({ px: 122, glide: false });
  });

  it("glides the page to a shift the item's first chain asked for", () => {
    expect(shiftReport(0, 92, "chains")).toEqual({ px: 92, glide: true });
  });
});

describe("chainLayout", () => {
  const at = (column: number, chains = true) => chainLayout({ column, page: 920, card: 320, gap: 16, chains });

  it("leaves the page centred when the gutter right of it holds a card and its gap", () => {
    expect(at(1648)).toEqual({ layout: "margin", shift: 0 });
  });

  it("leaves the page centred when the gutter holds them exactly", () => {
    expect(at(1592)).toEqual({ layout: "margin", shift: 0 });
  });

  it("moves the page a whole pixel when the gutter is half a pixel short", () => {
    expect(at(1591)).toEqual({ layout: "margin", shift: 1 });
  });

  it("moves the page left by what the gutter lacks in the column a 1,760 px window gives with the sidebar open", () => {
    expect(at(1408)).toEqual({ layout: "margin", shift: 92 });
  });

  it("moves the page to the column's left edge when the column holds the page, the gap and a card exactly", () => {
    expect(at(1256)).toEqual({ layout: "margin", shift: 168 });
  });

  it("folds chains to markers and centres the page when the column is a pixel short of the page, the gap and a card", () => {
    expect(at(1255)).toEqual({ layout: "markers", shift: 0 });
  });

  it("keeps the page centred in the margin layout while the item has no chain the margin places", () => {
    expect(at(1408, false)).toEqual({ layout: "margin", shift: 0 });
  });

  it("folds chains to markers in the column a 1440 px window gives with the sidebar open", () => {
    expect(at(1088)).toEqual({ layout: "markers", shift: 0 });
  });

  it("folds chains to markers when the page fills its column", () => {
    expect(chainLayout({ column: 700, page: 700, card: 320, gap: 16, chains: true })).toEqual({ layout: "markers", shift: 0 });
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
        entryWho({ kind: "ask", ...at, delivery: { state: "waiting" } }),
        entryWho({ kind: "request", ...at, round: 2 as RoundN }),
        entryWho({ kind: "reply", ...at, by: { kind: "author", thread: 3 as ThreadN } }),
        entryWho({ kind: "reply", ...at, by: { kind: "ask" } }),
      ],
    ).toEqual(["You commented", "You asked", "You asked for a change", "The author replied", "The Ask thread answered"]);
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

const request = (seq: number, round: number | null): ChainEntry => ({ kind: "request", seq, text: "Say why.", round: round as RoundN | null, at: T0 });
const reply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "- one\n- two", by: { kind: "author", thread: 1 as ThreadN }, at: T0 });
const chainOf = (n: number, entries: readonly ChainEntry[], state: ChainView["state"] = "open", round: ChainView["round"] = null): ChainView => ({
  n: n as ChainN,
  anchor: { kind: "item", item },
  state,
  entries,
  round,
  ask: null,
  createdAt: T0,
  alsoChanged: [],
});

describe("foldsInMargin", () => {
  it("folds an approved chain and a working one, and keeps an open or waiting one as its card", () => {
    expect((["open", "working", "waiting", "approved"] as const).map(foldsInMargin)).toEqual([false, true, false, true]);
  });
});

describe("repliedChains", () => {
  it("finds the chain a new reply reached, and leaves a chain whose reply was read before", () => {
    const before = [chainOf(1, [request(1, 1)]), chainOf(2, [request(1, 1), reply(2)])];
    const after = [chainOf(1, [request(1, 1), reply(2)]), chainOf(2, [request(1, 1), reply(2)])];
    expect(repliedChains(before, after).map((chain) => chain.n)).toEqual([1]);
  });

  it("finds a second reply on a chain, and a chain the earlier reading lacked once it has a reply", () => {
    const before = [chainOf(1, [request(1, 1), reply(2), request(3, 2)])];
    const after = [chainOf(1, [request(1, 1), reply(2), request(3, 2), reply(4)]), chainOf(2, [request(1, 2), reply(2)]), chainOf(3, [request(1, null)])];
    expect(repliedChains(before, after).map((chain) => chain.n)).toEqual([1, 2]);
  });

  it("finds nothing when no reply came", () => {
    const chains = [chainOf(1, [request(1, 1)])];
    expect(repliedChains(chains, [chainOf(1, [request(1, 1), request(2, null)])])).toEqual([]);
  });
});

describe("repliedTitle", () => {
  it("says one reply and several", () => {
    expect([repliedTitle(1), repliedTitle(2)]).toEqual(["A comment has a reply", "2 comments have replies"]);
  });
});

describe("replyNews", () => {
  const onSelection = (chain: ChainView): ChainView => ({ ...chain, anchor: { kind: "section", item, section: "risk", quote: "no alias catches it" } });
  const before = [chainOf(1, [request(1, 1)]), onSelection(chainOf(2, [request(1, 1)]))];
  const after = [chainOf(1, [request(1, 1), reply(2)]), onSelection(chainOf(2, [request(1, 1), reply(2)]))];
  const none = new Set<ChainN>();

  it("says nothing when no reply came", () => {
    expect(replyNews(before, before, "markers", none)).toBeNull();
  });

  it("raises a notice of every reply out of sight with markers, quoting the first reply on one line", () => {
    expect(replyNews(before, after, "markers", none)).toEqual({
      line: "2 comments have replies.",
      notice: { title: "2 comments have replies", detail: "- one - two", chain: 1 },
    });
  });

  it("leaves out a chain in the margin, which shows its card by itself, but still says it", () => {
    expect(replyNews(before, after, "margin", none)).toEqual({
      line: "2 comments have replies.",
      notice: { title: "A comment has a reply", detail: "- one - two", chain: 1 },
    });
  });

  it("leaves out a chain whose card is open or in sight, and raises nothing when every one is", () => {
    expect(replyNews(before, after, "markers", new Set([1 as ChainN]))?.notice).toEqual({ title: "A comment has a reply", detail: "- one - two", chain: 2 });
    expect(replyNews(before, after, "margin", new Set([1 as ChainN]))).toEqual({ line: "2 comments have replies.", notice: null });
  });
});

describe("chainRoundLine", () => {
  const at = (status: RoundStatus, state: ChainView["state"] = "open") => chainRoundLine({ state, round: { n: 2 as RoundN, status } });

  it("says which way an open chain's round ended", () => {
    expect([at({ kind: "unsent", error: "T3 refused the message." }), at({ kind: "stopped" }), at({ kind: "failed" }), at({ kind: "lost" })]).toEqual([
      "Round 2 was not sent. T3 refused the message.",
      "Round 2 stopped before the author replied to this.",
      "Round 2 failed before the author replied to this.",
      "Round 2 was lost: T3 no longer has the author's thread.",
    ]);
  });

  it("says nothing while the round runs, of a chain that is not open, or of one in no sent round", () => {
    expect([at({ kind: "sending" }, "working"), at({ kind: "working" }, "working"), at({ kind: "stopped" }, "waiting"), at({ kind: "stopped" }, "approved"), chainRoundLine({ state: "open", round: null })]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("underwayLine", () => {
  const row = (chain: number, state: RoundChain["state"], owed: boolean): RoundChain => ({ chain: chain as ChainN, item: { id: item, title: "Colour tokens" }, words: "Say why.", state, owed });
  const chains = [row(1, "open", true), row(2, "waiting", false), row(3, "approved", false), row(4, "open", true)];
  const line = (status: RoundStatus, rows = chains) => underwayLine({ n: 1 as RoundN, status, chains: rows });

  it("says what a round is doing for each status, counting the comments with no reply", () => {
    expect([
      line({ kind: "sending" }),
      line({ kind: "unsent", error: "T3 refused it." }),
      line({ kind: "working" }),
      line({ kind: "stopped" }),
      line({ kind: "failed" }),
      line({ kind: "lost" }),
      line({ kind: "answered" }),
    ]).toEqual([
      "Being sent to the author",
      "Not sent",
      "The author is at work on it",
      "The author stopped with 2 comments unanswered",
      "The author's run failed with 2 comments unanswered",
      "T3 no longer has the author's thread",
      "Every comment has a reply",
    ]);
  });

  it("counts one comment as one", () => {
    expect(line({ kind: "stopped" }, [row(1, "open", true), row(2, "waiting", false)])).toBe("The author stopped with 1 comment unanswered");
  });

  it("counts what the round still owes, not the state a chain shows", () => {
    // Chain 1's Ask was answered, so it reads waiting, and the author still owes its request.
    expect([line({ kind: "stopped" }, [row(1, "waiting", true), row(2, "waiting", false)]), line({ kind: "failed" }, [row(1, "waiting", true)])]).toEqual([
      "The author stopped with 1 comment unanswered",
      "The author's run failed with 1 comment unanswered",
    ]);
  });
});

describe("sendBlocked", () => {
  const blocked = (patch: Partial<Parameters<typeof sendBlocked>[0]>) => sendBlocked({ settled: false, requests: 2, tip: "ui/refresh", tipCheckout: "C:/work/app", ...patch });

  it("sends a round with requests while a checkout has the tip out", () => {
    expect(blocked({})).toBeNull();
  });

  it("says why it is off: settled first, then an empty round, then no checkout of the tip", () => {
    expect([blocked({ settled: true, requests: 0, tipCheckout: null }), blocked({ requests: 0, tipCheckout: null }), blocked({ tipCheckout: null })]).toEqual([
      "This review is settled, so it takes no changes",
      "Nothing to send. Comment on the item's words and press Request change",
      "No checkout has ui/refresh out, so a thread can't work on it directly. Check it out to send changes",
    ]);
  });
});

describe("roundBlocked", () => {
  it("lets a round go while a checkout has the tip out, and says why it can't when none has", () => {
    expect([roundBlocked("ui/refresh", "C:/work/app"), roundBlocked("ui/refresh", null)]).toEqual([
      null,
      "No checkout has ui/refresh out, so a thread can't work on it directly. Check it out to send changes",
    ]);
  });
});

describe("roundsLook", () => {
  const round = (n: number, status: RoundStatus): RoundView => ({ n: n as RoundN, status, chains: [] });

  it("shows a round that needs Retry before one still underway, and says how many are underway", () => {
    expect([roundsLook([], false), roundsLook([round(1, { kind: "working" })], false), roundsLook([round(1, { kind: "working" }), round(2, { kind: "stopped" })], false)]).toEqual([
      { kind: "idle", name: "nothing underway" },
      { kind: "underway", name: "1 round underway" },
      { kind: "retry", name: "2 rounds underway, one needs Retry" },
    ]);
  });

  it("offers no Retry on a settled review, so a round that ended there reads as underway", () => {
    expect(roundsLook([round(1, { kind: "failed" })], true)).toEqual({ kind: "underway", name: "1 round underway" });
  });
});

describe("roundGroups", () => {
  it("puts each row under its item's title in the order the items first come, with the whole review and a removed item named", () => {
    const rows: RoundChain[] = [
      { chain: 1 as ChainN, item: { id: item, title: "Colour `--accent` tokens" }, words: "a", state: "open", owed: false },
      { chain: 2 as ChainN, item: null, words: "b", state: "open", owed: false },
      { chain: 3 as ChainN, item: { id: item, title: "Colour `--accent` tokens" }, words: "c", state: "open", owed: false },
      { chain: 4 as ChainN, item: { id: "gone" as ItemId, title: null }, words: "d", state: "open", owed: false },
    ];
    expect(roundGroups(rows).map((group) => [group.key, group.title, group.chains.map((row) => row.chain)])).toEqual([
      ["item colour-tokens", "Colour --accent tokens", [1, 3]],
      ["review", "The whole review", [2]],
      ["item gone", "A removed item", [4]],
    ]);
  });

  it("gives no groups for an empty round", () => {
    expect(roundGroups([])).toEqual([]);
  });
});
