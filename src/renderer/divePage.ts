/**
 * What the item page works out about its dives with no DOM: where each one sits, what a dive in progress says of
 * itself, and whether a selection can start one. `Dives.tsx` draws from these, so the row, the chat and the fold never
 * word the same fact twice.
 */
import { diveBucket, diveTail } from "../core/machines";
import { DIVE_QUOTE_MAX, parseDiveN, parseSectionId, type DiveN, type DiveSpot, type DiveTurn, type DiveView, type OpenDivePhase, type SectionId } from "../core/types";
import { plainProse } from "../core/voice";

/** A dive in progress, as the item page has it. */
export type OpenDive = Extract<DiveView, { readonly state: "open" }>;
export type LandedDive = Extract<DiveView, { readonly state: "landed" }>;

// ---- where each dive sits ----

/** A dive on the page with the dives nested in it. Only a landed dive holds any. */
export type DiveNode = { readonly dive: DiveView; readonly nested: readonly DiveNode[] };

/** Landed folds come first, then the rows of the dives in progress, each by number. */
const inPageOrder = (a: DiveView, b: DiveView): number => (a.state === b.state ? a.n - b.n : a.state === "landed" ? -1 : 1);

/**
 * An item's dives as its page lays them out: for each section the dives at its foot, each holding the ones nested in
 * it. A dive whose parent is not on the page sits at the foot of its section, so none is ever left out.
 */
export function diveTree(dives: readonly DiveView[]): ReadonlyMap<SectionId, readonly DiveNode[]> {
  const shown = new Set(dives.map((dive) => dive.n));
  const nodes = (group: readonly DiveView[]): DiveNode[] => [...group].sort(inPageOrder).map((dive) => ({ dive, nested: nodes(dives.filter((other) => other.parent === dive.n)) }));
  const tree = new Map<SectionId, readonly DiveNode[]>();
  for (const dive of dives) {
    if (tree.has(dive.section)) continue;
    tree.set(dive.section, nodes(dives.filter((other) => other.section === dive.section && (other.parent === null || !shown.has(other.parent)))));
  }
  return tree;
}

/** How many dives a section holds at any depth, and how many of them ask the user a question. */
export function diveCounts(dives: readonly DiveView[], section: SectionId): { readonly total: number; readonly asking: number } {
  const here = dives.filter((dive) => dive.section === section);
  return { total: here.length, asking: here.filter((dive) => dive.state === "open" && diveBucket(dive.phase) === "you").length };
}

/** How many dives are nested in dive `n`, at any depth. */
export function nestedIn(dives: readonly DiveView[], n: DiveN): number {
  return dives.filter((dive) => dive.parent === n).reduce((total, dive) => total + 1 + nestedIn(dives, dive.n), 0);
}

// ---- a selection ----

/** What the window reads off a selection, before anything decides whether a dive can start from it. */
export type SelectionRead = {
  /** The selected words, as `quoteOf` gives them. */
  readonly quote: string;
  /** Whether the selection starts inside the item page. */
  readonly inPage: boolean;
  /** Whether it starts in something that holds no words of the item or of a dive: the chat, a row, a dive's header, the Threads. */
  readonly offLimits: boolean;
  /** The `data-section` of the section it starts in, as the page wrote it. */
  readonly section: string | null;
  /** The `data-dive-body` of the innermost landed dive it starts in, as the page wrote it. */
  readonly parent: string | null;
};

/** Where a dive from a selection would land: its section, and the landed dive it would be nested in. */
export type DiveTarget = { readonly section: SectionId; readonly parent: DiveN | null };

/**
 * Whether a selection can start a dive, and where the dive would land. It needs words, and a start inside a section of
 * the item page. A selection across two sections belongs to the one it starts in, and one inside a landed dive starts a
 * dive nested in that dive.
 */
export function diveTarget(read: SelectionRead): DiveTarget | null {
  if (read.quote === "" || !read.inPage || read.offLimits || read.section === null) return null;
  const section = parseSectionId(read.section);
  if (section === null) return null;
  if (read.parent === null) return { section, parent: null };
  const parent = parseDiveN(Number(read.parent));
  return parent === null ? null : { section, parent };
}

/** A selected line of a diff, by its numbers on each side it shows on. An added line has no old number, a removed one no new. */
export type DiffLine = { readonly old: number | null; readonly new: number | null };

/**
 * Where in a file's diff a selection sits: the first and last of its lines as the tip has them, or as the merge base
 * had them when every selected line was removed. A selection that touched no numbered line names the file alone.
 */
export function diveSpot(file: string, lines: readonly DiffLine[]): DiveSpot {
  const span = (side: "before" | "after", numbers: readonly number[]): DiveSpot["lines"] => ({ side, from: Math.min(...numbers), to: Math.max(...numbers) });
  const after = lines.flatMap((line) => (line.new === null ? [] : [line.new]));
  if (after.length > 0) return { file, lines: span("after", after) };
  const before = lines.flatMap((line) => (line.old === null ? [] : [line.old]));
  return { file, lines: before.length > 0 ? span("before", before) : null };
}

