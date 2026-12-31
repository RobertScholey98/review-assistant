import { useSyncExternalStore } from "react";
import { boundsFeatures, PANE_PAGE, paneFrame, windowAt, type Bounds, type Carried, type Point } from "../../core/panes/window";
import { STOP_INPUT } from "../../core/types";
import { onThemeChange, themeCss } from "../appearance/applyReviewTheme";
import { MAIN } from "./arrangement";
import { resettleObservers } from "./observer";

/**
 * The app's windows, as the one React tree that draws in all of them sees them. A pane window is an empty page from the
 * app's own server: it has this page's styles copied in, its nodes made by this document, and no code of its own. The
 * shape follows T3 Code's thread pop-outs (apps/web/src/threadPopoutStore.ts).
 *
 * Anything that used to mean "the document" has to say which one it means. Below are the ways to say it: the window a
 * node is in (`viewOf`), the one the reviewer is working in (`working`), or all of them (`listen`, `find`).
 *
 * `requestAnimationFrame` is the one global that stays the main window's on purpose. The main process keeps that window
 * drawing while any other is open, even covered, and a covered pane window draws no frames at all.
 */
export type AppWindow = {
  readonly id: string;
  /** What the main process knows it by. The main window has none. */
  readonly name: string;
  readonly view: Window;
  readonly document: Document;
};

const here = typeof window === "undefined" ? null : window;
export const mainWindow: AppWindow = { id: MAIN, name: "", view: here as Window, document: here?.document as Document };

/** What the main process does for a window the page opened. Absent in a plain browser, where no pane leaves the window. */
type Bridge = {
  show(name: string, how: "front" | "raise" | "still" | "hide"): Promise<boolean>;
  place(name: string, at: Bounds): Promise<Bounds | null>;
  carry(pane: string, refused: boolean, x: number, y: number): void;
  carried(done: boolean): void;
  onBounds(listener: (name: string, bounds: Bounds) => void): () => void;
  onAway(listener: (name: string, away: boolean) => void): () => void;
  onFocus(listener: (name: string) => void): () => void;
};
const bridge = (): Bridge | null => (here as { reviewPanes?: Bridge } | null)?.reviewPanes ?? null;
export const canOpenWindows = (): boolean => bridge() !== null;

let windows: readonly AppWindow[] = [mainWindow];
/** Every window by id, the one last worked in first. */
let recent: readonly string[] = [MAIN];
/** The windows put away in the Dock, by name. Each still says it stands where it did. */
const away = new Set<string>();
const watchers = new Set<() => void>();
const changed = (next: readonly AppWindow[]) => {
  windows = next;
  for (const watcher of [...watchers]) watcher();
};
const subscribe = (watcher: () => void) => {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
};

/** Hears a window open or go. Returns how to stop. */
export const onWindows: (watcher: () => void) => () => void = subscribe;
/** Every open window of the app, the main one first. */
export const appWindows = (): readonly AppWindow[] => windows;
export const useAppWindows = (): readonly AppWindow[] => useSyncExternalStore(subscribe, appWindows, appWindows);

export const viewOf = (node: Node | null | undefined): Window => (node?.ownerDocument ?? (node as Document | null))?.defaultView ?? mainWindow.view;
export const windowOfNode = (node: Node | null | undefined): AppWindow => {
  const document = node?.ownerDocument ?? node;
  return windows.find(window => window.document === document) ?? mainWindow;
};

/** The window the reviewer is working in: the one with the keyboard, or the last that had it. */
export const working = (): AppWindow => windows.find(({ id }) => id === recent[0]) ?? mainWindow;
function touch(id: string) {
  if (recent[0] !== id) recent = [id, ...recent.filter(other => other !== id)];
}

/** The element with the keyboard in the window being worked in, or in the window of a node. */
export const focused = (near?: Node | null): Element | null => (near ? viewOf(near).document : working().document).activeElement;
/** Whether nothing in that window has the keyboard, as when the element that had it has just gone. */
export const adrift = (near?: Node | null): boolean => {
  const element = focused(near);
  return element === null || element === element.ownerDocument.body;
};

