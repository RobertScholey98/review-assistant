import { ChevronRight, LayoutGrid, Plus, Settings } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { arrowFocus } from "./arrowFocus";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { ResizeHandle } from "@/components/ui/resize-handle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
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
import type { ProjectId, ReviewId, ReviewListing } from "../core/types";
import type { PaneLimits } from "./hooks/use-pane-width";
import { Mark } from "./Mark";
import { LiveDot, PhaseMark } from "./status";
import { age, useNow } from "./time";

export function AppSidebar({
  width,
  limits,
  onWidth,
  onSettings,
  children,
}: {
  width: number;
  limits: PaneLimits;
  onWidth: (width: number) => void;
  onSettings: () => void;
  children: ReactNode;
}) {
  const { isMobile } = useSidebar();
  return (
    <Sidebar variant="inset" collapsible="offcanvas">
      {/* The sidebar's share of the window header: it moves the window, with the toggle at its left as in T3 Code. */}
      <SidebarHeader className="-mt-2 h-12 flex-row items-center gap-2 px-1 py-0" data-drag-region data-window-start>
        <SidebarTrigger />
        <Mark size={20} />
        <span className="text-sm font-semibold">Review Assistant</span>
      </SidebarHeader>
      {children}
      <SidebarFooter>
        <SidebarMenuButton tone="quiet" onClick={onSettings} data-settings-open>
          <Settings aria-hidden />
          <span>Settings</span>
        </SidebarMenuButton>
      </SidebarFooter>
      {!isMobile && <ResizeHandle edge="right" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={onWidth} aria-label="Sidebar width" />}
    </Sidebar>
  );
}

export type ProjectGroup = { readonly projectId: ProjectId; readonly label: string; readonly reviews: readonly ReviewListing[] };

/** Reviews by project, each group and its rows from the most recently active. Archived reviews are left out. */
export function groupByProject(reviews: readonly ReviewListing[]): ProjectGroup[] {
  const groups = new Map<ProjectId, ReviewListing[]>();
  for (const r of reviews) {
    if (r.archivedAt !== null) continue;
    groups.set(r.projectId, [...(groups.get(r.projectId) ?? []), r]);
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
  const archived = useMemo(() => (reviews ?? []).filter((r) => r.archivedAt !== null), [reviews]);
  const now = useNow();
  return (
    <SidebarContent className="animate-in pb-8 duration-200 fade-in-0 slide-in-from-left-3" data-sidebar-panel="home" onKeyDown={(e) => arrowFocus(e, "[data-home-row], [data-review-row]")}>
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
      ) : groups.length === 0 && archived.length === 0 ? (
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
      {archived.length > 0 && (
        <Collapsible render={<SidebarGroup className="py-1" data-archived-group />}>
          <SidebarGroupLabel render={<CollapsibleTrigger />} className="group/label w-full cursor-pointer gap-1 hover:bg-hover hover:text-fg">
            <Truncate>Archived</Truncate>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <Count>{archived.length}</Count>
              <ChevronRight aria-hidden className={GROUP_CHEVRON} />
            </span>
          </SidebarGroupLabel>
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenu>
                {archived.map((r) => (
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

/** One line: the title, then what its threads are doing, or how long ago it last moved. */
function ReviewRow({ review: r, now, active, onOpen }: { review: ReviewListing; now: number; active: boolean; onOpen: () => void }) {
  const archived = r.archivedAt !== null;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} tone={archived ? "quiet" : "default"} onClick={onOpen} data-review-row={r.id}>
        <Truncate className="flex-1">{r.title}</Truncate>
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-normal text-fg-muted tabular-nums">
          {!archived && r.threads.attention > 0 ? (
            <>
              <PhaseMark phase="asking" />
              <span className="sr-only">{r.threads.attention} threads need you</span>
            </>
          ) : !archived && r.threads.working > 0 ? (
            <>
              <LiveDot tone="accent" />
              <span className="sr-only">{r.threads.working} threads working</span>
            </>
          ) : null}
          <span>{age(r.archivedAt ?? r.activeAt, now)}</span>
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
