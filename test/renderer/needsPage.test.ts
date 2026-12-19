import { describe, expect, it } from "vitest";
import { commentEntries, conversationOf } from "../../src/renderer/chainPage";
import type { ChainEntry, ChainN, ChainView, ItemId, ReviewId, RoundN, ThreadN } from "../../src/core/types";
import { chainsOnQuestion, dismissedLine, isDismissed, jumpTarget, needsChip, placeAt, placeOnJump, questionAnchor, questionsOf, questionStatus, scrollBackBy, setDismissed, type ReadingPlace, type Spot, type Step } from "../../src/renderer/needsPage";

const item = "colour-tokens" as ItemId;
const T0 = "2026-01-01T00:00:00.000Z";
const QUESTION = "Should charts have a token of `their own`?";
const OTHER = "Is the spinner announced once?";

const request = (seq: number, round: number | null): ChainEntry => ({ kind: "request", seq, text: "Add one.", round: round as RoundN | null, at: T0 });
const comment = (seq: number): ChainEntry => ({ kind: "comment", seq, text: "Yes.", at: T0 });
const ask = (seq: number): ChainEntry => ({ kind: "ask", seq, text: "Why?", at: T0, delivery: { state: "sent", at: T0 } });
const authorReply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Done.", by: { kind: "author", thread: 1 as ThreadN }, at: T0 });
const askReply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Because.", by: { kind: "ask" }, at: T0 });

const chainOf = (n: number, entries: readonly ChainEntry[], more: Partial<ChainView> = {}): ChainView => ({
  n: n as ChainN,
  anchor: questionAnchor(item, QUESTION),
  state: "open",
  entries,
  round: null,
  ask: null,
  discuss: { kind: "none" },
  createdAt: T0,
  alsoChanged: [],
  ...more,
});

const itemOf = (open: readonly string[], chains: readonly ChainView[]) => ({ id: item, chains, content: { open } }) as unknown as Parameters<typeof questionsOf>[0];

describe("questionAnchor", () => {
  it("quotes the question whole, as plain prose, in Needs you", () => {
    expect(questionAnchor(item, QUESTION)).toEqual({ kind: "section", item, section: "needs", quote: "Should charts have a token of their own?" });
  });
});

describe("chainsOnQuestion", () => {
  it("shows replies under the matching writer message exactly once, with their original destinations", () => {
    const answer = chainOf(3, [request(1, 2), authorReply(2)]);
    const other = chainOf(4, [comment(1)], { anchor: questionAnchor(item, OTHER) });
    const unrelated = chainOf(5, [comment(1)], { anchor: { kind: "item", item } });
    const chains = [other, unrelated, answer];
    const entries = commentEntries(chainsOnQuestion({ id: item, chains }, QUESTION));
    expect(entries.map(e => [e.chain, e.entry.seq, e.mine, e.round])).toEqual([[3, 1, true, null], [3, 2, false, 2]]);
    expect(conversationOf(chains).map(e => e.chain)).toEqual([5]);
  });

  it("finds only the chains that quote the question whole from Needs you, oldest first", () => {
    const later = chainOf(4, [comment(1)]);
    const first = chainOf(2, [comment(1)]);
    const part = chainOf(3, [comment(1)], { anchor: { kind: "section", item, section: "needs", quote: "Should charts" } });
    const elsewhere = chainOf(5, [comment(1)], { anchor: { kind: "section", item, section: "risk", quote: "Should charts have a token of their own?" } });
    const whole = chainOf(6, [comment(1)], { anchor: { kind: "item", item } });
    const other = chainOf(7, [comment(1)], { anchor: { kind: "section", item: "spinner" as ItemId, section: "needs", quote: "Should charts have a token of their own?" } });
    expect(chainsOnQuestion({ id: item, chains: [later, part, elsewhere, first, whole, other] }, QUESTION).map((c) => c.n)).toEqual([2, 4]);
  });
});

