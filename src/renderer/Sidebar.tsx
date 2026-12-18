import { ChevronRight, LayoutGrid, Pin, Plus } from "lucide-react";
import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { arrowFocus } from "./arrowFocus";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { ResizeHandle } from "@/components/ui/resize-handle";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { AppUpdateState } from "../core/appUpdate";
import type { ProjectId, ReviewId, ReviewListing } from "../core/types";
import type { PaneLimits } from "./hooks/use-pane-width";
import { HeaderHints } from "./navigation/Controls";
import { plainLabel } from "./navigation/copy";
import { Mark } from "./Mark";
import { StatusMark } from "./status";
import { age, useNow } from "./time";
import { SidebarFoot } from "./Update";

export function AppSidebar({
  width,
  limits,
  onWidth,
  update,
  guide,
  children,
}: {
  guide: { pinned: boolean; toggle: () => void } | null;
  width: number;
  limits: PaneLimits;
  onWidth: (width: number) => void;
  /** Where updating stands, and what Settings and the update button beside it do. */
  update: { state: AppUpdateState | null; onSettings: () => void; onCheck: () => void; onDownload: () => void; onInstall: () => void };
  children: ReactNode;
}) {
  const { isMobile, state } = useSidebar();
  // The sidebar toggle changes parents when the guide closes. Keep keyboard
  // focus on its visible counterpart instead of the offscreen guide.
  useLayoutEffect(() => {
    if (isMobile || state !== "collapsed") return;
    if (document.activeElement?.closest("[data-slot=sidebar-container]")) {
      document.querySelector<HTMLElement>("[data-topbar] [data-sidebar=trigger]")?.focus();
    }
  }, [isMobile, state]);
  return (
    <Sidebar variant="inset" collapsible="offcanvas" inert={!isMobile && state === "collapsed"}>
      {/* The sidebar's share of the window header: it moves the window, with the toggle at its left as in T3 Code. */}
      <SidebarHeader className="-mt-2 h-12 flex-row items-center gap-2 px-1 py-0" data-drag-region data-window-start>
        <HeaderHints>
          <SidebarTrigger />
          <Mark size={20} />
          <span className="min-w-0 flex-1 whitespace-nowrap text-sm font-semibold" data-sidebar-title>
            {guide ? "Guide" : "Reviews"}
          </span>
          {guide && !isMobile && (
            <Hint label={guide.pinned ? "Unpin review guide" : "Keep the guide open while inspecting code"} side="right">
              <Button size="icon-xs" variant="ghost" aria-label="Pin review guide" aria-pressed={guide.pinned} onClick={guide.toggle} data-guide-pin>
                <Pin aria-hidden className={guide.pinned ? "text-accent" : "rotate-45 text-fg-muted"} />
              </Button>
            </Hint>
          )}
        </HeaderHints>
      </SidebarHeader>
      {children}
      <SidebarFoot {...update} />
      {!isMobile && <ResizeHandle edge="right" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={onWidth} aria-label="Sidebar width" />}
    </Sidebar>
  );
}

export type ProjectGroup = { readonly projectId: ProjectId; readonly label: string; readonly reviews: readonly ReviewListing[] };

/** Reviews by project, each group and its rows from the most recently active. Settled reviews are left out. */
export function groupByProject(reviews: readonly ReviewListing[]): ProjectGroup[] {
  const groups = new Map<ProjectId, ReviewListing[]>();
  for (const r of reviews) {
    if (r.settledAt !== null) continue;
    const group = groups.get(r.projectId);
    if (group) group.push(r);
    else groups.set(r.projectId, [r]);
  }
  const latest = (list: readonly ReviewListing[]) => list.reduce((at, r) => (r.activeAt > at ? r.activeAt : at), "");
  return [...groups.entries()]
    .map(([projectId, list]) => ({ projectId, label: list[0]?.projectName ?? "Other project", reviews: [...list].sort((a, b) => b.activeAt.localeCompare(a.activeAt)) }))
    .sort((a, b) => latest(b.reviews).localeCompare(latest(a.reviews)));
}

/** An open group's chevron ink stands 4 px inside its box, so the box reaches 4 px out to end the ink on the rows' ages. */
const GROUP_CHEVRON = "-mr-1 size-4 transition-transform group-data-[panel-open]/label:rotate-90";

