import { describe, expect, it } from "vitest";
import type { DiveN, DiveTurn, DiveView, OpenDivePhase, SectionId } from "../../src/core/types";
import { diveCounts, diveNews, diveSpot, diveSteps, diveTarget, diveTree, hasClock, missedLanding, nestedIn, phaseLine, quoteLine, quoteOf, turnNote, type DiveNode, type LandedDive, type OpenDive, type SelectionRead } from "../../src/renderer/divePage";

const T0 = "2026-01-01T00:00:00.000Z";
const at = (seconds: number): number => Date.parse(T0) + seconds * 1000;
const common = (n: number, section: SectionId, parent: number | null) => ({ n: n as DiveN, section, parent: parent as DiveN | null, quote: "No end-to-end test fails a save.", diff: null, againOf: null, link: null, createdAt: T0 });

const open = (n: number, phase: OpenDivePhase, more: Partial<Pick<OpenDive, "section" | "parent" | "turns" | "since">> = {}): OpenDive => ({
  ...common(n, "risk", null),
  state: "open",
  phase,
  turns: [],
  since: T0,
  ...more,
});
const landed = (n: number, more: Partial<Pick<LandedDive, "section" | "parent" | "topic">> = {}): LandedDive => ({
  ...common(n, "risk", null),
  state: "landed",
  topic: "No-reason failures",
  answer: "A failure with no reason shows the fallback line.",
  detail: null,
  snippets: [],
  stale: false,
  landedAt: T0,
  ...more,
});

const question: DiveTurn = { kind: "question", seq: 1, number: 1, text: "Which failure do you mean, a missing reason or an empty one?", options: ["A missing reason", "An empty one"] };
const words = (seq: number, delivery: Extract<DiveTurn, { kind: "words" }>["delivery"]): DiveTurn => ({ kind: "words", seq, text: "A missing reason", replyTo: 1, delivery });
const SENT = { state: "sent", at: T0 } as const;
const WAITING = { state: "waiting" } as const;
const FAILED = { state: "failed", error: "T3 is not running" } as const;
const working = (step: Extract<OpenDivePhase, { kind: "working" }>["step"]): OpenDivePhase => ({ kind: "working", step });

describe("missedLanding", () => {
  const said = (text: string, delivery: Extract<DiveTurn, { kind: "words" }>["delivery"]): Extract<DiveTurn, { kind: "words" }> => ({ kind: "words", seq: 2, text, replyTo: null, delivery });

  it("tells nothing when no words missed the landing", () => {
    expect(missedLanding([], [], undefined)).toBe(null);
  });

  it("calls every word not sent behind a message T3 refused, the draft with them", () => {
    expect(missedLanding([said("Only the light theme, then.", FAILED)], ["And the chart?"], "And the dark theme?")).toEqual({
      line: " Your words were not sent.",
      title: "A dive landed before your words were sent",
      detail: "Only the light theme, then.\nAnd the chart?\nAnd the dark theme?",
    });
  });

  it("says words the app was still sending were on their way, and the draft was not sent", () => {
    expect(missedLanding([said("Only the light theme, then.", WAITING)], [], "And the dark theme?")).toEqual({
      line: " Your words were still on their way to T3. The words left in its chat were not sent.",
      title: "A dive landed while your words were on their way to T3",
      detail: "Only the light theme, then.\nNot sent: And the dark theme?",
    });
  });

  it("marks each line of a draft that holds words from more than one try", () => {
    expect(missedLanding([], ["And the chart?"], "And the dark theme?\nAnd the light one?")).toEqual({
      line: " Your words may not have reached it. The words left in its chat were not sent.",
      title: "A dive landed, and your words may not have reached it",
      detail: "And the chart?\nNot sent: And the dark theme?\nNot sent: And the light one?",
    });
  });

  it("claims nothing of messages no view showed", () => {
    expect(missedLanding([], ["And the chart?"], undefined)).toEqual({
      line: " Your words may not have reached it.",
      title: "A dive landed, and your words may not have reached it",
      detail: "And the chart?",
    });
  });

  it("calls words left in the tucked chat alone not sent", () => {
    expect(missedLanding([], [], "And the dark theme?")).toEqual({ line: " Your words were not sent.", title: "A dive landed before your words were sent", detail: "And the dark theme?" });
  });
});

