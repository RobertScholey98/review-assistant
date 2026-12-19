import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSidebar } from "@/components/ui/sidebar";
import { type UiPrefs } from "../../core/prefs";
import { type ItemId, type ReviewView } from "../../core/types";
import { PANE_FRAME } from "../../core/panes/window";
import { type BrowserRequest } from "../browser/BrowserPane";
import { browserHost } from "../browser/host";
import { type ChatHandle } from "../chat/context";
import { paneNames, usePanels, type Pane } from "../chat/panes";
import { MAIN, USUAL, windowOf } from "./arrangement";
import { paneIn, usePaneSlots } from "./PaneRow";
import { useOnScreen, usePaneWindows, useSettled } from "./usePaneWindows";
import { mainWindow, raise, windowOfNode } from "./windows";
import { clampWidth, usePaneWidth, type PaneLimits } from "../hooks/use-pane-width";
import { watchComposer } from "../navigation/drafts";
import type { Target } from "../navigation/notifications";
import { type Route } from "../navigation/state";
import type { ReviewMemory } from "../navigation/storage";
import { defaultViewerWidth } from "../chapter/reading";
import { type ViewerState } from "../Viewer";

/** What a pane window draws beside its panes, left and right, and how far a new one stands from the pane it came from. */
export const FRAME = 2 * PANE_FRAME.side;
const VIEWER: PaneLimits = { fallback: 640, min: 360, max: 1600 };
/** The least the page keeps beside the panel, so an item is still readable with a diff open. */
const PAGE_MIN = 400;


type Options = {
  memory: ReviewMemory;
  view: ReviewView | null;
  route: Route;
  itemId: ItemId | null;
  checkpoint: boolean;
  viewer: ViewerState | null;
  jump?: Target;
  prefs: UiPrefs;
  sheetAt: string | null;
  onPaneMinimum: (width: number | null) => void;
};

