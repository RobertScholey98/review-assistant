import type { ChainAnchor, ChainN, ItemId, ReviewId } from "../types";
import type { Origin } from "../learning/types";

export type Address = { chain: ChainN; seq: number };
export type EntrySource = Partial<Origin> & { about?: ChainAnchor; surface?: "item" | "activity" | "review" | "chat" };
export type Target = { item: ItemId; revision: number | null; current: number | null };
export type PartStatus = "open" | "resolved" | "withdrawn" | "superseded";
export type Report = {
  key: string;
  outcome: "changed" | "satisfied" | "unchanged" | "partial" | "question" | "unable";
  reason: string;
  commits: string[];
  items?: ItemId[];
};
export type Reported = Report & { replyChain?: ChainN; attempt: number; assignment: number; reply: number | null; run: string };
export type Fragment = { label: string; quote: string };
export type RequestPart = Address & {
  key: string;
  version: number;
  origin: "message" | "legacy" | "planner" | "reviewer";
  state: PartStatus;
  label: string;
  quote: string;
  targets: Target[];
  earlier?: Target[];
  parents: string[];
  previous: PartStatus | null;
  last: string;
  at: string;
  /** Latest response and the cumulative commit evidence across attempts. */
  report?: Reported;
  evidenceCommits?: string[];
  delivery: string;
  assignment: number | null;
  batch: number | null;
  expected: string;
};
export type PartAction = {
  kind: "part";
  operation: string;
  comparison: string;
  key: string;
  expected: string;
} & (
  | { action: "resolve" | "reopen" | "withdraw" | "undo"; reason?: string }
  | { action: "target"; items: { item: ItemId; revision: number }[] }
  | { action: "split"; parts: Fragment[] }
  | { action: "merge"; others: { key: string; expected: string }[] }
  | { action: "follow_up"; text: string; item?: ItemId; seen?: { tip: string; base: string | null } }
);

export type Selected = Address & { version: string };
export type Receipt = { operation: string; entries: Address[] };
export type Scope = { review: ReviewId; chain: ChainN; seq: number };
export const ref = (r: Address) => r.chain + "." + r.seq;

/** Quotes must partition the real words, in order. Keep the complete message
 * beside every instruction so common qualifiers remain visible. */
export function partition(text: string, fragments: Fragment[]): Fragment[] | null {
  if (fragments.length < 2 || fragments.length > 16) return null;
  let offset = 0;
  const pieces: Fragment[] = [];
  const gap = /^(?:[\s,.;:!?\u2022\-–—]*\b(?:and|also|then)\b)?[\s,.;:!?\u2022\-–—]*$/iu;
  for (const { label, quote } of fragments) {
    const words = quote.trim();
    const start = text.indexOf(words, offset);
    if (!words || !label.trim() || label.length > 100 || start < 0 || !gap.test(text.slice(offset, start))) return null;
    pieces.push({ label: label.trim(), quote: words });
    offset = start + words.length;
  }
  return gap.test(text.slice(offset)) ? pieces : null;
}

/** A partly withdrawn message keeps its complete source privately. Do not
 * pass an isolated fragment off as the reviewer's complete instruction. */
export function sharedWords(text: string, current: RequestPart[]) {
  if (!current.some((part) => part.state === "withdrawn")) return text;
  return [
    "Some wording was withdrawn. Ask the reviewer to confirm any missing scope or qualifications before editing.",
    ...current.filter((p) => p.state !== "withdrawn").map((p) => p.quote),
  ].join("\n");
}
