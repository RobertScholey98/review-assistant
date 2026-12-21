import type { Git } from "../git";
import type { RequestBook } from "../requests/book";
import type { LocalEdit } from "../history/inspection";
import type { Inventory } from "./contract";
import { snapshot, type Evidence, type Snapshot } from "./evidence";

export type Origin = "pre-existing" | "assignment" | "manual" | "external" | "unknown";
type History = ReturnType<RequestBook["observationHistory"]>;
type Block = Evidence["blocks"][number];

// A newly worded or enlarged edit could contain an older choice. Only call
// a block new when its old-side range is disjoint from every previous edit.
function separate(block: Block, older: Block) {
  // Insertions occupy a point between old lines. Keep two edits at
  // the same point ambiguous, even when either has no old lines.
  const end = (b: Block) => b.before?.last ?? b.boundary;
  return end(block) < older.boundary || end(older) < block.boundary;
}

/** Called only after saving the independent reading. Track unlinked behaviour
 * against the same merge base. The inventory and coverage include every origin. */
export async function origins(
  git: Git,
  repo: string,
  data: Snapshot,
  inventory: Inventory,
  history: History,
  edits: Map<string, LocalEdit>,
) {
  const unlinked = inventory.effects.filter((e) => e.kind === "behaviour" && !e.requests.length);
  const ids = new Set(unlinked.flatMap((e) => e.evidence));
  const files = data.files.filter((f) => f.blocks.some((b) => ids.has(b.id)));
  const provenance = new Map<string, Origin>();
  let head = history.head;
  if (files.length && files.length <= 12 && edits.size <= 16) {
    try {
      for (const edit of edits.values()) {
        if (!edit.parent || !files.some((f) => edit.paths.includes(f.path))) continue;
        if (!head || (await git.mergeBase(repo, edit.parent, head)) === edit.parent) head = edit.parent;
      }
      if (!head) throw Error("No recorded boundary.");
      const path = await git.linearHistory(repo, head, data.git.tipSha);
      if (path && (await git.mergeBase(repo, data.git.mergeBase, head)) === data.git.mergeBase) {
        const timeline = [head, ...path];
        const paths = files.map((f) => f.path);
        const revisions: Snapshot[] = [];
        for (const tipSha of [...path].reverse().slice(1).concat(head))
          revisions.push((await snapshot(git, repo, { ...data.git, tipSha }, paths, [])).data);
        for (const file of files) {
          for (const block of file.blocks.filter((b) => ids.has(b.id))) {
            let commit = data.git.tipSha;
            let origin: Origin = "pre-existing";
            for (const old of revisions) {
              const { tipSha } = old.git;
              if (tipSha === commit) continue;
              const prev = old.files.find((f) => f.path === file.path);
              // A missing bundle entry can mean withheld. Only Git can
              // establish that the assignment actually created the file.
              const created =
                !prev &&
                !(await git.tree(repo, tipSha)).blobs.has(file.path) &&
                (await git.changes(repo, tipSha, commit)).some((change) => change.path === file.path && change.status === "added");
              if ((!prev && !created) || prev?.metadata || file.metadata || (prev && !prev.blocks.length && !prev.source)) {
                origin = "unknown";
                break;
              }
              if (prev?.blocks.some((b) => b.id === block.id)) {
                commit = tipSha;
                continue;
              }
              const row = history.effects.find((e) => e.path === file.path && e.commit === commit);
              const edit = edits.get(commit);
              if (prev && !prev.blocks.every((b) => separate(block, b))) origin = "unknown";
              else if (edit?.parent === tipSha && edit.paths.includes(file.path)) origin = "manual";
              else if (
                row?.links.length &&
                row.head &&
                timeline.indexOf(row.head) >= 0 &&
                timeline.indexOf(row.head) < timeline.indexOf(commit) &&
                row.links.every((prefix) => data.requests.some((r) => r.key.startsWith(prefix) && r.message !== null))
              )
                origin = "assignment";
              else if (!row && !history.active && !history.uncertain) origin = "external";
              else origin = "unknown";
              break;
            }
            provenance.set(block.id, origin);
          }
        }
      }
    } catch {
      provenance.clear();
    }
  }
  return unlinked.map((e) => {
    const kinds = new Set(e.evidence.filter((id) => !id.startsWith("s-")).map((id) => provenance.get(id) ?? "unknown"));
    const origin: Origin = kinds.size === 1 ? [...kinds][0]! : "unknown";
    return { id: e.id, origin };
  });
}
