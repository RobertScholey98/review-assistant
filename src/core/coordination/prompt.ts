/**
 * The words a writer is sent after the round's own first lines: its rules, its requests, what else in the review is
 * under way near them, the user's plan for the batch, and what changed since the requests were made.
 */
import { REPORT_FORMAT } from "../requests/report";
import { commentTrailer, quoted } from "../machines";
import { LAUNCH_MESSAGE_LIMIT } from "../bridge/threads";
import type { Assignment, CoordinatedRequest, Intervening, RelatedRequest } from "./types";

/** How many commits a writer is told of. The rest are counted, and it can read them in git. */
const COMMITS_SHOWN = 20;
/** How many requests of other assignments a writer is told of. The rest are counted. */
const RELATED_SHOWN = 8;
/** Leave space for runtime instructions. The bridge checks the final message too. */
export const WRITER_MESSAGE_LIMIT = LAUNCH_MESSAGE_LIMIT - 8_000;
const PROTECTED_SHOWN = 12;
const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const listed = (files: readonly string[], max = 12): string => (files.length <= max ? files.join(", ") : `${files.slice(0, max).join(", ")} and ${files.length - max} more`);

function aboutOf({ anchor }: Pick<CoordinatedRequest, "anchor">): string {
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
      : [`It repeats chain ${first.chain}${first.review === request.review ? "" : ` of review ${first.review}`}. Make the change once, name every chain it answers in the commit and account for every result. If an earlier commit already made it, explain why it is satisfied.`]),
    ...(left === null ? [] : [left]),
  ];
}