describe("diveTree", () => {
  const shape = (nodes: readonly DiveNode[]): unknown => nodes.map((node) => [node.dive.n, shape(node.nested)]);
  const dives: DiveView[] = [
    open(2, working("running")),
    landed(1),
    landed(3, { parent: 1 as DiveN }),
    open(4, working("running"), { parent: 3 as DiveN }),
    landed(5, { section: "tests" }),
    // Its parent was removed, so it is not on the page.
    open(6, working("running"), { parent: 9 as DiveN }),
  ];

  it("puts each section's landed dives first and then the ones in progress, each holding the dives nested in it", () => {
    const tree = diveTree(dives);
    expect([...tree.keys()]).toEqual(["risk", "tests"]);
    expect(shape(tree.get("risk") ?? [])).toEqual([
      [1, [[3, [[4, []]]]]],
      [2, []],
      [6, []],
    ]);
    expect(shape(tree.get("tests") ?? [])).toEqual([[5, []]]);
  });

  it("counts a section's dives at any depth, and the ones nested in one dive", () => {
    const asking = open(7, { kind: "asked", question: { seq: 1, number: 1, text: "Which one?", options: [] }, busy: false }, { parent: 1 as DiveN });
    expect(diveCounts([...dives, asking], "risk")).toEqual({ total: 6, asking: 1 });
    expect(diveCounts(dives, "tests")).toEqual({ total: 1, asking: 0 });
    expect(diveCounts(dives, "weigh")).toEqual({ total: 0, asking: 0 });
    expect(nestedIn(dives, 1 as DiveN)).toBe(2);
    expect(nestedIn(dives, 5 as DiveN)).toBe(0);
  });
});

describe("diveTarget", () => {
  const read = (more: Partial<SelectionRead> = {}): SelectionRead => ({ quote: "No end-to-end test fails a save.", inPage: true, offLimits: false, section: "risk", parent: null, ...more });

  it("lands a selection in the section it starts in", () => {
    expect(diveTarget(read())).toEqual({ section: "risk", parent: null });
    expect(diveTarget(read({ section: "summary" }))).toEqual({ section: "summary", parent: null });
  });

  it("lands a selection in the why, the evidence or the steps there", () => {
    for (const section of ["why", "evidence", "steps"] as const) expect(diveTarget(read({ section }))).toEqual({ section, parent: null });
  });

  it("nests a selection inside a landed dive in that dive", () => {
    expect(diveTarget(read({ section: "tests", parent: "3" }))).toEqual({ section: "tests", parent: 3 });
  });

  it("gives no dive to a selection with no words, or one that starts off the item's words", () => {
    expect(diveTarget(read({ quote: "" }))).toBeNull();
    expect(diveTarget(read({ inPage: false }))).toBeNull();
    // It starts in a dive's row, its header, the chat or a button.
    expect(diveTarget(read({ offLimits: true }))).toBeNull();
    expect(diveTarget(read({ section: null }))).toBeNull();
    // The Threads section holds no words an agent wrote for the item.
    expect(diveTarget(read({ section: "threads" }))).toBeNull();
    expect(diveTarget(read({ parent: "nine" }))).toBeNull();
    expect(diveTarget(read({ parent: "0" }))).toBeNull();
  });
});

