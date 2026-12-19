/**
 * How the window shows a suggestion over an item's words. Pure and free of Node, so the renderer may import it. A
 * suggestion applies only to the revision it was made for, and only while each word it replaces is still there.
 */
import type { Story } from "../reading";
import type { Adaptation, Change } from "./types";

type Prose = { readonly summary: string; readonly story?: Story };

const textAt = (prose: Prose, field: Change["field"]): string | undefined => {
  if (field === "summary") return prose.summary;
  const block = prose.story?.blocks?.[field];
  return block && (block.kind === "paragraph" || block.kind === "detail" || block.kind === "inference" || block.kind === "concern") ? block.text : undefined;
};

/** Whether a suggestion still describes these exact words. */
export function fits(adaptation: Adaptation, revision: number, prose: Prose): boolean {
  return adaptation.revision === revision && adaptation.changes.length > 0 && adaptation.changes.every((change) => textAt(prose, change.field) === change.from);
}

/** The words with the suggestion in place, or null when it no longer fits. Everything else is kept as it was. */
export function withSuggestion<T extends Prose>(prose: T, revision: number, adaptation: Adaptation): T | null {
  if (!fits(adaptation, revision, prose)) return null;
  let summary = prose.summary;
  const blocks = prose.story?.blocks ? [...prose.story.blocks] : undefined;
  for (const change of adaptation.changes) {
    if (change.field === "summary") summary = change.to;
    else if (blocks) blocks[change.field] = { ...blocks[change.field]!, text: change.to } as (typeof blocks)[number];
  }
  return { ...prose, summary, ...(prose.story && blocks ? { story: { ...prose.story, blocks } } : {}) };
}
