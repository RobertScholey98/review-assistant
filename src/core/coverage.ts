import { scopeOf,scopeChange } from "./decisions/scope";
import { exactBlobText, type Git } from "./git";
import type { DecisionHistory, FileDecision, FileMark, ItemDecision, Recorded, ReviewedRevision } from "./decisions/history";
import { anchorKeys, changeFor, digest, fileIdentity, identityAt, mapChanges, metadataFor, relatedBlock, retainedBlocks, treeChange, verifiedBlocks, type ChangeMap, type Comparison } from "./decisions/ranges";
import type { Approval, ChangeAnnotation, FileChange, FileCoverage, GitState, ItemContent, ItemId, ReviewId, WorkspaceMark } from "./types";
import { itemDigest, itemToken } from "./sync/stale";
import type { Origin } from "./sync/client";

type Item = {
  row: { id: ItemId; revision: number; hash: string };
  content: Pick<ItemContent<unknown>, "title" | "summary" | "files" | "excerpts">;
};
type Selected = FileMark["value"];
type FileProof = { file: FileChange; version: string; map: ChangeMap };
type Previous = Recorded<FileDecision> | undefined;
type Evidence = Pick<ChangeMap, "blocks"> & {
  total: number; gaps: number[]; unmapped: boolean; matches: NonNullable<FileCoverage["matches"]>;
};

/**
 * What a file mark comes to. One that decides nothing says whose that is: `unsaid` when the caller did not say what it
 * read, `malformed` when what it sent can't be a selection of this file, and `conflict` when the file was decided after
 * the caller read it.
 */
export type FileDecided =
  | { readonly ok: true; readonly decision: FileDecision }
  | { readonly ok: false; readonly why: "unsaid" | "malformed" | "conflict" };

/** Bound both the number of entries and their estimated retained bytes. Evict cold results
 * first so repeated reads of one open file don't compete with a whole migration. */
class DerivedCache<T> {
  readonly #entries = new Map<string, { value: T; bytes: number }>();
  #used = 0;
  readonly #limit: number;
  readonly #budget: number;
  constructor(limit: number, budget: number) {
    this.#limit = limit;
    this.#budget = budget;
  }

  get(key: string): T | undefined {
    const found = this.#entries.get(key);
    if (!found) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, found);
    return found.value;
  }

  set(key: string, value: T, bytes: number) {
    if (bytes > this.#budget) return;
    this.#used -= this.#entries.get(key)?.bytes ?? 0;
    this.#entries.delete(key);
    this.#entries.set(key, { value, bytes });
    this.#used += bytes;
    while (this.#used > this.#budget || this.#entries.size > this.#limit) {
      const first = this.#entries.keys().next().value!;
      this.#used -= this.#entries.get(first)!.bytes;
      this.#entries.delete(first);
    }
  }
}

export function decisionToken(live: Comparison, item: Item["row"], sequence = 0, feedback?:string): string | undefined {
  if (live.git.kind !== "ok") return undefined;
  return itemToken(item, live.git, sequence, feedback);
}

/**
 * One hash of everything a decision on an item rests on, which is what `decisionToken` was before it had parts. The
 * token a finished review saved hashes this for each item, so its value must never change. `whatMoved` knows a token
 * of that time by the same hash.
 */
export function decisionDigest(git: GitState, item: Item["row"], sequence = 0, feedback?: string): string | undefined {
  if (git.kind !== "ok") return undefined;
  return itemDigest(item, git, sequence, feedback);
}

/**
 * What a stored decision checks of the file as it is divided now. All of the same file is all of it. Some of it is found
 * by what each change says: a number counts the changes as Git divided the file then, and the same file can be divided
 * in another way since, by another version of Git for one.
 */
function selection(proof: FileProof, prior: Previous): Selected {
  if (!prior) return [];
  if (prior.value === "all" && prior.fingerprint === proof.version) return "all";
  return retainedBlocks(proof.map, prior.anchors);
}

function indexes(map: ChangeMap, value: Selected): number[] {
  return value === "all" ? map.blocks.map((_, i) => i) : value;
}

function countChanges(proof: FileProof): number {
  return Math.max(1, proof.map.blocks.length + (metadataFor(proof.file) ? 1 : 0));
}

