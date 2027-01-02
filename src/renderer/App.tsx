import { ReadingPreferences } from "./document/Preferences";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Toast, ToastStack } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AppAbout } from "../core/about";
import type { HomeReviews, V1Review } from "../core/home";
import type { AppUpdateState } from "../core/appUpdate";
import { applyPrefs, NO_PREFS, type AppSettings, type UiPrefs, type UiPrefsPatch } from "../core/prefs";
import type { Result, ReviewId, ReviewListing, ReviewSummary } from "../core/types";
import { answered, type Api } from "./api";
import { paintAppearance } from "./appearance/applyReviewTheme";
import { chosenTheme, nativeThemeSource, selectedPair } from "../core/appearance/themeChoice";
import { SETTLED_TITLE, takeCommentDrafts } from "./chainDrafts";
import { confirming, made, NO_ANSWER, notMade, onDesktopClose, useUnsaved } from "./closing";
import { ENDED_TITLE, takeDrafts } from "./diveDrafts";
import { Projects } from "./Projects";
import { HomeOverview } from "./Home";
import { useWiderThan, useWindowWidth } from "./hooks/use-mobile";
import { clampWidth, type PaneLimits } from "./hooks/use-pane-width";
import { ModelPreferences } from "./planning/ModelPicker";
import { providerCache } from "./planning/providerCache";
import { NewReviewDialog } from "./NewReview";
import { answerNotice, failedTitle, madeNotice, privateNotice, worktreeNotice, type Notice } from "./notice";
import { alertsBetween, raise } from "./notify";
import { WindowControls } from "./navigation/Controls";
import { resumeDrafts } from "./navigation/drafts";
import type { Target } from "./navigation/notifications";
import { previous, readGuide, readRoute, visit, type Route } from "./navigation/state";
import { navigationStore, type ReviewMemory } from "./navigation/storage";
import { useNotifications } from "./navigation/useNotifications";
import { useWindowShortcuts } from "./navigation/useWindowShortcuts";
import type { SidebarTab } from "./ReviewSidebar";
import { ReviewWorkspace } from "./ReviewWorkspace";
import { SettingsDialog, type SettingsPage } from "./Settings";
import { phoneAccess } from "./phones/access";
import { DeleteDialog, SettleDialog } from "./SettleReview";
import { AppSidebar } from "./Sidebar";
import { Mark } from "./Mark";
import { WindowBar } from "./TopBar";
import { find, listen } from "./panes/windows";
import { OpenReviewEvents } from "./workspace/openReviewEvents";
import { reviewOutcomes } from "./workspace/outcomes";

/** Below 1280 px the sidebar starts narrower, so an item keeps room beside the panel. */
const SIDEBAR_WIDE: PaneLimits = { fallback: 296, min: 220, max: 440 };
const SIDEBAR_NARROW: PaneLimits = { ...SIDEBAR_WIDE, fallback: 248 };

/**
 * Home and each review are separate destinations.
 * `back` is the window's own history of the review's pages, oldest first, which Back steps through.
 */
type Open = {
  kind: "review";
  id: ReviewId;
  memory: ReviewMemory;
  route: Route;
  guide: ReturnType<typeof readGuide>;
  tab: SidebarTab;
  jump?: Target;
  // A notification in another review is a detour in this window only. Never put a
  // different review's address into the saved history of the one it interrupted.
  from?: {
    id: ReviewId | null; stop: Route["back"][number]; returnToTests?: boolean;
    passages: unknown; chapterPlaces: unknown;
  };
};
type Nav = { kind: "home" } | Open;

function resume(memory: ReviewMemory): Open {
  const { id, fields } = memory;
  return {
    kind: "review", id, memory,
    guide: readGuide(fields), tab: fields.tab === "files" ? "files" : "items", route: readRoute(fields),
  };
}

/** The settings that hold what the user wrote: guidance for the models, what they said about their reading, and their themes. */
const WRITTEN: readonly (keyof AppSettings)[] = ["modelGuidance", "insights", "savedThemes", "customTheme"];

/**
 * Has a close wait for a save of what the user wrote in Settings, and ask about one that failed. A width, a fold or a
 * plain choice is not counted: nobody is asked about one. A setting is stored whole, so a later save of the same one
 * answers for this, and each is counted by itself, since a later save may carry only one of two written together.
 */
