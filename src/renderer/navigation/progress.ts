import type { ItemId, ItemListing } from "../../core/types";
import type { ContentsGroup } from "../contents";

/** The route keeps the last item's id to support returning from a checkpoint. */
export function guideSelection(groups: readonly ContentsGroup[], current: ItemId | null, checkpoint: boolean) {
  const group = current === null ? undefined : groups.find(group => group.items.some(item => item.id === current));
  const label = group?.kind === "chapter" ? "Chapter" : "Group";
  return {
    currentGroup: group?.key,
    activeItem: checkpoint ? null : current,
    checkpointLabel: checkpoint && group
      ? (group.n === null ? "Checkpoint" : `${label} ${group.n} checkpoint`)
      : null,
  };
}

/** Reading marks record opens in this workspace. Approval and parking can coexist. */
export function guideProgress(items: readonly ItemListing[], seen: ReadonlySet<ItemId>, parked: ReadonlySet<ItemId>, current: ItemId | null) {
  const steps = items.map(item => ({
    id: item.id,
    state: parked.has(item.id) ? "held" : item.approval.state === "approved" ? "done" : seen.has(item.id) ? "read" : "todo",
  }));
  return {
    steps,
    total: items.length,
    // Six compact rows at migration scale. Every mark remains at least 2px
    // wide even in the narrowest guide (172px of usable space).
    columns: items.length <= 44 ? null : Math.ceil(items.length / Math.ceil(items.length / 56)),
    position: items.findIndex(item => item.id === current) + 1,
    seen: items.filter(item => seen.has(item.id)).length,
    parked: items.filter(item => parked.has(item.id)).length,
  };
}

/** Only explicit review data can flag an item. A guide can be absent on older reviews. */
export function guideCautions(items: readonly ItemListing[], attentionItems: readonly ItemId[] = []) {
  const linked = new Set(attentionItems);
  const labels = new Map<ItemId, string>();
  for (const item of items) {
    if (item.approval.state === "stale") labels.set(item.id, "Changed since approval");
    else if (item.reviewCheck?.questions.length) labels.set(item.id, "Open question");
    else if (item.freshness === "pending" && item.reviewCheck?.outdated) labels.set(item.id, "Pending revision");
    else if (item.freshness === "behind") labels.set(item.id, "Earlier revision");
    else if (linked.has(item.id) || item.reviewCheck) labels.set(item.id, "Worth checking");
  }
  return labels;
}

/** Fill top to bottom within each chapter, left to right across the review.
 * Fall back to a single band if separators would squeeze a cell below 2px. */
export function progressBands(progress: ReturnType<typeof guideProgress>, groups: readonly { items: readonly ItemListing[] }[]) {
  const { columns, steps } = progress;
  if (!columns) return [];
  const rows = Math.ceil(steps.length / columns);
  let start = 0;
  const bands = groups.flatMap(({ items }) => {
    const slice = steps.slice(start, start + items.length);
    start += items.length;
    return slice.length ? [{ steps: slice, columns: Math.ceil(slice.length / rows), rows: Math.min(slice.length, rows) }] : [];
  });
  const width = bands.reduce((sum, band) => sum + band.columns * 2 + 2, 0);
  return width <= 172 ? bands : [{ steps, columns, rows }];
}
