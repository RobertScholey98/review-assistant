/** Where the user's words came from, written once as they arrive and never changed, however far the code moves after. */
import type { TipReading } from "../dives";
import type { ChainAnchor } from "../types";
import type { Origin, Seen } from "./types";

const COMMIT = /^[0-9a-f]{40,64}$/;
/** What the window says it showed, or null when it says nothing the app can use. */
export const seenAt = (seen: Seen | undefined): Seen | null =>
  seen === undefined || !COMMIT.test(seen.tip) ? null : { tip: seen.tip, base: seen.base !== null && COMMIT.test(seen.base) ? seen.base : null };

export function originOf(input: { readonly about: ChainAnchor; readonly seen: Seen | null; readonly tip: TipReading | null; readonly itemRevision: number | null; readonly at: string }): Origin {
  const { about, seen, tip } = input;
  const git = tip?.git.kind === "ok" ? tip.git : null;
  return {
    excerpt: about.kind === "section" || about.kind === "diff" ? about.quote : null,
    tip: seen?.tip ?? git?.tipSha ?? null,
    base: seen === null ? (git?.mergeBase ?? null) : seen.base,
    exact: seen !== null,
    itemRevision: input.itemRevision,
    at: input.at,
  };
}