export function countWritten(patch: UiPrefsPatch, sent: Promise<Result<UiPrefs>>) {
  const written = WRITTEN.filter((name) => patch.settings?.[name] !== undefined);
  if (written.length === 0) return;
  // Most settings show nothing when their save is refused, and the editor that held the words has closed by then.
  // So the user has seen a refusal no more than a missing answer, and it counts like one. A save the server made and
  // could not answer with was made.
  const counted = sent.then((result): Result<UiPrefs> => (made(result) ? result : NO_ANSWER));
  for (const name of written) void confirming("prefs " + name, counted);
}

/** The window waits for the stored layout before its first paint, so a remembered width never jumps into place. */
export function App({ api }: { api: Api }) {
  useWindowShortcuts();
  const [prefs, setPrefs] = useState<UiPrefs | null>(null);
  /** What the user changed before the saved settings had come, which is newer than them. Null once they have. */
  const early = useRef<UiPrefsPatch[] | null>([]);
  useEffect(() => {
    let live = true;
    void answered(() => api.prefs(), () => live, () => setPrefs(NO_PREFS)).then((saved) => {
      if (saved === null) return;
      setPrefs((early.current ?? []).reduce(applyPrefs, saved));
      early.current = null;
    });
    return () => { live = false; };
  }, [api]);
  // One save goes at a time, in the order the user made them. Two that crossed on the way could leave the older list of folds stored.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const savePrefs = useCallback(
    (patch: UiPrefsPatch) => {
      const apply = () => setPrefs((p) => applyPrefs(p ?? NO_PREFS, patch));
      const remember = patch.settings?.insights !== undefined;
      if (!remember) {
        early.current?.push(patch);
        apply();
      }
      const submitted = remember ? { ...patch, previousInsights: prefs?.settings.insights ?? [] } : patch;
      const sent = saving.current.then(() => api.setPrefs(submitted));
      // Counted from here and not from its turn behind the save before it.
      countWritten(patch, sent);
      const saved = sent.then(async result => {
        if (remember && !result.ok) {
          const latest = await api.prefs();
          if (latest.ok) setPrefs(p => applyPrefs(p ?? NO_PREFS, { settings: { insights: latest.data.settings.insights ?? [] } }));
        }
        if (remember && result.ok) setPrefs(p => applyPrefs(p ?? NO_PREFS, { settings: { insights: result.data.settings.insights ?? [] } }));
        return made(result);
      }, () => false);
      saving.current = saved;
      return saved;
    },
    [api, prefs?.settings.insights],
  );
  const textSize = prefs?.settings.textSize;
  useLayoutEffect(() => {
    document.documentElement.dataset.textSize = textSize ?? "standard";
  }, [textSize]);
  return prefs === null ? null : (
    <ModelPreferences.Provider value={{ settings: prefs.settings, saveFavorites: (favoriteModels) => savePrefs({ settings: { favoriteModels } }) }}>
      <ReadingPreferences.Provider value={{ settings: prefs.settings, save: settings => savePrefs({ settings }) }}>
        <Window api={api} prefs={prefs} savePrefs={savePrefs} />
      </ReadingPreferences.Provider>
    </ModelPreferences.Provider>
  );
}

