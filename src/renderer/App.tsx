import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toast, ToastStack } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AppAbout } from "../core/about";
import type { AppUpdateState } from "../core/appUpdate";
import { applyPrefs, NO_PREFS, type UiPrefs, type UiPrefsPatch } from "../core/prefs";
import type { Result, ReviewId, ReviewListing, ReviewSummary } from "../core/types";
import type { Api } from "./api";
import { applyReviewTheme } from "./appearance/applyReviewTheme";
import { chosenTheme } from "./appearance/themeChoice";
import { SETTLED_TITLE, takeCommentDrafts } from "./chainDrafts";
import { ENDED_TITLE, takeDrafts } from "./diveDrafts";
import { HomeOverview } from "./Home";
import { useWiderThan } from "./hooks/use-mobile";
import { usePaneWidth, type PaneLimits } from "./hooks/use-pane-width";
import { NewReviewDialog } from "./NewReview";
import { failedTitle, worktreeNotice, type Notice } from "./notice";
import { alertsBetween, raise } from "./notify";
import { ReviewWorkspace, type Page } from "./ReviewWorkspace";
import { SettingsDialog } from "./Settings";
import { DeleteDialog, SettleDialog } from "./SettleReview";
import { AppSidebar, HomePanel } from "./Sidebar";
import { TopBar } from "./TopBar";

/** Below 1280 px the sidebar starts narrower, so an item keeps room beside the panel. */
const SIDEBAR_WIDE: PaneLimits = { fallback: 296, min: 220, max: 440 };
const SIDEBAR_NARROW: PaneLimits = { ...SIDEBAR_WIDE, fallback: 248 };

/**
 * What the window shows. An open review keeps its page while the sidebar shows the home list, so going back to pick
 * another one doesn't throw away the one on screen. There are no URLs: the window's hash carried its token and is gone.
 * `back` is the window's own history of the review's pages, oldest first, which Back steps through.
 */
type Nav = { readonly kind: "home" } | { readonly kind: "review"; readonly id: ReviewId; readonly panel: "review" | "home"; readonly page: Page; readonly back: readonly Page[] };

/** How many pages Back can step through. */
const BACK_MAX = 50;
const samePage = (a: Page, b: Page): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The review's next page, after the one it shows in its history, or in its place with `replace`. Showing the page it shows changes no history. */
function toPage(at: Nav, id: ReviewId, page: Page, replace: boolean): Nav {
  if (at.kind !== "review" || at.id !== id) return at;
  const back = replace || samePage(at.page, page) ? at.back : [...at.back, at.page].slice(-BACK_MAX);
  return { ...at, panel: "review", page, back };
}

/** The page the review showed before, with the history up to it. */
function backPage(at: Nav, id: ReviewId): Nav {
  if (at.kind !== "review" || at.id !== id) return at;
  const page = at.back.at(-1);
  return page === undefined ? at : { ...at, panel: "review", page, back: at.back.slice(0, -1) };
}

/** The window waits for the stored layout before its first paint, so a remembered width never jumps into place. */
export function App({ api }: { api: Api }) {
  const [prefs, setPrefs] = useState<UiPrefs | null>(null);
  useEffect(() => void api.prefs().then((r) => setPrefs(r.ok ? r.data : NO_PREFS)), [api]);
  // One save goes at a time, in the order the user made them. Two that crossed on the way could leave the older list of folds stored.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const savePrefs = useCallback(
    (patch: UiPrefsPatch) => {
      setPrefs((p) => applyPrefs(p ?? NO_PREFS, patch));
      // Not keeping a layout is no reason to interrupt the user, so a failed save says nothing.
      saving.current = saving.current.then(() => api.setPrefs(patch));
    },
    [api],
  );
  const theme = prefs === null ? null : chosenTheme(prefs.settings);
  // Before the paint, so the window never shows one frame in the colours it is leaving.
  useLayoutEffect(() => applyReviewTheme(theme), [theme]);
  return prefs === null ? null : <Window api={api} prefs={prefs} savePrefs={savePrefs} />;
}

