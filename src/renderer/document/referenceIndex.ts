import type { ItemId, ItemListing, ReviewView } from "../../core/types";
import { plainProse } from "../../core/voice";
import { record, offset } from "../navigation/state";
import { fileHasGaps } from "../tree";

export type Reference = {
  id: string;
  group: string;
  label: string;
  search?: string;
  detail?: string;
  filters?: readonly string[];
  open?: () => void;
};

export function folder(path: string) {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Repository root";
}

type Reading = { ready: boolean; read: ReadonlySet<ItemId>; parked: ReadonlySet<ItemId> } | null;

export function itemReferences(review: ReviewView, items: readonly ItemListing[], reading: Reading, onItem: (id: ItemId) => void): Reference[] {
  const chapters = new Map(review.chapters.map(c => [c.n, plainProse(c.title)]));
  const paths = new Map<ItemId, string[]>();
  for (const file of review.files) for (const id of file.items) {
    if (!paths.has(id)) paths.set(id, []);
    paths.get(id)!.push(file.path);
  }
  return items.map(({ id, chapter, title, approval, reviewCheck }) => {
    const seen = reading?.ready ? reading.read.has(id) ? "Seen" : "Unseen" : "";
    const parked = reading?.parked.has(id) ? "Parked" : "";
    const decision = approval.state === "approved" ? "Approved" : approval.state === "stale" ? "Changed since approval" : "";
    const question = reviewCheck?.questions.length ? "Questions" : "";
    return {
      id, group: [chapter, chapters.get(chapter)].filter(Boolean).join(" · "),
      label: plainProse(title), search: [...(paths.get(id) ?? []), ...(reviewCheck?.questions ?? [])].join(" "),
      detail: [seen === "Seen" || decision || parked ? seen : "", parked, decision, question].filter(Boolean).join(" · "),
      filters: [seen, parked, decision, question, approval.state !== "approved" ? "Not approved" : ""].filter(Boolean),
      open: () => onItem(id),
    };
  });
}

export function fileReferences(review: ReviewView, onFile: (path: string) => void): Reference[] {
  return review.files.map(file => {
    const { path, coverage } = file;
    const decision = coverage?.approved ? "Approved" : coverage?.changed ? "Changed since approval" : "";
    const gap = fileHasGaps(file) ? "Evidence gaps" : "";
    return {
      id: path, group: folder(path), label: path, search: file.from ?? undefined,
      detail: [decision, gap].filter(Boolean).join(" · "),
      filters: [decision, gap, coverage && !coverage.approved ? "Not approved" : ""].filter(Boolean),
      open: () => onFile(path),
    };
  });
}

export function readSearch(value: unknown) {
  const { query, group, filter, top } = record(value);
  return {
    query: typeof query === "string" ? query : "",
    group: typeof group === "string" ? group : "",
    filter: typeof filter === "string" ? filter : "",
    top: offset(top) ? top : 0,
  };
}

/** Filter only the index. Preserve document order within each chapter or folder. */
export function searchReferences(rows: readonly Reference[], search: ReturnType<typeof readSearch>) {
  const groups = new Map<string, Reference[]>();
  const words = search.query.toLowerCase().trim().split(/\s+/);
  for (const row of rows) {
    if (search.group && row.group !== search.group) continue;
    if (search.filter && !row.filters?.includes(search.filter)) continue;
    const text = [row.group, row.label, row.id, row.search].join(" ").toLowerCase();
    if (!words.every(word => text.includes(word))) continue;
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group)!.push(row);
  }
  return [...groups];
}
