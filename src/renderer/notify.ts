import type { NotifyChoice } from "../core/prefs";
import type { ReviewId, ReviewListing } from "../core/types";

/** A system notification for one review. */
export type Alert = { readonly review: ReviewId; readonly title: string; readonly body: string };

/**
 * What changed for Rob between two readings of the list, one alert per review at most: a thread that started needing
 * him (an agent asking, a run that failed, a thread lost), else threads that finished working. A review the first
 * reading didn't have says nothing, since Rob or his agent just made it, and a count that was already showing says
 * nothing again.
 */
export function alertsBetween(before: readonly ReviewListing[], after: readonly ReviewListing[]): Alert[] {
  const was = new Map(before.map((r) => [r.id, r]));
  return after.flatMap((r): Alert[] => {
    const prev = was.get(r.id);
    if (prev === undefined || r.archivedAt !== null) return [];
    if (r.threads.attention > prev.threads.attention) {
      return [{ review: r.id, title: "A thread needs you", body: `${r.title} · Open it to answer or retry` }];
    }
    if (r.threads.working < prev.threads.working && r.threads.attention === prev.threads.attention) {
      return [{ review: r.id, title: prev.generating && !r.generating ? "The review is written" : "An agent replied", body: r.title }];
    }
    return [];
  });
}

/**
 * Raises each alert as a system notification while the window is in the background, as T3 Code does, and opens the
 * review when Rob clicks it. The main process brings the window forward on /main-window/focus.
 */
export function raise(alerts: readonly Alert[], choice: NotifyChoice, onOpen: (id: ReviewId) => void): void {
  if (choice === "off" || alerts.length === 0 || document.hasFocus() || typeof Notification === "undefined") return;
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
      // A notification the OS refuses is no reason to interrupt Rob.
    }
  }
}
