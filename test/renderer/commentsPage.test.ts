import { describe, expect, it } from "vitest";
import { sectionHeading, type ChainAnchor, type ChainEntry, type ChainN, type ChainState, type ChainView, type ItemId, type ListedChain, type ReviewView, type RoundN, type SectionId, type ThreadN } from "../../src/core/types";
import { chainCounts, commentGroups, copiedLine, copyText, EMPTY_LINE, FILTER_LABEL, filterLine, GONE_LINE, stateCounts, waitingCount, waitingItems, waitingWords } from "../../src/renderer/commentsPage";

const AT = "2026-01-01T00:00:00.000Z";
const TOKENS = "colour-tokens" as ItemId;
const BUTTON = "button-one-shape" as ItemId;
const QUIET = "quiet-item" as ItemId;
const GONE = "old-banner" as ItemId;

const comment = (seq: number, text: string): ChainEntry => ({ kind: "comment", seq, text, at: AT });
const request = (seq: number, text: string, round: number | null = null): ChainEntry => ({ kind: "request", seq, text, round: round as RoundN | null, at: AT });
const ask = (seq: number, text: string): ChainEntry => ({ kind: "ask", seq, text, at: AT, delivery: { state: "sent", at: AT } });
const reply = (seq: number, text: string, by: "author" | "ask" = "author"): ChainEntry => ({ kind: "reply", seq, text, at: AT, by: by === "author" ? { kind: "author", thread: 2 as ThreadN } : { kind: "ask" } });

// The server names a chain's section from its item, as `sectionHeading` does; these items add no sections.
const listed = (n: number, anchor: ChainAnchor, state: ChainState, entries: readonly ChainEntry[], gone = false): ListedChain => ({
  n: n as ChainN,
  anchor,
  state,
  entries,
  gone,
  sectionHeading: anchor.kind === "section" ? sectionHeading(anchor.section, null) : null,
});
const whole = (n: number, state: ChainState, entries: readonly ChainEntry[]): ChainView => ({
  ...listed(n, { kind: "review" }, state, entries),
  round: null,
  ask: null,
  discuss: { kind: "none" },
  createdAt: AT,
  alsoChanged: [],
});
const section = (item: ItemId, at: SectionId, quote: string): ChainAnchor => ({ kind: "section", item, section: at, quote });

const LONG = "Is 20 the right limit for the retries, or should it follow the server's Retry-After header when the server sends one back?";

/** A review with a chain about the whole review, two on one item, one on another, an item with none, and a removed item's chain. */
const REVIEW: Pick<ReviewView, "chains" | "itemChains" | "items"> = {
  items: [
    { id: TOKENS, title: "Colours come from `tokens`" },
    { id: QUIET, title: "An item nobody commented on" },
    { id: BUTTON, title: "Buttons have one shape" },
  ] as unknown as ReviewView["items"],
  chains: [whole(1, "working", [request(1, "Order the chapters by risk.", 1)])],
  itemChains: [
    listed(2, { kind: "diff", item: TOKENS, diff: { file: "src/theme.ts", lines: { from: 2, to: 4, side: "after" } }, quote: "export const accent = blue;" }, "approved", [request(1, "Name it brand.", 1), reply(2, "Renamed it.")]),
    listed(3, section(BUTTON, "summary", "Every button\nis 8px round"), "open", [comment(1, "Why 8?"), request(2, "Make it 6.")]),
    listed(4, section(TOKENS, "risk", "b is 20 now"), "waiting", [ask(1, LONG), reply(2, "Twenty is the most the server takes.\n\nSee `retry.ts`.", "ask")]),
    listed(5, { kind: "item", item: GONE }, "open", [comment(1, "Is this banner still needed?")], true),
    listed(6, { kind: "item", item: BUTTON }, "waiting", [request(1, "Add a test.", 1), reply(2, "Added one.")]),
  ],
};

describe("the Comments page's groups", () => {
  it("lists the whole review first, then each item in the review's order, then the removed items, each with its rows by number", () => {
    expect(commentGroups(REVIEW, "all").map((group) => [group.key, group.title, group.item, group.gone, group.rows.map((row) => row.n)])).toEqual([
      ["review", "The whole review", null, false, [1]],
      [`item ${TOKENS}`, "Colours come from tokens", TOKENS, false, [2, 4]],
      [`item ${BUTTON}`, "Buttons have one shape", BUTTON, false, [3, 6]],
      [`gone ${GONE}`, "A removed item", GONE, true, [5]],
    ]);
  });

  it.each([
    ["open", [[`item ${BUTTON}`, [3]], [`gone ${GONE}`, [5]]]],
    ["working", [["review", [1]]]],
    ["waiting", [[`item ${TOKENS}`, [4]], [`item ${BUTTON}`, [6]]]],
    ["approved", [[`item ${TOKENS}`, [2]]]],
  ] as const)("shows only the %s chains, and leaves out a group with none", (filter, want) => {
    expect(commentGroups(REVIEW, filter).map((group) => [group.key, group.rows.map((row) => row.n)])).toEqual(want);
  });

  it("is empty for a review with no chain, whatever the filter", () => {
    const none = { ...REVIEW, chains: [], itemChains: [] };
    expect(commentGroups(none, "all")).toEqual([]);
    expect(commentGroups(none, "waiting")).toEqual([]);
  });
});

