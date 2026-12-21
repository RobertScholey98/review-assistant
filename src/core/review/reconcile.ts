import type { Coverage } from "../coverage";
import { changeBlocks, diffRows } from "../changes";
import type { Git } from "../git";
import { digest, identityAt, type Comparison } from "../decisions/ranges";
import { isAncestor } from "../decisions/fixes";
import { scopeOf } from "../decisions/scope";
import type { Store } from "../store";
import type { FileView, ItemId, ReviewId, ChainN } from "../types";
import type { RequestPart } from "../requests/types";

import type { Gap } from "./treatments";
export type Resolution = {
  version: number;
  tip: string;
  mergeBase: string;
  commits: string[];
  paths: [string, string][];
  claims: [ItemId, string][];
};
const supporting = /(^|\/)(__tests__|test|tests|fixtures|spec)(\/|$)|\.(spec|test)\.[^.]+$/i;

function singleTextChange(patch: string) {
  return patch.match(/^diff --git /gm)?.length === 1 && !/^(?:old mode |new mode |rename |deleted file mode )/m.test(patch);
}

function claim(store: Store, id: ReviewId, item: ItemId) {
  const row = store.item(id, item);
  const content = row && store.content(id, item, row.revision);
  return content ? digest(scopeOf(content)) : null;
}

/** The same current comparison drives authoring, file inspection and Finish.
 * Coverage identifies exact ranges. It cannot decide the meaning of prose. */
export class Reconciliation {
  readonly #store: Store;
  readonly #git: Git;
  readonly #coverage: Coverage;
  constructor(store: Store, git: Git, coverage: Coverage) {
    this.#coverage = coverage;
    this.#store = store;
    this.#git = git;
  }

  /** A later edit to a different line of the same file need not invalidate
   * this decision. Require Git to map every added line of each credited
   * change to unchanged context. Deletion-only hunks, ambiguous history,
   * binary changes and metadata changes still need inspection. */
  async #retainedLines(id: ReviewId, repo: string, saved: Resolution, path: string, tip: string) {
    const commits = this.#store.coordination
      .effects({ review: id })
      .flatMap((e) => (e.path === path && e.commit && saved.commits.includes(e.commit) ? [e.commit] : []));
    if (!commits.length) return false;
    for (const sha of commits) {
      const patch = await this.#git.diff(repo, sha + "^", sha, path, null);
      if (!patch || !singleTextChange(patch)) return false;
      const rows = diffRows(patch);
      const added = rows.filter((row) => row.kind === "add");
      if (!added.length || changeBlocks(rows).some((block) => !block.added)) return false;

      // The reviewer may have resolved this after other commits. Check the
      // credited lines both at that decision and now, even after a revert.
      for (const target of new Set([tip, saved.tip])) {
        if (target === sha) continue;
        const delta = await this.#git.diff(repo, sha, target, path, null, true);
        if (delta === null) {
          // No hunks can also mean a binary, missing path or mode-only
          // change. Require the exact regular file before retaining it.
          const [before, after] = await Promise.all([this.#git.fileObject(repo, sha, path), this.#git.fileObject(repo, target, path)]);
          if (!before || !after || !["100644", "100755"].includes(before.mode) || before.mode !== after.mode || before.oid !== after.oid)
            return false;
          continue;
        }
        if (!singleTextChange(delta)) return false;
        const context = new Map(diffRows(delta).flatMap((row) => (row.kind === "ctx" ? [[row.old, row.text] as const] : [])));
        if (added.some((row) => context.get(row.new) !== row.text)) return false;
      }
    }
    return true;
  }

  #paths(id: ReviewId, commits: Set<string>) {
    return [
      ...new Set(
        this.#store.coordination
          .effects({ review: id })
          .filter((e) => e.commit && commits.has(e.commit))
          .map((e) => e.path),
      ),
    ];
  }

