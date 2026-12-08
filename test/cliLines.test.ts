import { describe, expect, it } from "vitest";
import { contextLines, replyLines } from "../src/cli/lines";
import type { AgentAsk, AgentChain, AgentDiscuss, AgentContext, AgentThread, ChainN, ChapterN, ItemId, ProjectId, ReplyResult, ReviewId, RoundN, ThreadN } from "../src/core/types";

const ID = "r_8f2k3a" as ReviewId;
const ITEM = "app-constants" as ItemId;
const AT = "2026-12-07T21:00:00.000Z";
const chain = (n: number, rest: Omit<AgentChain, "n" | "trailer">): AgentChain => ({ n: n as ChainN, trailer: `Review-Comment: ${ID}/${n}`, ...rest });

/** An author's context with one round of four chains, one of each kind of anchor, and an item behind the code. */
const AUTHORED: AgentContext = {
  review: { id: ID, projectId: "p_1" as ProjectId, title: "Feature work", base: "main", tip: "feature", createdAt: AT, settledAt: null },
  repoPath: "C:\\repo",
  git: { kind: "ok", baseSha: "aaaaaaaa1111", tipSha: "bbbbbbbb2222", mergeBase: "aaaaaaaa1111" },
  chapters: [{ n: 1 as ChapterN, title: "Core", blurb: "The app's own code." }],
  items: [
    { id: ITEM, chapter: 1 as ChapterN, title: "Constants grow a fourth", freshness: "behind" },
    { id: "rename-helper" as ItemId, chapter: 1 as ChapterN, title: "The helper's file is renamed", freshness: "current" },
  ],
  path: null,
  thread: { n: 3 as ThreadN, scope: { kind: "review", purpose: "rounds" }, mode: "tip", branch: "feature", message: "", closed: false, settles: false, roundsSent: true },
  dive: null,
  ask: null,
  discuss: null,
  item: null,
  uncovered: [],
  tipCheckout: "C:\\repo",
  next: [`review pull ${ID}`, `review commit ${ID} --note "<what changed>"`, `review reply ${ID} 1 -- "<what changed and why>"`, `review reply ${ID} 2 -- "<what changed and why>"`],
  rounds: {
    rounds: [2 as RoundN],
    chains: [
      chain(1, {
        about: { kind: "section", item: ITEM, section: "summary", quote: "b is 20 now" },
        itemTitle: "Constants grow a fourth",
        entries: [
          { kind: "comment", seq: 1, text: "Why 20?", at: AT },
          { kind: "request", seq: 2, text: "Say why b changed.", round: 2 as RoundN, at: AT },
        ],
        reply: "owed",
      }),
      chain(2, {
        about: { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 3 } }, quote: "export const b = 20;\nexport const c = 3;" },
        itemTitle: "Constants grow a fourth",
        entries: [{ kind: "request", seq: 1, text: "Name the limit.", round: 2 as RoundN, at: AT }],
        reply: "owed",
      }),
      chain(3, {
        about: { kind: "item", item: "gone-item" as ItemId },
        itemTitle: null,
        entries: [
          { kind: "request", seq: 1, text: "Drop it.", round: 1 as RoundN, at: AT },
          { kind: "reply", seq: 2, text: "Dropped.", by: { kind: "author", thread: 3 as ThreadN }, at: AT },
          { kind: "request", seq: 3, text: "And its test.", round: 2 as RoundN, at: AT },
          { kind: "reply", seq: 4, text: "I've removed the test too.", by: { kind: "author", thread: 3 as ThreadN }, at: AT },
          { kind: "request", seq: 5, text: "One more thing.", round: null, at: AT },
        ],
        reply: "replied",
      }),
      chain(4, { about: { kind: "review" }, itemTitle: null, entries: [{ kind: "request", seq: 1, text: "Order the chapters by risk.", round: 2 as RoundN, at: AT }], reply: "approved" }),
    ],
  },
};

