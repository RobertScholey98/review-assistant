import type { TipLocation, FileChange, GitState } from "./types";

/** What git says of a review's tip right now, as `Reviews` reads it. */
export type TipReading = {
  readonly git: GitState;
  /** The files the review's diff changes. */
  readonly files: readonly FileChange[];
  readonly tipBlobs: ReadonlyMap<string, string> | null;
  readonly tipCheckout: string | null;
};

/** Where a thread with no worktree reads the tip's code: the checkout that has the tip out, else git by the tip's commit. */
export const readInOf = (tip: TipReading): TipLocation =>
  tip.tipCheckout !== null ? { kind: "checkout", path: tip.tipCheckout } : tip.git.kind === "ok" ? { kind: "git", tipSha: tip.git.tipSha } : { kind: "unknown", reason: tip.git.reason };