describe("quoteOf", () => {
  it("puts each block on a line of its own, and drops the space after each line", () => {
    expect(quoteOf(["No end-to-end test fails a save.  ", "A failure with no reason says no why."])).toBe("No end-to-end test fails a save.\nA failure with no reason says no why.");
    expect(quoteOf(["const a = 1;\n  return a;\t"])).toBe("const a = 1;\n  return a;");
  });

  it("drops the blank lines at either end", () => {
    expect(quoteOf(["\n  first", "second  \n"])).toBe("first\nsecond");
    expect(quoteOf(["   ", "\n"])).toBe("");
    expect(quoteOf([])).toBe("");
  });

  it("cuts a long selection at a word to the 2,000 characters a dive keeps, with an ellipsis", () => {
    // 500 words of five letters: 2,999 characters. 333 of them and the ellipsis come to 1,998.
    expect(quoteOf([Array(500).fill("alpha").join(" ")])).toBe(`${Array(333).fill("alpha").join(" ")}…`);
    expect(quoteOf(["a".repeat(2000)])).toBe("a".repeat(2000));
    // With no space to cut at, it cuts mid-word.
    expect(quoteOf(["a".repeat(2001)])).toBe(`${"a".repeat(1999)}…`);
  });

  it("makes one short line of a selection for a row", () => {
    expect(quoteLine("No end-to-end test\n  fails a save.")).toBe("No end-to-end test fails a save.");
    expect(quoteLine("A failure with no reason shows the fallback line, which says nothing of why it failed.")).toBe("A failure with no reason shows the fallback line, which say…");
  });
});

describe("phaseLine", () => {
  const plain = { spins: false, clock: null, hint: null };
  const line = (phase: OpenDivePhase, seconds = 0, turns: readonly DiveTurn[] = []) => phaseLine({ phase, turns, since: T0 }, at(seconds));

  it("says a thread is starting from the click, before the server has answered", () => {
    expect(phaseLine(null, at(9))).toEqual({ text: "Starting a thread in T3", tone: "muted", spins: true, clock: "0:00", hint: null });
  });

  it("starting", () => {
    expect(line({ kind: "starting" }, 4)).toEqual({ text: "Starting a thread in T3", tone: "muted", spins: true, clock: "0:04", hint: null });
  });

  it("start_failed", () => {
    expect(line({ kind: "start_failed", error: "T3 is not running" })).toEqual({ ...plain, text: "The thread couldn't start: T3 is not running", tone: "danger" });
  });

  it("working, unread", () => {
    expect(line(working("unread"), 3)).toEqual({ ...plain, text: "Asking T3 where this is", tone: "muted", spins: true });
    // T3 took the user's words, and no reading has answered since.
    expect(line(working("unread"), 3, [question, words(2, SENT)])).toEqual({ ...plain, text: "Sent. Asking T3 where this is.", tone: "muted", spins: true });
  });

  it("working, preparing", () => {
    expect(line(working("preparing"), 5)).toEqual({ text: "T3 is preparing the run", tone: "muted", spins: true, clock: "0:05", hint: null });
  });

  it("working, running", () => {
    expect(line(working("running"), 7)).toEqual({ text: "The agent is working", tone: "muted", spins: true, clock: "0:07", hint: "A first question usually takes 12 to 25 seconds." });
    // Once a question has come, there is no usual time to give.
    expect(line(working("running"), 12, [question, words(2, SENT)])).toEqual({ text: "The agent is working", tone: "muted", spins: true, clock: "0:12", hint: null });
    expect(line(working("running"), 39).hint).toBe("A first question usually takes 12 to 25 seconds.");
    expect(line(working("running"), 40)).toEqual({ text: "The agent is working", tone: "muted", spins: true, clock: "0:40", hint: "This is taking longer than usual. T3 says a run is still active." });
    expect(line(working("running"), 75).clock).toBe("1:15");
  });

  it("working, sending", () => {
    expect(line(working("sending"), 2, [question, words(2, WAITING)])).toEqual({ ...plain, text: "Sending your words to T3", tone: "muted", spins: true });
  });

  it("working, between", () => {
    expect(line(working("between"), 30)).toEqual({ ...plain, text: "The agent finished a turn. Checking what it left.", tone: "muted", spins: true });
  });

  it("working, unreachable", () => {
    expect(line(working("unreachable"), 30)).toEqual({ ...plain, text: "T3 isn't answering, so the app can't see where this is. It asks again every 3 seconds.", tone: "warning" });
  });

  it("asked", () => {
    const asked = (busy: boolean, text: string): OpenDivePhase => ({ kind: "asked", question: { seq: 1, number: 1, text, options: [] }, busy });
    expect(line(asked(false, "Which failure do you mean?"), 50)).toEqual({ ...plain, text: "Waiting on you: Which failure do you mean?", tone: "accent" });
    // The row is one plain line, so the backticks go.
    expect(line(asked(false, "Does `saveFailure` matter here?")).text).toBe("Waiting on you: Does saveFailure matter here?");
    expect(line(asked(true, "Which failure do you mean?"))).toEqual({ ...plain, text: "Waiting on you: Which failure do you mean?", tone: "accent", hint: "The agent is still running in T3, so it may ask something else." });
  });

  it("blocked", () => {
    expect(line({ kind: "blocked" })).toEqual({ ...plain, text: "The agent is waiting for you in T3", tone: "warning" });
  });

  it("unsent", () => {
    expect(line({ kind: "unsent", error: "T3 is not running" })).toEqual({ ...plain, text: "Your words didn't reach T3: T3 is not running", tone: "danger" });
  });

  it("stopped", () => {
    expect(line({ kind: "stopped" }, 90)).toEqual({ ...plain, text: "The agent's run ended with no question and no dive", tone: "warning" });
  });

  it("run_failed", () => {
    expect(line({ kind: "run_failed" })).toEqual({ ...plain, text: "The agent's run failed in T3", tone: "danger" });
  });

  it("lost", () => {
    expect(line({ kind: "lost" })).toEqual({ ...plain, text: "T3 no longer has this thread. Retry starts a new one.", tone: "danger" });
  });

  it("shows a clock only on the waits that have a usual length", () => {
    const clocked = (phase: OpenDivePhase): boolean => hasClock(phase);
    expect([clocked({ kind: "starting" }), clocked(working("preparing")), clocked(working("running"))]).toEqual([true, true, true]);
    expect([clocked(working("sending")), clocked(working("unread")), clocked(working("between")), clocked({ kind: "stopped" }), clocked({ kind: "blocked" })]).toEqual([false, false, false, false, false]);
  });
});