/**
 * The words of a selection as a dive keeps them. `blocks` are the selected words of each paragraph, list entry or line
 * of code, in page order. Each goes on a line of its own, blank lines at either end are dropped, and the whole is cut
 * at a word to the most a dive keeps, with an ellipsis.
 */
export function quoteOf(blocks: readonly string[]): string {
  const text = blocks
    .flatMap((block) => block.split(/\r?\n/))
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  if (text.length <= DIVE_QUOTE_MAX) return text;
  const head = text.slice(0, DIVE_QUOTE_MAX - 1);
  const word = head.search(/\s+\S*$/);
  return `${(word > 0 ? head.slice(0, word) : head).trimEnd()}…`;
}

const QUOTE_LINE = 60;

/** A dive's selection as one short line, for its row and for the names of its buttons. */
export function quoteLine(quote: string): string {
  const line = quote.replace(/\s+/g, " ").trim();
  return line.length > QUOTE_LINE ? `${line.slice(0, QUOTE_LINE - 1).trimEnd()}…` : line;
}

// ---- what a dive in progress says ----

/** One line about a dive in progress. Each says only what a stored fact or the last reading of T3 supports. */
export type PhaseLine = {
  readonly text: string;
  readonly tone: "muted" | "accent" | "warning" | "danger";
  /** Whether the app or the agent is at work, which a spinner shows. */
  readonly spins: boolean;
  /** How long the wait has run, as `m:ss`, on the lines whose wait has a usual length. */
  readonly clock: string | null;
  /** A quieter line under it, in the chat. */
  readonly hint: string | null;
  /** The glyph before a line that is neither at work nor a warning, in place of the one its tone draws. */
  readonly icon?: "talk";
};

/** How long a first question usually takes, from the click. T3 prepares a run for about 6 s first. */
const FIRST_QUESTION = "A first question usually takes 12 to 25 seconds.";
/** How many seconds of "The agent is working" before the line says the wait is long. */
const LONG_WAIT_S = 40;