/** Whether the reviewer is in the app at all, in whichever of its windows. */
export const inFront = (): boolean => windows.some(({ document }) => document.hasFocus());
/** Whether every window of the app is minimised or put away. */
export const outOfSight = (): boolean => windows.every(({ document }) => document.hidden);
/** Copies text. The browser only lets the window with the keyboard do it. */
export const copyText = (text: string): Promise<void> => working().view.navigator.clipboard.writeText(text);

/** The first match in any window, the main one first. */
export function find<E extends Element = HTMLElement>(selector: string): E | null {
  for (const { document } of windows) {
    const match = document.querySelector<E>(selector);
    if (match) return match;
  }
  return null;
}

/**
 * The browser's classes, told apart without `instanceof`. A pane window's own nodes (its body, a page's element, text it
 * split itself) belong to another realm, where this one's classes say no to them.
 */
export const isElement = (value: unknown): value is Element => (value as Node | null)?.nodeType === 1;
export const isHTMLElement = (value: unknown): value is HTMLElement => isElement(value) && value.namespaceURI === "http://www.w3.org/1999/xhtml";
export const isText = (value: unknown): value is Text => (value as Node | null)?.nodeType === 3;

const painted = new Map<string, readonly Range[]>();
/**
 * Words painted by a name, which each window keeps for itself: whatever the name painted elsewhere goes. Returns how to
 * take these off again, unless the name has painted others since.
 */
export function paintWords(name: string, words: readonly Range[]): () => void {
  painted.set(name, words);
  for (const { view } of windows) {
    const { CSS, Highlight } = view as Window & typeof globalThis;
    if (!("highlights" in CSS)) continue;
    const own = words.filter(word => viewOf(word.startContainer) === view);
    if (own.length) CSS.highlights.set(name, new Highlight(...own));
    else CSS.highlights.delete(name);
  }
  return () => { if (painted.get(name) === words) paintWords(name, []); };
}

type Targets = { document: [Document, DocumentEventMap]; window: [Window, WindowEventMap] };
/** Hears an event in every window of the app, those still to open included. Returns how to stop. */
export function listen<T extends keyof Targets, K extends keyof Targets[T][1] & string>(
  target: T, type: K, listener: (event: Targets[T][1][K]) => void, options?: AddEventListenerOptions | boolean,
): () => void {
  const heard = new Map<AppWindow, EventTarget>();
  const settle = () => {
    for (const window of windows) {
      if (heard.has(window)) continue;
      const source: EventTarget = target === "window" ? window.view : window.document;
      source.addEventListener(type, listener as EventListener, options);
      heard.set(window, source);
    }
    for (const window of heard.keys()) if (!windows.includes(window)) heard.delete(window);
  };
  settle();
  const stop = subscribe(settle);
  return () => {
    stop();
    for (const source of heard.values()) source.removeEventListener(type, listener as EventListener, options);
  };
}

/** Brings a window to the front, with the keyboard or without it. */
export const front = ({ name }: AppWindow) => { void bridge()?.show(name, "front"); };
export const raise = (window: AppWindow) => { if (window !== working()) void bridge()?.show(window.name, "raise"); };
export const showWindow = ({ name }: AppWindow, shown: boolean) => { void bridge()?.show(name, shown ? "still" : "hide"); };

/** Where a window stands on the screen. With the app's own title bar the page fills it to the edge. */
export const boundsOf = ({ view }: AppWindow): Bounds => ({ x: view.screenX, y: view.screenY, width: view.outerWidth, height: view.outerHeight });
/** Every window with its place on the screen, the one last worked in first, for finding what lies under a point. */
export const windowsInFront = (): { window: AppWindow; bounds: Bounds }[] =>
  recent.flatMap(id => windows.filter(window => window.id === id && !away.has(window.name))).map(window => ({ window, bounds: boundsOf(window) }));
/**
 * The window under a point of the screen, and the point in that window's own terms. Nothing tells the page which of two
 * windows that overlap is on top, so `first` is tried before the rest, and they by how lately each was worked in.
 */