describe("questionStatus", () => {
  const working = { n: 2 as RoundN, status: { kind: "working" as const } };
  const text = (chain: ChainView, settled = false) => questionStatus(chain, settled).text;
  const fine = (text: string) => ({ text, trouble: false });
  const trouble = (text: string) => ({ text, trouble: true });

  it("says a queued request goes with Send changes", () => {
    expect(questionStatus(chainOf(1, [request(1, null)]))).toEqual(fine("Request queued. It goes with Send changes"));
  });

  it("follows a sent request through its round, and never calls the question settled", () => {
    expect(questionStatus(chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind: "sending" } } }))).toEqual(fine("Sending in round 2"));
    expect(questionStatus(chainOf(1, [request(1, 2)], { round: working }))).toEqual(fine("Sent in round 2. The author has it"));
    expect(questionStatus(chainOf(1, [request(1, 2), authorReply(2)], { round: working }))).toEqual(fine("Sent in round 2. The author replied"));
  });

  it("marks a round that didn't go as trouble, and points to Retry while the comment offers it", () => {
    const unsent = chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind: "unsent", error: "no" } } });
    expect(questionStatus(unsent)).toEqual(trouble("Round 2 was not sent. Retry is on the comment"));
    for (const kind of ["stopped", "failed", "lost"] as const) expect(questionStatus(chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind } } }))).toEqual(trouble("Round 2 ended before the author replied. Retry is on the comment"));
    // A comment that is not open offers no Retry on its round, and neither does a settled review.
    expect(questionStatus({ ...unsent, state: "waiting" })).toEqual(trouble("Round 2 was not sent"));
    expect(questionStatus(unsent, true)).toEqual(trouble("Round 2 was not sent"));
  });

  it("reads the latest of the user's words, so a new request after a reply is queued again", () => {
    expect(text(chainOf(1, [request(1, 2), authorReply(2), request(3, null)], { round: null }))).toBe("Request queued. It goes with Send changes");
  });

  it("follows an Ask to its answer, and marks one that wasn't answered as trouble", () => {
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "sending" }, link: null } }))).toEqual(fine("Sending your question"));
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "working" }, link: null } }))).toEqual(fine("You asked. A thread is answering"));
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "blocked" }, link: null } }))).toEqual(fine("You asked. The answer waits on you in T3"));
    expect(questionStatus(chainOf(1, [ask(1), askReply(2)], { ask: { status: { kind: "working" }, link: null } }))).toEqual(fine("You asked. The answer is in the comment"));
    for (const status of [{ kind: "unsent", error: "no" }, { kind: "stopped" }, { kind: "failed" }, { kind: "lost" }] as const) {
      const chain = chainOf(1, [ask(1)], { ask: { status, link: null } });
      expect(questionStatus(chain)).toEqual(trouble("Your question wasn't answered. Retry is on the comment"));
      expect(questionStatus(chain, true)).toEqual(trouble("Your question wasn't answered"));
    }
  });

  it("names a comment, its discussion and an approval", () => {
    expect(questionStatus(chainOf(1, [comment(1)]))).toEqual(fine("You commented"));
    expect(text(chainOf(1, [comment(1), authorReply(2)]))).toBe("You commented. The author replied");
    expect(text(chainOf(1, [comment(1)], { discuss: { kind: "starting" } }))).toBe("A thread is starting in T3 to discuss it");
    expect(text(chainOf(1, [comment(1)], { discuss: { kind: "started", link: null } }))).toBe("You discussed it in T3");
    expect(questionStatus(chainOf(1, [request(1, 2), authorReply(2)], { state: "approved", round: working }))).toEqual(fine("You approved your comment on it"));
  });

  it("tells a discussion that failed to start from a comment, with Retry but on a settled review", () => {
    const failed = chainOf(1, [comment(1)], { discuss: { kind: "failed", error: "T3 is not running" } });
    expect(questionStatus(failed)).toEqual(trouble("The thread to discuss it didn't start. Retry is on the comment"));
    expect(questionStatus(failed, true)).toEqual(trouble("The thread to discuss it didn't start"));
    expect(questionStatus(chainOf(1, [comment(1), authorReply(2)], { discuss: { kind: "failed", error: "no" } })).trouble).toBe(true);
  });
});

