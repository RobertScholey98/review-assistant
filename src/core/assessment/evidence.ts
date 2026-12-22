import { mapChanges, metadataFor, digest, type ChangeMap } from "../decisions/ranges";
import type { ReviewedRevision } from "../decisions/history";
import type { Git } from "../git";
import { actsOnReader, holdsKey, safeName, secretName } from "../learning/sourceRules";
import type { RequestBook } from "../requests/book";

export type Evidence = {
  path: string;
  patch?: string;
  blocks: (Omit<ChangeMap["blocks"][number], "key"> & { id: string })[];
  metadata?: { id: string; changes: readonly string[] };
  source?: { id: string; text: string; partial?: true };
};
export type Snapshot = {
  git: ReviewedRevision;
  files: Evidence[];
  requests: ReturnType<RequestBook["deliveredWords"]>;
  limitations: string[];
};

export const changes = (snapshot: Snapshot) =>
  snapshot.files.flatMap((file) => [...file.blocks.map((b) => b.id), ...(file.metadata ? [file.metadata.id] : [])]);
export const sources = (snapshot: Snapshot) => snapshot.files.flatMap((f) => (f.source ? [f.source.id] : []));

// Only explicit committed source paths may cross the boundary. In particular a
// Learn cache can also contain old answers, instructions and the review itself.
export function permitted(path: string) {
  return (
    safeName(path) &&
    !actsOnReader(path) &&
    !secretName(path) &&
    !path.split("/").some((part) => part.startsWith(".")) &&
    /\.(?:[cm]?[jt]sx?|css|s[ac]ss|less|html|vue|svelte|astro|py|rs|go|java|swift|kt)$/i.test(path)
  );
}

// Preserve every patch first. For long tip files, label disjoint windows
// explicitly so an omitted consumer can never be mistaken for absent code.
function windows(text: string, entry: Evidence) {
  const lines = text.split("\n");
  const slices: string[] = [];
  let end = 0,
    shift = 0;
  for (const { before, after, boundary } of entry.blocks) {
    // A pure deletion has only an old-side boundary. Adjust for earlier
    // insertions and deletions before looking up tip context.
    const first = after?.first ?? boundary + shift;
    const start = Math.max(end, first - 31);
    const next = Math.min(lines.length, (after?.last ?? first) + 30);
    shift += (after ? after.last - after.first + 1 : 0) - (before ? before.last - before.first + 1 : 0);
    if (next <= start) continue;
    slices.push(`[lines ${start + 1}–${next}]\n` + lines.slice(start, next).join("\n"));
    end = next;
  }
  return slices.join("\n");
}