function Window({ api, prefs, savePrefs }: { api: Api; prefs: UiPrefs; savePrefs: (patch: UiPrefsPatch) => void }) {
  const [reviews, setReviews] = useState<readonly ReviewListing[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [nav, setNav] = useState<Nav>({ kind: "home" });
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The notices that stand until they are closed, apart from `notice`, so neither a success nor a later notice takes them. */
  const [standing, setStanding] = useState<readonly Notice[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  /** The review each confirm dialog is asking about, from a card or from the open review. */
  const [settling, setSettling] = useState<ReviewSummary | null>(null);
  const [deleting, setDeleting] = useState<ReviewSummary | null>(null);
  const [about, setAbout] = useState<AppAbout | null>(null);
  const sidebarLimits = useWiderThan(1280) ? SIDEBAR_WIDE : SIDEBAR_NARROW;
  const [sidebarWidth, setSidebarWidth] = usePaneWidth(prefs.panes.sidebar, sidebarLimits, (sidebar) => savePrefs({ panes: { sidebar } }));

  // A failure stays until the user closes it or the next call they make succeeds; a success says what it did and goes, and so
  // does any notice that says how long it shows.
  const clearNotice = useCallback(() => setNotice(null), []);
  const showNotice = useCallback((next: Notice) => setNotice(next), []);
  useEffect(() => {
    const ms = notice?.ms ?? (notice?.tone === "success" ? 5000 : null);
    if (ms === null) return;
    const timer = setTimeout(() => setNotice((at) => (at === notice ? null : at)), ms);
    return () => clearTimeout(timer);
  }, [notice]);

  const reviewId = nav.kind === "review" ? nav.id : null;
  const current = useRef<ReviewId | null>(null);
  current.current = reviewId;
  const loaded = useRef(false);
  // Choosing the review that is already open only brings its own panel back; its page stays where the user left it.
  const openReview = useCallback(
    (id: ReviewId) => setNav((at) => (at.kind === "review" && at.id === id ? { ...at, panel: "review" } : { kind: "review", id, panel: "review", page: { kind: "overview" }, back: [] })),
    [],
  );

  // Notifications compare each reading of the list with the one before, under the setting as it is when the list lands.
  const lastList = useRef<readonly ReviewListing[] | null>(null);
  const notify = useRef(prefs.settings.notifications);
  notify.current = prefs.settings.notifications;
  // One read at a time: events come in bursts, and a read asked for mid-flight runs once more when it lands.
  const reading = useRef<{ again: boolean } | null>(null);
  const refreshList = useCallback(async () => {
    if (reading.current !== null) {
      reading.current.again = true;
      return;
    }
    const flight = (reading.current = { again: false });
    const list = await api.reviews();
    reading.current = null;
    if (flight.again) void refreshList();
    if (list.ok) {
      loaded.current = true;
      if (lastList.current !== null) raise(alertsBetween(lastList.current, list.data), notify.current, openReview);
      lastList.current = list.data;
      setReviews(list.data);
      setListError(null);
      // A refresh runs on every server event, so it clears only the notice it raised itself.
      setNotice((n) => (n?.title === failedTitle("list") ? null : n));
    } else if (loaded.current) setNotice({ title: failedTitle("list"), detail: list.error.message });
    else setListError(list.error.message);
  }, [api, openReview]);

  useEffect(() => void refreshList(), [refreshList]);

  const [update, setUpdate] = useState<AppUpdateState | null>(null);
  // The stream carries only what changed. Each connection reads everything again, since changes may have passed before it.
  useEffect(() => {
    const controller = new AbortController();
    void api.events(
      {
        onReview: (id) => {
          // A review that changed may have changed its row in the list too: its tally, or how many threads it has open.
          void refreshList();
          if (id === current.current) setRevision((r) => r + 1);
        },
        onReviews: () => void refreshList(),
        onUpdate: setUpdate,
        onWorktree: (thread) => setStanding((all) => [...all, worktreeNotice(thread)]),
        onOpen: () => {
          void refreshList();
          setRevision((r) => r + 1);
          void api.update().then((r) => r.ok && setUpdate(r.data));
        },
      },
      controller.signal,
    );
    return () => controller.abort();
  }, [api, refreshList]);
  const updateCall = useCallback(async (call: () => Promise<Result<AppUpdateState>>, failed: "update" | "check" | "download") => {
    const result = await call();
    if (result.ok) setUpdate(result.data);
    else setNotice({ title: failedTitle(failed), detail: result.error.message });
  }, []);
  const footUpdate = {
    state: update,
    onSettings: () => setSettingsOpen(true),
    onCheck: () => void updateCall(api.checkUpdate, "check"),
    onDownload: () => void updateCall(api.downloadUpdate, "download"),
    onInstall: () => void updateCall(api.installUpdate, "update"),
  };

  useEffect(() => {
    if ((settingsOpen || newOpen) && about === null) void api.about().then((r) => r.ok && setAbout(r.data));
  }, [api, settingsOpen, newOpen, about]);
  // Ctrl+, opens Settings, as it does in T3 Code and most desktop apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // A notification needs the OS's leave, asked for once, when the user has them on.
  useEffect(() => {
    if (prefs.settings.notifications !== "off" && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  }, [prefs.settings.notifications]);

  const reinstallSkill = useCallback(async (): Promise<string | null> => {
    const result = await api.installSkill();
    if (!result.ok) {
      setNotice({ title: failedTitle("skill"), detail: result.error.message });
      return null;
    }
    const done = result.data;
    if (done.kind === "current") return "The installed skill already matches this version.";
    return done.backup === null ? "Installed the skill this version ships with." : "Installed the skill this version ships with, and backed up the copy you had changed.";
  }, [api]);

  const bringBack = useCallback(
    async (r: ReviewListing) => {
      const action = { kind: "settle", settled: false } as const;
      const result = await api.act(r.id, action);
      if (!result.ok) return setNotice({ title: failedTitle(action), detail: result.error.message });
      setNotice(null);
      void refreshList();
    },
    [api, refreshList],
  );
  // The open review reads again at once, without waiting for the server's word that it changed.
  const settled = useCallback(
    (id: ReviewId) => {
      // The settle dropped every dive that took words, and a settled review takes no comment, so the words the user left
      // in their chats and boxes are quoted now.
      const words = takeDrafts(id);
      const comments = takeCommentDrafts(id);
      const left = [...words, ...comments];
      if (left.length > 0) setNotice({ title: comments.length > 0 ? SETTLED_TITLE : ENDED_TITLE, detail: left.join("\n") });
      void refreshList();
      if (id === current.current) setRevision((r) => r + 1);
    },
    [refreshList],
  );
  // A deleted review has no page left to show.
  const deleted = useCallback(
    (id: ReviewId) => {
      setNav((at) => (at.kind === "review" && at.id === id ? { kind: "home" } : at));
      void refreshList();
    },
    [refreshList],
  );

  const homePanel = (
    <HomePanel reviews={reviews} failed={listError !== null} current={reviewId} home={nav.kind === "home"} onHome={() => setNav({ kind: "home" })} onReview={openReview} onNew={() => setNewOpen(true)} />
  );
  // Inspecting code borrows the guide's space without changing the user's normal sidebar choice.
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [peek, setPeek] = useState(false);
  const [guidePinned, setGuidePinned] = useState(false);
  const guide = nav.kind === "review" && nav.panel !== "home";
  const autoHidden = guide && inspecting && !guidePinned;
  const inspectionChanged = useCallback((open: boolean) => {
    setInspecting(open);
    setPeek(false);
  }, []);
  const toggleGuidePin = () => {
    setSidebarOpen(true);
    setPeek(false);
    setGuidePinned((p) => !p);
  };
  const sidebar = (panel: ReactNode) => (
    <AppSidebar width={sidebarWidth} limits={sidebarLimits} onWidth={setSidebarWidth} update={footUpdate} guide={guide ? { pinned: guidePinned, toggle: toggleGuidePin } : null}>
      {panel}
    </AppSidebar>
  );
  // A notice's action is taken once, and the notice goes with it.
  const action = notice?.action;
  const noticeAction =
    action === undefined
      ? undefined
      : {
          label: action.label,
          run: () => {
            clearNotice();
            action.run();
          },
        };
  const toast = (standing.length > 0 || notice !== null) && (
    <ToastStack>
      {standing.map((n) => (
        <Toast key={n.title} heading={n.title} message={n.detail} tone={n.tone} onClose={() => setStanding((all) => all.filter((at) => at !== n))} />
      ))}
      {notice !== null && <Toast heading={notice.title} message={notice.detail} tone={notice.tone} action={noticeAction} onClose={clearNotice} />}
    </ToastStack>
  );
  const listing = reviews?.find((r) => r.id === reviewId);

  return (
    <TooltipProvider>
      <SidebarProvider
        open={autoHidden ? peek : sidebarOpen}
        onOpenChange={(open) => {
          if (autoHidden) setPeek(open);
          else {
            setSidebarOpen(open);
            if (!open && guide) setGuidePinned(false);
          }
        }}
        className="h-svh min-h-0 overflow-hidden" style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
        {nav.kind === "home" ? (
          <>
            {sidebar(homePanel)}
            {/* Home carries its own page heading, so the header holds only the window's controls. */}
            <SidebarInset header={<TopBar />}>
              <section className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas" aria-label="All reviews">
                <HomeOverview
                  reviews={reviews}
                  error={listError}
                  onRetry={() => void refreshList()}
                  onReview={openReview}
                  onNew={() => setNewOpen(true)}
                  onSettle={setSettling}
                  onBringBack={(r) => void bringBack(r)}
                  onDelete={setDeleting}
                />
                {toast}
              </section>
            </SidebarInset>
          </>
        ) : (
          <ReviewWorkspace
            key={nav.id}
            api={api}
            reviewId={nav.id}
            title={listing?.title ?? ""}
            revision={revision}
            page={nav.page}
            onPage={(page, replace = false) => setNav((at) => toPage(at, nav.id, page, replace))}
            onBack={nav.back.length === 0 ? null : () => setNav((at) => backPage(at, nav.id))}
            sidebar={sidebar}
            onInspection={inspectionChanged}
            homePanel={nav.panel === "home" ? homePanel : null}
            onHome={() => setNav({ ...nav, panel: "home" })}
            onSettle={setSettling}
            onDelete={setDeleting}
            prefs={prefs}
            savePrefs={savePrefs}
            showNotice={showNotice}
            clearNotice={clearNotice}
            toast={toast}
          />
        )}
        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          prefs={prefs}
          save={savePrefs}
          about={about}
          onSkill={reinstallSkill}
          update={update}
          onCheck={footUpdate.onCheck}
          onDownload={footUpdate.onDownload}
          onInstall={footUpdate.onInstall}
        />
        <SettleDialog api={api} review={settling} onClose={() => setSettling(null)} onSettled={settled} />
        <DeleteDialog api={api} review={deleting} onClose={() => setDeleting(null)} onDeleted={deleted} />
        <NewReviewDialog
          privateRuntime={about?.privateRuntime === true}
          api={api}
          open={newOpen}
          onOpenChange={setNewOpen}
          onStarted={(id) => {
            void refreshList();
            openReview(id);
          }}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
}