export function under(point: Point, first: AppWindow): { window: AppWindow; at: Point } | null {
  const inFront = windowsInFront();
  const hit = windowAt([...inFront.filter(({ window }) => window === first), ...inFront.filter(({ window }) => window !== first)], point);
  return hit && { window: hit.window, at: { x: point.x - hit.bounds.x, y: point.y - hit.bounds.y } };
}

/** Puts a pane window where a pane was let go, part of it past the edge of the screen if that is where it was. Answers where it stands. */
export const placeAtDrop = ({ name }: AppWindow, at: Bounds): Promise<Bounds | null> => bridge()?.place(name, at) ?? Promise.resolve(null);
/**
 * Shows what is being dragged while the pointer is outside every window, where this page has nothing to draw on. Null
 * takes the label away, and `carriedAway` ends it with the drag.
 */
export const carry = (what: Carried | null) => { if (what) bridge()?.carry(what.pane, what.refused, what.x, what.y); else bridge()?.carried(false); };
export const carriedAway = () => { bridge()?.carried(true); };

const READY_MS = 10_000;
const REFUSED_MS = 1500;
/** Set on each window's own root by the main process or by a drag, so it isn't the main window's to say. */
const OWN = new Set(["data-fullscreen", "data-pane-window", "data-pane-dragging"]);
const closers = new Map<AppWindow, () => void>();

/** A pane window's document makes its nodes with the main one, so React's and the libraries' `instanceof` holds in it. */
function makeNodesHere(child: Document) {
  const own = child.createElement.bind(child);
  const value = (value: unknown) => ({ configurable: true, value });
  Object.defineProperties(child, {
    // A page's element must be made by the document it lives in: one from another brings the whole app down once its
    // page has the keyboard.
    createElement: value((tag: string, options?: ElementCreationOptions) => String(tag).toLowerCase() === "webview" ? own(tag, options) : document.createElement(tag, options)),
    createElementNS: value(document.createElementNS.bind(document)),
    createTextNode: value(document.createTextNode.bind(document)),
    createComment: value(document.createComment.bind(document)),
    createDocumentFragment: value(document.createDocumentFragment.bind(document)),
  });
}

const STYLES = 'link[rel="stylesheet"], style';
/** Copies the app's styles in, and keeps them in step: a part of the app loaded later brings a sheet of its own. */
function copyStyles(view: Window): { ready: Promise<unknown>; stop: () => void } {
  const child = view.document;
  const copies = new Map<Element, Element>();
  const loading: Promise<unknown>[] = [];
  const copy = () => {
    const now = [...document.head.querySelectorAll(STYLES)];
    for (const [source, made] of copies) if (!now.includes(source)) { made.remove(); copies.delete(source); }
    for (const source of now) {
      if (copies.has(source)) continue;
      const made = child.importNode(source, true);
      if (made.tagName === "LINK") loading.push(new Promise(done => { made.addEventListener("load", done); made.addEventListener("error", done); }));
      child.head.append(made);
      copies.set(source, made);
    }
  };
  copy();
  const sheet = new (view as Window & typeof globalThis).CSSStyleSheet();
  const paint = () => sheet.replaceSync(themeCss());
  paint();
  // Adopted sheets come after the copied ones, as they do in the main window.
  child.adoptedStyleSheets.push(sheet);
  const heads = new MutationObserver(copy);
  heads.observe(document.head, { childList: true });
  const stopTheme = onThemeChange(paint);
  return { ready: Promise.all(loading), stop: () => { heads.disconnect(); stopTheme(); } };
}

/** The root's attributes carry the text size and the room the window buttons take, which the styles read. */
function mirrorRoot(child: Document): () => void {
  const [from, to] = [document.documentElement, child.documentElement];
  const mirror = () => {
    for (const { name } of [...to.attributes]) if (!OWN.has(name) && !from.hasAttribute(name)) to.removeAttribute(name);
    for (const { name, value } of from.attributes) if (!OWN.has(name) && to.getAttribute(name) !== value) to.setAttribute(name, value);
  };
  mirror();
  const roots = new MutationObserver(mirror);
  roots.observe(from, { attributes: true });
  return () => roots.disconnect();
}

