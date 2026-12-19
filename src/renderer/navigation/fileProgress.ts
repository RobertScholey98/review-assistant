import type { ReviewView, WorkspaceMark } from "../../core/types";
import { buildTree, fileDecisionState, type TreeFilter } from "../tree";

type FileDecision = Extract<WorkspaceMark, { kind: "file" }>;

/** A gap describes missing evidence even after an explicit file approval.
 * Count from the same snapshot and decision rules as the visible rows. */
export function fileProgress(
  review: Pick<ReviewView, "items" | "files">,
  decisions: ReadonlyMap<string, FileDecision>,
  filter: TreeFilter,
) {
  const items = new Map(review.items.map(item => [item.id, item]));
  const treeFor = (which: TreeFilter) => buildTree(review.files, id => items.get(id)?.status, which,
    file => fileDecisionState(file, decisions.get(file.path)));
  const all = treeFor("all");
  return {
    items,
    tree: filter === "all" ? all : treeFor(filter),
    counts: { all: all.total, open: all.total - all.approved, uncovered: all.uncovered },
  };
}