describe("what review context prints", () => {
  it("gives an author each chain a round asks about, the trailers, the checkout on the tip, and what is left before the round is finished", () => {
    expect(contextLines(AUTHORED)).toEqual([
      'review r_8f2k3a "Feature work" · base main (aaaaaaaa) · tip feature (bbbbbbbb)',
      "repo: C:\\repo",
      "thread 3 · rounds",
      "  On the tip branch: work in C:\\repo, which has feature out. Commit there.",
      "chapters:",
      "  1 Core (2 items)",
      "items:",
      '  app-constants  "Constants grow a fourth"  (behind the code)',
      `  rename-helper  "The helper's file is renamed"`,
      "reading order: none yet",
      "uncovered files: none",
      "",
      "round 2 asks about 4 comment chains:",
      'chain 1 · item app-constants "Constants grow a fourth" · under Summary · owes a reply',
      "  user selected:",
      "    > b is 20 now",
      '  user commented: "Why 20?"',
      '  user requested in round 2: "Say why b changed."',
      "  trailer: Review-Comment: r_8f2k3a/1",
      'chain 2 · item app-constants "Constants grow a fourth" · in the diff of `src/app.ts`, lines 2 to 3 as the tip has them · owes a reply',
      "  user selected:",
      "    > export const b = 20;",
      "    > export const c = 3;",
      '  user requested in round 2: "Name the limit."',
      "  trailer: Review-Comment: r_8f2k3a/2",
      "chain 3 · item gone-item, since removed from the review · the whole item · replied",
      '  user requested in round 1: "Drop it."',
      '  thread 3 replied: "Dropped."',
      '  user requested in round 2: "And its test."',
      '  thread 3 replied: "I\'ve removed the test too."',
      '  user requested, for a round not sent yet: "One more thing."',
      "  trailer: Review-Comment: r_8f2k3a/3",
      "chain 4 · the whole review · approved by the user, so it owes no reply",
      '  user requested in round 2: "Order the chapters by risk."',
      "  trailer: Review-Comment: r_8f2k3a/4",
      "",
      "Make the change each chain asks for on feature, run the project's checks, and commit with git. Each commit carries the trailer of every chain it answers.",
      'Rewrite every item behind the code. Then reply on every chain that owes one with review reply: what changed and why, or "Not changed" and the reason.',
      "The round is finished when every chain has a reply and no item reads behind the code.",
      "still owed a reply: chain 1, chain 2",
      "items behind the code: app-constants",
      "next:",
      "  review pull r_8f2k3a",
      '  review commit r_8f2k3a --note "<what changed>"',
      '  review reply r_8f2k3a 1 -- "<what changed and why>"',
      '  review reply r_8f2k3a 2 -- "<what changed and why>"',
    ]);
  });

  it("names the items behind the code once, below the round, when the author reads an item too", () => {
    const item = { id: ITEM, title: "Constants grow a fourth", chapter: 1 as ChapterN, freshness: "behind", files: [] } as const;
    const lines = contextLines({ ...AUTHORED, item });
    expect(lines.filter((line) => line.startsWith("items behind the code"))).toEqual(["items behind the code: app-constants"]);
    expect(lines.indexOf("items behind the code: app-constants")).toBeGreaterThan(lines.indexOf("still owed a reply: chain 1, chain 2"));
  });

  it("tells an author started in its own worktree to work on the tip while a round owes a reply, and names two rounds together", () => {
    const worktree: AgentContext = {
      ...AUTHORED,
      thread: { n: 1 as ThreadN, scope: { kind: "review", purpose: "generate" }, mode: "worktree", branch: "review/r_8f2k3a/generate-1", message: null, closed: false, settles: false, roundsSent: true },
      tipCheckout: null,
      rounds: { rounds: [1 as RoundN, 2 as RoundN], chains: AUTHORED.rounds?.chains.slice(3) ?? [] },
    };
    const lines = contextLines(worktree);
    expect(lines.slice(2, 4)).toEqual([
      "thread 1 · generate",
      "  On the tip branch: commit on feature. No checkout has it out; add a worktree for it with git worktree add and work there, so the project folder keeps its branch.",
    ]);
    expect(lines.find((line) => line.startsWith("rounds "))).toBe("rounds 1 and 2 ask about 1 comment chain:");
  });

  it("keeps an author on the tip once every chain has a reply, while an item is behind, whatever mode it was started in", () => {
    const next = [`review pull ${ID}`, `review commit ${ID} --note "<what you wrote>"`];
    const replied = (thread: AgentThread): string[] => contextLines({ ...AUTHORED, thread, rounds: null, next });
    const worktree: AgentThread = { n: 1 as ThreadN, scope: { kind: "review", purpose: "generate" }, mode: "worktree", branch: "review/r_8f2k3a/generate-1", message: null, closed: false, settles: false, roundsSent: true };
    // A thread `review new --thread` attached has no message, and gets no checkout line until a round is sent to it.
    const attached: AgentThread = { ...worktree, mode: "tip", branch: "feature" };
    const onTip = ["thread 1 · generate", "  On the tip branch: work in C:\\repo, which has feature out. Commit there."];
    expect(replied(worktree).slice(2, 4)).toEqual(onTip);
    expect(replied(attached).slice(2, 4)).toEqual(onTip);
    expect(replied(worktree)).toContain('  app-constants  "Constants grow a fourth"  (behind the code)');
    expect(replied({ ...worktree, roundsSent: false }).slice(2, 5)).toEqual([
      "thread 1 · generate",
      "  Own worktree: you are on branch review/r_8f2k3a/generate-1, in a worktree made from feature.",
      "  Commit your work on that branch. Don't merge it into feature unless the user asks.",
    ]);
    expect(replied({ ...attached, roundsSent: false }).slice(2, 4)).toEqual(["thread 1 · generate", "chapters:"]);
  });

  it("reads as before for an author no round owes a reply", () => {
    const lines = contextLines({ ...AUTHORED, rounds: null, next: [`review pull ${ID}`, `review commit ${ID} --note "<what changed>"`] });
    expect(lines.slice(2)).toEqual([
      "thread 3 · rounds",
      "  On the tip branch: work in C:\\repo, which has feature out. Commit there.",
      "chapters:",
      "  1 Core (2 items)",
      "items:",
      '  app-constants  "Constants grow a fourth"  (behind the code)',
      `  rename-helper  "The helper's file is renamed"`,
      "reading order: none yet",
      "uncovered files: none",
      "",
      "next:",
      "  review pull r_8f2k3a",
      '  review commit r_8f2k3a --note "<what changed>"',
    ]);
  });
});

