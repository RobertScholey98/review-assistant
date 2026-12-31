import { useSyncExternalStore } from "react";
import type { Gap, Treatment } from "../../core/review/treatments";
import type { ReviewView } from "../../core/types";
import { useUnsaved } from "../closing";

/** What the user chose and wrote about one gap. `recorded` is the reason last saved: it stays in the field, and the review that says so arrives a moment after the answer. */
export type GapDraft = { readonly decision?: Treatment["kind"]; readonly reason: string; readonly recorded?: string; readonly error: string; readonly busy: boolean };
const NOTHING: GapDraft = { reason: "", error: "", busy: false };

/**
 * The decisions being written about gaps, by the gap's key. The review's page holds them, since the rows that the form
 * stands among are drawn anew by Back, by another layout and by another tab. Typing draws only the form.
 */
export class GapDrafts {
  readonly #drafts = new Map<string, GapDraft>();
  readonly #listeners = new Set<() => void>();

  of(key: string): GapDraft {
    return this.#drafts.get(key) ?? NOTHING;
  }

  change(key: string, patch: Partial<GapDraft>): void {
    this.#drafts.set(key, { ...this.of(key), ...patch });
    for (const listener of this.#listeners) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  /** Whether a gap that is still open has a reason that isn't saved. A settled review takes no decisions. */
  unsaved({ review, files }: Pick<ReviewView, "review" | "files">): boolean {
    return review.settledAt === null && files.some(({ gap }) => gap !== undefined && this.#words(gap));
  }

  #words(gap: Gap): boolean {
    const { reason, recorded } = this.of(gap.key);
    return !gap.treatment && reason.trim() !== "" && reason !== recorded;
  }
}

export function useGapDraft(drafts: GapDrafts, key: string): GapDraft {
  const read = () => drafts.of(key);
  return useSyncExternalStore(drafts.subscribe, read, read);
}

/** Makes a close ask while a reason isn't saved, also when its file isn't shown. */
export function UnsavedGaps({ drafts, review }: { drafts: GapDrafts; review: ReviewView }) {
  const read = () => drafts.unsaved(review);
  useUnsaved(useSyncExternalStore(drafts.subscribe, read, read));
  return null;
}
