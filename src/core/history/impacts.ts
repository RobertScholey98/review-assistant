import { posix } from "node:path";
import { digest, type Comparison } from "../decisions/ranges";
import type { Git } from "../git";
import type { Store } from "../store";
import type { ItemId, ItemListing, ReviewId } from "../types";
import type { ConsumerGroup, Impact } from "./types";

const formats = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts", ".vue", ".svelte", ".json"];
type Use = { specifier: string; names: string[] };

/** A conservative hint about direct, relative imports. Never treat a textual hit as a failed decision. */
function imports(source: string): Use[] {
  const out: Use[] = [];
  const statements = /(?:^|[;\n])\s*(?:import|export)\s+(?!type\s)(?:(.{1,600}?)\s+from\s+)?["'](\.\.?\/[^"'\r\n]+)["']/gs;
  const requires = /\b(?:require|import)\s*\(\s*["'](\.\.?\/[^"'\r\n]+)["']\s*\)/g;
  for (const match of source.matchAll(statements)) {
    if (!match[2]) continue;
    const clause = match[1]?.replace(/[{}]/g, "").trim();
    const names = clause?.split(",").map((n) => n.trim().split(/\s/)[0] ?? "")
      .filter((name) => /^[\w$]+$/.test(name) && name !== "type").sort() ?? [];
    out.push({ specifier: match[2], names });
  }
  for (const match of source.matchAll(requires)) if (match[1]) out.push({ specifier: match[1], names: [] });
  return out;
}

function resolvePath(file: string, specifier: string, blobs: ReadonlyMap<string, string>) {
  const path = posix.normalize(posix.join(posix.dirname(file), specifier));
  const stem = path.replace(/\.[cm]?jsx?$/, "");
  for (const name of new Set([path, stem, posix.join(stem, "index")])) {
    for (const suffix of formats) if (blobs.has(name + suffix)) return name + suffix;
  }
  return null;
}

type Candidate = {
  path: string; since: string; current: string;
  reasons: Map<string, { files: Set<string>; items: Map<ItemId, string> }>;
};

/** Compare from each still-approved consumer's own decision, even after the shared file is approved again. */
export async function possibleImpacts(db: Store, git: Git, repo: string, review: ReviewId, live: Comparison,
  listings: readonly Pick<ItemListing, "id" | "title" | "approval">[]): Promise<Impact[]> {
  if (live.git.kind !== "ok" || !live.tipBlobs) return [];
  const { tipSha } = live.git;
  const approvals = db.decisions.latest(review, "item");
  const acknowledged = db.locals<unknown>(review, "impact");
  const candidates = new Map<string, Candidate>();
  const files = new Map<string, Promise<Use[]>>();
  const trees = new Map<string, Promise<ReadonlyMap<string, string>>>();
  let incomplete = false;
  const ready = listings.filter((item) => item.approval.state === "approved" && approvals.get(item.id)?.approved);
  async function examine(item: typeof ready[number]) {
    const decided = approvals.get(item.id);
    if (!decided || decided.comparison.tipSha === tipSha || !live.tipBlobs) return;
    const since = decided.comparison.tipSha;
    if (!trees.has(since)) trees.set(since, git.blobs(repo, since));
    const previous = await trees.get(since)!;
    for (const { path: file } of decided.bindings) {
      if (!/\.(?:[mc]?[jt]sx?|vue|svelte)$/.test(file)) continue;
      const sha = live.tipBlobs.get(file);
      if (!sha || sha !== previous.get(file)) continue;
      if (!files.has(sha)) files.set(sha, git.text(repo, sha).then((text) => {
        if (text === null) { incomplete = true; return []; }
        return imports(text);
      }));
      for (const { names, specifier } of await files.get(sha)!) {
        const path = resolvePath(file, specifier, previous);
        if (!path || decided.bindings.some((b) => b.path === path)) continue;
        const current = live.tipBlobs.get(path);
        if (current === previous.get(path)) continue;
        const key = digest([path, previous.get(path), current ?? null]);
        if (acknowledged.has(key + "/" + item.id)) continue;
        const value: Candidate = candidates.get(key) ?? { path, since, current: tipSha, reasons: new Map() };
        candidates.set(key, value);
        const reason = names.length ? "Imports " + names.slice(0, 5).join(", ") + (names.length > 5 ? " and others" : "")
          : "Directly imports " + posix.basename(path);
        const group = value.reasons.get(reason) ?? { files: new Set<string>(), items: new Map<ItemId, string>() };
        group.files.add(file);
        group.items.set(item.id, item.title);
        value.reasons.set(reason, group);
      }
    }
  }
  // Bounded parallelism and blob memoisation keep large migrations from creating a process per item at once.
  for (let i = 0; i < ready.length; i += 6) {
    await Promise.all(ready.slice(i, i + 6).map((item) => examine(item).catch(() => { incomplete = true; })));
  }
  return [...candidates.entries()].map(([key, { path, since, current, reasons }]) => {
    const groups: ConsumerGroup[] = [...reasons].map(([reason, group]) => ({
      reason, files: [...group.files].sort(),
      items: [...group.items].map(([id, title]) => ({ id, title })).sort((a, b) => a.id.localeCompare(b.id)),
    })).sort((a, b) => a.reason.localeCompare(b.reason));
    return { path, since, current, token: digest([key, current, groups]), key, groups, incomplete };
  }).sort((a, b) => a.path.localeCompare(b.path));
}
