import type { ChainN, FileChange, FileDiff, ItemId } from "../types";

/** Revisit the exact evidence in an item decision, independently of later file decisions. */
export type ItemChanges = {
  since: string;
  head: string;
  baseChanged: boolean;
  /** The recorded path identifies the decision, even if Git now knows the file by another name. */
  files: readonly { path: string; change: FileChange }[];
  /** The item itself may have been rewritten to cover different files. */
  introduced: readonly string[];
  excluded: readonly string[];
  unavailable?: true;
};

export type HistoryQuery = {
  path: string;
  /** Older checkpoint to compare from. Only a recorded decision or the comparison base is accepted. */
  since?: string;
  /** Restrict to one commit that touched the path on this branch. */
  commit?: string;
  /** Another file touched by the selected commit. */
  file?: string;
  /** Show the proposed reverse patch. This is still a read operation. */
  reverse?: boolean;
  full?: boolean;
};

export type HistoryPoint = {
  sha: string;
  at: string;
  kind: "file" | "block" | "item";
  item?: ItemId;
};

export type HistoryCommit = {
  sha: string;
  subject: string;
  author: string;
  origin: "fix" | "editor" | "revert" | "other";
  chains: readonly ChainN[];
  paths: readonly string[];
};

export type ChangeHistory = {
  path: string;
  head: string;
  base: string;
  points: readonly HistoryPoint[];
  commits: readonly HistoryCommit[];
  from: string;
  to: string;
  selected?: string;
  /** Commits on the tip outside the selected commit's history, newest first.
   * Only paths shared with that commit are included. Dependency checks can also refuse disjoint changes. */
  subsequent?: readonly { sha: string; subject: string; overlap: readonly string[] }[];
  reverse: boolean;
  files: readonly FileChange[];
  diff: FileDiff | null;
  /** Only a preview of a known, reversible commit can return a confirmation token. */
  revert?: { reason: string } | {
    token: string;
    /** Newest first. Commits made after the selected one, which the inverse keeps as they are. */
    later?: readonly { sha: string; subject: string }[];
  };
};

export type ConsumerGroup = {
  reason: string;
  files: readonly string[];
  items: readonly { id: ItemId; title: string }[];
  /** The unchanged files that pass the import on, nearest the consumer first. Absent for a direct import. */
  via?: readonly string[];
};
export type Impact = {
  property?:string;
  /** Identity of the pair of file versions across unrelated commits. */
  key: string;
  token: string;
  path: string;
  since: string;
  current: string;
  groups: readonly ConsumerGroup[];
  /** Set when the same import found this file at the approval and finds `path` now. */
  previousPath?: string;
  incomplete?: boolean;
  /** Why the scan is incomplete, ready to show. */
  notes?: readonly string[];
};
export type ImpactScan = {
  impacts: readonly Impact[];
  /** Also says why nothing was found when part of the scan couldn't be done. Empty for a complete scan. */
  notes: readonly string[];
};

/** A symbol imported by the open file, with a checked local definition when one is available. */
export type ImportName = { local: string; imported: string; from: string; line: number };
export type ImportLocation = { path: string; line: number; via: string[] };
type LocatedImport = { target: ImportLocation; reason?: never } | { target?: never; reason: string };
export type ImportIndex = {
  path: string;
  revision: string;
  imports: (ImportName & LocatedImport)[];
  limited: boolean;
};
