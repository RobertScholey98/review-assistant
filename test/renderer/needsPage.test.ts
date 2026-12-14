import { describe, expect, it } from "vitest";
import type { ChainEntry, ChainN, ChainView, ItemId, ReviewId, RoundN, ThreadN } from "../../src/core/types";
import { chainsOnQuestion, dismissedLine, isDismissed, jumpTarget, needsChip, placeAt, questionAnchor, questionsOf, questionStatus, scrollBackBy, setDismissed } from "../../src/renderer/needsPage";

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

  it("says a queued request goes with Send changes", () => {
    expect(questionStatus(chainOf(1, [request(1, null)]))).toBe("Request queued. It goes with Send changes");
  });

  it("follows a sent request through its round, and never calls the question settled", () => {
    expect(questionStatus(chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind: "sending" } } }))).toBe("Sending in round 2");
    expect(questionStatus(chainOf(1, [request(1, 2)], { round: working }))).toBe("Sent in round 2. The author has it");
    expect(questionStatus(chainOf(1, [request(1, 2), authorReply(2)], { round: working }))).toBe("Sent in round 2. The author replied");
    expect(questionStatus(chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind: "unsent", error: "no" } } }))).toBe("Round 2 was not sent. Retry is on the comment");
    for (const kind of ["stopped", "failed", "lost"] as const) expect(questionStatus(chainOf(1, [request(1, 2)], { round: { n: 2 as RoundN, status: { kind } } }))).toBe("Round 2 ended before the author replied");
  });

  it("reads the latest of the user's words, so a new request after a reply is queued again", () => {
    expect(questionStatus(chainOf(1, [request(1, 2), authorReply(2), request(3, null)], { round: null }))).toBe("Request queued. It goes with Send changes");
  });

  it("follows an Ask to its answer", () => {
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "sending" }, link: null } }))).toBe("Sending your question");
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "working" }, link: null } }))).toBe("You asked. A thread is answering");
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "blocked" }, link: null } }))).toBe("You asked. The answer waits on you in T3");
    expect(questionStatus(chainOf(1, [ask(1)], { ask: { status: { kind: "unsent", error: "no" }, link: null } }))).toBe("Your question wasn't answered. Retry is on the comment");
    expect(questionStatus(chainOf(1, [ask(1), askReply(2)], { ask: { status: { kind: "working" }, link: null } }))).toBe("You asked. The answer is in the comment");
  });

  it("names a comment, its discussion and an approval", () => {
    expect(questionStatus(chainOf(1, [comment(1)]))).toBe("You commented");
    expect(questionStatus(chainOf(1, [comment(1), authorReply(2)]))).toBe("You commented. The author replied");
    expect(questionStatus(chainOf(1, [comment(1)], { discuss: { kind: "starting" } }))).toBe("A thread is starting in T3 to discuss it");
    expect(questionStatus(chainOf(1, [comment(1)], { discuss: { kind: "started", link: null } }))).toBe("You discussed it in T3");
    expect(questionStatus(chainOf(1, [request(1, 2), authorReply(2)], { state: "approved", round: working }))).toBe("You approved your comment on it");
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
  const blocks = [
    { target: "[data-item-head]", nth: 0, label: "the top", top: -400, height: 100 },
    { target: '[data-section="weigh"]', nth: 0, label: "Weigh it", top: -280, height: 300 },
    { target: '[data-section="risk"]', nth: 0, label: "What it costs", top: 40, height: 200 },
  ];

  it("saves the block whose top is nearest the line, of those that reach past it", () => {
    expect(placeAt(item, blocks, 0)).toEqual({ item, target: '[data-section="risk"]', nth: 0, label: "What it costs", offset: -40, height: 200 });
    expect(placeAt(item, blocks, -200)).toEqual({ item, target: '[data-section="weigh"]', nth: 0, label: "Weigh it", offset: 80, height: 300 });
    expect(placeAt(item, blocks, 500)).toBeNull();
  });

  it("puts the line back at the same offset, or the same share of a block whose height changed", () => {
    const place = { offset: 80, height: 300 };
    expect(scrollBackBy(place, 500, 300, 0)).toBe(580);
    expect(scrollBackBy(place, 500, 600, 0)).toBe(660);
    expect(scrollBackBy({ offset: -40, height: 200 }, 100, 400, 0)).toBe(60);
  });
});
