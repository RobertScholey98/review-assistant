import type { FileView, ItemView, ReviewView } from "../../core/types";
import { commentEntries } from "../chainPage";
import { tabPath } from "../inspection/identity";
import { chainsOnQuestion } from "../needsPage";
import { evidencePaths } from "../sections";

/** Only the current item's evidence contributes, even when a review has other files with the same name. */
export function contextFiles(item: Pick<ItemView, "content" | "locations">, review: Pick<ReviewView, "files" | "git" | "review">) {
  const blocked = review.review.settledAt !== null ? "Restore this review to compare files."
    : review.git.kind !== "ok" ? "Git is unavailable." : null;
  const changes = new Map<string, FileView>();
  for (const file of review.files) if (file.from) changes.set(file.from, file);
  for (const file of review.files) changes.set(file.path, file);
  const paths = [...new Set(evidencePaths(item.content).map(path => changes.get(path)?.path ?? path))];
  const available = new Set(item.locations?.available);
  let added = 0, removed = 0;
  const files = paths.map(path => {
    const change = changes.get(path);
    if (change && !change.binary) {
      added += change.added;
      removed += change.removed;
    }
    return {
      path, label: tabPath(path, paths), change,
      reason: blocked ?? (!change && !available.has(path) ? "File unavailable at this revision." : null),
    };
  });
  return { files, total: added || removed ? { added, removed, binary: false } : null };
}

type Comment = { by: string; text: string };

/** Keep replies with their opening question. Chat, unsent drafts and review-wide messages live elsewhere. */
export function contextComments(item: Pick<ItemView, "id" | "content" | "chains">) {
  const remaining = new Set(item.chains);
  const comments: Comment[] = [];
  function append(chains: ItemView["chains"]) {
    for (const { entry } of commentEntries(chains)) {
      if (entry.kind === "ask" || (entry.kind === "reply" && entry.by.kind === "ask")) continue;
      comments.push({ by: entry.kind === "reply" ? "Review writer" : "You", text: entry.text });
    }
  }
  for (const text of item.content.open) {
    comments.push({ by: "Review writer", text });
    append(chainsOnQuestion(item, text).filter(chain => remaining.delete(chain)));
  }
  append([...remaining]);
  return comments;
}
