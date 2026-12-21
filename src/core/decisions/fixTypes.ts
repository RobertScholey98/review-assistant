import type { ChainN, ItemId } from "../types";

export type Restore = { readonly kind: "restore" } | { readonly kind: "manual"; readonly reason: string };

export type FixCommit = { readonly sha: string; readonly subject: string; readonly files: readonly string[] };

/** What the window shows before the user accepts a fix. Echo `token` back as `approve_chain.fix`. */
export type FixPreview = {
  readonly token: string;
  readonly item: ItemId;
  /** The chain's last entry seq and the tip the preview read, for the window to spot a stale view. */
  readonly seq: number | null;
  readonly tip: string;
  readonly commits: readonly FixCommit[];
  /** Later commits on the same paths, oldest first. Omitted when order is uncertain. */
  readonly later?: readonly FixCommit[];
  readonly request?:{key:string;quote:string};
  readonly blocked?: string;
  readonly restore: Restore;
};

/** What `approve_chain` with a fix did. A reason says why the item still needs a manual approval. */
export type FixAccepted = { readonly chain: ChainN; readonly item: ItemId; readonly restored: boolean; readonly reason?: string };
