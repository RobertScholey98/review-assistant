import { messageLabel } from "../core/handoff";
/** What the `review` command prints for each answer. The commands live in commands.ts, and these are the words. */
import { discussRules, diveSpotText, MODE_LABEL, readInText, syncLeft, tighteningNeeded, behindTurn, replyCommand } from "../core/machines";
import {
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
  type ReplyResult,
  type ReviewId,
} from "../core/types";

export function issueLine(i: Issue): string {
  const where = i.file === null ? "review" : `${i.file}${i.pointer === null || i.pointer === "" ? "" : `#${i.pointer}`}`;
  return `${where}: ${i.severity} ${i.code}: ${i.message}`;
}

export function failureLines(error: Failure): string[] {
  // A stale refusal names what moved before its sentence.
  const head = `error ${error.code}: ${error.code === "stale" ? `${error.reason}: ` : ""}${error.message}`;
  return error.code === "validation_failed" ? [...error.issues.map(issueLine), head] : [head];
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const changeText = (change: FileChange | null): string =>
  change === null ? "not in the diff" : change.binary ? `binary (${change.status})` : `+${change.added} -${change.removed} (${change.status}${change.from === null ? "" : ` from ${change.from}`})`;

/** What a tighten round's lines say of the review's PR description, by how it stands. */
const PR_TEXT = { ok: "keep it", missing: "none yet, so write one last", warned: "rewrite it until review validate no longer warns about it" } as const;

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
    ...(r.pr ? [wrote ? "PR description updated" : "PR description would change"] : []),
    ...(r.unchanged > 0 ? [`${plural(r.unchanged, "item")} unchanged`] : []),
  ];
  const nothing = r.created.length === 0 && r.changed.length === 0 && !r.chapters && !r.path && !r.pr;
  return [
    ...r.warnings.map(issueLine),
    nothing ? `${wrote ? "nothing changed" : "ok: nothing would change"}${r.unchanged > 0 ? `; ${plural(r.unchanged, "item")} unchanged` : ""}` : `${wrote ? "" : "ok: "}${parts.join(" · ")}`,
    ...(r.sync === null ? [] : [syncLeft(r.sync)]),
  ];
}

/** What `review ask` says. The user reads the question in the app, so the agent's turn ends here. */
export function askLines(r: AskResult, options: number): string[] {
  return [
    r.repeated ? `question ${r.question} is already waiting on the user` : `asked question ${r.question} with ${options === 0 ? "no options" : plural(options, "option")}`,
    "The user sees it in revdoc. End your turn now. Their answer is your next message.",
  ];
}