function Window({ api, prefs, savePrefs }: { api: Api; prefs: UiPrefs; savePrefs: (patch: UiPrefsPatch) => void }) {
  const [overview, setOverview] = useState<HomeReviews | null>(null);
  const reviews = overview?.reviews ?? null;
  const [listError, setListError] = useState<string | null>(null);
  const [nav, setNav] = useState<Nav>({ kind: "home" });
  const [revision, setRevision] = useState(0);
  const [marksTurn, setMarksTurn] = useState(0);
  const [positionsTurn, setPositionsTurn] = useState(0);
  const [rawNotice, setNotice] = useState<Notice | null>(null);
  /** The notices that stand until they are closed, apart from `notice`, so neither a success nor a later notice takes them. */
  const [standing, setStanding] = useState<readonly Notice[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("appearance");
  const [pauseCss, setPauseCss] = useState(false);
  const light = chosenTheme(prefs.settings, "light");
  const dark = chosenTheme(prefs.settings, "dark");
  const mode = nativeThemeSource(prefs.settings);
  useLayoutEffect(() => paintAppearance(light, dark, mode, pauseCss), [light, dark, mode, pauseCss]);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [newSource, setNewSource] = useState<string | V1Review>("");
  const legacy = typeof newSource === "string" ? undefined : newSource;
  const [newOpen, setNewOpen] = useState(false);
  /** The review each confirm dialog is asking about, from a card or from the open review. */
  const [settling, setSettling] = useState<ReviewSummary | null>(null);
  const [deleting, setDeleting] = useState<ReviewSummary | null>(null);
  const [about, setAbout] = useState<AppAbout | null>(null);

  const sidebarLimits = useWiderThan(1280) ? SIDEBAR_WIDE : SIDEBAR_NARROW;
  const [homeQuery, setHomeQuery] = useState("");
  const [archiveOpen, setArchiveOpen] = useState(false);

  // A failure stays until the user closes it or the next call they make succeeds; a success says what it did and goes, and so
  // does any notice that says how long it shows.
  const clearNotice = useCallback(() => setNotice(null), []);
  // A write may clear only the notice visible when the caller started it.
  // This also protects notices posted by App itself, such as unsent words on settlement.
  const clearAfterSuccess = useCallback(() => setNotice(at => at === rawNotice ? null : at), [rawNotice]);
  const clearReceipt = useCallback((id: ReviewId) => setNotice(n => n?.review === id ? null : n), []);
  const showNotice = useCallback((next: Notice) => setNotice(next), []);
  useUnsaved(standing.some((n) => n.unsaved === true));
  useEffect(() => {
    const ms = rawNotice?.ms ?? (rawNotice?.tone === "success" ? 5000 : null);
    if (ms === null) return;
    const timer = setTimeout(() => setNotice((at) => (at === rawNotice ? null : at)), ms);
    return () => clearTimeout(timer);
  }, [rawNotice]);

  const reviewId = nav.kind === "review" ? nav.id : null;
  // A failure that waits there is one the user hasn't seen, and it goes with the page.
  const [outcomes] = useState(reviewOutcomes);
  const [openEvents] = useState(() => new OpenReviewEvents((what) => (what === "review" ? setRevision : setMarksTurn)((n) => n + 1)));
  useEffect(() => () => openEvents.stop(), [openEvents]);
  useEffect(() => onDesktopClose(async () => outcomes.seen()), [outcomes]);
  const activeReview = useRef<ReviewId | null>(null);
  useLayoutEffect(() => {
    activeReview.current = reviewId;
    const waiting = reviewId ? outcomes.take(reviewId) : undefined;
    setNotice(current => waiting ?? (current?.review && current.review !== reviewId ? null : current));
  }, [reviewId, outcomes]);
  const workspaceNotice = useCallback((notice: Notice) => {
    if (notice.review && notice.review !== activeReview.current) return outcomes.keep(notice.review, notice);
    setNotice(notice);
  }, [outcomes]);
  const current = useRef<ReviewId | null>(null);
  current.current = reviewId;
  const loaded = useRef(false);
  const [store] = useState(() => navigationStore(api, () => {
    showNotice({ title: "Couldn’t save your place", detail: "Your changes are still in this window. Reconnect to save them." });
  }));
  const news = useNotifications(api, store, reviews, reviewId);
  const ticket = useRef(0);
  // Starting a review replaces the dialog opener. The route may mount before or after
  // the closing animation. Only this navigation ticket may focus the new review.
  const started = useRef<{ id: ReviewId; ticket: number } | null>(null);
  const startDestination = useCallback(() => {
    const pending = started.current;
    if (!pending) return true;
    if (pending.ticket !== ticket.current || current.current !== pending.id) return false;
    const page = find("[data-review-page]");
    if (!page) return false;
    started.current = null;
    return page.querySelector<HTMLElement>("[data-page-scroll]") ?? page;
  }, []);
  useLayoutEffect(() => {
    if (document.querySelector("[data-new-review-dialog]")) return;
    const page = startDestination();
    if (typeof page !== "boolean") page.focus({ preventScroll: true });
  }, [reviewId, startDestination]);
  useLayoutEffect(() => {
    if (newOpen) started.current = null;
  }, [newOpen]);
  const home = useCallback(() => {
    ticket.current++;
    setNav({ kind: "home" });
  }, []);
  const openReview = useCallback((id: ReviewId, target?: Target, resumeTests = false) => {
    const asked = ++ticket.current;
    void store.load(id).then((memory) => {
      if (ticket.current !== asked) return;
      const pending = resumeDrafts(memory);
      if (pending) {
        setStanding((all) => [...all, { title: "Learn closed before the conversation started", detail: pending, unsaved: true }]);
        memory.patch({ startingDive: null });
      }
      const top = find("[data-page-scroll]")?.scrollTop;
      setNav((at) => {
        const same = at.kind === "review" && at.id === id;
        const next = same ? at : resume(memory);
        // A return reuses the saved page, tabs and history. It must not add
        // another visit, or Back would lead straight to the blocking writer.
        if (!target) return resumeTests
          ? { ...next, jump: { page: next.route.page, verify: "tests" as const } }
          : next;
        const route = visit(next.route, target.page, false, same ? top : undefined, true);
        const from = same ? at.from : {
          // Jumping to an exact reply scrolls the article itself. Restore the
          // saved reading places too when Back ends this cross-review visit.
          passages: memory.fields.passages, chapterPlaces: memory.fields.chapterPlaces,
          id: at.kind === "home" ? null : at.id, stop: route.back.at(-1)!, returnToTests: target.returnToTests,
        };
        return { ...next, route, jump: { ...target }, from };
      });
    }, () => {
      if (asked === ticket.current) showNotice({
        title: "Couldn’t restore the review", detail: "Your saved place hasn’t changed.",
        action: { label: "Try again", run: () => openReview(id, target, resumeTests) },
      });
    });
  }, [store, showNotice]);
  const updateRoute = useCallback((change: (route: Route) => Route, reveal = false) => {
    if (reveal) ticket.current++;
    setNav((at) => {
      if (at.kind !== "review" || at.id !== reviewId) return at;
      const route = change(at.route);
      if (route === at.route && !reveal) return at;
      const guide = at.guide.peek && at.route.tabs.open.length && !route.tabs.open.length ? { ...at.guide, peek: false } : at.guide;
      return { ...at, route, guide, ...(reveal && { jump: undefined }) };
    });
  }, [reviewId]);
  const returning = nav.kind === "review" && nav.from &&
    (nav.route.back.at(-1) === nav.from.stop || !nav.route.back.includes(nav.from.stop)) ? nav.from : undefined;
  const back = () => {
    if (nav.kind !== "review") return;
    if (returning) {
      // The target review should resume at its own place next time, too.
      if (nav.route.back.at(-1) === returning.stop) {
        const { page, tabs, back } = previous(nav.route);
        nav.memory.patch({
          page, tabs, back,
          ...(nav.memory.fields.passages !== returning.passages && { passages: returning.passages ?? [] }),
          ...(nav.memory.fields.chapterPlaces !== returning.chapterPlaces && { chapterPlaces: returning.chapterPlaces ?? [] }),
        });
      }
      if (returning.id === null || !reviews?.some((r) => r.id === returning.id)) home();
      else openReview(returning.id, undefined, returning.returnToTests);
    } else updateRoute(previous, true);
  };

  // Hydration is a read. Only persist fields the user changed, so opening a cached
  // review cannot write a stale copy of an untouched field over a newer one.
  const rendered = useRef<Open | null>(null);
  useLayoutEffect(() => {
    const before = rendered.current;
    rendered.current = nav.kind === "review" ? nav : null;
    if (nav.kind !== "review") {
      if (!before) return;
      // Finish and the review header disappear together. Once the dialog has
      // released focus, return to the same review in the list.
      const frame = requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const card = document.querySelector<HTMLElement>(`[data-review-card="${CSS.escape(before.id)}"] [data-card-open]`);
        const target = card ?? document.querySelector<HTMLElement>("[data-home] :is([data-new-review]:enabled, [data-home-retry])");
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "nearest" });
      });
      return () => cancelAnimationFrame(frame);
    }
    const { page, back, tabs } = nav.route;
    if (!before || before.id !== nav.id) {
      if (nav.jump) nav.memory.patch({ page, back });
      return;
    }
    nav.memory.patch({
      ...(before.route.page !== page && { page }),
      ...(before.route.back !== back && { back }),
      ...(before.route.tabs !== tabs && { tabs }),
      ...(before.guide !== nav.guide && { guide: nav.guide }),
      ...(before.tab !== nav.tab && { tab: nav.tab }),
    });
  }, [nav]);
  useEffect(() => {
    const detach = onDesktopClose(() => store.drain());
    const flush = () => store.flush(true);
    const visibility = () => { if (document.hidden) flush(); };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      detach();
      window.removeEventListener("beforeunload", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visibility);
      ticket.current++;
      flush();
      store.close();
    };
  }, [store]);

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
    const list = await api.home();
    reading.current = null;
    if (flight.again) void refreshList();
    if (list.ok) {
      const { reviews } = list.data;
      loaded.current = true;
      if (lastList.current !== null) {
        raise(alertsBetween(lastList.current, reviews), notify.current, (id) => openReview(id, { page: { kind: "overview" }, status: true }));
        const remaining = new Set(reviews.map((r) => r.id));
        for (const row of lastList.current) {
          if (remaining.has(row.id)) continue;
          outcomes.forget(row.id);
          store.forget(row.id);
          if (row.id === current.current) home();
        }
      }
      lastList.current = reviews;
      setOverview(list.data);
      setListError(null);
      // A refresh runs on every server event, so it clears only the notice it raised itself.
      setNotice((n) => (n?.title === failedTitle("list") ? null : n));
    } else if (loaded.current) setNotice({ title: failedTitle("list"), detail: list.error.message });
    else setListError(list.error.message);
  }, [api, openReview, store, home]);

  useEffect(() => void refreshList(), [refreshList]);

  const { changed } = news;
  const [update, setUpdate] = useState<AppUpdateState | null>(null);
  const phones = useMemo(() => {
    const { devices, deviceCommand } = api;
    return devices && deviceCommand ? phoneAccess({ devices, deviceCommand }) : undefined;
  }, [api]);
  // After events were missed: the list, the open review with its marks, where it is being read, and what the other
  // live reviews have to notify of.
  const readAll = useCallback(() => {
    void refreshList();
    phones?.heard();
    if (current.current !== null) openEvents.heard(null);
    setPositionsTurn((t) => t + 1);
    for (const row of lastList.current ?? []) if (row.settledAt === null) changed(row.id);
  }, [refreshList, changed, openEvents, phones]);
  // The stream carries only what changed, and sends again what a dropped connection missed.
  useEffect(() => {
    const controller = new AbortController();
    void api.events(
      {
        onReview: (id, only) => {
          if (only === "marks") {
            // The list shows nothing of the marks, and neither do the notifications.
            if (id === current.current) openEvents.heard(only);
            return;
          }
          // A review that changed may have changed its row in the list too: its tally, or how many threads it has open.
          void refreshList();
          changed(id);
          if (id === current.current) openEvents.heard(only);
        },
        onPosition: (id) => {
          if (id === current.current) setPositionsTurn((t) => t + 1);
        },
        onReviews: () => void refreshList(),
        onUpdate: setUpdate,
        onWorktree: (thread) => setStanding((all) => [...all, worktreeNotice(thread)]),
        onDevices: () => phones?.heard(),
        onOpen: (resumed) => {
          store.flush();
          void api.update().then((r) => r.ok && setUpdate(r.data));
          // The list is read each time: what it shows of git is not announced for a review that nobody has open.
          if (resumed) {
            void refreshList();
            // The stream never sends a `devices` event again, so one may have been missed.
            phones?.heard();
          } else readAll();
        },
        onReset: readAll,
      },
      controller.signal,
    );
    return () => controller.abort();
  }, [api, refreshList, changed, store, openEvents, readAll, phones]);
  const updateCall = useCallback(async (call: () => Promise<Result<AppUpdateState>>, failed: "update" | "check" | "download") => {
    const result = await call();
    if (result.ok) setUpdate(result.data);
    else setNotice({ title: failedTitle(failed), detail: result.error.message });
  }, []);
  const updateActions = {
    state: update,
    openSettings: () => {
      setSettingsPage("updates");
      setSettingsOpen(true);
    },
    check: () => void updateCall(api.checkUpdate, "check"),
    download: () => void updateCall(api.downloadUpdate, "download"),
    install: () => void updateCall(api.installUpdate, "update"),
  };

  useEffect(() => {
    if (about === null) void api.about().then((r) => r.ok && setAbout(r.data));
  }, [api, settingsOpen, newOpen, about]);
  // Ctrl+, opens Settings, as it does in T3 Code and most desktop apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.defaultPrevented || e.repeat || e.isComposing) return;
      const appearance = e.altKey && e.code === "KeyA";
      if (!appearance && (e.shiftKey || e.altKey || e.key !== ",")) return;
      e.preventDefault();
      if (appearance && e.shiftKey) {
        const next = { system: "light", light: "dark", dark: "system" } as const;
        savePrefs({ settings: { theme: next[mode], themePair: selectedPair(prefs.settings) } });
        return;
      }
      if (appearance) {
        setPauseCss(true);
        setSettingsPage("appearance");
      }
      if (appearance || !find("[data-sheet-context]")) setSettingsOpen(true);
    };
    return listen("document", "keydown", onKey);
  }, [mode, prefs.settings, savePrefs]);
  // A notification needs the OS's leave, asked for once, when the user has them on.
  useEffect(() => {
    if (prefs.settings.notifications !== "off" && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  }, [prefs.settings.notifications]);

  const bringBack = useCallback(
    async (r: ReviewListing) => {
      const action = { kind: "settle", settled: false } as const;
      const result = await api.act(r.id, action);
      if (result.ok) setNotice(null);
      else {
        setNotice(answerNotice(action, result.error));
        // Brought back all the same when the answer says so, and the list shows it.
        if (result.error.code !== "applied") return;
      }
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
      // Standing, since the next notice would take the only copy with it.
      if (left.length > 0) setStanding((all) => [...all, { title: comments.length > 0 ? SETTLED_TITLE : ENDED_TITLE, detail: left.join("\n"), unsaved: true }]);
      void refreshList();
      if (id === current.current) setRevision((r) => r + 1);
    },
    [refreshList],
  );
  // A deleted review has no page left to show.
  const deleted = useCallback(
    (id: ReviewId) => {
      outcomes.forget(id);
      store.forget(id);
      setNav((at) => (at.kind === "review" && at.id === id ? { kind: "home" } : at));
      void refreshList();
    },
    [refreshList, store],
  );

  // An unpinned guide yields its space only when that makes another pane fit.
  const guide = nav.kind === "review" ? nav.guide : null;
  const sidebarWidth = clampWidth(guide?.width ?? prefs.panes.sidebar ?? sidebarLimits.fallback, sidebarLimits);
  const [paneMinimum, setPaneMinimum] = useState<number | null>(null);
  const width = useWindowWidth();
  const overlay = prefs.settings.sidebarMode === "overlay";
  const temporary = overlay || (!!guide && !guide.pinned && paneMinimum !== null && paneMinimum > 0
    && width >= paneMinimum && width - sidebarWidth < paneMinimum);
  const autoHidden = temporary || (paneMinimum === null && guide && !guide.pinned && nav.kind === "review" && nav.tab === "items" && nav.route.tabs.open.length > 0);
  const sidebarVisible = !guide ? false : autoHidden ? guide.peek : guide.open;
  const setGuide = (patch: Partial<Open["guide"]>) => {
    setNav((at) => at.kind === "review" && at.id === reviewId ? { ...at, guide: { ...at.guide, ...patch } } : at);
  };
  const toggleGuidePin = () => setGuide({ open: true, peek: false, pinned: !guide?.pinned });
  const sidebar = (panel: ReactNode) => (
    <AppSidebar overlay={overlay} width={sidebarWidth} limits={sidebarLimits} onWidth={(width) => setGuide({ width })} guide={{ pinned: !!guide?.pinned, toggle: toggleGuidePin }}>
      {panel}
    </AppSidebar>
  );
  useEffect(() => {
    if (api.models) return providerCache(api.models).start();
  }, [api.models]);
  const localNotice = rawNotice?.review && rawNotice.review !== reviewId ? null : rawNotice;
  const notice = localNotice ? privateNotice(localNotice) : localNotice;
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
    <ToastStack
      notice={localNotice}
      current={notice !== null && (
        <Toast heading={notice.title} message={notice.detail} tone={notice.tone} action={noticeAction} onClose={clearNotice} />
      )}
    >
      {standing.map((n) => {
        const copy = privateNotice(n);
        return <Toast key={n.title + "\n" + n.detail} heading={copy.title} message={copy.detail} tone={copy.tone} onClose={() => setStanding((all) => all.filter((at) => at !== n))} />;
      })}
    </ToastStack>
  );
  const listing = reviews?.find((r) => r.id === reviewId);

  return (
    <TooltipProvider>
      <WindowControls.Provider value={{ current: reviewId, reviews, onHome: home, onSettings: () => setSettingsOpen(true), onReview: openReview, news, updates: updateActions }}>
        {nav.kind === "home" ? (
          <div className="flex h-svh flex-col overflow-hidden bg-canvas px-2">
            <WindowBar>
              <div className="flex items-center gap-2 pl-2 text-sm font-semibold" data-window-start>
                <Mark size={20} /> revdoc
              </div>
            </WindowBar>
            <main className="relative flex min-h-0 flex-1 flex-col">
              <HomeOverview
                query={homeQuery}
                onQuery={setHomeQuery}
                archiveOpen={archiveOpen}
                onArchiveOpen={setArchiveOpen}

                reviews={reviews}
                error={listError}
                onRetry={() => void refreshList()}
                onReview={openReview}
                onNew={() => { setNewSource(""); setNewOpen(true); }}
                legacy={overview?.legacy && {
                  ...overview.legacy,
                  regenerate: review => { setNewSource(review); setNewOpen(true); },
                  settle: async id => {
                    const result = await api.settleV1(id);
                    const refused = notMade(result);
                    if (refused) return setNotice({ title: "Couldn’t settle the v1 review", detail: refused.message });
                    if (!result.ok) setNotice(madeNotice(result.error));
                    void refreshList();
                  },
                }}
                onProjects={() => setProjectsOpen(true)}
                onSettle={setSettling}
                onBringBack={(r) => void bringBack(r)}
                onDelete={setDeleting}
              />
              {toast}
            </main>
          </div>
        ) : (
          <SidebarProvider
            key={nav.id}
            data-sidebar-mode={overlay ? "overlay" : "docked"}
            defaultOpen={false}
            open={overlay ? undefined : sidebarVisible}
            temporary={temporary}
            onOpenChange={overlay ? undefined : (open) => {
              if (autoHidden) setGuide({ peek: open });
              else setGuide({ open, pinned: open && nav.guide.pinned });
            }}
            className="h-svh min-h-0 overflow-hidden" style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
            <ReviewWorkspace
              api={api}
              reviewId={nav.id}
              title={listing?.title ?? ""}
              revision={revision}
              marksTurn={marksTurn}
              positionsTurn={positionsTurn}
              memory={nav.memory}
              route={nav.route}
              onRoute={updateRoute}
              jump={nav.jump}
              receive={news.receive}
              tab={nav.tab}
              onTab={(tab) => setNav((at) => at.kind === "review" && at.id === nav.id ? { ...at, tab, guide: temporary ? at.guide : { ...at.guide, peek: false } } : at)}
              onBack={nav.route.back.length || nav.from ? back : null}
              sidebar={sidebar}
              onPaneMinimum={setPaneMinimum}
              onSettle={setSettling}
              onDelete={setDeleting}
              prefs={prefs}
              showNotice={workspaceNotice}
              clearNotice={clearAfterSuccess}
              clearReceipt={clearReceipt}
              toast={toast}
            />
          </SidebarProvider>
        )}
        <SettingsDialog
          open={settingsOpen}
          cssPaused={pauseCss && !!(light?.css || dark?.css)}
          pageId={settingsPage}
          setPageId={setSettingsPage}
          readModels={api.models}
          onOpenChange={open => { setSettingsOpen(open); if (!open) setPauseCss(false); }}
          prefs={prefs}
          save={savePrefs}
          about={about}
          updates={updateActions}
          phones={phones}
        />
        <SettleDialog api={api} review={settling} onClose={() => setSettling(null)} onSettled={settled} showNotice={showNotice} />
        <DeleteDialog api={api} review={deleting} onClose={() => setDeleting(null)} onDeleted={deleted} showNotice={showNotice} />
        {projectsOpen && <Projects api={api} reviews={reviews ?? []} close={() => setProjectsOpen(false)} showNotice={showNotice}
          create={path => { setProjectsOpen(false); setNewSource(path); setNewOpen(true); }}
          launch={id => { setProjectsOpen(false); openReview(id, { page: { kind: "overview" }, verify: "application" }); }}
        />}
        <NewReviewDialog key={typeof newSource === "string" ? newSource : newSource.id}
          initialPath={typeof newSource === "string" ? newSource : newSource.path}
          legacy={legacy}
          reviews={reviews ?? []}

          api={api}
          open={newOpen}
          finalFocus={startDestination}
          onOpenChange={open => {
            setNewOpen(open);
            if (!open && legacy) setNewSource("");
          }}
          showNotice={showNotice}
          onStarted={(id) => {
            setHomeQuery("");
            void refreshList();
            // Started all the same when the answer names no review. The list shows it.
            if (id === null) return;
            openReview(id);
            started.current = { id, ticket: ticket.current };
          }}
        />
      </WindowControls.Provider>
    </TooltipProvider>
  );
}