/**
 * Set while this page is being loaded again. Its windows go a moment before it does, and that is not the reviewer closing
 * them: the arrangement stays as it is, for the page that comes next to open them from.
 */
let leaving = false;

/**
 * Opens a window for panes and gets it ready to draw in, out of sight until `showWindow`. Null when it was refused, or
 * went before it was ready. `gone` is called as the window goes, while whatever is in it can still be moved out: once it
 * has gone, every listener inside is dead and a pane left there only looks well.
 */
export async function openWindow(id: string, bounds: Bounds, gone: () => void): Promise<AppWindow | null> {
  if (!bridge()) return null;
  const name = paneFrame(crypto.randomUUID());
  const ask = () => window.open(PANE_PAGE, name, boundsFeatures(bounds));
  let view = ask();
  // None opens while another closes, as when one review's windows make way for the next one's.
  for (const until = Date.now() + REFUSED_MS; !view && Date.now() < until; view = ask()) await new Promise(done => setTimeout(done, 50));
  if (!view) return null;
  const give = () => { try { view.close(); } catch { /* It has gone already. */ } return null; };
  const until = Date.now() + READY_MS;
  // The window starts on a blank page, and everything done to that one is lost when its own arrives.
  while (!(view.location.pathname === PANE_PAGE && view.document.readyState === "complete")) {
    if (view.closed || Date.now() > until) return give();
    await new Promise(done => setTimeout(done, 5));
    if (view.closed) return null;
  }
  const child = view.document;
  makeNodesHere(child);
  child.documentElement.dataset.paneWindow = "";
  const stopRoot = mirrorRoot(child);
  const styles = copyStyles(view);
  const stop = () => { stopRoot(); styles.stop(); };
  await Promise.race([styles.ready, new Promise(done => setTimeout(done, READY_MS))]);
  if (view.closed) { stop(); return null; }
  const opened: AppWindow = { id, name, view, document: child };
  const onFocus = () => touch(id);
  view.addEventListener("focus", onFocus);
  view.addEventListener("pointerdown", onFocus, true);
  view.addEventListener("pagehide", () => {
    if (leaving || !closers.has(opened)) return;
    gone();
    drop(opened);
  });
  closers.set(opened, stop);
  recent = [...recent, id];
  changed([...windows, opened]);
  return opened;
}

/** Takes a window out of the app's hands. Nothing of the app is drawn in it after this. */
function drop(window: AppWindow) {
  const stop = closers.get(window);
  if (!stop) return false;
  closers.delete(window);
  stop();
  recent = recent.filter(id => id !== window.id);
  away.delete(window.name);
  changed(windows.filter(other => other !== window));
  return true;
}

/** Closes a window that has nothing left in it. */
export function closeWindowNow(window: AppWindow) {
  if (drop(window)) window.view.close();
}

/** What gives each window its input back. Null while the app takes input. */
let stopped: (() => void)[] | null = null;
/**
 * Stops keys and clicks in every window while the desktop replaces the page, so that nothing typed goes with it. A page
 * that stays after all has the keyboard back where it was.
 */
export function stopInput(stop: boolean, all: readonly AppWindow[] = windows) {
  if (stop === (stopped !== null)) return;
  const giveBack = stopped;
  stopped = stop ? all.map(({ document }) => {
    const root = document.documentElement;
    const active = document.activeElement as HTMLElement | null;
    root.inert = true;
    active?.blur();
    return () => { root.inert = false; active?.focus({ preventScroll: true }); };
  }) : null;
  for (const give of giveBack ?? []) give();
}

/** Hears where the reviewer puts each pane window. Returns how to stop. */
export const onBounds = (listener: (window: AppWindow, bounds: Bounds) => void): (() => void) =>
  bridge()?.onBounds((name, bounds) => {
    const window = windows.find(window => window.name === name && window !== mainWindow);
    if (window) listener(window, bounds);
  }) ?? (() => {});