describe("what review context prints for an Ask's thread", () => {
  const ask: AgentAsk = {
    n: 4 as ChainN,
    about: { kind: "section", item: ITEM, section: "summary", quote: "b is 20 now" },
    itemTitle: "Constants grow a fourth",
    entries: [
      { kind: "request", seq: 1, text: "Name the limit.", round: null, at: AT },
      { kind: "ask", seq: 2, text: "Why 20?", at: AT, delivery: { state: "sent", at: AT } },
    ],
    questions: ["Why 20?"],
    gone: false,
    readIn: { kind: "checkout", path: "C:\\repo" },
  };
  const item = { id: ITEM, title: "Constants grow a fourth", chapter: 1 as ChapterN, freshness: "current", files: [] } as const;
  const ASKED: AgentContext = { ...AUTHORED, thread: null, rounds: null, item, ask, next: [`review reply ${ID} 4 -- "<your answer>"`] };

  it("gives the chain, the question, where to read the code, the item, and the reply command, and none of the review's lists", () => {
    expect(contextLines(ASKED)).toEqual([
      'review r_8f2k3a "Feature work" · base main (aaaaaaaa) · tip feature (bbbbbbbb)',
      "repo: C:\\repo",
      'chain 4 · ask · item app-constants "Constants grow a fourth" · under Summary',
      "  Read in C:\\repo, which has feature out. Change no file.",
      "  user selected:",
      "    > b is 20 now",
      '  user requested, for a round not sent yet: "Name the limit."',
      '  user asked: "Why 20?"',
      '  question to answer: "Why 20?"',
      'item app-constants "Constants grow a fourth" · chapter 1 · its words match the code',
      "",
      "Answer the question from the code, outright, in a few sentences, with Markdown where it helps. Change no code and no item.",
      "next:",
      '  review reply r_8f2k3a 4 -- "<your answer>"',
      "Then settle this T3 thread with T3's thread-organize tool, and reply in one line.",
    ]);
  });

  it("gives every question the thread owes, oldest first, to answer in one reply, and the Ask thread's earlier answer", () => {
    const entries: AgentAsk["entries"] = [
      { kind: "ask", seq: 1, text: "Why 20?", at: AT, delivery: { state: "sent", at: AT } },
      { kind: "reply", seq: 2, text: "It matches the API's page size.", by: { kind: "ask" }, at: AT },
      { kind: "ask", seq: 3, text: "Where is the API's page size set?", at: AT, delivery: { state: "sent", at: AT } },
      { kind: "ask", seq: 4, text: "Is 25 safe?", at: AT, delivery: { state: "sent", at: AT } },
    ];
    expect(contextLines({ ...ASKED, ask: { ...ask, entries, questions: ["Where is the API's page size set?", "Is 25 safe?"] } }).slice(2)).toEqual([
      'chain 4 · ask · item app-constants "Constants grow a fourth" · under Summary',
      "  Read in C:\\repo, which has feature out. Change no file.",
      "  user selected:",
      "    > b is 20 now",
      '  user asked: "Why 20?"',
      '  the Ask thread replied: "It matches the API\'s page size."',
      '  user asked: "Where is the API\'s page size set?"',
      '  user asked: "Is 25 safe?"',
      "  questions to answer, oldest first:",
      '    1. "Where is the API\'s page size set?"',
      '    2. "Is 25 safe?"',
      'item app-constants "Constants grow a fourth" · chapter 1 · its words match the code',
      "",
      "Answer every question in one reply, from the code, outright, in a few sentences, with Markdown where it helps. Change no code and no item.",
      "next:",
      '  review reply r_8f2k3a 4 -- "<your answer>"',
      "Then settle this T3 thread with T3's thread-organize tool, and reply in one line.",
    ]);
  });

  it("says to settle and stop once every Ask has an answer, and when the chain's item is gone", () => {
    expect(contextLines({ ...ASKED, ask: { ...ask, questions: [] }, next: [] }).slice(2)).toEqual([
      'chain 4 · ask · item app-constants "Constants grow a fourth" · under Summary',
      "  Every Ask in this chain has an answer. Settle this T3 thread and stop.",
    ]);
    expect(contextLines({ ...ASKED, ask: { ...ask, gone: true, itemTitle: null }, item: null, next: [] }).slice(2)).toEqual([
      "chain 4 · ask · item app-constants, since removed from the review · under Summary",
      "  This chain's item was removed from the review, so there is nothing to answer.",
      "  Settle this T3 thread and say so in your reply.",
    ]);
  });

  it("tells the thread to settle when the review is", () => {
    const settled: AgentContext = { ...ASKED, review: { ...ASKED.review, settledAt: AT }, git: { kind: "unavailable", reason: "settled" }, next: [] };
    expect(contextLines(settled)).toEqual([
      'review r_8f2k3a "Feature work" · base main · tip feature · settled',
      "repo: C:\\repo",
      'chain 4 · ask · item app-constants "Constants grow a fourth" · under Summary',
      "",
      "The user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.",
      "There is nothing to do but settle this T3 thread and stop.",
    ]);
  });
});

