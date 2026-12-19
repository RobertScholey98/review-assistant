import { ArrowLeft, ArrowRight, Bug, Camera, EllipsisVertical, ExternalLink, Globe, MonitorSmartphone, Play, Plus, RotateCw, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs } from "@/components/ui/tabs";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import {
  browserPartition, closeTab, displayAddress, fitViewport, followTabs, loadFailure, MAX_TABS, newTab, onReviewCopy, openPage, openWindow, PAGE_NOTICES, readAddress, restoreTabs,
  savedTabs, tabNavigated, tabSettled, VIEWPORTS, type BrowserTab, type LoadFailure, type ReviewCopy, type Viewport,
} from "../../core/browser/browser";
import { returningAddress, returningToken } from "../../core/browser/history";
import type { ProjectId } from "../../core/types";
import type { PaneLimits } from "../hooks/use-pane-width";
import { PaneGrip } from "../panes/PaneGrip";
import { adrift, focused } from "../panes/windows";
import { browserHost, type BrowserHost, type Guest } from "./host";
import "./browser.css";

export type BrowserRequest = { readonly url: string; readonly n: number };

type Props = {
  /** The project under review. Its pages share one session, apart from every other project's. */
  project: ProjectId;
  open: boolean;
  /** The pane stands in a window that can show a page. While it moves to another the pages are gone, and are made again there. */
  hosted: boolean;
  /** Called just before the pane leaves its window, or is hidden and its window closes, while there is still time to keep each page's history. */
  leaving: RefObject<((hidden: boolean) => void) | null>;
  /** A dialog has the workspace: the pages keep running out of sight. */
  parked: boolean;
  width: number;
  limits?: PaneLimits;
  resize: (width: number) => void;
  /** The tabs the reviewer last had here, and where a change to them is remembered. */
  saved: unknown;
  onSave: (tabs: { urls: string[]; active: number }) => void;
  /** A link elsewhere in the app asked for this page. */
  request: BrowserRequest | null;
  /** Where the application under review answers now, when it is running. */
  serviceOrigin: string | null;
  /** Set while it runs on another port than the project's usual one. */
  copy: ReviewCopy | null;
  hide?: () => void;
  onRun: () => void;
  onShot?: (file: File) => void;
};

/** What a tab tells the controls about its page. */
type TabView = { title: string; loading: boolean; back: boolean; forward: boolean; problem: boolean };
const IDLE: TabView = { title: "", loading: false, back: false, forward: false, problem: false };
/** What the controls can tell a tab to do. A `fresh` reload goes past the cache. */
type TabHandle = { go(url: string): void; reload(fresh: boolean): void; stop(): void; back(): void; forward(): void; guestId(): number | undefined;
  /** The guest whose history is worth keeping. A tab that shows no page has none to come back to. */
  shownId(): number | undefined };

const CRASH_WINDOW_MS = 30_000;
/** How long a page may keep redirecting itself after it loads, untouched, and still count as what the link led to. */
const SETTLE_MS = 2000;
/** Narrower than this the pane keeps the address readable: the page tools move into More. */
const NARROW = 448;

/**
 * Pages under test, beside the review. Each tab is a guest in its own process, all in the project's own
 * session; this component only draws the controls round them and listens to what they report. Modelled on T3 Code's
 * preview pane.
 */
