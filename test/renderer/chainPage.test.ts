import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AskStatus, ChainEntry, ChoreRound, DisposableThread, ChainN, ChainView, ItemId, ReviewView, RoundChain, RoundN, RoundStatus, RoundView, ThreadN } from "../../src/core/types";
import {
  aboutWhole,
  addedLine,
  anchorOf,
  askLine,
  askNote,
  chainLayout,
  chainName,
  chainRoundLine,
  chainSection,
  chordOf,
  CONFIRM,
  conversationOf,
  dayOf,
  DISCUSS,
  discussButton,
  discussLine,
  discussOn,
  draftKey,
  entryName,
  entryTag,
  entryWho,
  findQuote,
  foldsInMargin,
  foldsOnRetry,
  inOpenRound,
  indexWords,
  noPrDescription,
  repliedChains,
  repliedTitle,
  replyNews,
  retryBlocked,
  roundBlocked,
  roundGroups,
  roundsLook,
  sendBlocked,
  shiftReport,
  stack,
  startedLine,
  syncCount,
  syncRow,
  tightenOffer,
  underwayLine,
  underwayRounds,
  underwayTitle,
} from "../../src/renderer/chainPage";
import { failedTitle } from "../../src/renderer/notice";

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
  it("can require one unique passage before jumping back to a private note", () => {
    expect(findQuote(indexWords(["part ", "one\npart one"]), "part one", true)).toBeNull();
    expect(findQuote(indexWords(["aaa"]), "aa", true)).toBeNull();
    expect(findQuote(indexWords(["part ", "one\npart two"]), "part one", true)).toEqual({
      start: { text: 0, offset: 0 }, end: { text: 1, offset: 2 },
    });
  });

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

  it("keeps the why, the evidence and the steps as the sections they were made in", () => {
    for (const section of ["why", "evidence", "steps"] as const) expect(chainSection({ kind: "section", item, section, quote: "x" })).toBe(section);
  });
});

describe("startedLine", () => {
  it("names the why, the evidence and the steps by the headings the page gives them", () => {
    expect(startedLine("request", "Why it is done this way", "margin")).toBe("Comment added. Its card sits by Why it is done this way.");
    expect(startedLine("request", "Evidence", "markers")).toBe("Comment added. Its marker sits by Evidence.");
    expect(startedLine("ask", "See it yourself", "margin")).toBe("Question asked. Its card sits by See it yourself.");
  });
});

describe("chainName", () => {
  const request: ChainEntry = { kind: "request", seq: 1, text: "Give the chart bars a token of their own, so dark mode stops borrowing the text colour.", round: null, at: T0 };

  it("names a chain on a selection by its quote, cut to one short line", () => {
    expect(chainName({ anchor: { kind: "section", item, section: "risk", quote: "Anything that still reads\n--indigo gets nothing." }, entries: [request] })).toBe('comment on "Anything that still reads --indigo gets nothing."');
  });

  it("names a chain about the whole item or the whole review by its first words", () => {
    expect([chainName({ anchor: { kind: "item", item }, entries: [request] }), chainName({ anchor: { kind: "review" }, entries: [request] })]).toEqual([
      'comment "Give the chart bars a token of their own, so dark mode stop…"',
      'comment "Give the chart bars a token of their own, so dark mode stop…"',
    ]);
  });
});

