import type { Result, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { sourceBuffer } from "./preview";
import { reviewDrafts } from "../diveDrafts";
import type { ReviewMemory } from "../navigation/storage";

type Version = {
  fingerprint: string;
  revision: string;
  original: string;
  ending: string;
  value: string;
  tip?: string;
};

export type SourceDraft = Version & { prior?: Version };

export const draftsOf = reviewDrafts<string, SourceDraft>().of;

const digest = /^[a-f0-9]{64}$/;
const prefix = "sourceDraft/";
const key = (draft: SourceDraft) => prefix + draft.fingerprint;

function savedDraft(field: string, saved: unknown): saved is [string, SourceDraft] {
  if (!Array.isArray(saved) || saved.length !== 2) return false;
  const [path, value] = saved;
  return typeof path === "string" && !!path && !path.includes("\0") && validVersion(value) && field === key(value) &&
    (value.prior === undefined || (validVersion(value.prior) && value.prior.prior === undefined));
}

function validVersion(input: unknown): input is SourceDraft {
  if (!input || typeof input !== "object") return false;
  const value = input as Partial<SourceDraft>;
  return typeof value.fingerprint === "string" && digest.test(value.fingerprint) &&
    typeof value.revision === "string" && digest.test(value.revision) &&
    (value.ending === "\n" || value.ending === "\r\n") &&
    typeof value.value === "string" && typeof value.original === "string" &&
    value.value !== value.original &&
    (value.tip === undefined || (typeof value.tip === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.tip)));
}

/** Store each draft independently in private workspace data. A change needn't rewrite every open source. */
export function resumeSourceDrafts(memory: ReviewMemory) {
  const entries = draftsOf(memory.id);
  for (const [field, value] of Object.entries(memory.fields)) {
    if (field.startsWith(prefix) && savedDraft(field, value)) entries.set(...value);
  }
  let previous = new Map(entries);
  entries.changed = () => {
    const changes: Record<string, unknown> = {};
    for (const [path, old] of previous) {
      if (entries.get(path)?.fingerprint !== old.fingerprint) changes[key(old)] = null;
    }
    for (const [path, draft] of entries) {
      if (draft !== previous.get(path)) changes[key(draft)] = [path, draft];
    }
    previous = new Map(entries);
    memory.patch(changes);
  };
  memory.onClose(() => {
    entries.changed = undefined;
    entries.clear();
    previous.clear();
  });
}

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