if (here) {
  here.addEventListener(STOP_INPUT, event => stopInput((event as CustomEvent<boolean>).detail));
  // A shortcut is heard with nothing in focus. This is asked for first, so it comes before every other listener.
  listen("window", "keydown", event => { if (stopped) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  bridge()?.onFocus(name => { const window = windows.find(window => window.name === name); if (window) touch(window.id); });
  bridge()?.onAway((name, is) => { if (is) away.add(name); else away.delete(name); });
  here.addEventListener("focus", () => touch(MAIN));
  here.addEventListener("pointerdown", () => touch(MAIN), true);
  here.addEventListener("beforeunload", () => {
    leaving = true;
    // Should this page stay after all, it has still to hear of any window that went.
    setTimeout(() => { leaving = false; for (const window of windows) if (window.view.closed) drop(window); }, READY_MS);
  });
  // This page draws every window, so none may outlast it. Their panes have nowhere to go now, and none is moved.
  here.addEventListener("pagehide", () => {
    leaving = true;
    for (const window of windows) if (window !== mainWindow) window.view.close();
  });
}

/** A scroller's place, and the words it showed there for when it comes back at another width. */
function holdScroll(el: Element): () => void {
  const { scrollTop, scrollLeft } = el;
  const box = el.getBoundingClientRect();
  const inset = Math.min(48, box.height / 3);
  const seen = scrollTop > 0 && box.height > 0 ? el.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + inset) : null;
  const mark = seen && seen !== el && el.contains(seen) ? seen : null;
  const offset = mark ? mark.getBoundingClientRect().top - box.top : 0;
  const width = el.clientWidth;
  return () => {
    el.scrollTop = scrollTop;
    el.scrollLeft = scrollLeft;
    if (mark && el.contains(mark) && el.clientWidth !== width) el.scrollTop += mark.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
  };
}

const held = new WeakMap<HTMLElement, () => void>();
/** How long a row takes to find its widths when a pane joins it, sidebar and all. */
const SETTLING = 500;

/**
 * Reads what the browser drops when an element moves: how far everything in it is scrolled, the focus, and the selection.
 * `transplant` puts them back. Call it while the page still shows the element as the reviewer sees it: once React has
 * changed the rows round it, it has had another width, and what it was scrolled to has moved.
 */
export function holdPlace(node: HTMLElement) {
  const from = node.ownerDocument;
  const scrollers = [...node.querySelectorAll("*")].filter(el => el.scrollTop || el.scrollLeft);
  const places = scrollers.map(holdScroll);
  const scroll = () => { for (const restore of places) restore(); };
  const active = node.contains(from.activeElement) ? from.activeElement as HTMLElement : null;
  const selection = from.getSelection();
  const words = selection?.rangeCount && node.contains(selection.anchorNode) && node.contains(selection.focusNode)
    ? [selection.anchorNode!, selection.anchorOffset, selection.focusNode!, selection.focusOffset] as const : null;
  held.set(node, () => {
    scroll();
    // The row may have more than one width before it is done, and the reviewer keeps their place through them all. Their own hand ends it.
    const sizes = new ResizeObserver(scroll);
    for (const scroller of scrollers) sizes.observe(scroller);
    const done = new AbortController();
    done.signal.addEventListener("abort", () => sizes.disconnect());
    for (const type of ["wheel", "pointerdown", "keydown"]) node.addEventListener(type, () => done.abort(), { capture: true, passive: true, signal: done.signal });
    setTimeout(() => done.abort(), SETTLING);
    // Whoever has the keyboard in the window it arrives in keeps it.
    if (!adrift(node)) return;
    if (node.contains(active)) active?.focus({ preventScroll: true });
    if (words && node.contains(words[0]) && node.contains(words[2])) node.ownerDocument.getSelection()?.setBaseAndExtent(...words);
  });
}

/** Moves an element to another place, in any window, and puts it back as it was held there. */
export function transplant(node: HTMLElement, place: () => void) {
  if (!held.has(node)) holdPlace(node);
  const restore = held.get(node);
  held.delete(node);
  place();
  resettleObservers(node);
  restore?.();
}