describe("aboutWhole", () => {
  it("is true of a chain about the whole item or review, and false of one on a selection", () => {
    expect([
      aboutWhole({ kind: "item", item }),
      aboutWhole({ kind: "review" }),
      aboutWhole({ kind: "section", item, section: "risk", quote: "x" }),
      aboutWhole({ kind: "diff", item, diff: { file: "src/a.ts", lines: null }, quote: "x" }),
    ]).toEqual([true, true, false, false]);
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
    ).toEqual(["You commented", "You asked", "You asked for a change", "The author replied", "Answer"]);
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

  it("keeps a chain's next words by its number, the whole item's by the item, and the whole review's once", () => {
    expect([draftKey({ kind: "chain", n: 7 as ChainN }), draftKey({ kind: "item", item }), draftKey({ kind: "review" })]).toEqual(["chain 7", "item colour-tokens", "review"]);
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
  discuss: { kind: "none" },
  createdAt: T0,
  alsoChanged: [],
});

const ask = (seq: number, delivery: Extract<ChainEntry, { kind: "ask" }>["delivery"] = { state: "sent", at: T0 }): ChainEntry => ({ kind: "ask", seq, text: "Why 20?", at: T0, delivery });
const answer = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "- one\n- two", by: { kind: "ask" }, at: T0 });

describe("conversationOf", () => {
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
  const timed = (entry: ChainEntry, minute: number, text = entry.text): ChainEntry => ({ ...entry, at: at(minute), text });
  const said = (chains: readonly ChainView[]) => conversationOf(chains).map((one) => [one.chain, one.entry.text, one.mine, one.last, one.answers?.text ?? null, one.round]);

  it("puts the entries of two chains in time order, and names what an entry answers when the one before it is of the other chain", () => {
    const first = chainOf(1, [timed(request(1, 1), 1, "Rename it."), timed(reply(2), 4, "Renamed."), timed(request(3, null), 6, "And the test?")]);
    const second = chainOf(2, [timed(ask(1), 2, "Why 20?"), timed(answer(2), 3, "It is the default."), timed(request(3, null), 5, "Make it 16.")]);
    expect(said([first, second])).toEqual([
      [1, "Rename it.", true, false, null, null],
      [2, "Why 20?", true, false, null, null],
      [2, "It is the default.", false, false, null, null],
      [1, "Renamed.", false, false, "Rename it.", 1],
      [2, "Make it 16.", true, true, "It is the default.", null],
      [1, "And the test?", true, true, "Renamed.", null],
    ]);
  });

  it("ends with an Ask that has no answer yet as its chain's last entry, on the user's side", () => {
    expect(said([chainOf(3, [timed(ask(1, { state: "waiting" }), 1, "Why not keep the toast?")], "working")])).toEqual([[3, "Why not keep the toast?", true, true, null, null]]);
  });

  it("draws an approved chain as any other, with its reply last and on the agent's side", () => {
    expect(said([chainOf(4, [timed(request(1, 2), 1, "Say why."), timed(reply(2), 2, "Because.")], "approved")])).toEqual([
      [4, "Say why.", true, false, null, null],
      [4, "Because.", false, true, null, 2],
    ]);
  });

  it("draws a settled review's chains whole, each in the state it was left in, with its last entry last", () => {
    const left = [chainOf(8, [timed(request(1, 3), 1, "Trim it."), timed(reply(2), 2, "Trimmed.")], "waiting"), chainOf(9, [timed(ask(1), 3, "Why?")], "open"), chainOf(10, [timed(request(1, null), 4, "Keep it.")], "approved")];
    expect(said(left)).toEqual([
      [8, "Trim it.", true, false, null, null],
      [8, "Trimmed.", false, true, null, 3],
      [9, "Why?", true, true, null, null],
      [10, "Keep it.", true, true, null, null],
    ]);
  });

  it("has nothing for a chain with no entries, which the store never writes, and leaves the chains around it as they are", () => {
    expect(said([chainOf(11, [timed(request(1, null), 1, "Say it once.")]), chainOf(12, []), chainOf(13, [timed(ask(1), 2, "Why twice?")])])).toEqual([
      [11, "Say it once.", true, true, null, null],
      [13, "Why twice?", true, true, null, null],
    ]);
  });

  it("leaves out the chains on a selection, and goes by chain then place for entries at the same moment", () => {
    const onWords: ChainView = { ...chainOf(5, [request(1, null)]), anchor: { kind: "section", item, section: "risk", quote: "x" } };
    expect(conversationOf([chainOf(7, [request(1, null)]), onWords, chainOf(6, [request(1, null), reply(2)])]).map((one) => [one.chain, one.entry.seq])).toEqual([
      [6, 1],
      [6, 2],
      [7, 1],
    ]);
  });
});

describe("inOpenRound", () => {
  it("holds for an open chain whose latest words from the user are a request no round took, and for no other", () => {
    expect([
      inOpenRound(chainOf(1, [request(1, null)])),
      inOpenRound(chainOf(1, [request(1, null), reply(2)])),
      inOpenRound(chainOf(1, [request(1, 3)])),
      inOpenRound(chainOf(1, [request(1, null), ask(2)])),
      inOpenRound(chainOf(1, [request(1, null)], "approved")),
    ]).toEqual([true, true, false, false, false]);
  });
});

describe("entryName and entryTag", () => {
  it("name who wrote an entry, and what kind of words the user wrote", () => {
    const entries: readonly ChainEntry[] = [{ kind: "comment", seq: 1, text: "x", at: T0 }, ask(1), request(1, null), reply(1), answer(1)];
    expect(entries.map((entry) => [entryName(entry), entryTag(entry)])).toEqual([
      ["You", "Comment"],
      ["You", "Question"],
      ["You", "Change request"],
      ["The author", null],
      ["Answer", null],
    ]);
  });
});

describe("dayOf", () => {
  const NOW = new Date(2026, 11, 11, 15, 30).getTime();
  const iso = (y: number, m: number, d: number, h = 9, min = 12) => new Date(y, m, d, h, min).toISOString();
  it("names today, yesterday, a day this year and a day of another year", () => {
    expect([dayOf(iso(2026, 11, 11), NOW), dayOf(iso(2026, 11, 10), NOW), dayOf(iso(2026, 10, 3), NOW), dayOf(iso(2025, 11, 31), NOW)]).toEqual(["Today", "Yesterday", "3 November", "31 December 2025"]);
  });

  it("goes by the calendar across midnight: a minute either side of it are Yesterday and Today, and the day before yesterday is its date", () => {
    const justAfter = new Date(2026, 11, 11, 0, 5).getTime();
    expect([dayOf(iso(2026, 11, 10, 23, 59), justAfter), dayOf(iso(2026, 11, 11, 0, 1), justAfter), dayOf(iso(2026, 11, 9, 23, 59), justAfter)]).toEqual(["Yesterday", "Today", "9 December"]);
  });

  describe("where the clocks change", () => {
    beforeAll(() => {
      vi.stubEnv("TZ", "Europe/London");
    });
    afterAll(() => {
      vi.unstubAllEnvs();
    });

    it("names the 23-hour day Yesterday in the first hour after it, and the day before it by its date", () => {
      const firstHour = new Date(2026, 2, 30, 0, 30).getTime();
      expect(new Date(2026, 2, 30).getTime() - new Date(2026, 2, 29).getTime()).toBe(23 * 3_600_000);
      expect([dayOf(iso(2026, 2, 29, 12, 0), firstHour), dayOf(iso(2026, 2, 28, 23, 30), firstHour)]).toEqual(["Yesterday", "28 March"]);
    });
  });
});

describe("CONFIRM", () => {
  it("names each confirm's chord, the step a refused start names, and what is said once the server has it", () => {
    const words = (as: keyof typeof CONFIRM) => {
      const c = CONFIRM[as];
      return [
        c.chord,
        c.keys,
        failedTitle(c.start),
        failedTitle({ kind: c.action, chain: 1 as ChainN, text: "Why 20?" }),
        startedLine(as, "What it costs", "margin"),
        startedLine(as, "What it costs", "markers"),
        startedLine(as, null, "margin"),
        c.addedTo,
      ];
    };
    expect([words("ask"), words("request")]).toEqual([
      [
        "Alt+Enter",
        "Alt+Enter",
        "Couldn't ask your question",
        "Couldn't send your question",
        "Question asked. Its card sits by What it costs.",
        "Question asked. Its marker sits by What it costs.",
        "Question asked under Comments.",
        "Your question was added to the comment.",
      ],
      [
        "Ctrl+Enter",
        "Control+Enter Meta+Enter",
        "Couldn't add your comment",
        "Couldn't add your request",
        "Comment added. Its card sits by What it costs.",
        "Comment added. Its marker sits by What it costs.",
        "Comment added under Comments.",
        "Your words were added to the comment.",
      ],
    ]);
  });

  it("says an Ask's Retry failed in its own words", () => {
    expect(failedTitle({ kind: "retry_ask", chain: 1 as ChainN })).toBe("Couldn't send your question again");
  });
});

describe("chordOf", () => {
  it("reads Ctrl or Cmd with Enter as a request and Alt with Enter as an Ask, and nothing else", () => {
    const keys = { key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
    expect([
      chordOf({ ...keys, ctrlKey: true }),
      chordOf({ ...keys, metaKey: true }),
      chordOf({ ...keys, altKey: true }),
      chordOf({ ...keys, ctrlKey: true, altKey: true }),
      chordOf({ ...keys, ctrlKey: true, shiftKey: true }),
      chordOf({ ...keys, altKey: true, shiftKey: true }),
      chordOf({ ...keys, altKey: true, metaKey: true }),
      chordOf(keys),
      chordOf({ ...keys, key: "a", ctrlKey: true }),
    ]).toEqual(["request", "request", "ask", null, null, null, null, null, null]);
  });
});

describe("foldsInMargin", () => {
  const LINK = "https://t3.example/thread/9";
  const asked = (kind: AskStatus["kind"]) => ({ status: { kind, error: "T3 refused the message." } as AskStatus, link: LINK });

  it("folds an approved chain and one working on a request, and keeps an open or waiting one as its card", () => {
    const fold = (state: ChainView["state"]) => foldsInMargin({ state, ask: null });
    expect((["open", "working", "waiting", "approved"] as const).map(fold)).toEqual([false, true, false, true]);
  });

  it("keeps a chain whose Ask is not yet answered as its card, whichever the user wrote last, so its line shows", () => {
    const fold = (kind: AskStatus["kind"]) => foldsInMargin({ state: "working", ask: asked(kind) });
    expect((["sending", "working", "unsent", "stopped", "failed", "lost", "blocked"] as const).map(fold)).toEqual([false, false, false, false, false, false, false]);
  });

  it("folds a chain at work on a round once its every Ask is answered, and an approved chain whatever its Asks", () => {
    expect([foldsInMargin({ state: "working", ask: asked("answered") }), foldsInMargin({ state: "approved", ask: asked("working") })]).toEqual([true, true]);
  });
});

describe("foldsOnRetry", () => {
  const stopped = { status: { kind: "stopped" } as AskStatus, link: null };
  const answered = { status: { kind: "answered" } as AskStatus, link: null };

  it("folds a chain whose latest words are a request, once each of its Asks is answered", () => {
    expect([
      foldsOnRetry({ entries: [request(1, 1)], ask: null }),
      foldsOnRetry({ entries: [ask(1), answer(2), request(3, 1)], ask: answered }),
      foldsOnRetry({ entries: [ask(1), request(2, 1)], ask: stopped }),
      foldsOnRetry({ entries: [request(1, 1), ask(2)], ask: stopped }),
    ]).toEqual([true, true, false, false]);
  });
});

describe("askNote", () => {
  it("says sending while the app sends an Ask, not sent once T3 refused it or one before it, and nothing once T3 has it", () => {
    const waiting = ask(1, { state: "waiting" }) as Extract<ChainEntry, { kind: "ask" }>;
    expect([
      askNote(waiting, { kind: "sending" }),
      askNote(waiting, { kind: "unsent", error: "T3 refused the message." }),
      askNote(ask(1, { state: "failed", error: "T3 refused the message." }) as Extract<ChainEntry, { kind: "ask" }>, { kind: "unsent", error: "T3 refused the message." }),
      askNote(ask(1) as Extract<ChainEntry, { kind: "ask" }>, { kind: "working" }),
    ]).toEqual(["sending", "not sent", "not sent", null]);
  });
});

describe("askLine", () => {
  const SENT = "2026-01-01T00:01:00.000Z";
  const NOW = Date.parse("2026-01-01T00:02:05.000Z");
  const line = (status: AskStatus | null, entries: readonly ChainEntry[] = [ask(1, { state: "sent", at: SENT })]) => askLine({ ask: status === null ? null : { status, link: "https://t3.example/thread/9" }, entries }, NOW, false);
  const said = (status: AskStatus) => {
    const got = line(status);
    return got === null ? null : [got.text, got.tone, got.spins, got.clock, got.retry, got.open];
  };

  it("says an Ask is being sent, and being answered with a clock from when T3 last took one", () => {
    expect([said({ kind: "sending" }), said({ kind: "working" })]).toEqual([
      ["Sending your question to T3", "muted", true, null, false, false],
      ["Your question is being answered", "muted", true, "1:05", false, false],
    ]);
    expect(line({ kind: "working" }, [ask(1, { state: "sent", at: T0 }), answer(2), ask(3, { state: "sent", at: SENT })])?.clock).toBe("1:05");
  });

  it("says the answer waits on the user in T3, with Open in T3 when the thread has a link, and no Retry", () => {
    expect(said({ kind: "blocked" })).toEqual(["The answer waits on you in T3", "warning", false, null, false, true]);
    expect(askLine({ ask: { status: { kind: "blocked" }, link: null }, entries: [] }, NOW, false)?.open).toBe(false);
  });

  it("says which way an Ask came to rest, with T3's reason for one not sent, and offers Retry for each", () => {
    expect([said({ kind: "unsent", error: "T3 refused the message." }), said({ kind: "stopped" }), said({ kind: "failed" }), said({ kind: "lost" })]).toEqual([
      ["Your question didn't reach T3: T3 refused the message.", "danger", false, null, true, false],
      ["The thread's run ended with no answer", "warning", false, null, true, false],
      ["The thread's run failed before it answered", "danger", false, null, true, false],
      ["T3 no longer has this question's thread. Retry starts a new one.", "danger", false, null, true, false],
    ]);
  });

  it("offers no Retry on a settled review, and says the same words", () => {
    const settled = askLine({ ask: { status: { kind: "stopped" }, link: null }, entries: [] }, NOW, true);
    expect([settled?.text, settled?.retry]).toEqual(["The thread's run ended with no answer", false]);
  });

  it("says nothing of a chain with no Ask, or whose every Ask is answered", () => {
    expect([line(null), line({ kind: "answered" })]).toEqual([null, null]);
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
    const replied = chainOf(1, [request(1, 1), reply(2)]);
    expect([repliedTitle([replied]), repliedTitle([replied, replied])]).toEqual(["A comment has a reply", "2 comments have replies"]);
  });

  it("says an answer when every chain's newest reply answers the user's question, and a reply when any is the author's", () => {
    const answered = chainOf(1, [request(1, 1), reply(2), ask(3), answer(4)]);
    const replied = chainOf(2, [ask(1), answer(2), request(3, 1), reply(4)]);
    expect([repliedTitle([answered]), repliedTitle([answered, answered]), repliedTitle([answered, replied])]).toEqual(["A question has an answer", "2 questions have answers", "2 comments have replies"]);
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

  it("says questions have answers when every new reply is an Ask thread's", () => {
    const asked = [chainOf(1, [ask(1)]), chainOf(2, [request(1, 1), ask(2)])];
    const answered = [chainOf(1, [ask(1), answer(2)]), chainOf(2, [request(1, 1), ask(2), answer(3)])];
    expect(replyNews(asked, answered, "markers", none)).toEqual({
      line: "2 questions have answers.",
      notice: { title: "2 questions have answers", detail: "- one - two", chain: 1 },
    });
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
  const line = (status: RoundStatus, rows = chains) => underwayLine({ n: 1 as RoundN, kind: "changes", status, chains: rows });
  /** Every status a sync or tighten round can show in Underway. One the author answered is over, and has left it. */
  const choreStatuses: readonly ChoreRound["status"][] = [{ kind: "sending" }, { kind: "unsent", error: "T3 refused it." }, { kind: "working" }, { kind: "stopped" }, { kind: "failed" }, { kind: "lost" }];
  const chore = (kind: "sync" | "tighten") => choreStatuses.map((status) => underwayLine({ n: 1 as RoundN, kind, status, chains: [] }));

  it("says what a sync round is doing for each status", () => {
    expect(chore("sync")).toEqual([
      "Being sent to the author",
      "Not sent",
      "The author is bringing the review up to date",
      "The author stopped before the review was up to date",
      "The author's run failed before the review was up to date",
      "T3 no longer has the author's thread",
    ]);
  });

  it("says what a tighten round is doing for each status", () => {
    expect(chore("tighten")).toEqual([
      "Being sent to the author",
      "Not sent",
      "The author is tightening the review",
      "The author stopped before the review was tightened",
      "The author's run failed before the review was tightened",
      "T3 no longer has the author's thread",
    ]);
  });

  it("says what a changes round is doing for each status, counting the comments with no reply", () => {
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

describe("underwayRounds", () => {
  const changes = (n: number): RoundView => ({ n: n as RoundN, status: { kind: "working" }, chains: [] });
  const chore = (n: number): ChoreRound => ({ n: n as RoundN, status: { kind: "failed" } });
  const review = (underway: readonly RoundView[], sync: ChoreRound | null, tighten: ChoreRound | null): Pick<ReviewView, "rounds" | "sync" | "tighten"> => ({
    rounds: { open: [], underway },
    sync: { behind: 0, uncovered: 0, round: sync },
    tighten,
  });
  const kinds = (rounds: ReturnType<typeof underwayRounds>) => rounds.map((round) => `${round.kind} ${round.n}`);

  it("lists every kind of round underway in the order they were sent", () => {
    expect(kinds(underwayRounds(review([changes(1), changes(4)], chore(3), chore(2))))).toEqual(["changes 1", "tighten 2", "sync 3", "changes 4"]);
  });

  it("lists a sync or tighten round with no chains under it, and none when the author owes neither", () => {
    expect(underwayRounds(review([], chore(2), null))).toEqual([{ n: 2, status: { kind: "failed" }, kind: "sync", chains: [] }]);
    expect(underwayRounds(review([], null, null))).toEqual([]);
  });
});

describe("underwayTitle", () => {
  it("names a round by its kind and number", () => {
    expect((["changes", "sync", "tighten"] as const).map((kind) => underwayTitle({ kind, n: 3 as RoundN }))).toEqual(["Round 3", "Sync, round 3", "Tighten, round 3"]);
  });
});

describe("retryBlocked", () => {
  it("needs a checkout of the tip to send a changes round or a sync again, and none for a tighten", () => {
    expect((["changes", "sync", "tighten"] as const).flatMap((kind) => [retryBlocked(kind, "ui/refresh", "C:/work/app"), retryBlocked(kind, "ui/refresh", null)])).toEqual([
      null,
      "No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to send changes.",
      null,
      "No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to sync.",
      null,
      null,
    ]);
  });
});

describe("syncCount", () => {
  it("says what a sync would ask for, counting one as one, and nothing when it would ask for nothing", () => {
    expect([syncCount(2, 1), syncCount(1, 2), syncCount(1, 0), syncCount(3, 0), syncCount(0, 1), syncCount(0, 4), syncCount(0, 0)]).toEqual([
      "2 items are behind the code and 1 changed file has no item",
      "1 item is behind the code and 2 changed files have no item",
      "1 item is behind the code",
      "3 items are behind the code",
      "1 changed file has no item",
      "4 changed files have no item",
      null,
    ]);
  });
});

describe("syncRow", () => {
  const status = (kind: "sending" | "working" | "stopped" | "failed"): ChoreRound => ({ n: 4 as RoundN, status: { kind } });
  const row = (patch: { settled?: boolean; items?: number; behind?: number; uncovered?: number; round?: ChoreRound | null; tipCheckout?: string | null }) =>
    syncRow({
      settled: patch.settled ?? false,
      items: patch.items ?? 5,
      sync: { behind: patch.behind ?? 2, uncovered: patch.uncovered ?? 1, round: patch.round ?? null },
      tip: "ui/refresh",
      tipCheckout: patch.tipCheckout === undefined ? "C:/work/app" : patch.tipCheckout,
    });

  it("counts both kinds and says what a press does while a checkout has the tip out", () => {
    expect(row({})).toEqual({ label: "Sync", count: 3, hint: "2 items are behind the code and 1 changed file has no item. Sync asks the author to bring the review up to date.", off: null });
  });

  it("is off with the reason while no checkout has the tip out", () => {
    expect(row({ tipCheckout: null })).toEqual({
      label: "Sync",
      count: 3,
      hint: "2 items are behind the code and 1 changed file has no item. No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to sync.",
      off: "blocked",
    });
  });

  it("reads Syncing, is off and says the author is at work while a sync is being sent or worked on, with no count once nothing is left", () => {
    expect([row({ round: status("sending") }), row({ round: status("working"), behind: 0, uncovered: 0 }), row({ round: status("working"), tipCheckout: null })]).toEqual([
      { label: "Syncing", count: 3, hint: "The author is at work on a sync. 2 items are behind the code and 1 changed file has no item.", off: "working" },
      { label: "Syncing", count: 0, hint: "The author is at work on a sync.", off: "working" },
      { label: "Syncing", count: 3, hint: "The author is at work on a sync. 2 items are behind the code and 1 changed file has no item.", off: "working" },
    ]);
  });

  it("shows what is left once the author rests, and goes when nothing is", () => {
    expect([row({ round: status("stopped"), behind: 1, uncovered: 0 })?.count, row({ round: status("stopped"), behind: 0, uncovered: 0 }), row({ round: status("failed"), behind: 0, uncovered: 0 })]).toEqual([1, null, null]);
  });

  it("is gone on a settled review, and on one with no items, which is still being written", () => {
    expect([row({ settled: true }), row({ settled: true, round: status("working") }), row({ items: 0, behind: 0, uncovered: 7 }), row({ items: 0, round: status("working") })]).toEqual([null, null, null, null]);
  });
});

describe("tightenOffer", () => {
  const KEEPS = "It changes no code, and an item whose files stay the same keeps your approval.";
  const WAIT = "The author is still writing this review, and writes the reading order and the PR description last. If it is still at work, let it finish before you tighten.";
  const WORDS = "Some items run past the length limits or use words the review's writing rules ban. Tighten asks the author to rewrite them.";
  const BOTH = "Some items run past the length limits or use words the review's writing rules ban, and nothing says what order to read them in. Tighten asks the author to rewrite those items and write the order.";
  const ORDER = "Nothing says what order to read its items in. Tighten asks the author to write the order, and you read by it with In order in the sidebar.";
  const NO_PR = "No PR description has been written, so the end of the overview has none to copy. Tighten asks the author to write one from the items.";
  const PR_WARNED = "The PR description runs past its limits or uses words the review's writing rules ban. Tighten asks the author to rewrite it.";
  const AT_WORK = { heading: "The author is tightening this review", why: null, button: false, keeps: KEEPS, wait: null };
  const round = (kind: "sending" | "working" | "stopped" | "failed"): ChoreRound => ({ n: 2 as RoundN, status: { kind } });
  const offer = (patch: Partial<Parameters<typeof tightenOffer>[0]>) => tightenOffer({ settled: false, items: 5, needsTightening: 2, hasPath: true, pr: "ok", round: null, writerOpen: false, ...patch });

  it.each([
    ["nothing wrong and no tighten at work", { needsTightening: 0 }, null],
    ["nothing wrong once a tighten stopped", { needsTightening: 0, round: round("stopped") }, null],
    ["items to tighten, idle", {}, { heading: "2 items need tightening", why: WORDS, button: true, keeps: KEEPS, wait: null }],
    ["items to tighten and no order, idle", { hasPath: false }, { heading: "2 items need tightening, and there is no reading order", why: BOTH, button: true, keeps: KEEPS, wait: null }],
    ["no order, idle", { needsTightening: 0, hasPath: false }, { heading: "This review has no reading order", why: ORDER, button: true, keeps: KEEPS, wait: null }],
    ["one item to tighten after a tighten failed", { needsTightening: 1, round: round("failed") }, { heading: "1 item needs tightening", why: WORDS, button: true, keeps: KEEPS, wait: null }],
    ["no order while the writer's thread is open", { needsTightening: 0, hasPath: false, writerOpen: true }, { heading: "This review has no reading order", why: ORDER, button: true, keeps: KEEPS, wait: WAIT }],
    ["a tighten being sent", { round: round("sending") }, AT_WORK],
    ["a tighten at work with items still to tighten", { round: round("working") }, AT_WORK],
    ["a tighten at work with nothing left to tighten", { needsTightening: 0, round: round("working") }, AT_WORK],
    ["a tighten at work while the writer's thread is open", { hasPath: false, round: round("working"), writerOpen: true }, AT_WORK],
    ["a settled review", { settled: true, round: round("working") }, null],
    ["a review with no items", { items: 0, hasPath: false, writerOpen: true }, null],
    ["no PR description, idle", { needsTightening: 0, pr: "missing" }, { heading: "This review has no PR description", why: NO_PR, button: true, keeps: KEEPS, wait: null }],
    ["no order and no PR description", { needsTightening: 0, hasPath: false, pr: "missing" }, { heading: "This review has no reading order or PR description", why: `${ORDER} ${NO_PR}`, button: true, keeps: KEEPS, wait: null }],
    ["items to tighten and a PR description that draws a warning", { pr: "warned" }, { heading: "2 items and the PR description need tightening", why: `${WORDS} ${PR_WARNED}`, button: true, keeps: KEEPS, wait: null }],
    ["no PR description while a tighten is at work", { needsTightening: 0, pr: "missing", round: round("working") }, AT_WORK],
    ["no PR description on a settled review", { needsTightening: 0, pr: "missing", settled: true }, null],
    ["no PR description on a review with no items", { needsTightening: 0, pr: "missing", items: 0 }, null],
  ] as const)("%s", (_, patch, want) => {
    expect(offer(patch)).toEqual(want);
  });
});

describe("noPrDescription", () => {
  it("says none has been written, then how one comes: by Tighten, by the author as it writes, or not at all on a settled review", () => {
    expect([noPrDescription(false, 5), noPrDescription(false, 0), noPrDescription(true, 5), noPrDescription(true, 0)]).toEqual([
      "No PR description has been written. Tighten, above, asks the author for one.",
      "No PR description has been written. The author writes one last, once the items are in.",
      "No PR description has been written.",
      "No PR description has been written.",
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
      "Nothing to send. Comment on the item's words and press Request change.",
      "No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to send changes.",
    ]);
  });
});

describe("roundBlocked", () => {
  it("lets a round go while a checkout has the tip out, and says why it can't when none has", () => {
    expect([roundBlocked("ui/refresh", "C:/work/app"), roundBlocked("ui/refresh", null)]).toEqual([
      null,
      "No checkout has ui/refresh out, so the author has nowhere to work on it. Check it out to send changes.",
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

describe("Discuss in T3", () => {
  it("names its button, the step a refused start names, and what is said once the server has it", () => {
    expect([
      DISCUSS.label,
      failedTitle(DISCUSS.start),
      failedTitle({ kind: DISCUSS.action, chain: 1 as ChainN, text: "" }),
      startedLine("discuss", "What it costs", "margin"),
      startedLine("discuss", "What it costs", "markers"),
      startedLine("discuss", null, "margin"),
      addedLine("discuss", "Why 20?"),
      addedLine("discuss", ""),
      addedLine("ask", "Why 20?"),
      addedLine("request", "Name it."),
    ]).toEqual([
      "Discuss in T3",
      "Couldn't start a thread to discuss your comment",
      "Couldn't start a thread to discuss the comment",
      "Comment added. Its card sits by What it costs. A thread is starting in T3 to discuss it.",
      "Comment added. Its marker sits by What it costs. A thread is starting in T3 to discuss it.",
      "Comment added under Comments. A thread is starting in T3 to discuss it.",
      "Your words were added to the comment, and a thread is starting in T3 to discuss it.",
      "A thread is starting in T3 to discuss the comment so far.",
      "Your question was added to the comment.",
      "Your words were added to the comment.",
    ]);
  });

  it("is on with words, or on a chain's empty box, off on an empty box with no chain, and off while the chain's thread starts", () => {
    const pairs: readonly [string, DisposableThread["kind"] | null][] = [
      ["Why?", null],
      ["  \n", null],
      ["Why?", "none"],
      ["  \n", "none"],
      ["", "started"],
      ["", "failed"],
      ["Why?", "starting"],
      ["", "starting"],
    ];
    expect(pairs.map(([words, thread]) => discussOn(words, thread))).toEqual([true, false, true, true, true, true, false, false]);
  });

  it("reads New discussion once the chain's thread has started, with a hint that the earlier one stays, and Discuss in T3 otherwise", () => {
    const threads: readonly (DisposableThread["kind"] | null)[] = [null, "none", "starting", "started", "failed"];
    expect(threads.map((thread) => [thread, discussButton(thread)])).toEqual([
      [null, { label: "Discuss in T3", hint: null }],
      ["none", { label: "Discuss in T3", hint: null }],
      ["starting", { label: "Discuss in T3", hint: null }],
      ["started", { label: "New discussion", hint: "Starts another T3 thread. The earlier one stays in T3." }],
      ["failed", { label: "Discuss in T3", hint: null }],
    ]);
  });
});

describe("discussLine", () => {
  const said = (discuss: DisposableThread, settled = false) => {
    const got = discussLine(discuss, settled);
    return got === null ? null : [got.text, got.tone, got.spins, got.link, got.retry, got.icon ?? null];
  };
  const LINK = "https://t3.example/thread/9";

  it("says nothing of a chain with no disposable thread", () => {
    expect([said({ kind: "none" }), said({ kind: "none" }, true)]).toEqual([null, null]);
  });

  it("spins while the thread starts, then says a T3 thread discusses the chain, with Open in T3 once its link is read", () => {
    expect([said({ kind: "starting" }), said({ kind: "started", link: null }), said({ kind: "started", link: LINK })]).toEqual([
      ["Starting a thread in T3", "muted", true, null, false, null],
      ["Discussion started in T3", "muted", false, null, false, "talk"],
      ["Discussion started in T3", "muted", false, LINK, false, "talk"],
    ]);
  });

  it("says why a start failed, with Retry, which a settled review leaves out", () => {
    expect([said({ kind: "failed", error: "t3 did not answer within 15 s" }), said({ kind: "failed", error: "t3 did not answer within 15 s" }, true)]).toEqual([
      ["The thread couldn't start: t3 did not answer within 15 s", "danger", false, null, true, null],
      ["The thread couldn't start: t3 did not answer within 15 s", "danger", false, null, false, null],
    ]);
  });

  it("keeps the line and Open in T3 on a settled review", () => {
    expect(said({ kind: "started", link: LINK }, true)).toEqual(["Discussion started in T3", "muted", false, LINK, false, "talk"]);
  });
});
