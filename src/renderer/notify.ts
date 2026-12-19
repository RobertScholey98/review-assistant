import { privateLabel } from "./navigation/copy";
import type { NotifyChoice } from "../core/prefs";
import type { ReviewId, ReviewListing } from "../core/types";
import { inFront } from "./panes/windows";

/** A system notification for one review. */
export type Alert = { readonly review: ReviewId; readonly title: string; readonly body: string };

/**
 * What changed for the user between two readings of the list, one alert per review at most: a thread that couldn't start.
 * A review the first reading didn't have says nothing, since the user or their agent just made it, and a count that was
 * already showing says nothing again.
 */
export function alertsBetween(before: readonly ReviewListing[], after: readonly ReviewListing[]): Alert[] {
  const was = new Map(before.map((r) => [r.id, r]));
  return after.flatMap((r): Alert[] => {
    const prev = was.get(r.id);
    if (prev === undefined || r.settledAt !== null || r.threads.failed <= prev.threads.failed) return [];
    if (r.activity) return [{ review: r.id, title: "A session couldn’t start", body: privateLabel(r.title) + " · Open to review" }];
    return [{ review: r.id, title: "A thread couldn't start", body: `${r.title} · Open it to retry` }];
  });
}

/**
 * Raises each alert as a system notification while the app is in the background, as T3 Code does, and opens the
 * review when the user clicks it. The main process brings the window forward on /main-window/focus.
 */
export function raise(alerts: readonly Alert[], choice: NotifyChoice, onOpen: (id: ReviewId) => void): void {
  if (choice === "off" || alerts.length === 0 || inFront() || typeof Notification === "undefined") return;
  for (const alert of alerts) {
    try {
      // The tag replaces an older alert for the same review rather than stacking a second.
      const n = new Notification(alert.title, { body: alert.body, silent: choice === "silent", tag: alert.review });
      n.onclick = () => {
        window.open("/main-window/focus", "_blank");
        onOpen(alert.review);
        n.close();
      };
    } catch {
      // A notification the OS refuses is no reason to interrupt the user.
    }
  }
}
