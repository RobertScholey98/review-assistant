import { Bell, House, Settings } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Hint, HintAnchor } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ReviewId, ReviewListing } from "../../core/types";
import { Tabs } from "@/components/ui/tabs";
import { Count } from "@/components/ui/count";
import { ago, localTimestamp, useNow } from "../time";
import { UpdateButton, type UpdateActions } from "../Update";
import { arrowFocus } from "../arrowFocus";
import type { Fact, Target } from "./notifications";
import { activitySections, type Notifications } from "./useNotifications";
import { plainLabel, privateLabel } from "./copy";
import { settingsShortcut } from "./keys";
import "./titlebar.css";

type Controls = {
  current: ReviewId | null;

  reviews: readonly ReviewListing[] | null;
  onHome: () => void;
  onSettings: () => void;
  updates: UpdateActions;
  onReview: (id: ReviewId, target?: Target) => void;
  news: Notifications;
};

export const WindowControls = createContext<Controls | null>(null);

/** The shared side-facing hints have a single landing spot just below each
 * group. Even the longest hint must leave the whole title bar clickable. */
export function HeaderHints({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <HintAnchor.Provider value={{ anchor: () => anchor.current, text: () => null }}>
      <span ref={anchor} aria-hidden data-header-hints />
      {children}
    </HintAnchor.Provider>
  );
}

/** The same route stays at the leading edge when the guide collapses. */
export function HomeButton({ compact = false }: { compact?: boolean }) {
  const controls = useContext(WindowControls);
  if (!controls?.current) return null;
  return (
    <Hint label="Home" side="bottom">
      <Button variant="ghost" size={compact ? "icon-xs" : "xs"} aria-label="Home" onClick={controls.onHome} data-title-home>
        <House aria-hidden />{!compact && <span>Home</span>}
      </Button>
    </Hint>
  );
}

const reviewName = (review: ReviewListing) => review.activity ? privateLabel(review.title) : plainLabel(review.title);

/** Names the document being read. The controls beside it stay secondary. */
export function ReviewName() {
  const controls = useContext(WindowControls);
  const review = controls?.reviews?.find(row => row.id === controls.current);
  return review ? <Truncate className="min-w-0 pl-2 text-sm font-semibold" data-review-name>{reviewName(review)}</Truncate> : null;
}

const activityTypes: Record<Fact["kind"], string> = {
  question: "Questions", reply: "Replies", fix: "Fixes", changed: "Changes",
  request: "Sessions", assignment: "Requests", test: "Verification", failure: "Errors",
};

function ActivityFeed({ controls }: { controls: Controls }) {
  const { current, news, onReview } = controls;
  const now = useNow();
  const [scope, setScope] = useState<"all" | "current">("all");
  const sections = activitySections(news.inbox, scope === "current" ? current : null);
  return <>
    {current && <div className="flex h-10 shrink-0 border-b border-border">
      <Tabs value={scope} onValueChange={setScope} itemData="activity-scope" aria-label="Activity scope"
        tabs={[{ value: "all", label: "All reviews" }, { value: "current", label: "This review" }]} />
    </div>}
    <div key={scope} className="grid min-h-0 gap-3 overflow-y-auto overscroll-contain" data-activity-feed>
      {sections.map(([kind, entries]) => (
        <section key={kind} data-activity-type={kind} aria-label={activityTypes[kind]} className="min-w-0">
          <h3 className="px-2 text-xs font-medium text-fg-muted">{activityTypes[kind]}</h3>
          <ol className="divide-y divide-border">
            {entries.map(({ review, fact, unread, time }) => {
              const name = reviewName(review);
              const subject = fact.origin || fact.detail;
              const context = [scope === "all" && name, subject !== fact.title && subject].filter(Boolean).join(" · ");
              return <li key={review.id + ":" + fact.key} data-notification-review={review.id} data-notification={fact.kind} data-unread={unread || undefined}>
                <button type="button" data-notification-open className="relative grid w-full min-w-0 gap-1 rounded-md py-3 pr-2 pl-6 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => { news.read(review.id, fact.key); news.show(false); onReview(review.id, fact.target); }}>
                  {unread && <>
                    <span className="sr-only">Unread. </span>
                    <span aria-hidden className="absolute top-5 left-2 size-1.5 rounded-full bg-accent" />
                  </>}
                  <span className={unread ? "line-clamp-2 font-semibold wrap-anywhere" : "line-clamp-2 wrap-anywhere"}>{fact.title}</span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
                    <Truncate className="flex-1">{context || name}</Truncate>
                    {time !== 0 && fact.at && <time className="shrink-0" dateTime={fact.at} aria-label={localTimestamp(fact.at)}>{ago(fact.at, now)}</time>}
                  </span>
                </button>
              </li>;
            })}
          </ol>
        </section>
      ))}
      {news.failed && scope === "all" && <p role="alert" className="text-xs text-warning">Some reviews couldn’t be checked. Reopen Activity to retry.</p>}
      {!sections.length && (scope === "current" || !news.failed) && <p role="status" className="p-2 text-fg-muted">
        {scope === "current" ? "No notifications for this review." : news.pending ? "Checking reviews…" : "No notifications yet."}
      </p>}
    </div>
  </>;
}

export function GlobalActions() {
  const controls = useContext(WindowControls);
  if (!controls) return null;
  const { news, onSettings } = controls;
  const count = news.inbox.filter(row => row.unread).length;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-0.5" data-global-actions>
      <Popover open={news.open} onOpenChange={news.show}>
        <PopoverTrigger render={<Button variant="ghost" size="xs" aria-label={"Activity, " + count + " unread"} data-notifications>
          <Bell aria-hidden />
          <span data-activity-label>Activity</span>
          {count > 0 && <Count data-activity-unread>{count}</Count>}
        </Button>} />
        <PopoverContent size="md" align="end" aria-label="Activity" data-notification-list
          onKeyDown={event => arrowFocus(event, "[data-notification-open]")}>
          <ActivityFeed controls={controls} />
        </PopoverContent>
      </Popover>
      <Hint label="Settings" shortcut={settingsShortcut} side="bottom" align="end">
        <Button variant="ghost" size="icon-xs" aria-label="Open settings" aria-keyshortcuts="Meta+, Control+," onClick={onSettings} data-title-settings data-settings-open><Settings aria-hidden /></Button>
      </Hint>
      <UpdateButton {...controls.updates} />
    </div>
  );
}
