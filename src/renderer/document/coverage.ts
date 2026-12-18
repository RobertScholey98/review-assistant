import { repeatedExamples } from "../../core/decisions/repeated";
import { LIMITS } from "../../core/voice";
import type { FileCoverage, FileView, ItemId, ItemView, ReviewView, WorkspaceMark } from "../../core/types";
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

function changeCount(matched: number, total: number | null, code = false) {
  const count = total === null ? matched + " verified" : matched === total ? String(matched) : matched + " of " + total;
  return count + (code ? " code" : "") + ((total ?? matched) === 1 ? " change" : " changes");
}

/** File approval can come from a different item. Report only this item's
 * own matches and never invent a denominator for an uncounted file. */
export function fileScope({ matched, total }: Pick<RowSummary, "matched" | "total">) {
  return matched ? changeCount(matched, total) + " covered by this item" : "Item approval excludes this file’s code.";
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

function scopeLabel(kind: "code" | "explanation" | "unknown", changes: string, files?: string, detail = changes) {
  return { kind, changes, files, detail, label: changes + (files ? " · " + files : "") };
}

function decisionScope(review: Pick<ReviewView, "items" | "files" | "git">,
  item: Pick<ItemView, "id" | "decisionToken"> & Partial<Pick<ItemView, "approval">>) {
  const listing = review.items.find(i => i.id === item.id);
  // Item and list reads can finish in either order. An annotation supplies
  // its own token, while a document also has a verdict to reconcile.
  if (review.git.kind !== "ok" || !item.decisionToken || listing?.decisionToken !== item.decisionToken ||
    (item.approval && listing.approval && item.approval.state !== listing.approval.state)) {
    return scopeLabel("unknown", "Code scope unavailable");
  }
  const linked = review.files.filter(f => f.items.includes(item.id));
  const counts = bindings(item.id, linked);
  if (!counts) return scopeLabel("unknown", "Code scope unavailable");
  const { matched, total, unknown } = counts;
  if (!matched) return null;
  const denominator = unknown ? null : total;
  const files = linked.length > 1 ? linked.length + " files" : undefined;
  const changes = changeCount(matched, denominator);
  return scopeLabel("code", changes, files, changeCount(matched, denominator, true));
}

export function approvalScope(...args: Parameters<typeof decisionScope>) {
  return decisionScope(...args)?.label ?? "No code included";
}

/** The item may show code even when approval cannot credit any of it. */
export function approvalLabel(...args: Parameters<typeof decisionScope>) {
  return decisionScope(...args) ?? scopeLabel("explanation", "Explanation only");
}

/** A local file write reaches the inspector before the next review read.
 * Use its exact selection for the evidence badge too. This is a display
 * projection only. The item's matched blocks still come from the review. */
export function evidenceFiles(files: readonly FileView[], decisions: ReadonlyMap<string, Extract<WorkspaceMark, { kind: "file" }>>) {
  return files.map(file => {
    const { coverage, fingerprint } = file;
    if (!coverage || !fingerprint || coverage.changed) return file;
    const mark = decisions.get(file.path);
    const approved = mark?.fingerprint === fingerprint && mark.value === "all";
    return approved === coverage.approved ? file : { ...file, coverage: { ...coverage, approved } };
  });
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
  const separately = linked.every(f => f.coverage?.approved)
    ? "Code already approved." : "Review code separately in Full file.";
  const description = !matched ? separately
    : unknown ? "This item covers " + matched + " verified " + noun + ". " + separately
    : matched < total
      ? "This item covers " + matched + " of " + total + " changes" + where + "."
      : "This item covers " + matched + " " + noun + where + ".";
  return {
    rows, description,
    pattern: !unknown && total === matched && examples.length === linked.length &&
      examples.every(row => rows.has(row.path) && row.listed) ? pattern(examples) : null,
  };
}