const delivered = (turn: DiveTurn): boolean => turn.kind !== "question" && turn.delivery.state === "sent";
const secondsSince = (since: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
const clockOf = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
export const waitClock = (since: string, now: number): string => clockOf(secondsSince(since, now));
export const line = (text: string, tone: PhaseLine["tone"], more: Partial<PhaseLine> = {}): PhaseLine => ({ text, tone, spins: false, clock: null, hint: null, ...more });

/**
 * What a dive in progress says of itself, which its row shows alone and its chat shows under the steps that are done.
 * `dive` is null for the instant between the user's click and the server's answer. `now` is the time in milliseconds.
 */
export function phaseLine(dive: Pick<OpenDive, "phase" | "turns" | "since"> | null, now: number): PhaseLine {
  if (dive === null) return line("Starting a thread in T3", "muted", { spins: true, clock: clockOf(0) });
  const { phase, turns } = dive;
  const seconds = secondsSince(dive.since, now);
  const waiting = { spins: true, clock: clockOf(seconds) };
  switch (phase.kind) {
    case "starting":
      return line("Starting a thread in T3", "muted", waiting);
    case "start_failed":
      return line(`The thread couldn't start: ${phase.error}`, "danger");
    case "asked":
      return line(`Waiting on you: ${plainProse(phase.question.text)}`, "accent", { hint: phase.busy ? "The agent is still running in T3, so it may ask something else." : null });
    case "blocked":
      return line("The agent is waiting for you in T3", "warning");
    case "unsent":
      return line(`Your words didn't reach T3: ${phase.error}`, "danger");
    case "stopped":
      return line("The agent's run ended with no question and no dive", "warning");
    case "run_failed":
      return line("The agent's run failed in T3", "danger");
    case "lost":
      return line("T3 no longer has this thread. Retry starts a new one.", "danger");
    case "working":
      switch (phase.step) {
        case "sending":
          return line("Sending your words to T3", "muted", { spins: true });
        case "unread":
          return line(diveTail(turns).some(delivered) ? "Sent. Asking T3 where this is." : "Asking T3 where this is", "muted", { spins: true });
        case "unreachable":
          return line("T3 isn't answering, so the app can't see where this is. It asks again every 3 seconds.", "warning");
        case "preparing":
          return line("T3 is preparing the run", "muted", waiting);
        case "running":
          return line("The agent is working", "muted", {
            ...waiting,
            hint: seconds >= LONG_WAIT_S ? "This is taking longer than usual. T3 says a run is still active." : turns.length === 0 ? FIRST_QUESTION : null,
          });
        case "between":
          return line("The agent finished a turn. Checking what it left.", "muted", { spins: true });
      }
  }
}

/** Whether a dive's line carries a clock, so the page ticks each second only while one shows. */
export function hasClock(phase: OpenDivePhase): boolean {
  return phase.kind === "starting" || (phase.kind === "working" && (phase.step === "preparing" || phase.step === "running"));
}

/**
 * The steps of a dive that are done, which its chat lists above the current line. A reading that names an active run
 * is not enough to say T3 prepared it, since T3 names the run while it still prepares.
 */
export function diveSteps(dive: Pick<OpenDive, "phase" | "turns"> | null): readonly string[] {
  if (dive === null || dive.phase.kind === "starting" || dive.phase.kind === "start_failed") return [];
  const { phase, turns } = dive;
  const prepared = turns.some((turn) => turn.kind === "question") || (phase.kind === "working" && (phase.step === "running" || phase.step === "between"));
  return ["Thread started in T3", ...(prepared ? ["T3 prepared the run"] : []), ...(turns.some(delivered) ? ["Your words were sent"] : [])];
}

/**
 * What follows one of the user's messages in a chat's log, or null once T3 has it. A message is "sending" only while the
 * app is sending it. Behind a failed one, or to a thread T3 lost, it is not sent. Before the thread exists it waits for
 * the thread.
 */
export function turnNote(turn: Exclude<DiveTurn, { readonly kind: "question" }>, phase: OpenDivePhase): "sending" | "not sent" | "waiting for the thread" | null {
  if (turn.delivery.state === "sent") return null;
  if (turn.delivery.state === "failed" || phase.kind === "unsent" || phase.kind === "lost") return "not sent";
  return phase.kind === "starting" || phase.kind === "start_failed" ? "waiting for the thread" : "sending";
}

/** How a landing tells of the user's messages that missed it: refused or never sent, being sent, or not known. */
const MISSED = {
  unsent: { line: " Your words were not sent.", title: "A dive landed before your words were sent" },
  sending: { line: " Your words were still on their way to T3.", title: "A dive landed while your words were on their way to T3" },
  unknown: { line: " Your words may not have reached it.", title: "A dive landed, and your words may not have reached it" },
} as const;

/**
 * What a landing tells the user of their words that never reached its agent, or null when none missed it: the live region's
 * line, and a notice that quotes them. `waiting` are the turns the last view showed as not sent, `unseen` the messages
 * the server took that no view showed, and `draft` the words left in the tucked chat. Behind a message T3 refused,
 * nothing is sent. A message no view showed may have reached the agent or not, and the window claims neither. A draft
 * was never sent, so it is told apart from messages that may have been.
 */
export function missedLanding(
  waiting: readonly Extract<DiveTurn, { readonly kind: "words" }>[],
  unseen: readonly string[],
  draft: string | undefined,
): { readonly line: string; readonly title: string; readonly detail: string } | null {
  const how = waiting.some((turn) => turn.delivery.state !== "waiting") ? "unsent" : waiting.length > 0 ? "sending" : unseen.length > 0 ? "unknown" : "unsent";
  const apart = draft !== undefined && how !== "unsent";
  // A draft may hold words from more than one try, so each of its lines is marked.
  const left = draft === undefined ? [] : apart ? draft.split("\n").map((line) => `Not sent: ${line}`) : [draft];
  const words = [...waiting.map((turn) => turn.text), ...unseen, ...left];
  if (words.length === 0) return null;
  return { line: `${MISSED[how].line}${apart ? " The words left in its chat were not sent." : ""}`, title: MISSED[how].title, detail: words.join("\n") };
}

// ---- what changed between two readings ----

/** Something about a dive that the user should hear of, since it changed under them without a click. */
export type DiveNews =
  /** The agent asked a question, or another one. */
  | { readonly kind: "asked"; readonly dive: OpenDive }
  | { readonly kind: "landed"; readonly dive: LandedDive }
  /** The dive now waits on the user to look at what went wrong. */
  | { readonly kind: "trouble"; readonly dive: OpenDive };

/** What changed between two readings of one item's dives, in the order of the later reading. A dive first seen landed is no news. */
export function diveNews(before: readonly DiveView[], after: readonly DiveView[]): readonly DiveNews[] {
  const was = new Map(before.map((dive) => [dive.n, dive]));
  return after.flatMap((dive): DiveNews[] => {
    const old = was.get(dive.n);
    if (dive.state === "landed") return old?.state === "open" ? [{ kind: "landed", dive }] : [];
    const oldPhase = old?.state === "open" ? old.phase : null;
    if (dive.phase.kind === "asked") return oldPhase?.kind === "asked" && oldPhase.question.seq === dive.phase.question.seq ? [] : [{ kind: "asked", dive }];
    return diveBucket(dive.phase) === "trouble" && oldPhase?.kind !== dive.phase.kind ? [{ kind: "trouble", dive }] : [];
  });
}