export function BrowserPane({ project, open, hosted, leaving, parked, width, limits, resize, saved, onSave, request, serviceOrigin, copy, hide, onRun, onShot }: Props) {
  const [host] = useState(browserHost);
  const supported = host !== null;
  const appOrigin = location.origin;
  const partition = browserPartition(project);
  const pane = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const handles = useRef(new Map<number, TabHandle>());
  /** The token for each tab's history, between the window its page left and the one it is made again in. */
  const tokens = useRef(new Map<number, string>());
  useImperativeHandle(leaving, () => (hidden) => {
    const shown = [...handles.current].flatMap(([id, tab]) => { const guest = tab.shownId(); return guest === undefined ? [] : [[id, guest] as const]; });
    // With its window closed already the pane has no pages, and the histories it waits for stay where they are.
    if (!host || !shown.length) return;
    tokens.current.clear();
    const kept = host.keep(shown.map(([, guest]) => guest), hidden);
    shown.forEach(([id], n) => { const token = kept[n]; if (token) tokens.current.set(id, token); });
  }, [host]);
  // Nobody comes for the histories of a hidden pane once the review has closed.
  useEffect(() => () => { host?.keep([], false); }, [host]);
  const [state, setState] = useState(() => restoreTabs(saved, appOrigin));
  const [views, setViews] = useState<Record<number, TabView>>({});
  const [draft, setDraft] = useState<string | null>(null);
  const [refusal, setRefusal] = useState("");
  const [notice, setNotice] = useState("");
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [menu, setMenu] = useState<"viewport" | "more" | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [busy, setBusy] = useState(false);
  const kept = useRef(width);
  if (open && width > 0) kept.current = width;
  const tab = state.tabs.find((t) => t.id === state.active) ?? state.tabs[0]!;
  const view = views[tab.id] ?? IDLE;
  const current = tab.url;
  // The reviewer's own address is left alone, so a page of the other copy says what it is and offers the way over.
  const ours = view.problem ? null : onReviewCopy(current, copy);

  const remember = useRef(onSave);
  remember.current = onSave;
  const stored = JSON.stringify(savedTabs(state));
  useEffect(() => { remember.current(JSON.parse(stored) as { urls: string[]; active: number }); }, [stored]);

  // A request made before this pane was mounted has been answered already: the tabs it left are the remembered ones.
  const asked = useRef(request?.n ?? 0);
  useEffect(() => {
    if (request === null || request.n === asked.current) return;
    asked.current = request.n;
    setNotice("");
    setState((s) => openPage(s, request.url));
  }, [request]);

  // The application came back on another port: every page of the old one moves to the same place on the new one.
  const lastOrigin = useRef(serviceOrigin);
  useEffect(() => {
    const from = lastOrigin.current;
    if (serviceOrigin === null) return;
    lastOrigin.current = serviceOrigin;
    setState((s) => followTabs(s, from, serviceOrigin));
  }, [serviceOrigin]);

  const report = useCallback((id: number, next: Partial<TabView>) => {
    setViews((all) => {
      const before = all[id] ?? IDLE;
      const after = { ...before, ...next };
      return (Object.keys(after) as (keyof TabView)[]).every((key) => before[key] === after[key]) ? all : { ...all, [id]: after };
    });
  }, []);
  const navigated = useCallback((id: number, url: string) => setState((s) => tabNavigated(s, id, url)), []);
  const settled = useCallback((id: number, asked: string | null, url: string) => setState((s) => tabSettled(s, id, asked, url)), []);
  const closing = useRef<{ front: boolean } | null>(null);
  const close = useCallback((id: number) => {
    if (adrift(pane.current) || pane.current?.contains(focused(pane.current))) closing.current = { front: front.current === id };
    setViews(({ [id]: _closed, ...rest }) => rest);
    setState((s) => closeTab(s, id));
  }, []);
  // The closed page had the focus. It goes to the page that comes forward, or to the address bar of an empty tab. A tab
  // closed from the strip leaves the focus there, and one closed behind the front tab leaves it where it is.
  useEffect(() => {
    const closed = closing.current;
    closing.current = null;
    if (closed === null || (!adrift(pane.current) && (!closed.front || strip.current?.contains(focused(pane.current))))) return;
    const next = body.current?.querySelector<HTMLElement>("[data-browser-tab-panel][data-active] webview");
    (next ?? address.current)?.focus();
  }, [state.tabs]);
  const front = useRef(tab.id);
  front.current = tab.id;
  const add = useCallback(() => {
    setState((s) => newTab(s));
    requestAnimationFrame(() => address.current?.focus());
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);

  const full = state.tabs.length >= MAX_TABS;
  const fullNow = useRef(full);
  fullNow.current = full;
  useEffect(() => {
    if (host === null) return;
    const events: [string, () => void][] = [
      ["review-browser-address", () => { address.current?.focus(); }],
      ...Object.entries(PAGE_NOTICES).map(([kind, words]): [string, () => void] => ["review-browser-" + kind, () => setNotice(words)]),
      ["review-browser-new-tab", () => { if (!fullNow.current) add(); }],
      ["review-browser-close-tab", () => close(front.current)],
    ];
    for (const [name, listener] of events) window.addEventListener(name, listener);
    // A window a page asked for becomes a tab. The main process has already checked the address; the pane checks again.
    const stop = host.onOpen(({ url, opener, background }) => {
      if (readAddress(url, location.origin).kind !== "ok") return;
      if (fullNow.current) return setNotice("Eight tabs are open. Close one to open another.");
      const from = [...handles.current].find(([, tab]) => tab.guestId() === opener)?.[0] ?? null;
      setState((s) => openWindow(s, url, from, background));
    });
    // A key of the app's, pressed in a page, acts as if it had been pressed beside the page: in the window the page is in.
    const stopKeys = host.onKey(({ key, shift, meta, control }) => {
      const at = focused(pane.current) ?? pane.current;
      at?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey: shift, metaKey: meta, ctrlKey: control, bubbles: true, cancelable: true }));
    });
    return () => {
      for (const [name, listener] of events) window.removeEventListener(name, listener);
      stop();
      stopKeys();
    };
  }, [host, close, add]);

  useLayoutEffect(() => {
    const el = body.current;
    if (el === null) return;
    const read = () => setRoom({ width: el.clientWidth, height: el.clientHeight });
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [supported]);
  // A new tab in front starts with its own address, not the last one's half-typed one.
  useEffect(() => { setDraft(null); setRefusal(""); }, [tab.id]);
  // The one answer to whether the pane is narrow: it hides the page tools in the row and puts them in More.
  const narrow = room.width > 0 && room.width < NARROW;
  useEffect(() => setMenu(null), [narrow]);

  if (host === null) return null;
  const hidden = !open || parked;
  const handle = () => handles.current.get(tab.id);
  const submit = () => {
    const typed = readAddress(draft ?? "", appOrigin);
    if (typed.kind === "refused") return setRefusal(typed.reason);
    setDraft(null);
    setNotice("");
    address.current?.blur();
    handle()?.go(typed.url);
  };
  const shoot = async () => {
    const id = handle()?.guestId();
    if (id === undefined || !onShot) return;
    setBusy(true);
    try {
      const bytes = await host.capture(id);
      if (bytes === null) return setNotice("The page gave no picture. Try again once it has loaded.");
      const name = "page-" + new URL(current).host.replace(/[^\w.-]+/g, "-") + "-" + new Date().toISOString().slice(11, 23).replace(/[:.]/g, "") + ".png";
      onShot(new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "image/png" }));
    } finally { setBusy(false); }
  };
  const reload = (fresh: boolean) => {
    if (!current) return;
    setNotice("");
    handle()?.reload(fresh);
  };
  const inspect = () => { const id = handle()?.guestId(); if (id !== undefined) void host.devtools(id); };
  const clear = async () => {
    const done = await host.clear(partition);
    setNotice(done ? "Cookies and site data cleared for this project." : "The site data couldn't be cleared. Try again.");
    if (done) for (const tab of handles.current.values()) tab.reload(true);
  };
  const shootable = !!current && !view.problem && !busy;
  const viewports = <div className="grid gap-0.5">
    {[null, ...VIEWPORTS].map((option) => <Button key={option?.name ?? "fit"} variant="ghost" size="choice" aria-pressed={option?.name === viewport?.name}
      data-browser-viewport-option={option?.name ?? "fit"} onClick={() => { setViewport(option); setMenu(null); }}>
      <span className="flex-1">{option?.name ?? "Fit the pane"}</span>
      {option && <span className="text-xs text-fg-muted tabular-nums">{option.width} × {option.height}</span>}
    </Button>)}
  </div>;
  const fit = viewport && fitViewport(room, viewport);
  const choose = (id: string) => setState((s) => ({ ...s, active: Number(id) }));
  const label = (t: BrowserTab) => views[t.id]?.title || (t.url ? displayAddress(t.url) : "New tab");
  const command = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) =>
    (host.tabShortcut.startsWith("⌘") ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey ? (event.shiftKey ? "shift+" : "") + event.key.toLowerCase() : "";

  return <>
    {open && !parked && limits && <ResizeHandle edge="left" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={resize} aria-label="Browser width" />}
    <aside ref={pane} id="pane-browser" aria-label="Browser" data-browser-pane data-parked={hidden || undefined} inert={hidden}
      className="relative flex min-h-0 min-w-0 shrink-0 flex-col bg-card" style={{ width: hidden ? kept.current : width }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        const key = command(event);
        if (key === "t" || key === "w") {
          event.preventDefault();
          if (event.repeat) return;
          if (key === "w") close(tab.id);
          else if (!full) add();
        } else if (key === "r" || key === "shift+r") {
          event.preventDefault();
          if (!event.repeat) reload(key !== "r");
        } else if (key === "l") {
          event.preventDefault();
          address.current?.focus();
          address.current?.select();
        } else if (event.key === "Escape" && draft !== null) {
          event.preventDefault();
          setDraft(null);
          setRefusal("");
          address.current?.blur();
        }
      }}>
      <div data-browser-chrome data-pane-handle className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border bg-canvas px-1">
        <PaneGrip pane="browser" />
        <Hint label="Back" side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label="Back" aria-disabled={!view.back} data-browser-back
            onClick={() => { if (view.back) handle()?.back(); }}><ArrowLeft /></Button>
        </Hint>
        <Hint label="Forward" side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label="Forward" aria-disabled={!view.forward} data-browser-forward
            onClick={() => { if (view.forward) handle()?.forward(); }}><ArrowRight /></Button>
        </Hint>
        <Hint label={view.loading ? "Stop loading" : "Reload"} shortcut={view.loading ? undefined : host.reloadShortcut} side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label={view.loading ? "Stop loading" : "Reload"} aria-disabled={!current} data-browser-reload={view.loading ? "stop" : "reload"}
            onClick={() => { if (view.loading) handle()?.stop(); else reload(false); }}>{view.loading ? <X /> : <RotateCw />}</Button>
        </Hint>
        <form className="flex min-w-0 flex-1 items-center gap-2 px-1" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <Input ref={address} data-browser-address className="min-w-0 flex-1 font-mono" aria-label="Address" aria-invalid={!!refusal || undefined}
            spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={4096} placeholder="localhost:3000/path"
            value={draft ?? displayAddress(current)}
            onFocus={(event) => { setDraft(current); const field = event.currentTarget; requestAnimationFrame(() => field.select()); }}
            onBlur={() => { setDraft(null); setRefusal(""); }}
            onChange={(event) => { setDraft(event.currentTarget.value); setRefusal(""); }} />
          {view.title && draft === null && state.tabs.length === 1 && <Truncate data-browser-title className="min-w-0 text-xs text-fg-muted">{view.title}</Truncate>}
        </form>
        <Hint label={full ? "Close a tab to open another" : "New tab"} shortcut={full ? undefined : host.tabShortcut} side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label="New tab" aria-disabled={full} data-browser-new-tab onClick={() => { if (!full) add(); }}><Plus /></Button>
        </Hint>
        {!narrow && <>
          <Popover open={menu === "viewport"} onOpenChange={(next) => setMenu(next ? "viewport" : null)}>
            <Hint label={viewport ? viewport.name + " · " + viewport.width + " × " + viewport.height : "Viewport size"} side="bottom">
              <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Viewport size" aria-pressed={!!viewport} data-browser-viewport><MonitorSmartphone /></Button>} />
            </Hint>
            <PopoverContent size="sm" side="bottom" align="end" data-browser-viewports>
              <PopoverHeader heading="Viewport" description="Lay the page out at a device's size." />
              {viewports}
            </PopoverContent>
          </Popover>
          {onShot && <Hint label="Attach a screenshot to the chat" side="bottom">
            <Button variant="ghost" size="icon-xs" aria-label="Attach a screenshot to the chat" aria-disabled={!shootable} data-browser-shot
              onClick={() => { if (shootable) void shoot(); }}><Camera /></Button>
          </Hint>}
          <Hint label="Inspect the page" side="bottom">
            <Button variant="ghost" size="icon-xs" aria-label="Inspect the page" aria-disabled={!current} data-browser-devtools onClick={inspect}><Bug /></Button>
          </Hint>
        </>}
        <Popover open={menu === "more"} onOpenChange={(next) => setMenu(next ? "more" : null)}>
          <Hint label="More" side="bottom">
            <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label="More" data-browser-more><EllipsisVertical /></Button>} />
          </Hint>
          <PopoverContent size="sm" side="bottom" align="end" data-browser-more-menu>
            <PopoverHeader heading="More" />
            <div className="grid gap-0.5">
              <Button variant="ghost" size="choice" disabled={!current} data-browser-fresh-reload onClick={() => { setMenu(null); reload(true); }}>
                <span className="flex-1">Reload without the cache</span>
                <span className="text-xs text-fg-muted">{host.freshReloadShortcut}</span>
              </Button>
              {narrow && <Button variant="ghost" size="choice" disabled={!current} data-browser-external onClick={() => { setMenu(null); void host.external(current); }}>Open in your browser</Button>}
              {narrow && onShot && <Button variant="ghost" size="choice" disabled={!shootable} data-browser-shot onClick={() => { setMenu(null); void shoot(); }}>Attach a screenshot to the chat</Button>}
              {narrow && <Button variant="ghost" size="choice" disabled={!current} data-browser-devtools onClick={() => { setMenu(null); inspect(); }}>Inspect the page</Button>}
              <Button variant="ghost" size="choice" data-browser-clear onClick={() => { setMenu(null); void clear(); }}>Clear cookies and site data</Button>
            </div>
            {narrow && <>
              <Separator />
              <div role="group" aria-label="Viewport" className="grid gap-1">
                <span className="px-2 text-xs text-fg-muted" aria-hidden>Viewport</span>
                {viewports}
              </div>
            </>}
          </PopoverContent>
        </Popover>
        {!narrow && <Hint label="Open in your browser" side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label="Open in your browser" aria-disabled={!current} data-browser-external
            onClick={() => { if (current) void host.external(current); }}><ExternalLink /></Button>
        </Hint>}
        {hide && <Hint label="Close browser" side="bottom">
          <Button variant="ghost" size="icon-xs" aria-label="Close browser" data-browser-close onClick={hide}><X /></Button>
        </Hint>}
      </div>
      {state.tabs.length > 1 && <div data-pane-handle className="flex min-h-8 shrink-0 items-center border-b border-border bg-canvas px-1">
        <div ref={strip} className="flex h-8 min-w-0 items-center gap-1" data-browser-tabs>
          {/* A title is the page's own words, so it is only ever text, and can't turn the row's direction round. */}
          <Tabs aria-label="Browser tabs" itemData="browser-tab" value={String(tab.id)} onValueChange={choose} onClose={(id) => close(Number(id))}
            tabs={state.tabs.map((t) => ({ value: String(t.id), label: <bdi>{label(t)}</bdi>, closeLabel: "Close " + label(t) }))} />
          <Select value={String(tab.id)} onValueChange={(id, event) => {
            // Removing an option can make Select propose its initial value.
            if (event.reason === "none" && focused(picker.current) !== picker.current) return;
            if (id) choose(id);
          }}>
            <SelectTrigger ref={picker} quiet className="ml-auto shrink-0 gap-1 px-1" aria-label="Switch browser tab" data-browser-tab-picker>
              <span className="text-xs tabular-nums">{state.tabs.indexOf(tab) + 1}/{state.tabs.length}</span>
            </SelectTrigger>
            <SelectContent align="end">
              {state.tabs.map((t) => <SelectItem key={t.id} value={String(t.id)} label={label(t)}>
                <bdi className="min-w-0 text-sm wrap-anywhere">{label(t)}</bdi>
              </SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>}
      <div data-browser-progress data-loading={view.loading || undefined} aria-hidden />
      {(refusal || notice) && <p role={refusal ? "alert" : "status"} data-browser-notice className="flex shrink-0 items-center gap-2 border-b border-border bg-canvas px-3 py-1 text-xs text-warning wrap-anywhere">
        <span className="min-w-0 flex-1">{refusal || notice}</span>
        {!refusal && <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setNotice("")}><X /></Button>}
      </p>}
      {ours && copy && <p role="status" data-browser-other-copy className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-canvas px-3 py-1 text-xs text-fg-muted">
        <span className="min-w-0 flex-1 wrap-anywhere">This is another copy of the project. This review's copy is on <span className="font-mono">{displayAddress(copy.origin)}</span>.</span>
        <Button size="xs" data-browser-own-copy onClick={() => handle()?.go(ours)}>Open this page there</Button>
      </p>}
      <div ref={body} data-browser-body data-device={viewport?.name} className="relative min-h-0 flex-1 overflow-hidden bg-canvas">
        {/* The tabs keep their order in the document for as long as they live: moving a guest's element destroys its page. */}
        {state.tabs.map((t) => <GuestTab key={t.id} tab={t} front={t.id === tab.id} host={host} hosted={hosted} tokens={tokens} serviceOrigin={serviceOrigin} shown={open}
          frame={fit && viewport ? { left: fit.left, top: fit.top, width: viewport.width, height: viewport.height, scale: fit.scale } : null}
          partition={partition} report={report} navigated={navigated} settled={settled} closed={close} handles={handles} onRun={onRun} onMenu={closeMenu} />)}
      </div>
    </aside>
  </>;
}

