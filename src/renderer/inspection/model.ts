import type { Excerpt, FileChange, FileCoverage, FileDiff, ChangeAnnotation, ItemListing, ReviewView, WorkspaceMark } from "../../core/types";
import { approvalLabel } from "../document/coverage";
import { blockCaptions, changeBlocks, DIFF_CAP, diffRows } from "../diff";

export type Layout = "file" | "unified" | "split";
export type Annotation = ChangeAnnotation & { readonly historical?: boolean };
type GitObject = { readonly oid: string; readonly bytes: number | null; readonly mode: string };
export type InspectionDiff = FileDiff & {
  readonly objects?: { readonly before: GitObject | null; readonly after: GitObject | null };
  readonly metadata?: readonly string[];
  readonly plain?: { readonly text: string; readonly revision: string };
};

/** An annotation can be the second link on a block but the first item
 * in the reading order. Use its own revision for the code credit. */
export function linkedDecision(
  review: Pick<ReviewView, "items" | "files" | "git">,
  order: readonly Pick<ItemListing, "id">[] | undefined,
  link: Pick<Annotation, "item" | "decisionToken">,
) {
  const index = order?.findIndex(i => i.id === link.item) ?? -1;
  const number = index < 0 ? undefined : index + 1;
  const { kind, detail, files } = approvalLabel(review, { id: link.item, decisionToken: link.decisionToken });
  if (kind === "unknown") return { number, scope: detail, unavailable: true };
  return { number, scope: files ? detail + " · " + files : detail };
}

/** Only for the same comparison and unchanged item text. Keep open annotations
 * mounted while fetching decisions, without carrying over permission to approve. */
export function recheckingDiff(
  diff: InspectionDiff,
  tip: string | undefined,
  fingerprint: string | undefined,
  items: readonly Pick<ItemListing, "id" | "approval">[],
): InspectionDiff | null {
  if (!tip || !fingerprint || diff.revision !== tip || diff.fingerprint !== fingerprint) return null;
  const approved = new Set(items.filter(i => i.approval.state === "approved").map(i => i.id));
  return {
    ...diff,
    annotations: diff.annotations?.map(link => ({ ...link, approved: approved.has(link.item), decisionToken: "" })),
  };
}

/** Thread and historical diffs can carry only the file change, without review coverage. */
export function metadataFor(
  change?: (FileChange & { oldMode?: string | null; newMode?: string | null }) | null,
  coverage?: FileCoverage & { metadata?: readonly string[] },
): readonly string[] {
  if (coverage?.metadata) return coverage.metadata;
  const labels = [];
  if (change?.from) labels.push(`Renamed from ${change.from}`);
  if (change && change.oldMode !== change.newMode) {
    if (change.oldMode && change.newMode) labels.push(`Mode ${change.oldMode} → ${change.newMode}`);
    else if (change.newMode) labels.push(`Added mode ${change.newMode}`);
    else if (change.oldMode) labels.push(`Removed mode ${change.oldMode}`);
  }
  return labels;
}

type FileMark = Extract<WorkspaceMark, { kind: "file" }>;

/** Keep hunk boundaries until after indexing. Two edits separated by omitted context are independent. */
export function comparison(text: string | null) {
  const rows = text === null ? [] : diffRows(text);
  const blocks = changeBlocks(rows);
  const markers = new Map(blocks.map(({ start }, i) => [rows[start]!, i]));
  return { rows, blocks, markers };
}

export function purposes({ rows, blocks }: ReturnType<typeof comparison>, annotations: readonly Annotation[] | undefined, excerpts: readonly Excerpt[]) {
  const links = new Map<number, Annotation[]>();
  for (const annotation of annotations ?? []) {
    const { block } = annotation;
    if (!blocks[block]) continue;
    const list = links.get(block) ?? [];
    list.push(annotation);
    links.set(block, list);
  }
  for (const list of links.values()) list.sort((a, b) => Number(!!a.historical) - Number(!!b.historical));
  // A server-supplied empty list is authoritative, including when an old excerpt still matches.
  const legacy = annotations === undefined ? blockCaptions(rows, blocks, excerpts) : new Map<number, string[]>();
  return blocks.map(({ start }, i) => ({ links: links.get(i) ?? [], captions: legacy.get(start) ?? [] }));
}

export function coverage(count: number, fingerprint: string | undefined, prior?: FileMark, changed = false, metadata = false) {
  const stale = !!prior && prior.fingerprint !== fingerprint;
  const value = stale ? undefined : prior?.value;
  const marked = new Set(value === "all" ? [] : value);
  const checked = (i: number) => value === "all" || marked.has(i);
  const indices = Array.from({ length: count }, (_, i) => i);
  const approved = indices.filter(checked).length;
  const all = value === "all" || (!metadata && !changed && count > 0 && approved === count);

  function toggle(block?: number): FileMark["value"] {
    if (block === undefined) return all ? [] : "all";
    const next = indices.filter((i) => i === block ? !checked(i) : checked(i));
    return !metadata && next.length === count ? "all" : next;
  }
  // The service uses the original selection to merge concurrent decisions. An explicit
  // file approval also covers metadata, so it must never be expanded to block indices.
  const previous = prior?.fingerprint === fingerprint ? prior?.value ?? [] : [];
  function decision(block?: number) {
    return { value: toggle(block), previous, ...(block === undefined ? {} : { block }) };
  }
  return { stale, approved, checked, all, toggle, decision };
}

/** A citation can be in unchanged context, far from the nearest change marker. */
export function initialLocation({ rows, blocks }: ReturnType<typeof comparison>, {
  line, focusBlock, saved, changed, checked,
}: {
  line?: number;
  focusBlock?: number;
  saved?: number;
  changed: boolean;
  checked: (index: number) => boolean;
}) {
  if (line !== undefined) {
    const row = rows.findIndex((r) => r.new === line);
    if (row !== -1) {
      const next = blocks.findIndex((block) => block.end > row);
      const index = next < 0 ? Math.max(0, blocks.length - 1) : next;
      return { index, row, line };
    }
  }
  const preferred = focusBlock ?? saved;
  const index = preferred !== undefined && blocks[preferred] ? preferred
    : changed ? Math.max(0, blocks.findIndex((_, i) => !checked(i))) : 0;
  return { index, row: blocks[index]?.start ?? 0 };
}

/** Jump to a distant edit without mounting a generated file's entire prefix. */
export function inspectionWindow({ rows, blocks }: ReturnType<typeof comparison>, index: number, showAll: boolean, anchor = blocks[index]?.start ?? 0) {
  const start = !showAll && anchor >= DIFF_CAP
    ? Math.min(rows.length - DIFF_CAP, anchor - 12)
    : 0;
  const end = showAll ? rows.length : Math.min(rows.length, start + DIFF_CAP);
  return { start, end, complete: start === 0 && end === rows.length };
}

/** The first surviving line at the change. At a trailing deletion the editor opens at EOF. */
export function editLine({ rows, blocks }: ReturnType<typeof comparison>, index: number) {
  const start = blocks[index]?.start;
  if (start === undefined) return 1;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "hunk") break;
    if (row.new !== null) return row.new;
  }
  for (let i = start - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.new !== null) return row.new + 1;
    if (row.kind === "hunk") {
      // A deletion-only hunk has no surviving line number, just the line preceding the cut.
      return Number(/\+(\d+),0 @@/.exec(row.text)?.[1] ?? 0) + 1;
    }
  }
  return 1;
}