/** The sidebar with no review's own panel showing: every review, by project, and the way to start one. */
export function HomePanel({
  reviews,
  failed,
  current,
  home,
  onHome,
  onReview,
  onNew,
}: {
  /** Null while the first list is loading. */
  reviews: readonly ReviewListing[] | null;
  /** The first list didn't load; the page beside it says why. */
  failed: boolean;
  /** The review open behind this panel, if any. */
  current: ReviewId | null;
  home: boolean;
  onHome: () => void;
  onReview: (id: ReviewId) => void;
  onNew: () => void;
}) {
  const groups = useMemo(() => groupByProject(reviews ?? []), [reviews]);
  const settled = useMemo(() => (reviews ?? []).filter((r) => r.settledAt !== null), [reviews]);
  const now = useNow();
  return (
    <SidebarContent className="pb-8 motion-safe:animate-in motion-safe:duration-150 motion-safe:fade-in-0 motion-safe:slide-in-from-left-3" data-sidebar-panel="home" onKeyDown={(e) => arrowFocus(e, "[data-home-row], [data-review-row]")}>
      <SidebarGroup className="pb-0">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={home} onClick={onHome} data-home-row>
              <LayoutGrid aria-hidden />
              <span>All reviews</span>
            </SidebarMenuButton>
            <Hint label="New review" side="right">
              <SidebarMenuAction onClick={onNew} aria-label="New review" data-new-review>
                <Plus aria-hidden />
              </SidebarMenuAction>
            </Hint>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      {reviews === null && failed ? (
        <p className="px-4 py-3 text-sm/relaxed text-fg-muted" data-home-failed-note>
          The list didn't load. Use Try again on the right.
        </p>
      ) : reviews === null ? (
        <div data-home-loading>
          {(
            [
              ["w-3/4", "w-1/2"],
              ["w-2/3"],
            ] as const
          ).map((rows, group) => (
            <SidebarGroup key={group} className="py-1">
              <div className="flex h-8 items-center justify-between px-2">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-3 w-4" />
              </div>
              <SidebarMenu>
                {rows.map((w, i) => (
                  <SidebarMenuItem key={i}>
                    <SidebarMenuSkeleton width={w} />
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </div>
      ) : groups.length === 0 && settled.length === 0 ? (
        <p className="px-4 py-3 text-sm/relaxed text-fg-muted">Reviews you start appear here.</p>
      ) : (
        groups.map((group) => (
          <Collapsible key={group.projectId} defaultOpen render={<SidebarGroup className="py-1" data-project={group.projectId} />}>
            <SidebarGroupLabel render={<CollapsibleTrigger />} className="group/label w-full cursor-pointer gap-1 hover:bg-hover hover:text-fg" data-project-label>
              <Truncate>{group.label}</Truncate>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <Count className="group-data-[panel-open]/label:hidden">{group.reviews.length}</Count>
                <ChevronRight aria-hidden className={GROUP_CHEVRON} />
              </span>
            </SidebarGroupLabel>
            <CollapsibleContent>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.reviews.map((r) => (
                    <ReviewRow key={r.id} review={r} now={now} active={r.id === current} onOpen={() => onReview(r.id)} />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </CollapsibleContent>
          </Collapsible>
        ))
      )}
      {settled.length > 0 && (
        <Collapsible render={<SidebarGroup className="py-1" data-settled-group />}>
          <SidebarGroupLabel render={<CollapsibleTrigger />} className="group/label w-full cursor-pointer gap-1 hover:bg-hover hover:text-fg">
            <Truncate>{settled.some((r) => r.activity) ? "Archived" : "Settled"}</Truncate>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <Count>{settled.length}</Count>
              <ChevronRight aria-hidden className={GROUP_CHEVRON} />
            </span>
          </SidebarGroupLabel>
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenu>
                {settled.map((r) => (
                  <ReviewRow key={r.id} review={r} now={now} active={r.id === current} onOpen={() => onReview(r.id)} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </CollapsibleContent>
        </Collapsible>
      )}
    </SidebarContent>
  );
}

/** One line: the title, a mark when a thread of it couldn't start, and how long ago it last moved. */
function ReviewRow({ review: r, now, active, onOpen }: { review: ReviewListing; now: number; active: boolean; onOpen: () => void }) {
  const settled = r.settledAt !== null;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} aria-current={active ? "page" : undefined} size="tall" tone={settled ? "quiet" : "default"} onClick={onOpen} data-review-row={r.id}>
        <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{plainLabel(r.title)}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-normal text-fg-muted tabular-nums">
          {!settled && r.threads.failed > 0 && (
            <>
              <StatusMark status="failed" />
              <span className="sr-only">
                {r.threads.failed} {r.activity ? "session" : "thread"}{r.threads.failed === 1 ? "" : "s"} couldn't start
              </span>
            </>
          )}
          <span>{age(r.settledAt ?? r.activeAt, now)}</span>
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