describe("a row of the Comments page", () => {
  const rows = new Map(commentGroups(REVIEW, "all").flatMap((group) => group.rows.map((row) => [row.n as number, row] as const)));

  it("of a chain about the whole review has no quote, and its button names the whole review", () => {
    expect(rows.get(1)).toEqual({
      n: 1,
      state: "working",
      about: "About the whole review",
      quote: null,
      first: { who: "You asked for a change", words: "Order the chapters by risk." },
      reply: null,
      entries: "1 entry",
      name: "the comment on the whole review: Order the chapters by risk.",
    });
  });

  it("of a chain from the diff gives the file and lines, the quote, and the latest reply with who wrote it", () => {
    expect(rows.get(2)).toEqual({
      n: 2,
      state: "approved",
      about: "Selected in the diff of `src/theme.ts`, lines 2 to 4 as the tip has them",
      quote: "export const accent = blue;",
      first: { who: "You asked for a change", words: "Name it brand." },
      reply: { who: "The author replied", words: "Renamed it." },
      entries: "2 entries",
      name: "the comment on Colours come from tokens: Name it brand.",
    });
  });

  it("of a chain about a selection gives its section and the start of its quote on one line, and starts the first words", () => {
    expect(rows.get(3)).toMatchObject({ about: "Under What it does", quote: "Every button is 8px round", first: { who: "You commented", words: "Why 8?" }, reply: null, entries: "2 entries" });
    expect(rows.get(4)).toMatchObject({
      about: "Under What it costs",
      first: { who: "You asked", words: "Is 20 the right limit for the retries, or should it follow the server's Retry-A…" },
      reply: { who: "Answer", words: "Twenty is the most the server takes. See retry.ts." },
      name: "the comment on Colours come from tokens: Is 20 the right limit for the retries, or should it follow…",
    });
  });

  it("of a chain about the whole item gives no quote", () => {
    expect(rows.get(6)).toMatchObject({ about: "About the whole item", quote: null, reply: { who: "The author replied", words: "Added one." } });
  });

  it("of a removed item's chain names a removed item, which says it opens nowhere", () => {
    expect(rows.get(5)).toMatchObject({ name: "the comment on a removed item: Is this banner still needed?", about: "About the whole item", first: { who: "You commented", words: "Is this banner still needed?" } });
    expect(GONE_LINE).toBe("The original item was removed. Its conversation is still available in Writer details.");
  });
});

describe("the Comments page's counts and filter", () => {
  it("counts every chain, and each state", () => {
    expect(chainCounts(REVIEW)).toEqual({ all: 6, open: 2, working: 1, waiting: 2, approved: 1 });
  });

  it("gives the overview a count for each state in the filter's order, worded for its link", () => {
    expect(stateCounts(REVIEW)).toEqual([
      { state: "open", count: 2, label: "2 open" },
      { state: "working", count: 1, label: "1 working" },
      { state: "waiting", count: 2, label: "2 waiting on you" },
      { state: "approved", count: 1, label: "1 approved" },
    ]);
    expect(stateCounts({ chains: [], itemChains: [] }).map((count) => count.label)).toEqual(["0 open", "0 working", "0 waiting on you", "0 approved"]);
  });

  it("names each filter", () => {
    expect(FILTER_LABEL).toEqual({ all: "All", open: "Open", working: "Working", waiting: "Waiting", approved: "Approved" });
  });

  it.each([
    ["all", 5, "5 comments showing."],
    ["all", 1, "1 comment showing."],
    ["waiting", 2, "2 waiting comments showing."],
    ["open", 1, "1 open comment showing."],
    ["all", 0, "You haven't commented on this review yet."],
    ["open", 0, "No comment is open. An open comment is one no agent has yet."],
    ["working", 0, "No agent is at work on a comment."],
    ["waiting", 0, "No reply waits on you."],
    ["approved", 0, "You haven't approved a comment yet."],
  ] as const)("says what %s shows with %i chains", (filter, count, want) => {
    expect(filterLine(filter, count)).toBe(want);
  });

  it("says an empty filter in words", () => {
    expect(EMPTY_LINE.waiting).toBe("No reply waits on you.");
  });
});

