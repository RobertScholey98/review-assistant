import type { PrDescription } from "../../core/types";
import type { Completion } from "../../core/verification/types";

type Owner = Completion["ownership"];
type Draft = PrDescription & { head: string; ownership?: Owner };

function isDraft(value: unknown, owner: Owner): value is Draft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<Draft>;
  return typeof draft.title === "string" && typeof draft.body === "string" && typeof draft.head === "string" &&
    (draft.ownership === undefined || draft.ownership === owner);
}

const key = (head: string, owner: Owner) => "finishDraft/" + owner + "/" + head;

/** Retain the old single-draft field for migration and for showing the previous revision separately. */
export function restoreDraft(fields: Record<string, unknown>, head: string, owner: Owner) {
  const saved = fields[key(head, owner)];
  const last = fields.finishDraft;
  const previous = isDraft(last, owner) ? last : undefined;
  const current = isDraft(saved, owner) && saved.head === head ? saved : previous?.head === head ? previous : undefined;
  return { current, earlier: previous?.head === head ? undefined : previous };
}

export function draftPatch({ title, body }: PrDescription, head: string, ownership: Owner) {
  const draft = { title, body, head, ownership };
  return { [key(head, ownership)]: draft, finishDraft: draft };
}
