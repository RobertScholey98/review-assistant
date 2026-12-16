import type { Result, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { sourceBuffer } from "./preview";

export type SourceDraft = {
  fingerprint: string;
  revision: string;
  original: string;
  ending: string;
  value: string;
  tip?: string;
};

export type SourceApi = Pick<Api, "diff" | "saveSource"> & {
  source(id: ReviewId, path: string, fingerprint: string): Promise<Result<{ text: string; revision: string; tip?: string }>>;
};

/** A restored draft is never a write capability. Validate both identity and the actual
 * bytes of its base before offering to commit, even if this file's diff stayed the same. */
export function sameBase(draft: SourceDraft, latest: SourceDraft) {
  return draft.revision === latest.revision && draft.fingerprint === latest.fingerprint
    && draft.original === latest.original && draft.ending === latest.ending;
}

/** source() checks live Git and the checkout. If the displayed comparison has moved,
 * resolve its new fingerprint and check again. Never substitute a diff for file bytes. */
export async function readSource(api: SourceApi, id: ReviewId, path: string, fingerprint: string, compare: boolean): Promise<SourceDraft> {
  let result = await api.source(id, path, fingerprint);
  if (!result.ok && compare) {
    const diff = await api.diff(id, path, undefined, true);
    if (diff.ok && diff.data.path === path && diff.data.fingerprint && diff.data.fingerprint !== fingerprint) {
      fingerprint = diff.data.fingerprint;
      result = await api.source(id, path, fingerprint);
    }
  }
  if (!result.ok) throw new Error(result.error.message);
  const source = sourceBuffer(result.data.text);
  if (!source) throw new Error("This file contains binary data or inconsistent line endings. Use an external editor to preserve its contents.");
  return { ...source, original: source.value, revision: result.data.revision, tip: result.data.tip, fingerprint };
}