function fileDecision(proof: FileProof, value: Selected, via: FileDecision["via"]): FileDecision {
  const { map, file, version } = proof;
  return {
    kind: "file", path: file.path, fingerprint: version, value, via,
    count: countChanges(proof), anchors: anchorKeys(map, indexes(map, value)),
  };
}

function describes(file: FileChange, path: string): boolean {
  return path === file.path || path === file.from;
}

function matched(proof: FileProof, item: Item): Map<number, string> {
  const blocks = new Map<number, string>();
  if (!item.content.files.some((p) => describes(proof.file, p))) return blocks;
  for (const excerpt of item.content.excerpts) {
    if (!describes(proof.file, excerpt.file)) continue;
    for (const n of verifiedBlocks(proof.map, excerpt)) blocks.set(n, excerpt.caption);
  }
  return blocks;
}

/**
 * What a mark from before decisions were stored checks of the same file as it is divided now. It holds numbers and
 * nothing of what the changes say. A number the file has no change for shows that the file was divided in another way
 * then, and the other numbers are no more the changes they were.
 */
function legacySelection({ blocks }: Pick<ChangeMap, "blocks">, value: Selected): Selected {
  return value === "all" || value.every((n) => n < blocks.length) ? value : [];
}

/** How a file stands by the newest of its decisions, or by the mark kept from before decisions were stored. */
function standing(proof: FileProof, prior: Previous, legacy: () => FileMark | undefined): Selected {
  if (prior) return selection(proof, prior);
  const old = legacy();
  return old?.fingerprint === proof.version ? legacySelection(proof.map, old.value) : [];
}

const sameSelection = (a: "all" | readonly number[], b: Selected): boolean =>
  a === b || (a !== "all" && b !== "all" && a.length === b.length && a.every((i, n) => i === b[n]));

const holds = (a: "all" | readonly number[], block: number): boolean => a === "all" || a.includes(block);

/** A selection with one change checked if it wasn't, and unchecked if it was. */
function toggled(proof: FileProof, from: "all" | readonly number[], block: number): Selected {
  const checks = new Set(from === "all" ? indexes(proof.map, "all") : from);
  if (!checks.delete(block)) checks.add(block);
  return checks.size === countChanges(proof) ? "all" : [...checks].sort((a, b) => a - b);
}

/** Map a modest number of files at a time. An item can span hundreds of files. */
async function bounded<A, B>(values: readonly A[], read: (value: A) => Promise<B>): Promise<B[]> {
  const result: B[] = [];
  let cursor = 0;
  async function next() {
    while (cursor < values.length) {
      const i = cursor++;
      result[i] = await read(values[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, values.length) }, next));
  return result;
}

/** Only decisions on exact Git objects flow into this projection. The UI cannot supply its own evidence map. */
export class Coverage {
  readonly #history: DecisionHistory;
  readonly #git: Git;
  readonly #reading = new Map<string, Promise<ChangeMap>>();
  readonly #maps = new DerivedCache<ChangeMap>(4096, 24 * 1024 * 1024);
  // Compact summaries survive eviction of the source strings. They never store a decision.
  readonly #evidence = new DerivedCache<Evidence>(16384, 16 * 1024 * 1024);

  constructor(git: Git, history: DecisionHistory) {
    this.#git = git;
    this.#history = history;
  }

  proof(repo: string, live: Comparison, file: FileChange): Promise<FileProof> {
    return this.#proof(repo, live, file);
  }

  /** Diff rows lose line endings. Only use a reconstructed side when its exact
   * bytes match the requested Git object, including in older comparisons. */
  cachedSource(repo: string, live: Comparison, path: string, blob: string): string | null {
    const file = changeFor(live, path);
    if (!file || file.binary) return null;
    const side = file.path === path && live.tipBlobs?.get(path) === blob ? "after"
      : (file.from ?? file.path) === path && live.baseBlobs.get(path) === blob ? "before" : null;
    if (!side) return null;
    const map = this.#maps.get(digest([repo, fileIdentity(file, live), file.binary]));
    if (!map?.blocks.length) return null;
    // mapChanges pads both sides with LF for whole-line matching.
    const source = map[side].slice(1);
    return exactBlobText(blob, source) ?? exactBlobText(blob, source.slice(0, -1));
  }

  async citedSource(repo: string, live: Comparison, path: string, blob: string): Promise<string | null> {
    const cached = live.tipBlobs?.get(path) === blob ? this.cachedSource(repo, live, path, blob) : null;
    return cached ?? this.#git.text(repo, blob);
  }