  /** Called in the transaction recording the human decision. Only evidence
   * actually offered for a change belongs to that decision. */
  resolved(id: ReviewId, p: RequestPart, live: Comparison) {
    if (live.git.kind !== "ok" || p.state !== "resolved") return;
    const legacy = this.#store.coordination.requestsFor(id, p.chain).find((r) => r.seq === p.seq);
    const commits = p.evidenceCommits ?? (legacy?.outcome === "changed" ? [...legacy.commits] : []);
    const paths = this.#paths(id, new Set(commits));
    const claims = p.targets.flatMap((t) => {
      const signature = claim(this.#store, id, t.item);
      return signature ? [[t.item, signature] as [ItemId, string]] : [];
    });
    this.#store.records.set(id, "resolvedEvidence", p.key, {
      version: p.version,
      tip: live.git.tipSha,
      mergeBase: live.git.mergeBase,
      commits,
      paths: paths.map((path): [string, string] => [path, identityAt(path, live)]),
      claims,
    });
  }

  /** A revert or rewrite invalidates only decisions whose own evidence moved.
   * A previously unobserved edit is attributed only when Git contains the
   * exact result proposed under its guarded parent. Never advance a ref here. */
  async changes(id: ReviewId, repo: string, live: Comparison) {
    const store = this.#store;
    if (live.git.kind !== "ok") return { edits: [], lost: [] };
    const { tipSha, mergeBase } = live.git;
    const edits: string[] = [];
    const lost: { part: RequestPart; reason: string }[] = [];
    const ancestor = new Map<string, Promise<boolean>>();
    const retained = (sha: string) => {
      let hit = ancestor.get(sha);
      if (!hit) ancestor.set(sha, (hit = isAncestor(repo, sha, tipSha).catch(() => false)));
      return hit;
    };
    for (const [sha] of store.records.all(id, "proposed")) if (await retained(sha)) edits.push(sha);
    for (const [key, saved] of store.records.all(id, "resolvedEvidence")) {
      const part = store.parts.get(id, key);
      if (!part || part.state !== "resolved" || saved.version !== part.version) continue;
      let reason: string | undefined;
      // For a reported change, track its own evidence independently of
      // other claims in a shared explanation. Item approval covers the prose.
      if (!saved.paths.length && saved.claims.some(([item, scope]) => claim(store, id, item) !== scope))
        reason = "The linked explanation changed after resolution.";
      else if (saved.tip !== tipSha || saved.mergeBase !== mergeBase) {
        if (saved.commits.length && !(await retained(saved.tip)) && !(await Promise.all(saved.commits.map(retained))).every(Boolean))
          reason = "A commit supporting this resolution left the branch.";
        else
          for (const [path, identity] of saved.paths) {
            if (identityAt(path, live) === identity) continue;
            if (saved.mergeBase !== mergeBase || !(await this.#retainedLines(id, repo, saved, path, tipSha).catch(() => false))) {
              reason = "Code supporting this resolution changed.";
              break;
            }
          }
      }
      if (reason) lost.push({ part, reason });
    }
    return { edits, lost };
  }

  apply(id: ReviewId, changes: Awaited<ReturnType<Reconciliation["changes"]>>, at: string) {
    const store = this.#store;
    store.transaction(() => {
      for (const sha of changes.edits) {
        const pending = store.records.get(id, "proposed", sha);
        if (!pending) continue;
        store.records.set(id, "edits", sha, pending);
        store.records.set(id, "proposed", sha, null);
      }
      for (const { part, reason } of changes.lost) {
        const current = store.parts.get(id, part.key);
        if (current?.expected !== part.expected) continue;
        store.parts.transition(id, current, "open", at, "evidence_changed", { reason }, "system");
        store.setChainApproved(id, part.chain, null);
      }
    });
  }

  /** Match the credited edit to the actual blocks of this comparison.
   * If history no longer maps a line uniquely, leave a scope decision. */
  async #blocks(repo: string, live: Comparison, file: FileView, sha: string, sameBlob: boolean) {
    if (live.git.kind !== "ok" || file.binary || file.from) return null;
    const patch = await this.#git.diff(repo, sha + "^", sha, file.path, null);
    if (!patch) return null;
    const rows = diffRows(patch);
    if (changeBlocks(rows).some((block) => !block.added)) return null;
    const later = new Map<number, number>();
    if (!sameBlob) {
      const delta = await this.#git.diff(repo, sha, live.git.tipSha, file.path, null, true);
      if (!delta) return null;
      for (const row of diffRows(delta)) if (row.kind === "ctx") later.set(row.old!, row.new!);
    }
    const { map } = await this.#coverage.proof(repo, live, file);
    const result = new Set<number>();
    for (const row of rows) {
      if (row.kind !== "add") continue;
      const line = sameBlob ? row.new : later.get(row.new!);
      if (!line) return null;
      const index = map.blocks.findIndex((b) => b.after && b.after.first <= line && line <= b.after.last);
      if (index < 0) return null;
      result.add(index);
    }
    return result.size ? result : null;
  }

  async files(id: ReviewId, repo: string, live: Comparison, files: FileView[], parts?: readonly RequestPart[]) {
    if (live.git.kind !== "ok") return files;
    const store = this.#store;
    const marks = store.records.all(id, "direct");
    const effects = store.coordination.effects({ review: id });
    const byCommit = new Map<string, RequestPart[]>();
    for (const part of parts ?? store.parts.all(id)) {
      if (part.state === "superseded" || part.state === "withdrawn") continue;
      for (const sha of part.evidenceCommits ?? []) {
        const parts = byCommit.get(sha) ?? [];
        parts.push(part);
        byCommit.set(sha, parts);
      }
    }
    const links = new Map<string, Map<string, boolean>>();
    for (const e of effects) {
      if (!e.commit || !byCommit.has(e.commit)) continue;
      const linked = links.get(e.path) ?? new Map<string, boolean>();
      linked.set(e.commit, e.commit === live.git.tipSha || (!!e.after && e.after === live.tipBlobs?.get(e.path)));
      links.set(e.path, linked);
    }
    const comparison = digest(live.git);
    return Promise.all(
      files.map(async (file) => {
        const coverage = file.coverage;
        if (!coverage) return file;
        const commits = new Map([...(links.get(file.path) ?? []), ...(file.from ? (links.get(file.from) ?? []) : [])]);
        const unlinked = new Set<string>();
        const gaps = new Set(coverage.gaps);
        for (const [sha, sameBlob] of commits) {
          let touched: Set<number> | null | undefined;
          for (const part of byCommit.get(sha)!) {
            const linked = new Set(coverage.matches?.flatMap((m) => (part.targets.some((t) => t.item === m.item) ? m.blocks : [])));
            if (linked.size && linked.size === coverage.total) continue;
            if (!linked.size) {
              unlinked.add(part.key);
              continue;
            }
            if (touched === undefined) touched = await this.#blocks(repo, live, file, sha, sameBlob).catch(() => null);
            if (!touched) unlinked.add(part.key);
            else
              for (const block of touched)
                if (!linked.has(block)) {
                  unlinked.add(part.key);
                  gaps.add(block);
                }
          }
        }
        const metadata = [...(coverage.metadata ?? [])];
        if (!coverage.unmapped && !coverage.gaps.length && !metadata.length && !unlinked.size) return file;
        const blocks = [...gaps].sort((a, b) => a - b);
        const parts = [...unlinked].sort();
        const category =
          file.binary || metadata.length ? "unsupported" : supporting.test(file.path) ? "support" : parts.length ? "scope" : "unexplained";
        const reason = file.binary
          ? "Binary content needs direct inspection."
          : metadata.length
            ? "Check the path or mode change and any unlinked code."
            : parts.length
              ? "This change lacks a linked explanation for request " + parts.join(", ") + "."
              : coverage.unmapped
                ? "No excerpt verifies a complete change here."
                : "Changes " + blocks.map((n) => n + 1).join(", ") + " lack a complete explanation.";
        const key = digest([id, file.path, file.fingerprint, blocks, metadata, parts, category, coverage.unmapped]);
        const treatment = marks.get(key);
        const expected = digest([
          key,
          comparison,
          store.decisions.sequence(id, "file", file.path),
          store.records.get(id, "settings", "documentVersion"),
          store.records.get(id, "settings", "decisionVersion"),
          treatment,
        ]);
        const gap: Gap = { key, expected, blocks, metadata, reason, category, parts, ...(treatment && { treatment }) };
        return { ...file, gap };
      }),
    );
  }
}
