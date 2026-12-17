/** The words a writer is sent after the round's own first lines: its rules, its requests, and what changed since they were made. */
import { commentTrailer, quoted } from "../machines";
import type { Assignment, CoordinatedRequest, Intervening } from "./types";

/** How many commits a writer is told of. The rest are counted, and it can read them in git. */
const COMMITS_SHOWN = 20;
const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const listed = (files: readonly string[], max = 12): string => (files.length <= max ? files.join(", ") : `${files.slice(0, max).join(", ")} and ${files.length - max} more`);

function aboutOf({ anchor }: CoordinatedRequest): string {
  if (anchor.kind === "review") return "about the whole review";
  if (anchor.kind === "item") return `about item ${anchor.item}`;
  if (anchor.kind === "section") return `about a selection under ${anchor.section} in item ${anchor.item}`;
  const { file, lines } = anchor.diff;
  return `about ${file}${lines === null ? "" : ` lines ${lines.from} to ${lines.to} (${lines.side})`}, in item ${anchor.item}`;
}

function requestLines(request: CoordinatedRequest, changed: ReadonlySet<string>): string[] {
  const { chain, duplicateOf: first, files, basis } = request;
  const moved = (files ?? []).filter((file) => changed.has(file));
  const left =
    request.outcome === "unverified"
      ? "An earlier reply says this changed the code, and no commit on the branch names the chain. Look for the change first. Commit it with the trailer, or reply that nothing changed."
      : null;
  return [
    "",
    `Chain ${chain}, entry ${request.seq}, ${aboutOf(request)}:`,
    ...quoted(request.text),
    `Trailer: ${commentTrailer(request.review, chain)}`,
    ...(files === null || files.length === 0 ? [] : [`Files: ${listed(files)}`]),
    ...(basis === null ? [] : [`Written against ${basis.head}${basis.exact ? "" : ", as far as the branch's reflog shows"}.`]),
    ...(moved.length === 0 ? [] : [`Changed since: ${listed(moved)}. Check the request still applies before you edit.`]),
    ...(first === null
      ? []
      : [`It repeats chain ${first.chain}${first.review === request.review ? "" : ` of review ${first.review}`}. Make the change once, name every chain it answers in the commit, and reply on each. If a commit already made it, reply "Not changed" with that commit.`]),
    ...(left === null ? [] : [left]),
  ];
}

export function writerPrompt(input: {
  readonly assignment: Assignment;
  readonly attempt: number;
  readonly head: string;
  readonly requests: readonly CoordinatedRequest[];
  readonly sinceRequest: readonly string[];
  readonly intervening: readonly Intervening[];
  readonly untraced: boolean;
  readonly accounted: readonly { readonly path: string; readonly reason: string; readonly own: boolean }[];
}): string {
  const { assignment, requests, intervening, accounted } = input;
  const changed = new Set(input.sinceRequest);
  const theirs = accounted.filter((file) => !file.own);
  const own = accounted.filter((file) => file.own);
  const chains = [...new Set(requests.map((r) => r.chain))].join(", ");
  return [
    `Assignment ${assignment.id}, attempt ${input.attempt}. You are the only writer in ${assignment.checkout}, on branch ${assignment.branch} at ${input.head}, until this turn ends.`,
    "",
    "These rules come before the skill's steps:",
    "- Make every edit yourself, one after another. Start no subagent, delegate or background writer, even where the skill offers it.",
    `- Work on chain ${chains} alone. Other requests are queued and reach a writer later.`,
    "- Before the first edit, check that `git rev-parse HEAD` is the commit above and that `git status` shows only the edits listed here. If not, change nothing and reply with what you found.",
    "- If two requests can't both be done, or one no longer applies, don't choose for the user. Reply on that chain with the question or the reason. Only where a later entry of a chain says itself that it corrects or narrows an earlier one, follow the later one.",
    `- Commit on ${assignment.branch} in this checkout before you reply. Stage the files you changed by path. Don't push, amend, rebase, stash, reset, switch branches or add a worktree.`,
    '- Reply on every chain. A reply that claims a change needs a commit that names its chain. Start with "Not changed" when you made none.',
    `- Use review reply ${assignment.review} <chain> --assignment ${assignment.id} --outcome changed -- "<what changed and why>" for each committed fix. Replace changed with unchanged if you made no change or question if you need a decision. Use this assignment number only, even if another assignment is waiting.`,
    "- Leave nothing you wrote uncommitted when you stop.",
    ...(assignment.guidance === null ? [] : ["", "The user settled a conflict between these requests:", ...quoted(assignment.guidance)]),
    "",
    `The requests (${assignment.grouping}):`,
    ...requests.flatMap((request) => requestLines(request, changed)),
    ...(intervening.length === 0
      ? []
      : [
          "",
          "Commits made since the requests were written, oldest first. Keep what they did:",
          ...intervening.slice(-COMMITS_SHOWN).flatMap((c) => [`- ${c.sha.slice(0, 12)} by ${oneLine(c.who, 80)}: ${oneLine(c.subject, 120)}. Files: ${listed(c.files, 6)}`, ...(c.why === null ? [] : [`  Made for ${oneLine(c.why, 300)}`])]),
          ...(intervening.length > COMMITS_SHOWN ? [`- ${intervening.length - COMMITS_SHOWN} earlier ones are left out. Read them with git log.`] : []),
        ]),
    ...(input.untraced ? ["", "The branch's history was rewritten after a request was written, so its changes since can't be listed. Read the code as it is now."] : []),
    ...(theirs.length === 0 ? [] : ["", "Uncommitted edits that are not yours. Don't change, stage or commit them:", ...theirs.map((f) => `- ${f.path} (${oneLine(f.reason, 160)})`)]),
    ...(own.length === 0 ? [] : ["", "Uncommitted edits the last attempt at this assignment left. Read them, then finish them or undo your own part:", ...own.map((f) => `- ${f.path}`)]),
  ].join("\n");
}
