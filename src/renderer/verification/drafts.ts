import type { PrDescription, ReviewId } from "../../core/types";
import type { Completion } from "../../core/verification/types";
import type { Api } from "../api";
import { ReviewMemory } from "../navigation/storage";

type Owner = Completion["ownership"];
type Draft = PrDescription & { head: string; ownership?: Owner };

function isDraft(value: unknown, owner: Owner): value is Draft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<Draft>;
  return typeof draft.title === "string" && typeof draft.body === "string" && typeof draft.head === "string" &&
    (draft.ownership ?? "mine") === owner;
}

const key = (head: string, owner: Owner) => "finishDraft/" + owner + "/" + head;

/** The last-draft field used to contain the whole draft. A pointer avoids sending every edit twice. */
export function restoreDraft(fields: Record<string, unknown>, head: string, owner: Owner) {
  const saved = fields[key(head, owner)];
  const last = fields.finishDraft;
  const recent = typeof last === "string" && last.startsWith("finishDraft/" + owner + "/") ? fields[last] : last;
  const previous = isDraft(recent, owner) && (typeof last !== "string" || last === key(recent.head, owner)) ? recent : undefined;
  const current = isDraft(saved, owner) && saved.head === head ? saved : previous?.head === head ? previous : undefined;
  const undo = fields[key(head, owner) + "/undo"];
  return { current, earlier: previous?.head === head ? undefined : previous,
    ...(isDraft(undo, owner) && undo.head === head ? { undo } : {}) };
}

/** Record one reversible replacement. Ordinary typing leaves the recovery copy intact. */
export function draftPatch({ title, body }: PrDescription, head: string, ownership: Owner, replace?: PrDescription) {
  const field = key(head, ownership);
  return { [field]: { title, body, head, ownership }, finishDraft: field,
    ...(replace && { [field + "/undo"]: { title: replace.title, body: replace.body, head, ownership } }) };
}

export const sameText = (a: PrDescription, b: PrDescription) => a.title === b.title && a.body === b.body;

// A tab switch can reopen Finish while its last save is in flight. Retain only the edited fields
// until acknowledged, then let the next mount read any changes from another window.
type Buffer = { memory: ReviewMemory; failed: () => void };
const pending = new WeakMap<Api, Map<ReviewId, Buffer>>();

/** Reading an old receipt must not start a save or replace a pending editor. */
export async function decisionDraft(api: Api, id: ReviewId, head: string, owner: Owner) {
  const result = await api.navigation(id);
  if (!result.ok) return { error: result.error.message };
  const buffered = pending.get(api)?.get(id)?.memory.fields;
  return { text: restoreDraft({ ...result.data, ...buffered }, head, owner).current };
}

export function draftBuffer(api: Api, id: ReviewId, failed: () => void) {
  const buffers = pending.get(api) ?? new Map<ReviewId, Buffer>();
  pending.set(api, buffers);
  const previous = buffers.get(id);
  const memory = previous?.memory ?? new ReviewMemory(api, id, {}, () => buffers.get(id)?.failed());
  const session = { memory, failed };
  buffers.set(id, session);
  const release = async () => {
    session.failed = () => {};
    const saved = await memory.drain();
    if (saved && buffers.get(id) === session) {
      buffers.delete(id);
      memory.close();
    }
    return saved;
  };
  return { memory, release, created: !previous };
}