describe("questionsOf, jumpTarget and needsChip", () => {
  it("gives each question its latest chain, and jumps to the first no chain answers", () => {
    const questions = questionsOf(itemOf([QUESTION, OTHER], [chainOf(1, [comment(1)]), chainOf(3, [request(1, null)])]));
    expect(questions.map((q) => [q.i, q.latest?.n ?? null])).toEqual([
      [0, 3],
      [1, null],
    ]);
    expect(jumpTarget(questions)?.i).toBe(1);
  });

  it("jumps to the first question once every one has a reply, and nowhere on an item that asks nothing", () => {
    const answered = questionsOf(itemOf([QUESTION], [chainOf(1, [comment(1)])]));
    expect(jumpTarget(answered)?.i).toBe(0);
    expect(jumpTarget([])).toBeNull();
    expect(needsChip([], false)).toBeNull();
  });

  it("keeps the author's count whatever the user replied, and says the replies apart from it", () => {
    const none = questionsOf(itemOf([QUESTION, OTHER], []));
    const one = questionsOf(itemOf([QUESTION, OTHER], [chainOf(1, [comment(1)])]));
    const single = questionsOf(itemOf([QUESTION], [chainOf(1, [comment(1)])]));
    expect(needsChip(none, false)).toEqual({ text: "Needs you · 2", replied: null, label: "Needs you, 2 questions. Go to them" });
    expect(needsChip(one, true)).toEqual({ text: "Needs you · 2", replied: "1 replied", label: "Needs you, 2 questions, dismissed, you replied to 1. Go to them" });
    expect(needsChip(single, false)).toEqual({ text: "Needs you · 1", replied: "replied", label: "Needs you, 1 question, you replied to 1. Go to it" });
  });
});

describe("dismissedLine", () => {
  it("says the one question as plain prose, or how many", () => {
    expect(dismissedLine([{ text: QUESTION }])).toBe("Should charts have a token of their own?");
    expect(dismissedLine([{ text: QUESTION }, { text: OTHER }])).toBe("2 questions, dismissed");
  });
});

describe("isDismissed and setDismissed", () => {
  const review = "dismiss-test" as ReviewId;

  it("holds a dismissal per item and review, and drops it on Show", () => {
    expect(isDismissed(review, item, [QUESTION])).toBe(false);
    setDismissed(review, item, [QUESTION]);
    expect(isDismissed(review, item, [QUESTION])).toBe(true);
    expect(isDismissed(review, "spinner" as ItemId, [QUESTION])).toBe(false);
    expect(isDismissed("other" as ReviewId, item, [QUESTION])).toBe(false);
    setDismissed(review, item, null);
    expect(isDismissed(review, item, [QUESTION])).toBe(false);
  });

  it("brings the card back when the author adds or rewrites a question, and stays dismissed when one is taken away", () => {
    setDismissed(review, item, [QUESTION, OTHER]);
    expect(isDismissed(review, item, [QUESTION, OTHER])).toBe(true);
    expect(isDismissed(review, item, [QUESTION])).toBe(true);
    expect(isDismissed(review, item, [QUESTION, OTHER, "A third?"])).toBe(false);
    expect(isDismissed(review, item, [`${QUESTION} Or none?`, OTHER])).toBe(false);
    expect(isDismissed(review, item, [])).toBe(false);
    setDismissed(review, item, null);
  });
});