describe("diveSteps", () => {
  const steps = (phase: OpenDivePhase, turns: readonly DiveTurn[] = []) => diveSteps({ phase, turns });

  it("lists nothing until the thread has started", () => {
    expect(diveSteps(null)).toEqual([]);
    expect(steps({ kind: "starting" })).toEqual([]);
    expect(steps({ kind: "start_failed", error: "T3 is not running" })).toEqual([]);
  });

  it("says T3 prepared the run only once it runs or a question has come", () => {
    expect(steps(working("unread"))).toEqual(["Thread started in T3"]);
    // T3 names the run while it still prepares, so a named run is not enough.
    expect(steps(working("preparing"))).toEqual(["Thread started in T3"]);
    expect(steps(working("running"))).toEqual(["Thread started in T3", "T3 prepared the run"]);
    expect(steps(working("between"))).toEqual(["Thread started in T3", "T3 prepared the run"]);
    expect(steps(working("unread"), [question])).toEqual(["Thread started in T3", "T3 prepared the run"]);
  });

  it("says the user's words were sent once T3 has taken a message", () => {
    expect(steps(working("sending"), [question, words(2, WAITING)])).toEqual(["Thread started in T3", "T3 prepared the run"]);
    expect(steps(working("running"), [question, words(2, SENT)])).toEqual(["Thread started in T3", "T3 prepared the run", "Your words were sent"]);
  });
});