describe("what review reply prints", () => {
  const replied: ReplyResult = { chain: 1 as ChainN, warnings: [], left: { kind: "finished" } };

  it("names the chains still owed a reply, with the command for each", () => {
    expect(replyLines({ ...replied, left: { kind: "owed", chains: [2 as ChainN, 4 as ChainN] } }, ID)).toEqual([
      "replied on chain 1",
      "still owed a reply: chain 2, chain 4",
      "next:",
      '  review reply r_8f2k3a 2 -- "<what changed and why>"',
      '  review reply r_8f2k3a 4 -- "<what changed and why>"',
    ]);
  });

  it("names the items still behind once every chain has a reply, and says the round is finished once none is", () => {
    expect(replyLines({ ...replied, left: { kind: "behind", items: [ITEM, "rename-helper" as ItemId] } }, ID)).toEqual([
      "replied on chain 1",
      "Every chain has a reply. Items behind the code: app-constants, rename-helper. Rewrite each, then run review context r_8f2k3a.",
    ]);
    expect(replyLines(replied, ID)).toEqual(["replied on chain 1", "The round is finished: every chain has a reply and no item reads behind the code."]);
  });

  it("tells an Ask's thread to settle once it has answered", () => {
    expect(replyLines({ ...replied, left: { kind: "ask" } }, ID)).toEqual([
      "replied on chain 1",
      "Every Ask in this chain is answered. Settle this T3 thread now with T3's thread-organize tool, then reply in one line.",
    ]);
  });

  it("prints a style warning before the reply it saved", () => {
    const warning = { code: "style", severity: "warning", message: "an em dash (\u2014); use a full stop or a comma", file: "reply", pointer: null } as const;
    expect(replyLines({ ...replied, warnings: [warning] }, ID)).toEqual([
      "reply: warning style: an em dash (\u2014); use a full stop or a comma",
      "replied on chain 1",
      "The reply is saved as it is. Write the next one without what the warning names.",
      "The round is finished: every chain has a reply and no item reads behind the code.",
    ]);
  });
});

