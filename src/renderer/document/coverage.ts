import { repeatedExamples } from "../../core/decisions/repeated";
import { LIMITS } from "../../core/voice";
import type { FileCoverage, FileView, ItemId, ItemView, ReviewView } from "../../core/types";
import type { FileRow } from "../sections";

type RowSummary = {
  matched: number;
  total: number | null;
  approved: boolean;
  gap: boolean;
};
export type CoveragePreview = {
  rows: Map<string, RowSummary>;
  description: string;
  pattern: string | null;
};

function rowSummary(item: string, coverage: FileCoverage): RowSummary {
  return {
    matched: coverage.matches?.find(m => m.item === item)?.blocks.length ?? 0,
    total: coverage.total,
    approved: coverage.approved,
    gap: coverage.unmapped || coverage.gaps.length > 0,
  };
}

/** Compare the exact quoted code only. Same-looking examples are no guarantee
 * that the surrounding files have the same behaviour. No effect on decisions. */
function pattern(rows: readonly FileRow[]): string | null {
  if (rows.length < 4 || rows.some(row => row.change?.status !== "modified" || row.tests.length)) return null;
  const pattern = repeatedExamples(rows.map(row => row.path), rows.flatMap(row => row.excerpts), LIMITS.excerpts);
  if (!pattern) return null;
  return pattern === "named" ? "Only the file name varies in these examples." : "The quoted changes are identical in each file.";
}

/** Count current comparison blocks even when the explanation is older.
 * A file approval, or another item matching a block, never extends this item. */
function bindings(item: ItemId, linked: readonly FileView[]) {
  const rows = new Map<string, RowSummary>();
  let total = 0;
  let matched = 0;
  let unknown = 0;
  for (const file of linked) {
    if (!file.coverage) return null;
    const row = rowSummary(item, file.coverage);
    rows.set(file.path, row);
    if (file.from && !rows.has(file.from)) rows.set(file.from, row);
    if (row.total === null) unknown++;
    else total += row.total;
    matched += row.matched;
  }
  return { rows, total, matched, unknown };
}

export function approvalScope(review: Pick<ReviewView, "items" | "files" | "git">, item: Pick<ItemView, "id" | "decisionToken">) {
  const listing = review.items.find(i => i.id === item.id);
  if (review.git.kind !== "ok" || !item.decisionToken || listing?.decisionToken !== item.decisionToken) return "Code scope unavailable";
  const linked = review.files.filter(f => f.items.includes(item.id));
  const counts = bindings(item.id, linked);
  if (!counts) return "Code scope unavailable";
  const { matched, total, unknown } = counts;
  if (!matched) return "No code included";
  const count = unknown ? matched + " verified" : matched === total ? String(total) : matched + " of " + total;
  const noun = (unknown ? matched : total) === 1 ? " change" : " changes";
  return count + noun + (linked.length > 1 ? " · " + linked.length + " files" : "");
}

/** A preview of the server's bindings at the current comparison. Counts each
 * block only once per file, even for overlapping claims and renamed files. */
export function coveragePreview(item: ItemId, files: readonly FileView[], examples: readonly FileRow[]): CoveragePreview | null {
  const linked = files.filter(f => f.items.includes(item));
  if (!linked.length) return null;
  const counts = bindings(item, linked);
  if (!counts) return null;
  const { rows, total, matched, unknown } = counts;
  if (linked.length === 1 && !unknown && matched === total) return null;
  const noun = matched === 1 ? "change" : "changes";
  const where = linked.length === 1 ? "" : " across " + linked.length + " files";
  const description = unknown || !matched
    ? (!matched ? "Item approval covers no code here." : "Item approval covers " + matched + " verified " + noun + ".") +
      (linked.every(f => f.coverage?.approved) ? " The files are already approved." : " Check the files separately.")
    : matched < total
      ? "This item covers " + matched + " of " + total + " changes" + where + "."
      : "This item covers " + matched + " " + noun + where + ".";
  return {
    rows, description,
    pattern: !unknown && total === matched && examples.length === linked.length &&
      examples.every(row => rows.has(row.path) && row.listed) ? pattern(examples) : null,
  };
}
