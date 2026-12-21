import type { Coverage } from "../coverage";
import { changeFor, locate, verifiedBlocks, type Comparison } from "../decisions/ranges";
import type { Git } from "../git";
import { issue, type Issue } from "../types";
import type { ParsedItem } from "../workingCopy";

/** Quotes must identify exact lines on the correct side. Context can explain a change
 * without conveying approval of a block. Coverage uses the same matching rules. */
export async function evidenceIssues(git: Git, coverage: Coverage, repo: string, live: Comparison, items: readonly ParsedItem[]) {
  const issues: Issue[] = [];
  const texts = new Map<string, string | null>();
  const source = async (blob: string | undefined) => {
    if (!blob) return "";
    if (!texts.has(blob)) texts.set(blob, await git.text(repo, blob).catch(() => null));
    const text = texts.get(blob);
    return text == null ? null : "\n" + text.replace(/\r\n/g, "\n") + "\n";
  };
  for (const { id, content } of items) {
    for (const [i, excerpt] of content.excerpts.entries()) {
      const where = { file: `items/${id}/item.json`, pointer: "/excerpts/" + i };
      const changed = changeFor(live, excerpt.file);
      const proof = changed && await coverage.proof(repo, live, changed).catch(() => null);
      const before = proof?.map.blocks.length ? proof.map.before : await source(live.baseBlobs.get(changed?.from ?? excerpt.file));
      const after = proof?.map.blocks.length ? proof.map.after : await source(live.tipBlobs?.get(changed?.path ?? excerpt.file));
      const hasBefore = !!excerpt.before?.trim(), hasAfter = !!excerpt.after?.trim();
      if ((hasBefore && before === null) || (hasAfter && after === null)) {
        issues.push(issue("source_unreadable", `Cannot read ${excerpt.file} as text. Check Git access, file size and binary content before quoting it.`, where));
      } else if (!content.files.includes(excerpt.file) || (!hasBefore && !hasAfter) ||
          (hasBefore && !locate(before ?? "", excerpt.before)) || (hasAfter && !locate(after ?? "", excerpt.after))) {
        issues.push(issue("invalid_item", `Check ${excerpt.file}. List the file and quote unique, complete lines from the comparison, preserving indentation.`, where));
      } else if (!proof || !verifiedBlocks(proof.map, excerpt).length) {
        issues.push(issue("context_only", "This excerpt is context only. It covers no complete change block.", { ...where, severity: "warning" }));
      }
    }
  }
  return issues;
}
