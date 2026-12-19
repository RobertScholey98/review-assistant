import type { StoryBlock } from "../../core/reading";

/** Only a complete comparison can single out an exception. A partial
 * walkthrough needs its opening context, as do explicitly ordered steps. */
export function exampleIndex(cases: Extract<StoryBlock, { kind: "example" }>["cases"], saved: unknown) {
  if (typeof saved === "number" && Number.isInteger(saved) && cases[saved]) return saved;
  let changed: number | undefined;
  for (const [index, entry] of cases.entries()) {
    if (entry.before === undefined || /^(?:step\b|first\b|\d+[.)]\s|\d{1,2}:\d\d\b)/i.test(entry.label.trim())) return 0;
    if (entry.before === entry.after) continue;
    if (changed !== undefined) return 0;
    changed = index;
  }
  return changed ?? 0;
}

/** A ruling, an open question and an author's wording are all independent of the source of a reason. */
export function rationale(source: unknown) {
  switch (source) {
    case "commit": return { source, label: "From the commit" };
    case "reviewer": return { source, label: "From the reviewer" };
    case "handoff": return { source, label: "From the handoff" };
    case "pull-request": return { source, label: "From the pull request" };
    case "linked-work": return { source, label: "From linked work" };
    case "inference": return { source, label: "Writer’s inference" };
    case "unknown": return { source, label: "Reason unknown" };
    default: return { source: undefined, label: "Why" };
  }
}

/** The supported Markdown subset drops fence info strings. Keep only the language hint
 * for the corresponding code block. Never treat it as a file name to open or a class. */
export function fenceLanguages(markdown: string) {
  const paths: string[] = [];
  let fence = "";
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (fence) {
      if (line.trim().startsWith(fence)) fence = "";
    } else {
      const match = /^\s*(`{3,}|~{3,})\s*([^\s]*)/.exec(line);
      if (!match) continue;
      fence = match[1]!;
      const hint = match[2]!;
      paths.push(/^[\w+-]{1,32}$/.test(hint) ? "code." + hint : "");
    }
  }
  return paths;
}
