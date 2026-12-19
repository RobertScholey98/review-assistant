import type { FileView, ItemId, ItemStatus, WorkspaceMark } from "../core/types";

/** Use code decisions where available. Older reviews inherit the state of linked items. */
export type FileState = "approved" | "partial" | "thread" | "stale" | "commented" | "uncovered" | "none";

export type TreeFile = { readonly name: string; readonly file: FileView; readonly state: FileState };

export type TreeDir = {
  /** One folder's name, or several joined with `/` where each holds only the next. */
  readonly name: string;
  readonly path: string;
  readonly dirs: readonly TreeDir[];
  readonly files: readonly TreeFile[];
  /** Every file under it, however deep. */
  readonly total: number;
  readonly approved: number;
  readonly uncovered: number;
  readonly state: FileState;
};

export type TreeFilter = "all" | "open" | "uncovered";

export function fileHasGaps(file: FileView): boolean {
  if (file.coverage) return file.coverage.unmapped || file.coverage.gaps.length > 0;
  return file.items.length === 0;
}

/** A saved block or file decision can reach the window before the next review snapshot. */
export function fileDecisionState(file: FileView, mark?: Extract<WorkspaceMark, { kind: "file" }>) {
  if (file.coverage?.changed || (mark && mark.fingerprint !== file.fingerprint)) return "stale";
  if (mark) return mark.value === "all" ? "approved" : mark.value.length ? "partial" : "none";
  if (file.coverage?.approved) return "approved";
  if (file.coverage?.covered) return "partial";
  return undefined;
}

const IN_THREAD: ReadonlySet<ItemStatus> = new Set<ItemStatus>(["failed", "thread"]);

export function fileState(items: readonly ItemId[], statusOf: (item: ItemId) => ItemStatus | undefined): FileState {
  if (items.length === 0) return "uncovered";
  const statuses = items.map((i) => statusOf(i) ?? "none");
  if (statuses.some((s) => IN_THREAD.has(s))) return "thread";
  if (statuses.every((s) => s === "approved")) return "approved";
  if (statuses.includes("stale")) return "stale";
  if (statuses.includes("commented")) return "commented";
  return statuses.includes("approved") ? "partial" : "none";
}

type Draft = { name: string; path: string; dirs: Map<string, Draft>; files: TreeFile[] };

function seal(draft: Draft): TreeDir {
  // A folder that holds only another folder reads as one row, "src/styling", as an editor's tree shows it.
  let at = draft;
  let name = draft.name;
  while (at.files.length === 0 && at.dirs.size === 1 && at.name !== "") {
    at = [...at.dirs.values()][0]!;
    name = `${name}/${at.name}`;
  }
  const dirs = [...at.dirs.values()].map(seal).sort((a, b) => a.name.localeCompare(b.name));
  const files = [...at.files].sort((a, b) => a.name.localeCompare(b.name));
  const count = (pick: (d: TreeDir) => number, own: (f: TreeFile) => boolean) => dirs.reduce((n, d) => n + pick(d), 0) + files.filter(own).length;
  const total = count((d) => d.total, () => true);
  const approved = count((d) => d.approved, (f) => f.state === "approved");
  const uncovered = count((d) => d.uncovered, (f) => fileHasGaps(f.file));
  const states = new Set<FileState>([...dirs.map((d) => d.state), ...files.map((f) => f.state)]);
  const state: FileState = states.has("thread")
    ? "thread"
    : total > 0 && approved === total
      ? "approved"
      : states.has("stale")
        ? "stale"
        : approved > 0 || states.has("partial")
          ? "partial"
          : uncovered === total
            ? "uncovered"
            : "none";
  return { name, path: at.path, dirs, files, total, approved, uncovered, state };
}

/** The changed files as a tree of folders, each rolled up, holding only what `filter` lets through. */
export function buildTree(
  files: readonly FileView[],
  statusOf: (item: ItemId) => ItemStatus | undefined,
  filter: TreeFilter = "all",
  decision: (file: FileView) => FileState | undefined = fileDecisionState,
): TreeDir {
  const root: Draft = { name: "", path: "", dirs: new Map(), files: [] };
  for (const file of files) {
    const inherited = fileState(file.items, statusOf);
    const state = decision(file)
      ?? (file.coverage && (inherited === "approved" || inherited === "partial")
        ? (fileHasGaps(file) ? "uncovered" : "none") : inherited);
    if (filter === "uncovered" && !fileHasGaps(file)) continue;
    if (filter === "open" && state === "approved") continue;
    const parts = file.path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part);
      if (next === undefined) {
        next = { name: part, path: node.path === "" ? part : `${node.path}/${part}`, dirs: new Map(), files: [] };
        node.dirs.set(part, next);
      }
      node = next;
    }
    node.files.push({ name: parts.at(-1) ?? file.path, file, state });
  }
  return seal(root);
}

/** The folders on the way to `path`, so the tree can open down to a file. */
export function ancestors(root: TreeDir, path: string): string[] {
  const out: string[] = [];
  const walk = (dir: TreeDir): boolean => {
    if (dir.files.some((f) => f.file.path === path)) return true;
    for (const d of dir.dirs) {
      if (walk(d)) {
        out.push(d.path);
        return true;
      }
    }
    return false;
  };
  walk(root);
  return out;
}