describe("what review context prints for a disposable thread", () => {
  const discuss: AgentDiscuss = {
    n: 4 as ChainN,
    about: { kind: "section", item: ITEM, section: "summary", quote: "b is 20 now" },
    itemTitle: "Constants grow a fourth",
    entries: [
      { kind: "request", seq: 1, text: "Name the limit.", round: null, at: AT },
      { kind: "comment", seq: 2, text: "Is 20 right?", at: AT },
    ],
    gone: false,
    readIn: { kind: "checkout", path: "C:\\repo" },
  };
  const item = { id: ITEM, title: "Constants grow a fourth", chapter: 1 as ChapterN, freshness: "current", files: [] } as const;
  const DISCUSSED: AgentContext = { ...AUTHORED, thread: null, rounds: null, item, discuss, next: ["Answer the user in this T3 thread."] };
  const RULES = [
    "This thread is for talk. Change no code, and write nothing to the review.",
    "What the user decides reaches the code through a request they write in Review Assistant.",
    "The user settles this thread themselves, so leave it open.",
    "`review context r_8f2k3a` reads the chain again.",
  ];

  it("gives the chain, where to read the code, the item and the thread's rules, and says to answer the user", () => {
    expect(contextLines(DISCUSSED)).toEqual([
      'review r_8f2k3a "Feature work" · base main (aaaaaaaa) · tip feature (bbbbbbbb)',
      "repo: C:\\repo",
      'chain 4 · discuss · item app-constants "Constants grow a fourth" · under Summary',
      "  Read in C:\\repo, which has feature out. Change no file.",
      "  user selected:",
      "    > b is 20 now",
      '  user requested, for a round not sent yet: "Name the limit."',
      '  user commented: "Is 20 right?"',
      'item app-constants "Constants grow a fourth" · chapter 1 · its words match the code',
      "",
      ...RULES,
      "next:",
      "  Answer the user in this T3 thread.",
    ]);
  });

  it("says when the chain's item was removed", () => {
    expect(contextLines({ ...DISCUSSED, discuss: { ...discuss, gone: true, itemTitle: null }, item: null }).slice(2, 5)).toEqual([
      "chain 4 · discuss · item app-constants, since removed from the review · under Summary",
      "  Read in C:\\repo, which has feature out. Change no file.",
      "  This chain's item was removed from the review.",
    ]);
  });

  it("leaves the thread open when the review is settled, for the user to settle", () => {
    const settled: AgentContext = { ...DISCUSSED, review: { ...DISCUSSED.review, settledAt: AT }, git: { kind: "unavailable", reason: "settled" }, next: [] };
    expect(contextLines(settled)).toEqual([
      'review r_8f2k3a "Feature work" · base main · tip feature · settled',
      "repo: C:\\repo",
      'chain 4 · discuss · item app-constants "Constants grow a fourth" · under Summary',
      "",
      "The user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.",
      "This thread is for talk, and the user settles it themselves. Answer them here, and change nothing.",
    ]);
  });
});
