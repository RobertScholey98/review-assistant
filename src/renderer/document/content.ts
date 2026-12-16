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