describe("Copy all", () => {
  it("puts each chain the filter shows on the clipboard as plain text, in the page's order, with what each entry was", () => {
    expect(copyText(REVIEW, "all")).toBe(
      [
        "The whole review\n\nAsked for a change:\nOrder the chapters by risk.",
        "Colours come from tokens\n\nSelected in the diff of src/theme.ts, lines 2 to 4 as the tip has them:\n> export const accent = blue;\n\nAsked for a change:\nName it brand.\n\nThe author replied:\nRenamed it.",
        "Colours come from tokens\n\nUnder What it costs:\n> b is 20 now\n\nAsked:\n" + LONG + "\n\nAnswer:\nTwenty is the most the server takes.\n\nSee `retry.ts`.",
        "Buttons have one shape\n\nUnder What it does:\n> Every button\n> is 8px round\n\nCommented:\nWhy 8?\n\nAsked for a change:\nMake it 6.",
        "Buttons have one shape\n\nAbout the whole item\n\nAsked for a change:\nAdd a test.\n\nThe author replied:\nAdded one.",
        "A removed item (old-banner)\n\nAbout the whole item\n\nCommented:\nIs this banner still needed?",
      ].join("\n\n---\n\n") + "\n",
    );
  });

  it("names a chain on the why, the evidence or the steps by the section's heading", () => {
    const on = (n: number, at: SectionId) => listed(n, section(TOKENS, at, "the words"), "open", [comment(1, "Why?")]);
    const three = { ...REVIEW, chains: [], itemChains: [on(10, "why"), on(11, "evidence"), on(12, "steps")] };
    expect(commentGroups(three, "all")[0]?.rows.map((row) => row.about)).toEqual(["Under Why it is done this way", "Under Evidence", "Under See it yourself"]);
    expect(copyText(three, "all")).toContain("Colours come from tokens\n\nUnder See it yourself:\n> the words");
  });

  it("names a chain in a section the item's agent added by the heading the server gives", () => {
    const added = { ...listed(13, section(TOKENS, "page:change", "the words"), "open", [comment(1, "Why?")]), sectionHeading: "On screen" };
    expect(commentGroups({ ...REVIEW, chains: [], itemChains: [added] }, "all")[0]?.rows.map((row) => row.about)).toEqual(["Under On screen"]);
  });

  it("quotes words with Windows line ends one line at a time", () => {
    const crlf = { ...REVIEW, chains: [], itemChains: [listed(8, section(TOKENS, "risk", "one\r\ntwo"), "open", [comment(1, "Both?")])] };
    expect(copyText(crlf, "all")).toBe("Colours come from tokens\n\nUnder What it costs:\n> one\n> two\n\nCommented:\nBoth?\n");
  });

  it("copies only what the filter shows, and nothing when it shows none", () => {
    expect(copyText(REVIEW, "approved")).toBe("Colours come from tokens\n\nSelected in the diff of src/theme.ts, lines 2 to 4 as the tip has them:\n> export const accent = blue;\n\nAsked for a change:\nName it brand.\n\nThe author replied:\nRenamed it.\n");
    expect(copyText({ ...REVIEW, chains: [], itemChains: [] }, "all")).toBe("");
  });

  it("says how many chains it copied", () => {
    expect(copiedLine(1)).toBe("Copied 1 comment to the clipboard.");
    expect(copiedLine(6)).toBe("Copied 6 comments to the clipboard.");
  });
});

describe("the sidebar's marks of replies that wait", () => {
  const open = { settledAt: null } as ReviewView["review"];
  const settled = { settledAt: AT } as ReviewView["review"];
  const removedWaits = { review: open, chains: REVIEW.chains, itemChains: [...REVIEW.itemChains, listed(7, { kind: "item", item: GONE }, "waiting", [request(1, "Drop it."), reply(2, "Dropped.")], true)] };

  it("marks each item with a chain waiting on the user, and never a removed item", () => {
    expect([...waitingItems(removedWaits)].sort()).toEqual([BUTTON, TOKENS].sort());
    expect([...waitingItems({ review: open, chains: [], itemChains: [] })]).toEqual([]);
  });

  it("counts a removed item's chain that waits, since the page can approve it", () => {
    expect(waitingCount(removedWaits)).toBe(3);
  });

  it("marks and counts nothing on a settled review", () => {
    expect([...waitingItems({ ...removedWaits, review: settled })]).toEqual([]);
    expect(waitingCount({ ...removedWaits, review: settled })).toBe(0);
  });

  it("words the Comments entry's count", () => {
    expect(waitingWords(1)).toBe("1 comment waits on you");
    expect(waitingWords(3)).toBe("3 comments wait on you");
  });
});