describe("placeAt and scrollBackBy", () => {
  type Box = { readonly top: number; readonly height: number };
  const spot = (sel: string, box: Box, more: Partial<Spot> = {}): Spot => ({ sel, nth: 0, label: null, scales: true, inner: [], ...box, ...more });
  const block = (id: string, label: string, box: Box, more: Partial<Spot> = {}) => spot(`[data-section="${id}"]`, box, { label, ...more });
  /** Where each of the place's steps lies on a page laid out as `spots`, found by selector and match as Back finds them. */
  const lay = (place: ReadingPlace, spots: readonly Spot[]): (Box | null)[] => {
    let level = spots;
    let gone = false;
    return place.steps.map((step) => {
      const found = gone ? undefined : level.find((s) => s.sel === step.sel && s.nth === step.nth);
      if (found === undefined) {
        gone = true;
        return null;
      }
      level = found.inner;
      return { top: found.top, height: found.height };
    });
  };
  const head = spot("[data-item-head]", { top: -400, height: 100 }, { label: "the top" });

  it("saves the block the line falls in, and its offset from the block's own top", () => {
    const spots = [head, block("why", "Why", { top: -280, height: 300 }), block("risk", "What it costs", { top: 40, height: 200 })];
    expect(placeAt(item, spots, 100)).toEqual({ item, label: "What it costs", steps: [{ sel: '[data-section="risk"]', nth: 0, label: "What it costs", scales: true, offset: 60, height: 200 }] });
    // A line in the gap under a block reads that block, and one above every block the first.
    expect(placeAt(item, spots, 30)?.steps[0]).toMatchObject({ sel: '[data-section="why"]', offset: 310 });
    expect(placeAt(item, spots, -500)?.steps[0]).toMatchObject({ sel: "[data-item-head]", offset: -100 });
    expect(placeAt(item, [], 0)).toBeNull();
  });

  it("keeps a gap relative to the bottom of the block or picture above it", () => {
    const page = (height: number) => [
      block("files", "The files", { top: 0, height }, { scales: false }),
      block("risk", "What it costs", { top: height + 16, height: 140 }),
    ];
    const gap = placeAt(item, page(400), 410);
    if (gap === null) throw new Error("no place");
    expect(scrollBackBy(gap, lay(gap, page(820)), 410)).toBe(420);
    expect(scrollBackBy(gap, lay(gap, page(100)), 410)).toBe(-300);

    const pictures = (height: number) => [
      block("shots", "More pictures", { top: 0, height: height + 256 }, {
        scales: false,
        inner: [spot('[data-shot="1"]', { top: 40, height }), spot('[data-shot="2"]', { top: 56 + height, height: 200 })],
      }),
    ];
    const between = placeAt(item, pictures(400), 450);
    if (between === null) throw new Error("no place");
    expect(scrollBackBy(between, lay(between, pictures(600)), 450)).toBe(200);
  });

  it("makes no place from Needs you itself, and reads the block after it from the gap under it", () => {
    const needs = block("needs", "Needs you", { top: -20, height: 200 }, { skip: true });
    const spots = [head, block("why", "Why", { top: -280, height: 250 }), needs, block("risk", "What it costs", { top: 196, height: 200 })];
    expect(placeAt(item, spots, 16)).toBeNull();
    expect(placeAt(item, spots, 190)?.steps[0]).toMatchObject({ sel: '[data-section="risk"]', offset: -6 });
    expect(placeAt(item, spots, -100)?.label).toBe("Why");
  });

  it("goes down to the one picture pair the line is in, and names the place by the block around it", () => {
    const pairs = [0, 1, 2].map((i) => spot(`[data-shot="${i + 1}"]`, { top: 100 + i * 220, height: 200 }));
    const spots = [block("evidence", "Evidence", { top: 0, height: 800 }, { scales: false, inner: [block("shots", "More pictures", { top: 80, height: 700 }, { scales: false, inner: pairs })] })];
    const place = placeAt(item, spots, 360);
    expect(place?.label).toBe("More pictures");
    expect(place?.steps.map((s) => [s.sel, s.offset])).toEqual([
      ['[data-section="evidence"]', 360],
      ['[data-section="shots"]', 280],
      ['[data-shot="2"]', 40],
    ]);
  });

  it("keeps the line on its picture when the pairs reflow unevenly", () => {
    const at = (heights: readonly number[]) => {
      let top = 100;
      const pairs = heights.map((height, i) => {
        const pair = spot(`[data-shot="${i + 1}"]`, { top, height });
        top += height + 16;
        return pair;
      });
      return [block("shots", "More pictures", { top: 80, height: top - 80 }, { scales: false, inner: pairs })];
    };
    const before = at([200, 200, 200]);
    const place = placeAt(item, before, 380);
    expect(place?.steps.at(-1)).toMatchObject({ sel: '[data-shot="2"]', offset: 64, height: 200 });
    if (place === null) throw new Error("no place");
    // The panel closed: the first pair grew by 180 and the second by 100, which a share of More pictures would miss.
    const after = at([380, 300, 200]);
    const by = scrollBackBy(place, lay(place, after), 380);
    const second = after[0]?.inner[1];
    expect(second).toBeDefined();
    if (second === undefined || by === null) throw new Error("no second pair");
    // The line lands as far down the second pair as it was, 64 of 200, which is 96 of its 300 now.
    expect(380 + by - second.top).toBe(96);
  });

  it("keeps the line on a section of Also on file when a file's row opens or shuts above it", () => {
    const page = (row: number) => [
      block("evidence", "Evidence", { top: 0, height: 300 + row }, { scales: false, inner: [block("files", "The files", { top: 100, height: 180 + row }, { scales: false, inner: [spot('[data-file="src/a.ts"]', { top: 120, height: 40 + row }, { scales: false })] })] }),
      spot("[data-on-file]", { top: 320 + row, height: 600 }, { label: "Also on file", scales: false, inner: [block("risk", "What it costs", { top: 360 + row, height: 300 })] }),
    ];
    const place = placeAt(item, page(0), 460);
    expect(place?.label).toBe("What it costs");
    if (place === null) throw new Error("no place");
    for (const row of [0, 420]) {
      const now = page(row);
      const by = scrollBackBy(place, lay(place, now), 460);
      expect(by).toBe(row);
    }
  });

  it("keeps the line on a file's row when its excerpts open or shut under the line, and falls back to the row when an excerpt goes", () => {
    const files = (open: boolean) => [
      block("files", "The files", { top: 0, height: open ? 500 : 100 }, {
        scales: false,
        inner: [spot('[data-file="src/a.ts"]', { top: 20, height: open ? 460 : 40 }, { scales: false, inner: open ? [spot("[data-excerpt]", { top: 80, height: 180 }), spot("[data-excerpt]", { top: 276, height: 180 }, { nth: 1 })] : [] })],
      }),
    ];
    // The line on the row's path, shut: opening the row grows it under the line, and the line stays on the path.
    const onPath = placeAt(item, files(false), 30);
    if (onPath === null) throw new Error("no place");
    expect(onPath.steps.at(-1)).toMatchObject({ sel: '[data-file="src/a.ts"]', offset: 10, scales: false });
    expect(scrollBackBy(onPath, lay(onPath, files(true)), 30)).toBe(0);
    // The line in the second excerpt: shutting the row takes it away, and the line goes to the row, within what it holds.
    const inExcerpt = placeAt(item, files(true), 300);
    if (inExcerpt === null) throw new Error("no place");
    expect(inExcerpt.steps.map((s) => [s.sel, s.nth, s.offset])).toEqual([
      ['[data-section="files"]', 0, 300],
      ['[data-file="src/a.ts"]', 0, 280],
      ["[data-excerpt]", 1, 24],
    ]);
    const shut = lay(inExcerpt, files(false));
    expect(shut.map((box) => box !== null)).toEqual([true, true, false]);
    // Where the excerpt began in the row, 256 down, is past the 40 it holds now, so the line goes to its last pixel.
    expect(scrollBackBy(inExcerpt, shut, 300)).toBe(20 + 39 - 300);
    // Opened again, the excerpt is back and the line returns to it.
    expect(scrollBackBy(inExcerpt, lay(inExcerpt, files(true)), 300)).toBe(0);
  });

  it("scales the line on an element that grows with its own words, and never on one whose height came from what opened inside it", () => {
    const words = { steps: [{ sel: '[data-section="why"]', nth: 0, label: "Why", scales: true, offset: 80, height: 300 }] };
    expect(scrollBackBy(words, [{ top: 500, height: 300 }], 0)).toBe(580);
    expect(scrollBackBy(words, [{ top: 500, height: 600 }], 0)).toBe(660);
    expect(scrollBackBy({ steps: [{ ...words.steps[0], offset: -40, height: 200 } as Step] }, [{ top: 100, height: 400 }], 0)).toBe(60);
    const row = { steps: [{ sel: "[data-comments]", nth: 0, label: "Comments", scales: false, offset: 80, height: 300 }] };
    expect(scrollBackBy(row, [{ top: 500, height: 600 }], 0)).toBe(580);
    expect(scrollBackBy(row, [{ top: 500, height: 50 }], 0)).toBe(549);
    expect(scrollBackBy(row, [null], 0)).toBeNull();
  });
});

describe("placeOnJump", () => {
  const place = (label: string): ReadingPlace => ({ item, label, steps: [{ sel: `[data-section="${label}"]`, nth: 0, label, scales: true, offset: 0, height: 10 }] });

  it("keeps the latest place a fresh jump finds, and the one Back holds when the jump finds none", () => {
    expect(placeOnJump(null, place("why"))?.label).toBe("why");
    // A second Q after the user scrolled to another block: Back follows them there.
    expect(placeOnJump(place("why"), place("risk"))?.label).toBe("risk");
    // A second Q from Needs you itself: the place Back holds stays.
    expect(placeOnJump(place("why"), null)?.label).toBe("why");
    expect(placeOnJump(null, null)).toBeNull();
  });
});