describe("turnNote", () => {
  const note = (delivery: Extract<DiveTurn, { kind: "words" }>["delivery"], phase: OpenDivePhase) => turnNote({ kind: "words", seq: 2, text: "A missing reason", replyTo: 1, delivery }, phase);

  it("says nothing after a message T3 has", () => {
    expect(note(SENT, working("running"))).toBeNull();
  });

  it("says a message is sending only while the app is sending it", () => {
    expect(note(WAITING, working("sending"))).toBe("sending");
    expect(note(WAITING, { kind: "starting" })).toBe("waiting for the thread");
    expect(note(WAITING, { kind: "start_failed", error: "T3 is not running" })).toBe("waiting for the thread");
    // It waits behind a message that failed, so nothing is sending it.
    expect(note(WAITING, { kind: "unsent", error: "T3 is not running" })).toBe("not sent");
    expect(note(FAILED, { kind: "unsent", error: "T3 is not running" })).toBe("not sent");
    // A lost thread reads lost before unsent, and the message behind the one T3 refused is still not sent.
    expect(note(WAITING, { kind: "lost" })).toBe("not sent");
  });
});

describe("diveNews", () => {
  const asked = (seq: number): OpenDivePhase => ({ kind: "asked", question: { seq, number: 1, text: "Which failure do you mean?", options: [] }, busy: false });

  it("tells of a question once, and of the next one", () => {
    expect(diveNews([open(1, working("running"))], [open(1, asked(3))])).toEqual([{ kind: "asked", dive: open(1, asked(3)) }]);
    expect(diveNews([open(1, asked(3))], [open(1, asked(3))])).toEqual([]);
    expect(diveNews([open(1, asked(3))], [open(1, asked(7))])).toEqual([{ kind: "asked", dive: open(1, asked(7)) }]);
  });

  it("tells of a landing the user was waiting for, and not of a dive first seen landed", () => {
    expect(diveNews([open(1, working("running"))], [landed(1)])).toEqual([{ kind: "landed", dive: landed(1) }]);
    expect(diveNews([], [landed(1)])).toEqual([]);
    expect(diveNews([landed(1)], [landed(1)])).toEqual([]);
  });

  it("tells of trouble when a dive's state turns to it, and not again while it stays", () => {
    expect(diveNews([open(1, working("between"))], [open(1, { kind: "stopped" })])).toEqual([{ kind: "trouble", dive: open(1, { kind: "stopped" }) }]);
    expect(diveNews([open(1, { kind: "stopped" })], [open(1, { kind: "stopped" })])).toEqual([]);
    expect(diveNews([open(1, { kind: "unsent", error: "T3 is not running" })], [open(1, { kind: "lost" })])).toEqual([{ kind: "trouble", dive: open(1, { kind: "lost" }) }]);
    expect(diveNews([], [open(1, { kind: "start_failed", error: "T3 is not running" })])).toEqual([{ kind: "trouble", dive: open(1, { kind: "start_failed", error: "T3 is not running" }) }]);
    expect(diveNews([open(1, working("unread"))], [open(1, working("running"))])).toEqual([]);
  });
});

describe("diveSpot", () => {
  const ctx = (n: number, at = n) => ({ old: at, new: n });
  const added = (n: number) => ({ old: null, new: n });
  const removed = (n: number) => ({ old: n, new: null });

  it("gives the first and last of the selected lines as the tip has them", () => {
    expect(diveSpot("src/app.ts", [ctx(3, 2), removed(3), added(4), added(5)])).toEqual({ file: "src/app.ts", lines: { side: "after", from: 3, to: 5 } });
    expect(diveSpot("src/app.ts", [added(9)])).toEqual({ file: "src/app.ts", lines: { side: "after", from: 9, to: 9 } });
    // A selection made from the bottom up is still read from the first line.
    expect(diveSpot("src/app.ts", [added(7), ctx(4)])).toEqual({ file: "src/app.ts", lines: { side: "after", from: 4, to: 7 } });
  });

  it("gives the merge base's lines when every selected line was removed, and none when no line was numbered", () => {
    expect(diveSpot("legacy.txt", [removed(1), removed(2)])).toEqual({ file: "legacy.txt", lines: { side: "before", from: 1, to: 2 } });
    expect(diveSpot("src/app.ts", [])).toEqual({ file: "src/app.ts", lines: null });
  });
});
