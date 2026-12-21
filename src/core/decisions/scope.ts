import type { ItemContent } from "../types";
import { digest } from "./ranges";

export type ApprovalScope = { claim: string; evidence: string };
type Content = Pick<ItemContent<unknown>, "title" | "summary" | "files" | "excerpts"> & Partial<ItemContent<unknown>>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}

/** Only explicitly presentational fields are excluded. Preserve indentation
 * and literal content, including code in the explanation. */
export function scopeOf(content: Content): ApprovalScope {
  const { title, chapter, evidenceLead, route, files, excerpts, shots, arch, steps, tests, ...words } = content;
  const evidence = { files: [...files].sort(), excerpts, shots, arch, steps, tests };
  return { claim: digest(canonical(words)), evidence: digest(canonical(evidence)) };
}
export function scopeChange(old: ApprovalScope, content: Content) {
  const current = scopeOf(content);
  if (old.claim !== current.claim) return "The explanation or its conditions changed.";
  if (old.evidence !== current.evidence) return "The files, excerpts or supporting evidence changed.";
}