export async function snapshot(
  git: Git,
  repo: string,
  pinned: ReviewedRevision,
  paths: readonly string[],
  requests: Snapshot["requests"],
  contextMode: "full" | "windows" = "full",
): Promise<{ data: Snapshot; changeSet: string }> {
  const { mergeBase, tipSha } = pinned;
  const [files, before, after] = await Promise.all([
    git.changes(repo, mergeBase, tipSha),
    git.tree(repo, mergeBase),
    git.tree(repo, tipSha),
  ]);
  const live = { git: pinned, files, baseBlobs: before.blobs, tipBlobs: after.blobs };
  const allowed = new Set(paths.filter(permitted));
  const bundle: Snapshot = { git: pinned, files: [], requests, limitations: [] };
  const limits = new Set<string>();
  if (requests.some((r) => r.message === null)) limits.add("Partial withdrawal. Shared qualifications are unverified.");
  const withheld = files.filter((f) => !allowed.has(f.path) || (f.from && !allowed.has(f.from))).length;
  if (withheld) limits.add("Changes outside permitted source were withheld. Count " + withheld);
  // Literal Git pathspecs still recurse into directories. Never ask Git for
  // a patch that could name descendants on the opposite side of a change.
  const directories = new Set<string>();
  for (const tree of [before, after])
    for (const path of tree.blobs.keys()) {
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
        if (allowed.has(path.slice(0, i))) directories.add(path.slice(0, i));
      }
    }
  let remaining = contextMode === "windows" ? 90000 : 48000;
  const context: { entry: Evidence; source: NonNullable<Evidence["source"]> }[] = [];
  const changed = new Map(files.map((file) => [file.path, file]));
  const renamed = new Set(files.flatMap((f) => (f.from ? [f.from] : [])));
  const ordered = [...new Set([...changed.keys(), ...allowed])].filter(
    (path) => allowed.has(path) && (!renamed.has(path) || after.blobs.has(path)),
  );
  if (ordered.length > 100) limits.add("Source file limit reached.");
  for (const path of ordered.slice(0, 100)) {
    const file = changed.get(path);
    const old = file?.from ?? path;
    if (!allowed.has(old)) continue;
    if (directories.has(old) || directories.has(path)) {
      limits.add(path + " changes between a directory and a file. Inspect directly.");
      continue;
    }
    if (before.special.has(old) || after.special.has(path) || file?.binary) {
      limits.add(path + " is binary or a special object. Inspect directly.");
      continue;
    }
    try {
      const load = async (sha?: string) => (sha ? git.text(repo, sha) : undefined);
      const [left, right] = await Promise.all([load(before.blobs.get(old)), load(after.blobs.get(path))]);
      if (
        (left === undefined && right === undefined) ||
        [left, right].some((text) => text === null || (text !== undefined && (text.includes("\ufffd") || holdsKey(Buffer.from(text)))))
      ) {
        limits.add(path + " is absent, withheld or unreadable.");
        continue;
      }
      const entry: Evidence = { path, blocks: [] };
      if (file) {
        const patch = await git.diff(repo, mergeBase, tipSha, path, file.from);
        const metadata = metadataFor(file);
        if (metadata) entry.metadata = { id: "m-" + digest([file, metadata]).slice(0, 20), changes: metadata };
        if (patch) {
          if (patch.match(/^diff --git /gm)?.length !== 1) {
            limits.add(path + " has an ambiguous patch. Inspect directly.");
            continue;
          }
          if (patch.length > remaining) {
            limits.add(path + " exceeds the patch budget.");
            continue;
          }
          entry.patch = patch;
          entry.blocks = mapChanges(file, live, patch).blocks.map(({ key, boundary, before, after }) => ({
            boundary,
            id: "b-" + key.slice(0, 20),
            before,
            after,
          }));
        }
        if (!entry.blocks.length && (!metadata || file.added || file.removed)) limits.add(path + " has no readable change blocks.");
      } else if (right != null) {
        entry.source = { id: "s-" + digest([path, after.blobs.get(path)]).slice(0, 20), text: right };
      } else limits.add(path + " is missing from the tip.");
      const length = JSON.stringify(entry).length;
      if (length > remaining) {
        limits.add(path + " exceeds the source budget.");
        continue;
      }
      remaining -= length;
      bundle.files.push(entry);
      if (file && right != null)
        context.push({ entry, source: { id: "s-" + digest([path, after.blobs.get(path)]).slice(0, 20), text: right } });
    } catch {
      limits.add(path + " could not be read.");
    }
  }
  // Allocate patch evidence first. A changed dependency may still have an
  // unchanged consumer well beyond the three lines of Git context.
  for (const { entry, source } of context) {
    if (contextMode === "windows" && source.text.length > 6000 && entry.blocks.length) {
      const clipped = windows(source.text, entry);
      if (clipped && clipped.length < source.text.length) {
        source.text = clipped;
        source.partial = true;
        limits.add(entry.path + " has only local context around edits. Distant consumers remain unchecked.");
      }
    }
    const cost = JSON.stringify({ source }).length;
    if (cost > remaining) limits.add(entry.path + " has incomplete source context. Check consumers directly.");
    else {
      entry.source = source;
      remaining -= cost;
    }
  }
  bundle.limitations = [...limits];
  // A case ID or a fresh commit date must not make a repeated diff count
  // twice. Keep this local fingerprint out of both reader prompts.
  const changeSet = digest(
    files.map((f) => [f.from, f.path, f.oldMode, f.newMode, before.blobs.get(f.from ?? f.path), after.blobs.get(f.path)]),
  );
  return { data: bundle, changeSet };
}