type Frame = { left: number; top: number; width: number; height: number; scale: number };

/** One tab: its guest page, and what stands in for the page when it can't be shown. */
function GuestTab({ tab, front, host, hosted, tokens, partition, serviceOrigin, shown, frame, report, navigated, settled, closed, handles, onRun, onMenu }: {
  tab: BrowserTab; front: boolean; host: BrowserHost; hosted: boolean; tokens: { current: Map<number, string> }; partition: string; serviceOrigin: string | null; shown: boolean; frame: Frame | null;
  report: (id: number, view: Partial<TabView>) => void; navigated: (id: number, url: string) => void;
  settled: (id: number, asked: string | null, url: string) => void; closed: (id: number) => void;
  handles: { current: Map<number, TabHandle> }; onRun: () => void; onMenu: () => void;
}) {
  const guest = useRef<Guest | null>(null);
  const ready = useRef(false);
  // The guest starts on the first page asked for and is told where to go after that, so its `src` changes only when
  // it is mounted again.
  const [src, setSrc] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [crashed, setCrashed] = useState(false);
  const crashes = useRef<number[]>([]);
  const dead = useRef(false);
  const url = useRef(tab.url);
  url.current = tab.url;
  const id = tab.id;
  const opened = tab.opener !== undefined;
  /** The page the guest is on, or failed to reach, and null while it has shown none. */
  const page = useRef<{ url: string; failure: LoadFailure | null } | null>(null);
  /** The address the app last sent the guest to, until a page comes of it. */
  const pending = useRef<{ url: string; started: boolean } | null>(null);

  const go = useCallback((next: string) => {
    // Whoever asked, the pane only ever shows the web, and never the app itself.
    if (readAddress(next, location.origin).kind !== "ok") return;
    setFailure(null);
    setCrashed(false);
    navigated(id, next);
    pending.current = { url: next, started: false };
    if (guest.current && ready.current) void guest.current.loadURL(next).catch(() => {});
    else {
      setSrc(next);
      // A guest whose process ended can't be told where to go. It is mounted again instead.
      if (dead.current) { dead.current = false; crashes.current = []; setEpoch((n) => n + 1); }
    }
  }, [id, navigated]);

  // Nothing loads until the tab has been in front of the reviewer once, except a window a page opened, which loads at
  // once as it would in any browser. After that the app's requests are followed.
  const started = useRef(false);
  const asked = useRef(tab.ask);
  useEffect(() => {
    if (!started.current) {
      if (!opened && (!front || !shown)) return;
      started.current = true;
      asked.current = tab.ask;
      if (tab.url) {
        pending.current = { url: tab.url, started: false };
        setSrc(tab.url);
      }
    } else if (tab.ask !== asked.current) {
      asked.current = tab.ask;
      if (tab.url) go(tab.url);
    }
  }, [front, shown, opened, tab.ask, tab.url, go]);

  // A page that could not be reached is tried again once the application answers at its address.
  const lastOrigin = useRef(serviceOrigin);
  useEffect(() => {
    const from = lastOrigin.current;
    lastOrigin.current = serviceOrigin;
    if (serviceOrigin !== null && from !== serviceOrigin && failure && url.current && new URL(url.current).origin === serviceOrigin) go(url.current);
  }, [serviceOrigin, failure, go]);

  /** Mounts a new guest on the tab's address, in place of one whose process ended. */
  const start = useCallback(() => {
    pending.current = url.current ? { url: url.current, started: false } : null;
    setSrc(url.current || null);
    setEpoch((n) => n + 1);
  }, []);

  // Its page goes before the pane leaves a window, or with the window that a hidden pane had to itself. Where the pane next
  // stands the page comes back with its history, and one that had none to keep loads at its address.
  useLayoutEffect(() => {
    if (hosted || !started.current) return;
    ready.current = false;
    dead.current = false;
    crashes.current = [];
    page.current = null;
    pending.current = url.current ? { url: url.current, started: false } : null;
    setFailure(null);
    setCrashed(false);
    const token = tokens.current.get(id);
    tokens.current.delete(id);
    setSrc(token ? returningAddress(token) : url.current || null);
    report(id, { loading: false, back: false, forward: false });
  }, [hosted, id, report, tokens]);
  useEffect(() => {
    const token = returningToken(src ?? "");
    if (token !== null) return host.onReturned((asked, good) => { if (asked === token && !good) start(); });
  }, [src, host, start]);

  const mounted = src !== null && hosted;
  useEffect(() => {
    const view = guest.current;
    if (view === null) return;
    ready.current = false;
    // A reload of the same page reports no new title, so the title is read with the history.
    const state = () => {
      if (ready.current) report(id, { back: view.canGoBack(), forward: view.canGoForward(), title: view.getTitle() });
    };
    let settling = 0;
    // A page has come of the last request, or of the page's own navigation, and this is its address.
    const arrived = (where: string, problem: LoadFailure | null) => {
      const request = pending.current;
      pending.current = null;
      setFailure(problem);
      if (!/^https?:/.test(where)) return;
      page.current = { url: where, failure: problem };
      if (request !== null) settling = Date.now() + SETTLE_MS;
      if (Date.now() < settling) settled(id, request?.url ?? null, where);
      else navigated(id, where);
      state();
    };
    // Loading ended and no page came of it: an empty answer, a download, a refused redirect or Stop. What was true
    // before is put back, since the guest still shows it.
    const nothingCame = () => {
      pending.current = null;
      if (page.current !== null) {
        navigated(id, page.current.url);
        setFailure(page.current.failure);
      } else if (opened) closed(id);
      else {
        ready.current = false;
        setSrc(null);
        navigated(id, "");
        report(id, IDLE);
      }
    };
    const listeners: [string, (event: Event) => void][] = [
      ["dom-ready", () => { ready.current = true; state(); }],
      ["did-start-loading", () => report(id, { loading: true })],
      ["did-start-navigation", (event) => {
        const { isMainFrame, isInPlace } = event as Event & { isMainFrame: boolean; isInPlace: boolean };
        if (isMainFrame && !isInPlace && pending.current) pending.current.started = true;
      }],
      ["did-stop-loading", () => {
        report(id, { loading: false });
        state();
        if (pending.current?.started) nothingCame();
      }],
      ["did-navigate", (event) => arrived((event as Event & { url: string }).url, null)],
      ["did-navigate-in-page", (event) => {
        const { url: where, isMainFrame } = event as Event & { url: string; isMainFrame: boolean };
        if (!isMainFrame) return;
        // The page being left can still move about within itself. The address asked for stays in the bar.
        if (pending.current && new URL(pending.current.url).href !== where) {
          if (page.current) page.current = { ...page.current, url: where };
        } else arrived(where, null);
      }],
      ["page-title-updated", (event) => report(id, { title: (event as Event & { title: string }).title })],
      ["did-fail-load", (event) => {
        const failed = event as Event & { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean };
        if (!failed.isMainFrame) return;
        const problem = loadFailure(failed.errorCode, failed.errorDescription, failed.validatedURL);
        if (problem !== null) arrived(failed.validatedURL, problem);
      }],
      ["render-process-gone", (event) => {
        if ((event as Event & { details?: { reason?: string } }).details?.reason === "clean-exit") return;
        ready.current = false;
        page.current = null;
        report(id, { loading: false });
        const now = Date.now();
        crashes.current = [...crashes.current.filter((t) => now - t < CRASH_WINDOW_MS), now];
        // One crash reloads by itself. A page that keeps crashing waits for the reviewer.
        if (crashes.current.length > 1) { dead.current = true; setCrashed(true); }
        else start();
      }],
      // The page closed itself. Its tab goes with it, rather than staying as a dead sheet.
      ["close", () => closed(id)],
      // A click in the page never reaches this document, so an open menu elsewhere in the app would stay open.
      ["focus", () => {
        onMenu();
        view.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      }],
    ];
    for (const [name, listener] of listeners) view.addEventListener(name, listener);
    const stop = host.onPress((pressed) => { if (ready.current && pressed === view.getWebContentsId()) settling = 0; });
    return () => {
      for (const [name, listener] of listeners) view.removeEventListener(name, listener);
      stop();
    };
  }, [epoch, mounted, id, host, opened, report, navigated, settled, closed, onMenu, start]);

  const problem = crashed ? { title: "The page stopped working", detail: "Its process ended more than once. Reload to start it again.", code: "" } : failure;
  const failed = !!problem;
  const reload = useCallback((fresh: boolean) => {
    if (crashed) {
      crashes.current = [];
      dead.current = false;
      setCrashed(false);
      start();
    } else if (failure || !ready.current) {
      if (url.current) go(url.current);
    } else {
      // Loading the same address again would only move to its fragment, so the guest reloads the page it is on.
      // The main process does it, for a page that came from a form needs more than a reload.
      void host.reload(guest.current!.getWebContentsId(), fresh);
    }
  }, [crashed, failure, go, host, start]);
  useEffect(() => {
    const live = () => (ready.current ? guest.current : null);
    const all = handles.current;
    all.set(id, {
      go, reload, stop: () => live()?.stop(), back: () => live()?.goBack(), forward: () => live()?.goForward(),
      guestId: () => live()?.getWebContentsId(),
      shownId: () => (!failed && page.current ? live()?.getWebContentsId() : undefined),
    });
    return () => { all.delete(id); };
  }, [id, go, reload, handles, failed]);
  useEffect(() => report(id, { problem: failed }), [id, report, failed]);

  const local = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):/.test(tab.url);
  return <div data-browser-tab-panel={id} data-active={front || undefined} inert={!front} className="absolute inset-0">
    {src !== null && hosted && <div key={epoch} data-browser-guest data-active={front || undefined} data-covered={failed || undefined}
      style={frame ? { position: "absolute", left: frame.left, top: frame.top, width: frame.width, height: frame.height, transform: `scale(${frame.scale})`, transformOrigin: "top left" } : undefined}>
      {/* A page's request for a new window only reaches the main process with popups allowed; there every one is
          denied and a web address opens as a tab instead. React drops a boolean on this element, hence the string. */}
      <webview ref={(el) => { guest.current = el as Guest | null; }} src={src} partition={partition}
        webpreferences="contextIsolation=true,sandbox=true,nodeIntegration=false" {...({ allowpopups: "true" } as object)} />
    </div>}
    {problem && <div data-browser-unreachable role="alert" className="absolute inset-0 grid place-content-center justify-items-center gap-2 overflow-auto bg-canvas p-6 text-center">
      <Globe className="size-5 text-fg-muted" aria-hidden />
      <h3 className="font-semibold wrap-anywhere">{problem.title}</h3>
      <p className="max-w-sm text-sm text-fg-muted">{problem.detail}</p>
      {problem.code && <p className="font-mono text-xs text-fg-muted">{problem.code}</p>}
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        <Button data-browser-retry onClick={() => reload(false)}><RotateCw aria-hidden />{crashed ? "Reload page" : "Try again"}</Button>
        {!crashed && local && serviceOrigin === null && <Button variant="ghost" data-browser-run onClick={onRun}><Play aria-hidden />Run application</Button>}
      </div>
    </div>}
    {src === null && <div data-browser-empty className="absolute inset-0 grid place-content-center justify-items-center gap-2 p-6 text-center">
      <Globe className="size-5 text-fg-muted" aria-hidden />
      <h3 className="font-semibold">Test a page here</h3>
      <p className="max-w-sm text-sm text-fg-muted">Enter an address above, or open a page link from the review.{serviceOrigin === null && " Run the application to get its links."}</p>
      {serviceOrigin === null
        ? <Button data-browser-run onClick={onRun}><Play aria-hidden />Run application</Button>
        : <Button data-browser-home onClick={() => go(serviceOrigin + "/")}><Globe aria-hidden />Open {displayAddress(serviceOrigin)}</Button>}
    </div>}
  </div>;
}