/** Pane visibility and measurements are per window. The review retains the saved layout. */
export function useWorkspacePanes({ memory, view, route, itemId, checkpoint, viewer, jump, prefs, sheetAt, onPaneMinimum }: Options) {
  const { page } = route;
  const { open: guideOpen, temporary } = useSidebar();
  const [sourceOnly, setSourceOnly] = useState(() => memory.fields.sourceOnly === true);
  // A notification can briefly reveal a passage beside a maximised file. Back
  // restores the file's layout unless the reviewer explicitly changes it here.
  const [layoutChoice, setLayoutChoice] = useState<Target | undefined>();
  const revealPassage = jump && jump !== layoutChoice && (jump.chain || jump.page.kind !== "overview");
  const workspace = !!(view != null) && page.kind !== "comments" && !checkpoint;
  const chatRef = useRef<ChatHandle>(null);
  const [chatEnabled, enableChat] = useState(() => memory.fields.chatOpen === true);
  const chatOpen = workspace && chatEnabled;
  // The Browser pane exists where Electron can host a page. In a plain browser a page link opens a tab, as before.
  const canBrowse = useMemo(() => browserHost() !== null, []);
  const [browserEnabled, enableBrowser] = useState(() => memory.fields.browserOpen === true);
  const [browserRequest, askBrowser] = useState<BrowserRequest | null>(null);
  const browserOpen = workspace && canBrowse && browserEnabled;
  const slots = usePaneSlots();
  /** Set by the Browser pane, to keep its pages' histories as it leaves a window. */
  const leavePages = useRef<((hidden: boolean) => void) | null>(null);
  const paneWindows = usePaneWindows(memory, leavePages);
  const { windows, live, rowOf, go: sendPane } = paneWindows;
  // Review can make way for the panes beside it, but never leave its window with nothing in it.
  const beside = (workspace ? windowOf(windows, "review").id === MAIN ? windows[0].panes : paneNames : paneNames)
    .some(pane => pane === "diff" ? !!viewer : pane === "chat" ? chatOpen : pane === "browser" && browserOpen);
  const maximised = sourceOnly && beside && !revealPassage;
  const open = { review: !maximised, diff: !!viewer, chat: chatOpen, browser: browserOpen };
  useOnScreen(paneWindows, workspace, open);
  const [, updateSeen] = useState(0);
  const seenField = "chatSeen/" + JSON.stringify(itemId);
  const recent = view?.chats?.find(c => c.item === itemId)?.turns.at(-1);
  const answered = recent?.answer ? recent.key : undefined;
  const maximise = useCallback((value: boolean) => {
    setSourceOnly(value);
    setLayoutChoice(jump);
    memory.patch({ sourceOnly: value });
  }, [memory, jump]);
  useEffect(() => {
    if (view && !beside && sourceOnly && (viewer || !route.tabs.open.length)) maximise(false);
  }, [view, viewer, beside, sourceOnly, maximise, route.tabs.open.length]);
  const row = useRef<HTMLDivElement>(null);
  /** The width of each window's row, and which of its panes shows where there is only room for one. */
  const [rooms, setRooms] = useState<Readonly<Record<string, number>>>({});
  const [turns, setTurns] = useState<Readonly<Record<string, number>>>({});
  const onRoom = useCallback((id: string, room: number) => setRooms(all => all[id] === room ? all : { ...all, [id]: room }), []);
  const onTurn = useCallback((id: string, turn: number) => setTurns(all => (all[id] ?? 0) === turn ? all : { ...all, [id]: turn }), []);
  useLayoutEffect(() => {
    if (itemId) return watchComposer(Object.values(slots), memory, itemId);
  }, [memory, itemId, slots]);
  useLayoutEffect(() => {
    const el = row.current;
    // The code viewer keeps its layout while the dialog borrows its space.
    if (el === null || sheetAt === MAIN) return;
    const read = () => onRoom(MAIN, el.clientWidth);
    // A guide toggle changes the available width in this very commit.
    // Measure before paint instead of waiting for the next resize delivery.
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [guideOpen, temporary, sheetAt, onRoom]);
  const layoutOf = usePanels(memory);
  // Messages and a checkpoint are one page with perhaps a file beside it, in that order wherever the panes stand.
  const desks = (workspace ? windows : USUAL).map(({ id, panes: order, bounds }) => {
    const opened = live.find(window => window.id === id);
    // A window on its way has no row to measure yet, but its width is known.
    const room = id !== MAIN && !opened && bounds ? bounds.width - FRAME : rooms[id] ?? 0;
    const panels = layoutOf(room, order.filter(p => open[p]));
    const wrap = workspace && room > 0 && panels.wrap && sheetAt !== id;
    return { id, order, room, panels, wrap, window: id === MAIN ? mainWindow : opened, current: wrap ? Math.max(0, Math.min(turns[id] ?? 0, panels.panes.length - 1)) : 0 };
  });
  const [mainDesk] = desks as [typeof desks[number]];
  const { room, panels, wrap } = mainDesk;
  const deskOf = (pane: Pane) => desks.find(desk => desk.order.includes(pane)) ?? mainDesk;
  const reviewDesk = deskOf("review");
  const sizing = { ...VIEWER, fallback: clampWidth(defaultViewerWidth(room), VIEWER) };
  const [viewerWidth, setViewerWidth] = usePaneWidth(prefs.panes.viewer, sizing, (viewerWidth) => memory.patch({ viewerWidth }));
  // Reserve room for the workspace frame as well as the open panes.
  const paneMinimum = !(view != null) ? null : workspace && panels.panes.length > 1 ? panels.minimum + 24 : 0;
  useLayoutEffect(() => onPaneMinimum(paneMinimum), [onPaneMinimum, paneMinimum]);
  // The visible slot can hold a different pane after a toggle, even
  // when the scroller stays at the same horizontal offset.
  const readSlot = useCallback(() => {
    onTurn(MAIN, wrap && row.current ? Math.round(row.current.scrollLeft / room) : 0);
  }, [wrap, room, onTurn]);
  useLayoutEffect(readSlot, [readSlot]);
  const chatDesk = deskOf("chat");
  const chatVisible = chatOpen && !!chatDesk.window && (!chatDesk.wrap || chatDesk.panels.panes[chatDesk.current] === "chat");
  const focusPane = useCallback((name: Pane) => {
    requestAnimationFrame(() => {
      const row = slots[name].closest("[data-zones]");
      if (row?.hasAttribute("data-chat-wrap")) paneIn(slots[name])?.scrollIntoView({ block: "nearest", inline: "start" });
      // What was asked for can be in a window behind this one. It is shown, and the keyboard stays where it is.
      if (row) raise(windowOfNode(row));
    });
  }, [slots]);
  const changeChat = useCallback((show: boolean) => {
    enableChat(show);
    memory.patch({ chatOpen: show });
    if (show) focusPane("chat");
  }, [memory, focusPane]);
  const changeBrowser = useCallback((show: boolean) => {
    enableBrowser(show);
    memory.patch({ browserOpen: show });
    if (show) focusPane("browser");
  }, [memory, focusPane]);
  const rememberBrowserTabs = useCallback((browserTabs: { urls: string[]; active: number }) => {
    const before = memory.fields.browserTabs;
    if (JSON.stringify(before ?? { urls: [], active: 0 }) !== JSON.stringify(browserTabs)) memory.patch({ browserTabs });
  }, [memory]);
  useEffect(() => {
    if (answered && chatVisible && memory.fields[seenField] !== answered) {
      memory.patch({ [seenField]: answered });
      updateSeen(n => n + 1);
    }
  }, [memory, answered, chatVisible, seenField]);
  const legacyLimits = useMemo<PaneLimits>(() => ({ ...sizing, max: Math.max(VIEWER.min, room - PAGE_MIN) }), [room]);
  const limits = workspace ? deskOf("diff").panels.limits.diff : legacyLimits;
  const stacked = !workspace && (maximised || room > 0 && room < PAGE_MIN + VIEWER.min);
  const width = workspace ? deskOf("diff").panels.diff : stacked ? room : clampWidth(viewerWidth, legacyLimits);

  // A page in the Browser pane is made where the pane stands, once it stands there.
  const browserRow = rowOf("browser", workspace);
  const browserHosted = useSettled(browserRow) === browserRow && !!deskOf("browser").window;
  return {
    workspace, slots, windows, live, rowOf, sendPane, desks, mainDesk, reviewDesk, deskOf, layoutOf, row, onRoom, onTurn, readSlot,
    open, maximised, maximise, focusPane, chatRef, chatOpen, chatDesk, sourceOnly, answered, seenField, changeChat,
    browserRow, browserHosted, browserOpen, browserRequest, askBrowser, canBrowse, changeBrowser, rememberBrowserTabs, leavePages,
    limits, stacked, width, setViewerWidth,
  };
}