  async #proof(repo: string, live: Comparison, file: FileChange, full?: string): Promise<FileProof> {
    if (live.git.kind !== "ok") throw new Error("The comparison is unavailable.");
    const version = fileIdentity(file, live);
    const key = digest([repo, version, file.binary]);
    const cached = this.#maps.get(key);
    if (cached) return { file, version, map: cached };
    let pending = this.#reading.get(key);
    if (!pending) {
      const text = full !== undefined || file.binary ? Promise.resolve(full ?? null) : this.#git.diff(repo, live.git.mergeBase, live.git.tipSha, file.path, file.from, true);
      pending = text.then((full) => {
        const map = mapChanges(file, live, full);
        const length = map.before.length + map.after.length;
        if (length <= 1_000_000) this.#maps.set(key, map, 512 + 2 * length + 384 * map.blocks.length);
        return map;
      }).finally(() => this.#reading.delete(key));
      this.#reading.set(key, pending);
    }
    return { file, version, map: await pending };
  }

  /**
   * Whether a file whose change is no longer in the comparison is as it was when an item that lists it was approved.
   * `sameTipFiles` says that for a file the tip has under the name the item lists. A file the tip doesn't have under that
   * name was deleted then, or the reviewed branch gave it another name. The name it got is in the comparison the
   * approval was made on, so that is read again, and the file under it must be the one approved, with the mode it had.
   *
   * Git can read that comparison another way now: a lower rename limit in the user's settings makes a rename a deletion
   * and an addition. So what is read must give the fingerprint the approval was stored with, or it says nothing.
   */
  async #asApproved(repo: string, live: Comparison, { path, fingerprint }: ItemDecision["bindings"][number], on: ReviewedRevision): Promise<boolean> {
    if (live.git.kind !== "ok") return false;
    if (live.tipBlobs?.has(path)) return true;
    const [files, baseBlobs, tipBlobs] = await Promise.all([this.#git.changes(repo, on.mergeBase, on.tipSha), this.#git.blobs(repo, on.mergeBase), this.#git.blobs(repo, on.tipSha)]);
    const then = { files, baseBlobs, tipBlobs };
    if (identityAt(path, then) !== fingerprint) return false;
    const moved = changeFor(then, path);
    if (moved?.from !== path) return true;
    const [approved, now] = await Promise.all([this.#git.fileObject(repo, on.tipSha, moved.path), this.#git.fileObject(repo, live.git.tipSha, moved.path)]);
    return approved !== null && now !== null && approved.oid === now.oid && approved.mode === now.mode;
  }

  /** Throws when the comparison the approval was made on can't be read and is needed. Nothing then says it still holds. */
  async stillApproved(repo: string, live: Comparison, item: Item, previous: ItemDecision & { readonly comparison: ReviewedRevision }, sameTipFiles: boolean): Promise<boolean> {
    if(previous.scope && scopeChange(previous.scope,item.content)) return false;
    const paths = new Set(item.content.files);
    if (paths.size !== previous.bindings.length || !previous.approved) return false;
    for (const binding of previous.bindings) {
      if (!paths.has(binding.path)) return false;
      if (identityAt(binding.path, live) === binding.fingerprint) continue;
      // Merging the reviewed commit into the base removes its diff. The reviewed blobs still exist.
      if (sameTipFiles && !changeFor(live, binding.path)) {
        if (await this.#asApproved(repo, live, binding, previous.comparison)) continue;
        return false;
      }
      if (!binding.anchors.length) return false;
      const file = changeFor(live, binding.path);
      if (!file || treeChange(file) !== binding.tree) return false;
      const proof = await this.proof(repo, live, file);
      if (retainedBlocks(proof.map, binding.anchors).length !== binding.anchors.length) return false;
    }
    return true;
  }

  /**
   * Prepare the whole mutation before entering SQLite's synchronous transaction. `marks` are the review's private marks,
   * which hold a file's mark from before decisions were stored. What the approval adds to goes with it: `kept` is such a
   * mark as a decision, by path, for an undo to put back.
   */
  async approve(repo: string, id: ReviewId, live: Comparison, item: Item, marks: readonly WorkspaceMark[] = []) {
    const prior = this.#history.latest(id, "file");
    const files: FileDecision[] = [];
    const kept = new Map<string, FileDecision>();
    const bindings = await bounded([...new Set(item.content.files)], async (path) => {
      const file = changeFor(live, path);
      const fingerprint = identityAt(path, live);
      if (!file || !item.content.excerpts.some((x) => describes(file, x.file))) return { path, fingerprint, anchors: [] };
      const proof = await this.proof(repo, live, file);
      const verified = [...matched(proof, item).keys()];
      if (verified.length && !files.some((d) => d.path === file.path)) {
        const before = prior.get(file.path);
        const previous = standing(proof, before, () => marks.find((mark): mark is FileMark => mark.kind === "file" && mark.path === file.path));
        if (!before && previous.length) kept.set(file.path, fileDecision(proof, previous, previous === "all" ? "file" : "block"));
        const old = indexes(proof.map, previous);
        const union = [...new Set([...old, ...verified])].sort((a, b) => a - b);
        files.push(fileDecision(proof, previous === "all" || union.length === countChanges(proof) ? "all" : union, item.row.id));
      }
      return { path, fingerprint, tree: treeChange(file), anchors: anchorKeys(proof.map, verified) };
    });
    const decision: ItemDecision = { kind: "item",scope:scopeOf(item.content), revision: item.row.revision, item: item.row.id, approved: true, bindings };
    return { files, decision, kept };
  }

  manual(proof: FileProof, selected: Selected): FileDecision | null {
    if (selected === "all") return fileDecision(proof, "all", "file");
    const value = [...new Set(selected)].sort((a, b) => a - b);
    if (value.length !== selected.length || value.some((n) => !Number.isInteger(n) || n < 0 || n >= proof.map.blocks.length)) return null;
    // With nothing checked it is the whole file that was unchecked.
    return fileDecision(proof, value, value.length ? "block" : "file");
  }

  /**
   * Called inside the transaction that will append the decision. Distinct blocks can change
   * independently. Never treat the other checks in an old window as fresh instructions.
   *
   * What the mark says is judged before what is stored. A selection that can't be one of this file's, or that the mark's
   * own `block` and `previous` would not give, is the caller's mistake whatever stands (`malformed`). Only a selection
   * that could be one is compared with the file's decisions, and differs from them because one was made since it was
   * read (`conflict`). The fingerprint the caller sent names this version of the file, so its changes are the ones counted here.
   */
  decide(id: ReviewId, proof: FileProof, mark: FileMark, legacy: () => FileMark | undefined): FileDecided {
    const { previous, value, block } = mark;
    if (previous === undefined) return { ok: false, why: "unsaid" };
    const count = proof.map.blocks.length;
    const valid = (a: "all" | readonly number[]) => a === "all" ||
      a.every((i, n) => Number.isInteger(i) && i >= 0 && i < count && (!n || i > a[n - 1]!));
    if (!valid(previous) || !valid(value)) return { ok: false, why: "malformed" };
    if (block === undefined) {
      // Without a block the whole file is checked or unchecked.
      if (value !== "all" && value.length) return { ok: false, why: "malformed" };
    } else if (!Number.isInteger(block) || block < 0 || block >= count) return { ok: false, why: "malformed" };
    if (block !== undefined && !sameSelection(value, toggled(proof, previous, block))) return { ok: false, why: "malformed" };
    const actual = standing(proof, this.#history.file(id, proof.file.path), legacy);
    if (block === undefined) {
      if (!sameSelection(previous, actual)) return { ok: false, why: "conflict" };
      const decision = this.manual(proof, value);
      return decision ? { ok: true, decision } : { ok: false, why: "malformed" };
    }
    if (holds(previous, block) !== holds(actual, block)) return { ok: false, why: "conflict" };
    return { ok: true, decision: fileDecision(proof, toggled(proof, actual, block), "block") };
  }

  /**
   * The decision a file mark already made, when the mark that `decide` found in conflict is that same mark sent again,
   * or null. Its answer can be lost on the way back, and the user then clicks the same thing, with what they read
   * before the first click. It is the same mark when the newest decision on the file is one this client sent for this
   * version of the file, a mark made it and no undo, and this mark would have made exactly that decision from how the
   * file stood before it. A later decision, another client's, an approval's or a fix's is none of these, and the mark
   * stays a conflict. Called inside the caller's transaction, and changes nothing.
   */
  repeated(id: ReviewId, proof: FileProof, mark: FileMark, origin: Origin | undefined, legacy: () => FileMark | undefined): Recorded<FileDecision> | null {
    const { previous, value, block } = mark;
    if (!origin || previous === undefined) return null;
    const [newest, earlier] = this.#history.newest(id, "file", proof.file.path, 2);
    if (!newest || newest.made.restores !== null || newest.made.origin?.client !== origin.client) return null;
    // A mark's own decision names the file's version as the token it was sent with. An approval's names the item's, and a fix's the fix's.
    if (newest.made.read?.token !== mark.fingerprint || newest.fingerprint !== proof.version) return null;
    if (newest.via !== (block === undefined ? "file" : "block")) return null;
    const before = standing(proof, earlier, legacy);
    const made = block === undefined
      ? sameSelection(previous, before) && sameSelection(value, selection(proof, newest))
      // Another block may have been checked between the reading and the first click, so only this block is compared.
      : holds(previous, block) === holds(before, block) && sameSelection(toggled(proof, before, block), selection(proof, newest));
    return made ? newest : null;
  }

  annotations(proof: FileProof, live: Comparison, items: readonly Item[], approvals: ReadonlyMap<ItemId, Approval>, tokens?: ReadonlyMap<ItemId, string | undefined>): ChangeAnnotation[] {
    return items.flatMap((item) => {
      const exact = matched(proof, item);
      const links = new Map(exact);
      const historical = new Set<number>();
      for (const excerpt of item.content.excerpts) {
        if (!describes(proof.file, excerpt.file) || verifiedBlocks(proof.map, excerpt).length) continue;
        const block = relatedBlock(proof.map, excerpt);
        if (block !== null) {
          if (!exact.has(block)) {
            historical.delete(block);
            links.set(block, excerpt.caption);
          }
        } else if (excerpt.before && excerpt.after) {
          // A unique old range is still a useful way back to the explanation. It cannot convey approval.
          const old = relatedBlock(proof.map, { ...excerpt, after: null });
          if (old !== null && !links.has(old)) {
            historical.add(old);
            links.set(old, excerpt.caption);
          }
        }
      }
      return [...links].map(([block, caption]) => ({
        block, caption, item: item.row.id, title: item.content.title, summary: item.content.summary,
        ...(exact.has(block) ? {} : { partial: true }),
        ...(historical.has(block) ? { historical: true } : {}),
        approved: approvals.get(item.row.id)?.state === "approved", decisionToken: tokens?.get(item.row.id) ?? decisionToken(live, item.row)!,
      }));
    });
  }

  async files(repo: string, id: ReviewId, live: Comparison, items: readonly Item[], privateMarks: readonly WorkspaceMark[]): Promise<Map<string, FileCoverage>> {
    const latest = this.#history.latest(id, "file");
    const previous = new Map(privateMarks.flatMap((m) => m.kind === "file" ? [[m.path, m] as const] : []));
    const claims = new Map<string, Item[]>();
    for (const item of items) {
      for (const path of new Set(item.content.excerpts.map((x) => x.file))) {
        const file = changeFor(live, path);
        if (file) (claims.get(file.path) ?? claims.set(file.path, []).get(file.path)!).push(item);
      }
    }
    const result = new Map<string, FileCoverage>();
    const missing: { file: FileChange; read: (patch?: string) => Promise<void> }[] = [];
    for (const file of live.files) {
      const prior = latest.get(file.path);
      const version = fileIdentity(file, live);
      const metadata = metadataFor(file);
      const marked = prior ?? previous.get(file.path);
      const changed = !!marked && marked.value.length > 0 && marked.fingerprint !== version;
      // Some of a file's changes are found by what they say, so the file has to be read for them even when it is the same.
      // A mark from before decisions were stored has only their numbers, which are held to the changes the file has.
      const some = prior ? !(prior.value === "all" && prior.fingerprint === version) && prior.anchors.length > 0
        : marked?.fingerprint === version && marked.value !== "all" && marked.value.length > 0;
      const evidence = claims.get(file.path) ?? [];
      const finish = (summary?: Evidence, failed = false) => {
        let selected: Selected = !failed && marked?.fingerprint === version ? marked.value : [];
        if (selected !== "all") selected = !summary ? [] : prior ? retainedBlocks(summary, prior.anchors) : legacySelection(summary, selected);
        const total = summary?.total ?? (!failed && prior?.fingerprint === version ? Math.max(1, prior.count) : null);
        const covered = selected === "all" ? total ?? 1 : selected.length;
        // Even a removed change invalidates a whole-file decision. Retain only surviving ranges.
        const approved = !changed && (selected === "all" || (total !== null && covered === total));
        result.set(file.path, {
          ...(metadata && { metadata }),
          ...(summary && { matches: summary.matches }),
          approved, total, covered, gaps: summary?.gaps ?? [], changed, unmapped: summary?.unmapped ?? true,
          selection: approved ? "all" : selected,
          ...(prior && changed ? { previousTip: prior.comparison.tipSha, reviewedAt: prior.at } : {}),
        });
      };
      if (!metadata && !evidence.length && !some) {
        finish();
        continue;
      }
      // The stored hash covers the whole published item, including files and excerpts.
      const key = digest([repo, version, file.binary, evidence.map(item => [item.row.id, item.row.hash])]);
      const cached = this.#evidence.get(key);
      if (cached) {
        finish(cached);
        continue;
      }
      missing.push({ file, read: async (patch) => {
        try {
          const proof = await this.#proof(repo, live, file, patch);
          const matches = evidence.flatMap(item => {
            const blocks = [...matched(proof, item).keys()].sort((a, b) => a - b);
            return blocks.length ? [{ item: item.row.id, blocks }] : [];
          });
          const bound = new Set(matches.flatMap(match => match.blocks));
          const blocks = proof.map.blocks;
          const summary = { blocks, matches, total: countChanges(proof), unmapped: !bound.size, gaps: blocks.flatMap((_, i) => bound.has(i) ? [] : [i]) };
          const size = matches.reduce((n, match) => n + 128 + 2 * match.item.length + 16 * match.blocks.length, 512 + 400 * blocks.length);
          this.#evidence.set(key, summary, size);
          finish(summary);
        } catch {
          // An unavailable file cannot inherit an earlier affirmative decision.
          finish(undefined, true);
        }
      } });
    }
    // Batches are deliberately small. A failed group still gets a separate check per file.
    const size = missing.length < 12 ? 1 : Math.min(32, Math.ceil(missing.length / 6));
    const groups = Array.from({ length: Math.ceil(missing.length / size) }, (_, i) => missing.slice(i * size, (i + 1) * size));
    await bounded(groups, async group => {
      const patches = group.length > 1 && live.git.kind === "ok" && live.tipBlobs
        ? await this.#git.diffBatch(repo, live.git.mergeBase, live.git.tipSha, group.map(x => x.file), live.baseBlobs, live.tipBlobs)
        : undefined;
      for (const { file, read } of group) await read(patches?.get(file.path));
    });
    return result;
  }

  async workspace(repo: string, id: ReviewId, live: Comparison, original: readonly WorkspaceMark[]): Promise<WorkspaceMark[]> {
    const latest = this.#history.latest(id, "file");
    const legacy = await bounded(original.filter((mark) => mark.kind !== "file" || !latest.has(mark.path)), async (mark): Promise<WorkspaceMark | null> => {
      if (mark.kind !== "file" || mark.value === "all" || !mark.value.length) return mark;
      const file = changeFor(live, mark.path);
      if (file?.path !== mark.path || fileIdentity(file, live) !== mark.fingerprint) return mark;
      const proof = await this.proof(repo, live, file).catch(() => null);
      return proof && legacySelection(proof.map, mark.value).length ? mark : null;
    });
    const files = await bounded([...latest.values()].filter((entry) => entry.value.length), async (entry): Promise<FileMark | null> => {
      const { path, value, fingerprint } = entry;
      const file = changeFor(live, path);
      const same = !!file && file.path === path && fileIdentity(file, live) === fingerprint;
      if (file && file.path === path && !(same && value === "all") && entry.anchors.length) {
        const proof = await this.proof(repo, live, file).catch(() => null);
        const retained = proof ? selection(proof, entry) : [];
        if (proof && retained.length) return { kind: "file", path, fingerprint: proof.version, value: retained };
        // Of the same file, the changes that can't be found are not checked, whatever their numbers were.
        if (same) return null;
      }
      return { kind: "file", path, fingerprint, value };
    });
    return [...legacy, ...files].filter((mark) => mark !== null);
  }
}