export function writerPrompt(input: {
  readonly parts?:readonly {key:string;quote:string;items:string[]}[];
  readonly assignment: Assignment;
  readonly attempt: number;
  readonly head: string;
  readonly requests: readonly CoordinatedRequest[];
  readonly sinceRequest: readonly string[];
  readonly intervening: readonly Intervening[];
  readonly untraced: boolean;
  readonly accounted: readonly { readonly path: string; readonly reason: string; readonly own: boolean }[];
  /** Open requests of the same review that other assignments hold near this one's, as `Coordinator.related` finds them. */
  readonly recentFixes?: readonly { chain: number; commits: readonly string[] }[];
  readonly related?: readonly RelatedRequest[];
}): string {
  const { assignment, requests, intervening, accounted } = input;
  const related = input.related ?? [];
  const plan = assignment.plan?.trim() || null;
  const changed = new Set(input.sinceRequest);
  const own = accounted.filter((file) => file.own);
  const others = accounted.filter(file => !file.own);
  const chains = [...new Set(requests.map((r) => r.chain))].join(", ");
  return [
    `Assignment ${assignment.id}, attempt ${input.attempt}. You are the only writer in ${assignment.checkout}, on branch ${assignment.branch} at ${input.head}, until this turn ends.`,
    "",
    "These rules come before the skill's steps:",
    "- Make every edit yourself, one after another. Start no subagent, delegate or background writer, even where the skill offers it.",
    `- Work on chain ${chains} alone. Other requests are queued and reach a writer later. Any listed below as related are there so you know what else is under way: don't make them or reply on them.`,
    "- Before editing, check `git rev-parse HEAD` and `git status --short --untracked-files=normal`. Stop and report a different commit or branch, staged changes, or local work in a file you need, except your own unfinished files explicitly named below.",
    "- Leave all other local edits and untracked files alone, including whole untracked directories. Never clean, overwrite, delete, stage or commit them. Check each path before writing it and commit only your changes with `git commit --only -- <paths>`.",
    "- Check each request against the code before you act on it, even one that says exactly what to do. If it would break behaviour that works, contradict another request, or rests on something the code doesn't bear out, don't carry it out as written: report a question with what you found, and still do any part of it that stands on its own.",
    "- If two requests can't both be done, or one no longer applies, don't choose for the user. Report the question or the reason for that request. Only where a later entry of a chain says itself that it corrects or narrows an earlier one, follow the later one.",
    "- Keep each change to what its request asks. Where doing it well would take behaviour the request doesn't ask for, such as another user-visible change, a new option, or a changed API, format or stored shape, don't make it: report a question explaining the choice.",
    "- The mechanical fallout of a change you make is part of it: call sites, types, imports, tests and fixtures it breaks, even in files the request doesn't name. Keep to what the change forces, leave files with uncommitted edits that are not yours alone, and name those files in the reply.",
    "- When one request waits on the user's answer, go on with the others that don't depend on it. Commit those changes and account for each outcome.",
    `- Commit on ${assignment.branch} in this checkout before you reply. Stage the files you changed by path. Don't push, amend, rebase, stash, reset, switch branches or add a worktree.`,
    ...(input.parts?.length ? [
      "- Implement only the active parts below. Original messages are context for shared qualifications. Never repeat completed or withdrawn parts.",
      JSON.stringify(input.parts.map(({key,quote,items})=>({key,quote,items}))),
      `- Submit one structured report on this attempt using review reply ${assignment.review} ${requests[0]!.chain} --assignment ${assignment.id} --report '<JSON>' -- "<summary>".`,
      "- Use "+REPORT_FORMAT+" with the actual attempt and every active key exactly once. Use changed, satisfied, unchanged, partial, question or unable and give a reason. Use satisfied when the requirement already holds. Use unchanged when it was declined and dependent work must stay on hold. For changed include full commit SHAs from this attempt. Supply current review item IDs for the actual targets, or [] for an unplaced change.",
      "- If the report fails validation, correct the report in this turn. Never repeat an edit to correct reporting.",
    ] : [`- Use review reply ${assignment.review} <chain> --assignment ${assignment.id} --outcome changed -- "<what changed and why>" for a single fix. Use unchanged or question otherwise.`]),
    "- Leave nothing you wrote uncommitted when you stop.",
    ...(assignment.guidance === null ? [] : ["", "The user settled a conflict between these requests:", ...quoted(assignment.guidance)]),
    ...(plan === null
      ? []
      : [
          "",
          "The user reviewed this plan for the batch these requests were sent in. Take it as guidance on how to go about them, for this batch only. It adds no request: the requests and the rules above still decide what you change and how you reply, and where the plan and the code disagree, say so on the chain.",
          ...quoted(plan),
        ]),
    "",
    `The requests (${assignment.grouping}):`,
    ...requests.flatMap((request) => requestLines(request, changed)),
    ...(related.length === 0
      ? []
      : [
          "",
          "Related requests of this review that other assignments have. They are context, not work:",
          ...related.slice(0, RELATED_SHOWN).map((r) => `- Chain ${r.chain}, ${aboutOf(r)}, ${r.writing ? "being written now" : "waiting for its turn"}: ${oneLine(r.text, 240)}${r.files === null || r.files.length === 0 ? "" : ` Files: ${listed(r.files, 6)}`}`),
          ...(related.length > RELATED_SHOWN ? [`- ${related.length - RELATED_SHOWN} more are left out.`] : []),
        ]),
    ...(input.recentFixes?.length ? [
      "",
      "Recent fixes in this review, newest assignments first. Check interactions against the current code. Only work on your own requests.",
      ...input.recentFixes.map(f => `- Earlier fix for chain ${f.chain}: ${f.commits.join(", ")}`),
    ] : []),
    ...(intervening.length === 0
      ? []
      : [
          "",
          "Commits made since the requests were written, oldest first. Keep what they did:",
          ...intervening.slice(-COMMITS_SHOWN).flatMap((c) => [`- ${c.sha.slice(0, 12)} by ${oneLine(c.who, 80)}: ${oneLine(c.subject, 120)}. Files: ${listed(c.files, 6)}`, ...(c.why === null ? [] : [`  Made for ${oneLine(c.why, 300)}`])]),
          ...(intervening.length > COMMITS_SHOWN ? [`- ${intervening.length - COMMITS_SHOWN} earlier ones are left out. Read them with git log.`] : []),
        ]),
    ...(input.untraced ? ["", "The branch's history was rewritten after a request was written, so its changes since can't be listed. Read the code as it is now."] : []),
    ...(others.length === 0 ? [] : [
      "", "Protected local edits. Leave them alone.",
      ...others.slice(0, PROTECTED_SHOWN).map(f => `- ${f.path} (${oneLine(f.reason, 160)})`),
      ...(others.length > PROTECTED_SHOWN ? [`- ${others.length - PROTECTED_SHOWN} more. Check git status for the rest.`] : []),
    ]),
    ...(own.length === 0 ? [] : ["", "Uncommitted edits the last attempt at this assignment left. Read them, then finish them or undo your own part:", ...own.map((f) => `- ${f.path}`)]),
  ].join("\n");
}
