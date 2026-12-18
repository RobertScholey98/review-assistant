import { cn } from "cn";
import type { Tally } from "../core/types";

/**
 * What a tally counts in words, each part that counts something after the approvals. `stale` names the approvals the
 * code moved under, in full or in a word where room is short.
 */
export function tallyCounts(t: Tally, stale = "changed since you approved"): readonly string[] {
  const parts = [`${t.approved} of ${t.total} approved`];
  if (t.inThread > 0) parts.push(`${t.inThread} in a thread`);
  if (t.commented > 0) parts.push(`${t.commented} commented on`);
  if (t.stale > 0) parts.push(`${t.stale} ${stale}`);
  return parts;
}

/** The guide and compact title bar refer to item approvals, even when browsing files. */
export const itemApprovals = (t: Tally) => `${t.approved}/${t.total} ${t.total === 1 ? "item" : "items"} approved`;

/** What a tally says in words, for a screen reader and for a line under a track. */
export const tallyText = (t: Tally): string => tallyCounts(t).join(", ");

/**
 * A review's progress as one track: approved in success, changed since approval in warning, in a thread in the hatched
 * accent, commented on in the accent's tint, and the rest left as the track. Each part grows by its count, so no width
 * is ever set by hand.
 */
export function Meter({ tally, className }: { tally: Tally; className?: string }) {
  const part = (count: number, fill: string, name: string) =>
    count > 0 && <span className={cn("h-full min-w-0.5", fill)} style={{ flexGrow: count }} data-meter-part={name} />;
  return (
    <span role="img" aria-label={tallyText(tally)} className={cn("flex h-1.5 shrink-0 overflow-hidden rounded-full bg-fg/10", className)} data-meter>
      {part(tally.approved, "bg-success", "approved")}
      {part(tally.stale, "bg-warning", "stale")}
      {part(tally.inThread, "meter-thread", "thread")}
      {part(tally.commented, "bg-selected", "commented")}
      {part(tally.none, "bg-transparent", "none")}
    </span>
  );
}
