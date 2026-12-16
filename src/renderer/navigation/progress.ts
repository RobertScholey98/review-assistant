import type { ItemId, ItemListing } from "../../core/types";

/** Reading marks record opens in this workspace. Approval and parking can coexist. */
export function guideProgress(items: readonly ItemListing[], seen: ReadonlySet<ItemId>, parked: ReadonlySet<ItemId>, current: ItemId | null) {
  return {
    total: items.length,
    // Six compact rows at migration scale. Every mark remains at least 2px
    // wide even in the narrowest guide (172px of usable space).
    columns: items.length <= 44 ? null : Math.ceil(items.length / Math.ceil(items.length / 56)),
    position: items.findIndex(item => item.id === current) + 1,
    seen: items.filter(item => seen.has(item.id)).length,
    parked: items.filter(item => parked.has(item.id)).length,
  };
}
