/** What the `review` command prints for each answer. The commands live in main.ts, and these are the words. */
import { discussRules, diveSpotText, MODE_LABEL, readInText } from "../core/machines";
import {
  SECTION_HEADING,
  type AgentChain,
  type AgentContext,
  type AgentAsk,
  type AgentDive,
  type AgentItem,
  type AgentRounds,
  type AskResult,
  type ChainEntry,
  type ChainReply,
  type CommitResult,
  type AgentDiscuss,
  type DiveResult,
  type Failure,
  type FileChange,
  type Issue,
  type ItemId,
  type ReplyResult,
  type ReviewId,
} from "../core/types";

export function issueLine(i: Issue): string {
  const where = i.file === null ? "review" : `${i.file}${i.pointer === null || i.pointer === "" ? "" : `#${i.pointer}`}`;
  return `${where}: ${i.severity} ${i.code}: ${i.message}`;
}

export function failureLines(error: Failure): string[] {
  const head = `error ${error.code}: ${error.message}`;
  return error.code === "validation_failed" ? [...error.issues.map(issueLine), head] : [head];
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const changeText = (change: FileChange | null): string =>
  change === null ? "not in the diff" : change.binary ? `binary (${change.status})` : `+${change.added} -${change.removed} (${change.status}${change.from === null ? "" : ` from ${change.from}`})`;

const FRESHNESS_TEXT = {
  current: "its words match the code",
  pending: "its words describe a thread's branch that isn't in the tip yet",
  behind: "the code has moved since its words were written",
  unknown: "git can't say whether its words match the code",
} as const;

export function commitLines(r: CommitResult, wrote: boolean): string[] {
  const parts = [
    ...(r.created.length > 0 ? [`${wrote ? "created" : "would create"} ${r.created.join(", ")}`] : []),
    ...(r.changed.length > 0 ? [`${wrote ? "rewrote" : "would rewrite"} ${r.changed.join(", ")}`] : []),
    ...(r.chapters ? [wrote ? "chapters updated" : "chapters would change"] : []),
    ...(r.path ? [wrote ? "reading order updated" : "reading order would change"] : []),
    ...(r.unchanged > 0 ? [`${plural(r.unchanged, "item")} unchanged`] : []),
  ];
  const nothing = r.created.length === 0 && r.changed.length === 0 && !r.chapters && !r.path;
  return [...r.warnings.map(issueLine), nothing ? `${wrote ? "nothing changed" : "ok: nothing would change"}${r.unchanged > 0 ? `; ${plural(r.unchanged, "item")} unchanged` : ""}` : `${wrote ? "" : "ok: "}${parts.join(" · ")}`];
}

/** What `review ask` says. The user reads the question in the app, so the agent's turn ends here. */
export function askLines(r: AskResult, options: number): string[] {
  return [
    r.repeated ? `question ${r.question} is already waiting on the user` : `asked question ${r.question} with ${options === 0 ? "no options" : plural(options, "option")}`,
    "The user sees it in Review Assistant. End your turn now. Their answer is your next message.",
  ];
}

/** What `review dive` says. A warning never blocks a landing, so the agent is told how to clear one. */
export function diveLines(r: DiveResult): string[] {
  const landed =
    r.landed === "new"
      ? `landed dive ${r.dive} "${r.topic}" under ${SECTION_HEADING[r.section]} of ${r.item}`
      : r.landed === "replaced"
        ? `replaced dive ${r.dive} "${r.topic}"`
        : `dive ${r.dive} is already landed with these words`;
  return [...r.warnings.map(issueLine), landed, r.warnings.length > 0 ? "To clear a warning, fix the dive's file and run this again. Then settle this T3 thread and stop." : "Settle this T3 thread now, then stop."];
}

/** Whether the review has a reading order, and the items no group of it names. */
function readingOrderLines(path: AgentContext["path"]): string[] {
  if (path === null) return ["reading order: none yet"];
  return [`reading order: ${plural(path.groups.length, "group")}`, ...(path.unplaced.length === 0 ? [] : [`  not placed: ${path.unplaced.join(", ")}`])];
}

const itemLines = (item: AgentItem): string[] => [
  `item ${item.id} "${item.title}" · chapter ${item.chapter} · ${FRESHNESS_TEXT[item.freshness]}`,
  ...item.files.map((f) => `  ${f.path}  ${changeText(f.change)}`),
];

/** What an open dive's agent does next. It depends on what the dive holds already, and the first case that fits decides. */
function diveClosing(dive: AgentDive): string[] {
  if (dive.question !== null) return [`Question ${dive.question.number} is waiting on the user, so end your turn. Their answer is your next message.`];
  if (dive.heard) return ["The user has answered. Ask again only if their words still leave two readings. Then read the code, write the dive's file, land it, and settle this T3 thread."];
  if (dive.previous !== null) return ["The user asked for this dive again, so ask nothing first. Read the code, write the dive's file, land it, and settle this T3 thread."];
  return ["Ask the user what they want to know before you read code, then end your turn. Their answer is your next message.", "When you can answer, write the dive's file, land it, and settle this T3 thread."];
}

/** A dive's block, which stands where a thread's line stands. A dive that is over is one line. */
function diveBlock(c: AgentContext, dive: AgentDive): string[] {
  // A removed item takes its dives with it, so a dive of one has nothing to write whatever state it is in.
  const itemGone = c.review.settledAt === null && c.item === null ? ["  This dive's item was removed from the review, so there is nothing to write.", "  Say so in your reply."] : [];
  if (dive.state === "dropped") return [`dive ${dive.n} · dropped. Settle this T3 thread and stop.`, ...itemGone];
  if (dive.state === "landed") return [`dive ${dive.n} · landed as "${dive.topic ?? ""}". Settle this T3 thread and stop.`, ...itemGone];
  const question = dive.question;
  return [
    `dive ${dive.n} · item ${dive.item} · under ${dive.sectionHeading}`,
    `  ${readInText(dive.readIn, c.review.tip)}`,
    dive.diff === null ? "  user selected:" : `  user selected, in ${diveSpotText(dive.diff)}:`,
    ...dive.quote.split(/\r?\n/).map((line) => `    > ${line}`),
    ...(dive.chain.length === 0 ? [] : ["  nested in:", ...dive.chain.map((above) => `    dive ${above.n} "${above.content.topic}": ${above.content.answer}`)]),
    ...(dive.previous === null ? [] : [`  asked before as dive ${dive.previous.n} "${dive.previous.topic}": ${dive.previous.answer}`]),
    ...(itemGone.length > 0 ? itemGone : dive.sectionText.length === 0 ? ["  the section has no words now"] : ["  the section says:", ...dive.sectionText.map((line) => `    - ${line}`)]),
    question === null
      ? "  no question is waiting on the user"
      : `  question ${question.number} is waiting on the user: ${JSON.stringify(question.text)}${question.options.length === 0 ? "" : ` (${question.options.join(" | ")})`}`,
  ];
}

/** Numbers as a sentence lists them: `1`, `1 and 2`, `1, 2 and 3`. */
const inWords = (ns: readonly number[]): string => (ns.length < 2 ? ns.join("") : `${ns.slice(0, -1).join(", ")} and ${ns.at(-1)}`);

/** What a chain is about, as its first line says after its number. */
function chainAbout(chain: Pick<AgentChain, "about" | "itemTitle">): string {
  const { about } = chain;
  if (about.kind === "review") return "the whole review";
  const item = chain.itemTitle === null ? `item ${about.item}, since removed from the review` : `item ${about.item} "${chain.itemTitle}"`;
  switch (about.kind) {
    case "item":
      return `${item} · the whole item`;
    case "section":
      return `${item} · under ${SECTION_HEADING[about.section]}`;
    case "diff":
      return `${item} · in ${diveSpotText(about.diff)}`;
  }
}

/** One entry of a chain's log, with who wrote it. */
function entryLine(entry: ChainEntry): string {
  const words = JSON.stringify(entry.text);
  switch (entry.kind) {
    case "comment":
      return `user commented: ${words}`;
    case "ask":
      return `user asked: ${words}`;
    case "request":
      return `user requested${entry.round === null ? ", for a round not sent yet" : ` in round ${entry.round}`}: ${words}`;
    case "reply":
      return `${entry.by.kind === "author" ? `thread ${entry.by.thread}` : "the Ask thread"} replied: ${words}`;
  }
}

const REPLY_TEXT: Readonly<Record<ChainReply, string>> = { owed: "owes a reply", replied: "replied", approved: "approved by the user, so it owes no reply" };

/** Each chain the rounds sent to this thread ask about, oldest entry first, with the trailer its commits carry. */
function roundLines(rounds: AgentRounds): string[] {
  const n = rounds.rounds.length;
  return [
    `${n === 1 ? "round" : "rounds"} ${inWords(rounds.rounds)} ${n === 1 ? "asks" : "ask"} about ${plural(rounds.chains.length, "comment chain")}:`,
    ...rounds.chains.flatMap((chain) => [
      `chain ${chain.n} · ${chainAbout(chain)} · ${REPLY_TEXT[chain.reply]}`,
      ...selectionLines(chain.about),
      ...chain.entries.map((entry) => `  ${entryLine(entry)}`),
      `  trailer: ${chain.trailer}`,
    ]),
  ];
}

/** What the author does with a round, and what is left before it is finished. `behind` is the items behind the code. */
function roundClosing(tip: string, rounds: AgentRounds, behind: readonly ItemId[]): string[] {
  const owed = rounds.chains.filter((chain) => chain.reply === "owed").map((chain) => `chain ${chain.n}`);
  return [
    `Make the change each chain asks for on ${tip}, run the project's checks, and commit with git. Each commit carries the trailer of every chain it answers.`,
    `Rewrite every item behind the code. Then reply on every chain that owes one with review reply: what changed and why, or "Not changed" and the reason.`,
    "The round is finished when every chain has a reply and no item reads behind the code.",
    `still owed a reply: ${owed.length === 0 ? "none" : owed.join(", ")}`,
    `items behind the code: ${behind.length === 0 ? "none" : behind.join(", ")}`,
  ];
}

/** The words a chain's selection quotes, under the line that names the chain. */
const selectionLines = (about: AgentChain["about"]): string[] =>
  about.kind === "section" || about.kind === "diff" ? ["  user selected:", ...about.quote.split(/\r?\n/).map((line) => `    > ${line}`)] : [];

/** The line that names an Ask's chain, where a thread's line stands. */
const askHead = (ask: AgentAsk): string => `chain ${ask.n} · ask · ${chainAbout(ask)}`;

/** The line that names a disposable thread's chain, where a thread's line stands. */
const discussHead = (discuss: AgentDiscuss): string => `chain ${discuss.n} · discuss · ${chainAbout(discuss)}`;

/** A disposable thread's chain: where to read the code, the selection and every entry, oldest first. */
function discussBlock(c: AgentContext, discuss: AgentDiscuss): string[] {
  return [
    discussHead(discuss),
    `  ${readInText(discuss.readIn, c.review.tip)}`,
    ...(discuss.gone ? ["  This chain's item was removed from the review."] : []),
    ...selectionLines(discuss.about),
    ...discuss.entries.map((entry) => `  ${entryLine(entry)}`),
  ];
}

/** A chain's Ask, with every question its thread owes, oldest first. A chain that owes none, or whose item is gone, is its first line and what to do. */
function askBlock(c: AgentContext, ask: AgentAsk): string[] {
  if (ask.gone) return [askHead(ask), "  This chain's item was removed from the review, so there is nothing to answer.", "  Settle this T3 thread and say so in your reply."];
  if (ask.questions.length === 0) return [askHead(ask), "  Every Ask in this chain has an answer. Settle this T3 thread and stop."];
  return [
    askHead(ask),
    `  ${readInText(ask.readIn, c.review.tip)}`,
    ...selectionLines(ask.about),
    ...ask.entries.map((entry) => `  ${entryLine(entry)}`),
    ...(ask.questions.length === 1
      ? [`  question to answer: ${JSON.stringify(ask.questions[0])}`]
      : ["  questions to answer, oldest first:", ...ask.questions.map((question, i) => `    ${i + 1}. ${JSON.stringify(question)}`)]),
  ];
}

/** What is left of the rounds sent to the author after a reply. An Ask thread's reply leaves it nothing but to settle. */
function leftLines(left: ReplyResult["left"], review: ReviewId): string[] {
  switch (left.kind) {
    case "ask":
      return ["Every Ask in this chain is answered. Settle this T3 thread now with T3's thread-organize tool, then reply in one line."];
    case "owed":
      return [`still owed a reply: ${left.chains.map((n) => `chain ${n}`).join(", ")}`, "next:", ...left.chains.map((n) => `  review reply ${review} ${n} -- "<what changed and why>"`)];
    case "behind":
      return [`Every chain has a reply. Items behind the code: ${left.items.join(", ")}. Rewrite each, then run review context ${review}.`];
    case "finished":
      return ["The round is finished: every chain has a reply and no item reads behind the code."];
  }
}

/** What `review reply` says: the reply, then what the rounds sent to this thread still need, so the agent knows whether it is finished. */
export function replyLines(r: ReplyResult, review: ReviewId): string[] {
  return [
    ...r.warnings.map(issueLine),
    `replied on chain ${r.chain}`,
    ...(r.warnings.length === 0 ? [] : ["The reply is saved as it is. Write the next one without what the warning names."]),
    ...leftLines(r.left, review),
  ];
}

export function contextLines(c: AgentContext): string[] {
  const { review, thread, item, dive, rounds, ask, discuss } = c;
  const git = c.git.kind === "ok" ? `base ${review.base} (${c.git.baseSha.slice(0, 8)}) · tip ${review.tip} (${c.git.tipSha.slice(0, 8)})` : `base ${review.base} · tip ${review.tip}`;
  const scope = thread === null ? null : thread.scope.kind === "item" ? `item ${thread.scope.item}` : thread.scope.purpose === "general" ? "the whole review" : thread.scope.purpose;
  const threadLine = thread === null ? "thread: this thread is not one the review knows" : `thread ${thread.n} · ${scope}${thread.settles ? " · settles itself" : ""}${thread.closed ? " · closed" : ""}`;
  // A settled review is frozen. Git is not read for it and it takes no commit, so there is no diff to show and nothing to run next.
  if (review.settledAt !== null) {
    return [
      `review ${review.id} "${review.title}" · base ${review.base} · tip ${review.tip} · settled`,
      `repo: ${c.repoPath}`,
      ...(ask !== null ? [askHead(ask)] : discuss !== null ? [discussHead(discuss)] : dive === null ? [threadLine] : diveBlock(c, dive)),
      "",
      "The user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.",
      // A caller the review has no thread for may be the user's own long-running thread, which a settle must not put away.
      // A dive's thread and an Ask's are the review's own. A disposable thread is the user's to settle.
      discuss !== null
        ? "This thread is for talk, and the user settles it themselves. Answer them here, and change nothing."
        : thread === null && dive === null && ask === null
          ? "There is nothing to do in it. Tell the user it is settled, and stop. Don't settle this T3 thread, which is not the review's to settle."
          : "There is nothing to do but settle this T3 thread and stop.",
    ];
  }
  // A disposable thread talks and writes nothing, so it is shown its chain, the chain's item and its rules.
  if (discuss !== null) {
    return [
      `review ${review.id} "${review.title}" · ${git}`,
      `repo: ${c.repoPath}`,
      ...discussBlock(c, discuss),
      ...(item === null ? [] : itemLines(item)),
      "",
      ...discussRules(review.id),
      "next:",
      ...c.next.map((n) => `  ${n}`),
    ];
  }
  // An Ask's thread changes nothing, so it is shown its chain and the chain's item and none of the review's lists.
  if (ask !== null) {
    return [
      `review ${review.id} "${review.title}" · ${git}`,
      `repo: ${c.repoPath}`,
      ...askBlock(c, ask),
      ...(ask.questions.length === 0 || ask.gone
        ? []
        : [
            ...(item === null ? [] : itemLines(item)),
            "",
            `Answer ${ask.questions.length === 1 ? "the question" : "every question in one reply,"} from the code, outright, in a few sentences, with Markdown where it helps. Change no code and no item.`,
            "next:",
            ...c.next.map((n) => `  ${n}`),
            "Then settle this T3 thread with T3's thread-organize tool, and reply in one line.",
          ]),
    ];
  }
  // A dive's thread writes no item, so it is shown its dive and its item and none of the review's lists.
  if (dive !== null) {
    return [
      `review ${review.id} "${review.title}" · ${git}`,
      `repo: ${c.repoPath}`,
      ...diveBlock(c, dive),
      ...(dive.state !== "open" || item === null
        ? []
        : [
            ...itemLines(item),
            "",
            ...diveClosing(dive),
            "next:",
            ...c.next.map((n) => `  ${n}`),
          ]),
    ];
  }
  // The thread's own item was removed after it started, so it has no item to show and nothing to commit.
  const itemGone = thread !== null && thread.scope.kind === "item" && item === null;
  const stale = c.items.filter((i) => i.freshness === "behind");
  const onTip =
    c.tipCheckout === null
      ? [`  ${MODE_LABEL.tip}: commit on ${review.tip}. No checkout has it out; add a worktree for it with git worktree add and work there, so the project folder keeps its branch.`]
      : [`  ${MODE_LABEL.tip}: work in ${c.tipCheckout}, which has ${review.tip} out. Commit there.`];
  // A round's commits land on the tip, whatever mode the author was started in.
  const where =
    thread === null
      ? []
      : thread.roundsSent
        ? onTip
        : thread.mode === "worktree" && thread.branch !== null
          ? [`  ${MODE_LABEL.worktree}: you are on branch ${thread.branch}, in a worktree made from ${review.tip}.`, `  Commit your work on that branch. Don't merge it into ${review.tip} unless the user asks.`]
          : thread.message === null
            ? []
            : onTip;
  const closed = itemGone
    ? ["  The item this thread was started for is no longer in the review, so there is nothing to rewrite.", "  Say so in your reply."]
    : thread === null || !thread.closed
      ? []
      : [
          `  This thread is closed. The user closed it, or its item was approved or removed, or its review was settled.${thread.mode === "worktree" ? " An item you commit from its branch reads as behind the code. That is expected, and committing again changes nothing." : ""}`,
          "  Finish what you were asked, and say in your reply that the thread was closed.",
        ];
  const whatToDo =
    rounds !== null
      ? roundClosing(review.tip, rounds, stale.map((i) => i.id))
      : thread?.scope.kind === "review" && thread.scope.purpose === "generate"
      ? ["Write the review: its chapters in review.json and one folder per item. Commit a chapter at a time, so the user sees it fill in."]
      : thread?.scope.kind === "review" && thread.scope.purpose === "cover"
        ? ["Cover the uncovered files below: add each to the item it belongs to, or write a new item for it."]
        : thread?.scope.kind === "review" && thread.scope.purpose === "tighten"
          ? [
              `Tighten the review: rewrite each item review validate warns about, leaving its files as they are. ${c.path === null ? "Then write the reading order in review.json's path." : "Keep the reading order, and add each item it leaves out to a group."} Change no code.`,
            ]
          : item !== null && thread?.settles === true
            ? [
                "Update all started this thread to bring the item's words up to the tip's code. Change no code.",
                "Pull the item, read its files as the tip has them now, rewrite what no longer holds and commit it. Commit it unchanged when its words still hold: that says so, and either commit closes this thread.",
                "The user won't read this thread. Once the commit lands, settle this T3 thread and stop.",
              ]
          : item !== null
            ? ["When your change is committed in git, pull the item, bring its words up to date with the code and commit it.", "Committing it unchanged says its words still hold for the code as it is now."]
            : [];
  const byChapter = c.chapters.map((ch) => `  ${ch.n} ${ch.title} (${plural(c.items.filter((i) => i.chapter === ch.n).length, "item")})`);
  return [
    `review ${review.id} "${review.title}" · ${git}`,
    `repo: ${c.repoPath}`,
    ...(c.git.kind === "ok" ? [] : [`git: unavailable: ${c.git.reason}`]),
    threadLine,
    ...(thread === null ? [] : [...(thread.message === null || thread.message === "" ? [] : [`  user: ${JSON.stringify(thread.message)}`]), ...closed, ...where]),
    ...(item === null ? [] : itemLines(item)),
    `chapters:${c.chapters.length === 0 ? " none yet" : ""}`,
    ...byChapter,
    ...(item === null ? [`items:${c.items.length === 0 ? " none yet" : ""}`, ...c.items.map((i) => `  ${i.id}  ${JSON.stringify(i.title)}${i.freshness === "behind" ? "  (behind the code)" : ""}`)] : stale.length === 0 || rounds !== null ? [] : [`items behind the code: ${stale.map((i) => i.id).join(", ")}`]),
    ...readingOrderLines(c.path),
    `uncovered files: ${c.uncovered.length === 0 ? "none" : c.uncovered.length}`,
    ...c.uncovered.slice(0, 60).map((p) => `  ${p}`),
    ...(c.uncovered.length > 60 ? [`  and ${c.uncovered.length - 60} more`] : []),
    ...(rounds === null ? [] : ["", ...roundLines(rounds)]),
    ...(itemGone ? [] : ["", ...whatToDo, "next:", ...c.next.map((n) => `  ${n}`)]),
  ];
}
