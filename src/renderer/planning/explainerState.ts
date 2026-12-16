import { offset, record } from "../navigation/state";
import type { Fields } from "../navigation/storage";
import type { GuideExplainer } from "../../core/planning/types";
import type { ItemId } from "../../core/types";

export function explainersFor(links: readonly GuideExplainer[] = [], item?: ItemId) {
  return item ? links.filter((entry) => entry.items.includes(item)) : links;
}

/** Only reopen on the owning page, and only if that page still references this explainer. */
export function restoreExplainer(fields: Fields, links: readonly GuideExplainer[], item?: ItemId) {
  const { id, origin } = record(fields.explainer);
  return origin === (item ?? null) ? links.find((link) => link.id === id)?.id ?? null : null;
}

export function explainerTop(fields: Fields, id: string) {
  const top = record(fields.explainerOffsets)[id];
  return offset(top) ? top : 0;
}
