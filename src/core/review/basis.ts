import { createHmac, randomBytes } from "node:crypto";
import type { Store } from "../store";
import type { ItemId, PublicationBasis, ReviewId } from "../types";
import type { Live } from "./readings";

/** Each copy carries its own selection. Include shared structure even on a one-item pull.
 * The generation distinguishes remove/recreate and edits subsequently reverted to the same bytes. */
export function publicationBasis(store: Store, id: ReviewId, live: Live, selected: readonly ItemId[],
  nonce = randomBytes(16).toString("hex")): PublicationBasis {
  let key = store.records.get(id, "settings", "publicationKey");
  if (!key) {
    key = randomBytes(32).toString("hex");
    store.records.set(id, "settings", "publicationKey", key);
  }
  const review = store.review(id)!;
  const project = store.project(review.projectId)!;
  const worktrees = store.threads(id).flatMap(t => t.mode === "worktree" && t.branch && t.state !== "closed"
    ? [[t.n, t.branch, live.heads.get(t.branch)]] : []);
  const version = createHmac("sha256", key).update(JSON.stringify([
    id, nonce, selected, store.records.get(id, "settings", "documentVersion"), store.records.get(id, "settings", "authorityEpoch"),
    store.items(id), store.chapters(id), store.path(id), store.pr(id), store.records.get(id, "settings", "guide"),
    review.base, review.tip, review.settledAt, project.repoGit, project.repoPath, live.git, live.tipCheckout, live.pinnedCheckout, worktrees,
  ])).digest("hex");
  return { nonce, selected, version };
}

export function currentBasis(store: Store, id: ReviewId, live: Live, basis: PublicationBasis) {
  return live.git.kind === "ok" && basis && basis.version === publicationBasis(store, id, live, basis.selected, basis.nonce).version;
}

export function advanceDocument(store: Store, id: ReviewId) {
  store.records.set(id, "settings", "documentVersion", (store.records.get(id, "settings", "documentVersion") ?? 0) + 1);
}

export function staleDraft(id: ReviewId) {
  return `This draft no longer matches the document or Git comparison. Your draft is unchanged. Run review pull ${id} --out <new-folder> (optionally --item <id>), compare and reapply your edits there.`;
}