/** What `review dive` says. A warning never blocks a landing, so the agent is told how to clear one. */
export function diveLines(r: DiveResult): string[] {
  const landed =
    r.landed === "new"
      ? `landed dive ${r.dive} "${r.topic}" under ${r.sectionHeading} of ${r.item}`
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
function chainAbout(chain: Pick<AgentChain, "about" | "itemTitle" | "sectionHeading">): string {
  const { about } = chain;
  if (about.kind === "review") return "the whole review";
  const item = chain.itemTitle === null ? `item ${about.item}, since removed from the review` : `item ${about.item} "${chain.itemTitle}"`;
  switch (about.kind) {
    case "item":
      return `${item} · the whole item`;
    case "section":
      return `${item} · under ${chain.sectionHeading}`;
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

/** `round 3` or `rounds 3 and 5`. */
const roundsText = (ns: readonly number[]): string => `${ns.length === 1 ? "round" : "rounds"} ${inWords(ns)}`;

/** What each round sent to this thread still asks: its changes rounds' chains, then a sync round's and a tighten round's work as the review stands now. */
function roundLines(rounds: AgentRounds): string[] {
  const { sync, tighten } = rounds;
  return [
    ...(rounds.rounds.length === 0 ? [] : changesLines(rounds)),
    ...(sync === null
      ? []
      : [
          `${roundsText(sync.rounds)} · sync · bring the review up to the code:`,
          ...(sync.unread !== null
            ? [`  git can't be read now: ${sync.unread}`]
            : [
                `  items behind the code: ${sync.behind.length === 0 ? "none" : sync.behind.join(", ")}`,
                `  changed files with no item: ${sync.uncovered.length === 0 ? "none" : `${sync.uncovered.length}, listed under uncovered files above`}`,
              ]),
        ]),
    ...(tighten === null
      ? []
      : [
          `${roundsText(tighten.rounds)} · tighten · ${tighteningNeeded(tighten.items.length, tighten.hasPath, tighten.pr) ?? "nothing needs tightening now"}:`,
          `  items that draw a warning: ${tighten.items.length === 0 ? "none" : tighten.items.join(", ")}`,
          `  reading order: ${tighten.hasPath ? "keep it, and place each item it leaves out" : "none yet, so write one"}`,
          `  PR description: ${PR_TEXT[tighten.pr]}`,
        ]),
  ];
}

/** Each chain the changes rounds sent to this thread ask about, oldest entry first, with the trailer its commits carry. */
function changesLines(rounds: AgentRounds): string[] {
  const n = rounds.rounds.length;
  return [
    `${roundsText(rounds.rounds)} ${n === 1 ? "asks" : "ask"} about ${plural(rounds.chains.length, "comment chain")}:`,
    ...(rounds.report ? [`Active parts for attempt ${rounds.report.attempt} · report once for these keys only`, JSON.stringify(rounds.report.parts)] : []),
    ...rounds.chains.flatMap((chain) => [
      `chain ${chain.n} · ${chainAbout(chain)} · ${REPLY_TEXT[chain.reply]}`,
      ...selectionLines(chain.about),
      ...chain.entries.map((entry) => `  ${entryLine(entry)}`),
      `  trailer: ${chain.trailer}`,
    ]),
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
      return [`still owed a reply: ${left.chains.map((n) => `chain ${n}`).join(", ")}`, "next:", ...left.chains.map((n) => `  ${replyCommand(review, n, left.assignment)}`)];
    case "behind": {
      const { todo, next } = behindTurn(review, left.items, null);
      return ["Every chain has a reply.", `items behind the code: ${left.items.join(", ")}`, ...todo, "next:", ...next.map((line) => `  ${line}`)];
    }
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
  const byChapter = c.chapters.map((ch) => `  ${ch.n} ${ch.title} (${plural(c.items.filter((i) => i.chapter === ch.n).length, "item")})`);
  return [
    `review ${review.id} "${review.title}" · ${git}`,
    `repo: ${c.repoPath}`,
    ...(c.git.kind === "ok" ? [] : [`git: unavailable: ${c.git.reason}`]),
    threadLine,
    ...(thread === null ? [] : [...(thread.message === null || thread.message === "" ? [] : [`  ${messageLabel(thread.message)}: ${JSON.stringify(thread.message)}`]), ...closed, ...where]),
    ...(item === null ? [] : itemLines(item)),
    `chapters:${c.chapters.length === 0 ? " none yet" : ""}`,
    ...byChapter,
    ...(item === null ? [`items:${c.items.length === 0 ? " none yet" : ""}`, ...c.items.map((i) => `  ${i.id}  ${JSON.stringify(i.title)}${i.freshness === "behind" ? "  (behind the code)" : ""}`)] : stale.length === 0 || rounds !== null ? [] : [`items behind the code: ${stale.map((i) => i.id).join(", ")}`]),
    ...readingOrderLines(c.path),
    `uncovered files: ${c.uncovered.length === 0 ? "none" : c.uncovered.length}`,
    ...c.uncovered.slice(0, 60).map((p) => `  ${p}`),
    ...(c.uncovered.length > 60 ? [`  and ${c.uncovered.length - 60} more`] : []),
    ...(rounds === null ? [] : ["", ...roundLines(rounds)]),
    ...(itemGone ? [] : ["", ...c.todo, ...(c.next.length === 0 ? ["next: none"] : ["next:", ...c.next.map((n) => `  ${n}`)])]),
  ];
}

/** A server that is serving the home. `host` is false for an older app that serves the home from its own window. */
export type HostRunning = { readonly running: true; readonly home: string; readonly host: boolean; readonly pid: number; readonly port: number; readonly version: string; readonly build: string | null; readonly clients: number | null; readonly startedAt: string };

/**
 * What `review host status` answers. A closing host was told to stop. It serves nothing, and it holds the home until
 * its process has gone. It is not running, so whatever reads `running` alone reads what it read before, and only such
 * a host has `closing`.
 */
export type HostStatus =
  | { readonly running: false; readonly home: string }
  | { readonly running: false; readonly closing: true; readonly home: string; readonly pid: number }
  | HostRunning;

/** What `review host stop` answers. Nothing running is a stop that found nothing to do, not a failure. */
export type HostStop = { readonly stopped: false; readonly pid: null } | { readonly stopped: true; readonly pid: number };

const HOST_NOT_RUNNING = "revdoc's host is not running.";

const hostFacts = (s: HostRunning): string => `pid ${s.pid}, port ${s.port}, build ${s.build ?? "unknown"}`;

/** What `review host status` says. An older server counts no windows, so nothing is said of them. */
export function hostStatusLines(s: HostStatus): string[] {
  if (!s.running) return ["closing" in s ? `revdoc's host is closing: pid ${s.pid}.` : HOST_NOT_RUNNING];
  if (!s.host) return [`An older revdoc app is serving this home from its own window: pid ${s.pid}, port ${s.port}.`];
  return [`revdoc's host is running: ${hostFacts(s)}.`, ...(s.clients === null ? [] : [s.clients > 0 ? "A window is open on it." : "No window is open on it."])];
}

/** What `review host start` says: the host it started, or what was running already. A start ends with a server that is serving the home, or in a failure. */
export function hostStartLines(s: HostRunning & { readonly started: boolean }): string[] {
  return s.started ? [`started revdoc's host: ${hostFacts(s)}.`] : hostStatusLines(s);
}

export function hostStopLines(s: HostStop): string[] {
  return s.stopped ? [`stopped revdoc's host (pid ${s.pid}).`] : [HOST_NOT_RUNNING];
}
