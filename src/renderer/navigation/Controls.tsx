import { ArrowLeft, ArrowRight, Bell, Check, ChevronDown, House, Search, Settings, X } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { BlockedHint, Hint, HintAnchor } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ReviewId, ReviewListing } from "../../core/types";
import { arrowFocus } from "../arrowFocus";
import { inboxSections, type Group, type Target } from "./notifications";
import type { Notifications } from "./useNotifications";
import { plainLabel, privateLabel } from "./copy";
import { backShortcut, settingsShortcut } from "./keys";
import { Shortcuts } from "./Shortcuts";
import "./titlebar.css";

type Controls = {
  current: ReviewId | null;
  privateRuntime?: boolean;
  backLabel?: string;
  reviews: readonly ReviewListing[] | null;
  onHome: () => void;
  onSettings: () => void;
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

export function PageBack({ onBack, destination }: { onBack: (() => void) | null; destination?: string }) {
  const controls = useContext(WindowControls);
  const back = controls?.backLabel ?? destination;
  const target = back && (controls?.privateRuntime ? privateLabel(back) : plainLabel(back));
  const label = target ? "Back to " + target : "Back";
  if (!onBack) return (
    <BlockedHint label="There is no page to go back to" side="bottom" className="flex shrink-0" data-page-back-blocked>
      <Button variant="ghost" size="xs" aria-label="Back" disabled data-page-back>
        <ArrowLeft aria-hidden /><span>Back</span>
      </Button>
    </BlockedHint>
  );
  return (
    <Hint label={<span data-scope-hint>{label}</span>} shortcut={backShortcut} side="bottom" align="start">
      <Button variant="ghost" size="xs" aria-label="Back" data-return={!!controls?.backLabel || undefined} aria-description={label} aria-keyshortcuts="Alt+ArrowLeft" onClick={onBack} data-page-back>
        <ArrowLeft aria-hidden /><span>Back</span>
        {target && <Truncate data-back-target>{"to " + target}</Truncate>}
      </Button>
    </Hint>
  );
}

export function ReviewSwitcher() {
  const controls = useContext(WindowControls);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  if (!controls) return null;
  const { current, reviews, onReview } = controls;
  const matches = (reviews ?? []).filter((r) =>
    [r.title, r.projectName, r.tip, r.base].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(a.settledAt !== null) - Number(b.settledAt !== null));
  const visit = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setQuery(""); }}>
      <Hint label="Switch reviews" side="bottom" align="start">
        <PopoverTrigger render={
          <Button variant="ghost" size={current ? "icon-xs" : "default"} aria-label="Switch reviews" data-review-switcher>
            {current ? <ChevronDown aria-hidden /> : <><Search aria-hidden />Find review</>}
          </Button>
        } />
      </Hint>
      <PopoverContent size="md" align="start" initialFocus={input} data-review-picker onKeyDown={(event) => arrowFocus(event, "input, button")}>
        <PopoverHeader heading="Switch reviews" />
        <Input type="search" ref={input} aria-label="Search reviews" placeholder="Search by review, project or branch" value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            const first = matches[0];
            if (first && event.key === "Enter" && !event.nativeEvent.isComposing) visit(() => onReview(first.id));
          }} />
        <div className="grid max-h-picker min-h-0 gap-0.5 overflow-y-auto p-1">
          {matches.map((review) => (
            <button key={review.id} type="button" aria-current={review.id === current || undefined} data-switch-review={review.id}
              onClick={() => visit(() => onReview(review.id))}
              className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring">
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="line-clamp-2 font-medium wrap-anywhere">{plainLabel(review.title)}</span>
                <Truncate className="text-xs text-fg-muted">{review.projectName + " · " + review.tip}</Truncate>
              </span>
              {review.settledAt !== null && <span className="text-xs text-fg-muted">{review.activity ? "Archived" : "Settled"}</span>}
              {review.id === current && <Check aria-hidden className="size-4 text-accent" />}
            </button>
          ))}
          {!matches.length && <p className="p-2 text-fg-muted">{reviews === null ? "Loading reviews…" : "No matching reviews"}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Dismissing a row removes the focused button. Stay within the same list or dialog. */
function nextUpdate(button: HTMLElement) {
  const layer = button.closest<HTMLElement>("[data-notification-list], [data-catch-up]");
  const rows = Array.from(layer?.querySelectorAll<HTMLElement>("[data-notification-open]") ?? []);
  const index = rows.findIndex(row => row.closest("li")?.contains(button));
  return rows[index + 1] ?? rows[index - 1] ?? layer;
}

type UpdateProps = { onVisit: (target: Target) => void; onDismiss: (group: Group) => void };

function FixSummary({ fix }: { fix: Pick<Group, "comment" | "title" | "detail" | "origin"> }) {
  return <>
    <span className="font-semibold">{fix.comment} <span className="font-normal text-fg-muted">· {fix.title}</span></span>
    <span className="line-clamp-3">{fix.detail}</span>
    {fix.origin && <Truncate className="text-xs text-fg-muted">{fix.origin}</Truncate>}
  </>;
}

function UpdateRow({ group, onVisit, onDismiss, review }: UpdateProps & { group: Group; review?: string }) {
  const [expanded, setExpanded] = useState(false);
  const { choices } = group;
  const reply = group.kind === "reply" && group.keys.length === 1;
  const urgent = group.kind === "question" || group.kind === "request" || group.kind === "assignment";
  return (
    <li className="min-w-0" data-notification={group.kind}>
      <div className="flex min-w-0 items-start gap-1">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left hover:bg-hover"
          aria-expanded={choices && expanded}
          onClick={() => choices ? setExpanded(!expanded) : onVisit(group.target)} data-notification-open>
          <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
            {reply ? <>
              <span className="line-clamp-2 font-semibold">{group.question || group.origin || group.detail}</span>
              {(group.question || group.origin) && <span className="line-clamp-3">{group.detail}</span>}
              <Truncate className="text-xs text-fg-muted">{review ? "Reply · " + review : group.title}</Truncate>
            </> : group.comment ? <FixSummary fix={group} /> : <>
              <span className={urgent ? "font-semibold text-warning" : "font-medium"}>{group.title}</span>
              {group.origin && <Truncate className="text-xs">{group.origin}</Truncate>}
              {(!choices || !expanded) && <span className="line-clamp-2 text-xs text-fg-muted">{group.detail}</span>}
            </>}
            {!reply && review && <Truncate className="text-xs text-fg-muted">{review}</Truncate>}
          </span>
          {choices ? <ChevronDown aria-hidden className={expanded ? "size-3.5 shrink-0 rotate-180" : "size-3.5 shrink-0"} />
            : <ArrowRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />}
        </button>
        <Hint label="Dismiss notification" side="left">
          <Button variant="ghost" size="icon-xs" className="mt-1.5" aria-label={`Dismiss ${group.question ?? group.title}`} onClick={(event) => {
            const next = nextUpdate(event.currentTarget);
            onDismiss(group);
            next?.focus();
          }} data-notification-dismiss>
            <X aria-hidden />
          </Button>
        </Hint>
      </div>
      {choices && expanded && <div className="ml-2 grid min-w-0 gap-1 border-l border-border pl-2">
        {choices.map(fact => (
          <button key={fact.key} type="button" data-notification-choice onClick={() => onVisit(fact.target)}
            className="grid min-w-0 gap-0.5 rounded-md p-2 text-left wrap-anywhere hover:bg-hover">
            {fact.comment ? <FixSummary fix={fact} /> : <>
              <span className="line-clamp-2 font-medium">{fact.question ?? fact.origin ?? fact.title}</span>
              <span className="line-clamp-2 text-xs text-fg-muted">{fact.detail}</span>
            </>}
          </button>
        ))}
      </div>}
    </li>
  );
}

const updates = "[data-notification-open], [data-notification-choice]";

function Updates({ groups, ...props }: UpdateProps & { groups: Group[]; review?: string }) {
  return (
    <ul className="grid min-w-0 gap-1">
      {groups.map(group => <UpdateRow key={group.kind} group={group} {...props} />)}
    </ul>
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

export function GlobalActions() {
  const controls = useContext(WindowControls);
  if (!controls) return null;
  const { news, onReview, onSettings } = controls;
  const count = news.inbox.reduce((n, row) => n + row.groups.length, 0);
  return (
    <div className="ml-auto flex shrink-0 items-center gap-0.5" data-global-actions>
      <Popover open={news.open} onOpenChange={news.show}>
        <Hint label="Notifications" side="bottom" align="end">
          <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label={count ? `Notifications, ${count} ${count === 1 ? "update" : "updates"}` : "Notifications"} data-notifications>
            <Bell aria-hidden />
            {count > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-accent" />}
          </Button>} />
        </Hint>
        <PopoverContent size="md" align="end" data-notification-list
          onKeyDown={(event) => arrowFocus(event, updates)}>
          <PopoverHeader heading="Notifications" />
          {inboxSections.map(({ name, kinds }) => {
            const rows = news.inbox.flatMap(({ review, groups }) => {
              const matching = groups.filter(group => kinds.some(kind => kind === group.kind));
              return matching.length ? [{ review, groups: matching }] : [];
            });
            if (!rows.length) return null;
            return <section key={name} aria-label={name} data-notification-section={name} className="grid min-w-0 shrink-0 gap-1">
              {count > 1 && <h3 className="px-2 text-xs font-medium text-fg-muted">{name}</h3>}
              {rows.map(({ review, groups }) => (
                <div key={review.id} className="grid min-w-0 gap-0.5" data-notification-review={review.id}>
                  <Updates groups={groups} review={review.activity ? privateLabel(review.title) : plainLabel(review.title)} onVisit={(target) => { news.show(false); onReview(review.id, target); }} onDismiss={(group) => news.dismiss(review.id, group)} />
                </div>
              ))}
            </section>;
          })}
          {news.failed && <p role="alert" className="text-xs text-warning">Some reviews couldn’t be checked. Reopen notifications to retry.</p>}
          {(news.pending || !count && !news.failed) && <p role="status" className="p-2 text-fg-muted">{news.pending ? "Checking reviews…" : "You’re all caught up."}</p>}
        </PopoverContent>
      </Popover>
      <Shortcuts review={controls.current !== null} privateRuntime={controls.privateRuntime} />
      <Hint label="Settings" shortcut={settingsShortcut} side="bottom" align="end">
        <Button variant="ghost" size="icon-xs" aria-label="Open settings" aria-keyshortcuts="Meta+, Control+," onClick={onSettings} data-title-settings><Settings aria-hidden /></Button>
      </Hint>
    </div>
  );
}

export function CatchUp({ groups, title, onClose, onDismiss }: { groups: Group[]; title: string; onClose: () => void; onDismiss: (group: Group) => void }) {
  const controls = useContext(WindowControls);
  if (!controls?.current || !groups.length) return null;
  const { current, onReview, news } = controls;
  const label = controls.reviews?.find(review => review.id === current)?.activity ? privateLabel : plainLabel;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="confirm" data-catch-up onKeyDown={event => arrowFocus(event, updates)}>
        <DialogHeader heading="While you were away" />
        <DialogBody>
          <DialogDescription className="text-fg-muted wrap-anywhere">{label(title)}</DialogDescription>
          {inboxSections.map(({ name, kinds }) => {
            const rows = groups.filter(group => kinds.some(kind => kind === group.kind));
            return rows.length > 0 && <section key={name} aria-label={name}>
              <h3 className="px-2 text-sm font-semibold">{name}</h3>
              <Updates groups={rows} onVisit={(target) => { onClose(); onReview(current, target); }}
                onDismiss={(group) => { news.dismiss(current, group); onDismiss(group); }} />
            </section>;
          })}
        </DialogBody>
        <DialogFooter><Button variant="outline" onClick={onClose}>Resume reading</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
