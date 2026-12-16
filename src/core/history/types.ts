import type { ChainN, FileChange, FileDiff, ItemId } from "../types";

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
  reverse: boolean;
  files: readonly FileChange[];
  diff: FileDiff | null;
  /** Only a preview of a known, reversible commit can return a confirmation token. */
  revert?: { reason: string } | { token: string };
};

export type ConsumerGroup = {
  reason: string;
  files: readonly string[];
  items: readonly { id: ItemId; title: string }[];
};
export type Impact = {
  /** Identity of the pair of file versions across unrelated commits. */
  key: string;
  token: string;
  path: string;
  since: string;
  current: string;
  groups: readonly ConsumerGroup[];
  incomplete?: boolean;
};

