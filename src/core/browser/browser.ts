import { parseProjectId, type ProjectId } from "../types";

/**
 * The rules of the in-app browser, kept free of Electron and the DOM so the main process, the pane and the tests share
 * them. The interaction design and the hardening follow T3 Code's preview browser (see runtime/UPSTREAM.md).
 */

const PARTITION = "persist:review-browser-";

/**
 * The session a project's pages live in, apart from the app's own and from every other project's. The project's id is a
 * digest of its repository's Git folder, so every review of a project shares one session and a new review keeps its logins.
 */
export const browserPartition = (project: ProjectId): string => PARTITION + project;

/** Whether a partition is one `browserPartition` names. will-attach-webview refuses any other. */
export const isBrowserPartition = (name: unknown): name is string =>
  typeof name === "string" && name.startsWith(PARTITION) && parseProjectId(name.slice(PARTITION.length)) !== null;

/** What the main process can tell the reviewer about a page, by the only names it may send. */
export const PAGE_NOTICES = {
  download: "Downloads are off in the browser pane. Open the page in your browser to save a file.",
  blocked: "The page tried to open an address the browser pane doesn't load.",
  windows: "The page asked for windows faster than one a second. The extra ones were not opened.",
  flood: "The page flooded its console and was stopped before it slowed the app.",
  print: "Printing is off in the browser pane. Open the page in your browser to print.",
  form: "This page came from a submitted form. It was loaded again without sending the form.",
} as const;
export type PageNotice = keyof typeof PAGE_NOTICES;

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const WEB = new Set(["http:", "https:"]);

export type Address = { readonly kind: "ok"; readonly url: string } | { readonly kind: "refused"; readonly reason: string };
const refused = (reason: string): Address => ({ kind: "refused", reason });

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The port a URL reaches, with the scheme's default filled in. */
function portOf(url: URL): string {
  return url.port || (url.protocol === "https:" || url.protocol === "wss:" ? "443" : "80");
}

/**
 * Whether a page in the pane may ask for this URL. Only the web is allowed, and never the app's own server: any host on
 * the app's port is refused, so another name for this machine (localhost, [::1], a DNS name that resolves here) can't
 * reach it either.
 */
export function guestMayLoad(url: string, appOrigin: string): boolean {
  const target = parse(url);
  const app = parse(appOrigin);
  if (target === null || app === null) return false;
  if (!WEB.has(target.protocol) && target.protocol !== "ws:" && target.protocol !== "wss:") return false;
  return portOf(target) !== portOf(app);
}

/**
 * Whether a request from the pane's session is stopped before it leaves: anything for the app's port, and any local
 * file. Other schemes (the DevTools window's own, a blob, a data URL) are Chromium's to rule on, and the navigation
 * rules decide which of them a page may be.
 */
export function guestRequestBlocked(url: string, appOrigin: string): boolean {
  const target = parse(url);
  if (target === null) return true;
  if (target.protocol === "file:") return true;
  return /^(?:https?|wss?):$/.test(target.protocol) && !guestMayLoad(url, appOrigin);
}

/** Whether the pane may show this URL as a page: the web only, and never the app itself. */
export function guestMayOpen(url: string, appOrigin: string): boolean {
  const target = parse(url);
  return target !== null && WEB.has(target.protocol) && target.username === "" && target.password === "" && guestMayLoad(url, appOrigin);
}

/**
 * What the reviewer typed in the address bar, as a URL. A bare local address gets http, any other bare host https. This
 * is a browser for pages under test, not a search box, so words that are no address are refused with a reason.
 */
export function readAddress(text: string, appOrigin: string): Address {
  const typed = text.trim();
  if (typed === "") return refused("Enter an address.");
  if (/\s/.test(typed)) return refused("Enter an http or https address.");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(typed);
  // "localhost:3000" parses as a scheme, so a host and port is read as an address first.
  const hostPort = /^[^/?#:@]+:\d+(?:[/?#]|$)/.test(typed);
  const candidate = scheme && !hostPort ? typed : (LOOPBACK.test(typed) ? "http://" : "https://") + typed;
  const url = parse(candidate);
  if (url === null || !WEB.has(url.protocol) || url.hostname === "") return refused("Enter an http or https address.");
  if (url.username !== "" || url.password !== "") return refused("Leave the user name and password out of the address.");
  if (!guestMayLoad(url.href, appOrigin)) return refused("That address is Review Assistant itself.");
  return { kind: "ok", url: url.href };
}

/** The address as the bar shows it at rest: no scheme for plain http, where the host and port are what matter. */
export function displayAddress(url: string): string {
  return url.startsWith("http://") ? url.slice("http://".length) : url;
}

/**
 * The page to show after the application came back somewhere else. A page on the old origin moves to the same path,
 * query and fragment on the new one; any other page stays where it is.
 */
export function followOrigin(url: string, from: string | null, to: string | null): string | null {
  if (from === null || to === null || from === to) return null;
  const page = parse(url);
  const next = parse(to);
  if (page === null || next === null || page.origin !== from) return null;
  return next.origin + page.pathname + page.search + page.hash;
}

/** The port the project usually uses, and where the review's own copy runs instead. */
export type ReviewCopy = { readonly usual: number; readonly origin: string };
const THIS_MACHINE = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The same place on the review's copy, for an address at the project's usual port on this machine. Null for any other
 * address, and while the copy is on its usual port. Another instance of the project may hold that port, so a link from the
 * review goes through this. An address the reviewer typed does not: the pane only offers the way over.
 */
export function onReviewCopy(url: string, copy: ReviewCopy | null): string | null {
  const page = parse(url);
  const next = copy === null ? null : parse(copy.origin);
  if (copy === null || page === null || next === null) return null;
  if (page.protocol !== "http:" || !THIS_MACHINE.has(page.hostname) || portOf(page) !== String(copy.usual) || page.origin === next.origin) return null;
  return next.origin + page.pathname + page.search + page.hash;
}

export type LoadFailure = { readonly title: string; readonly detail: string; readonly code: string };

const FAILURES: Record<string, string> = {
  ERR_CONNECTION_REFUSED: "Nothing is listening at this address. The application may have stopped.",
  ERR_CONNECTION_RESET: "The connection was reset before the page arrived.",
  ERR_CONNECTION_CLOSED: "The server closed the connection without answering.",
  ERR_EMPTY_RESPONSE: "The server answered with nothing.",
  ERR_NAME_NOT_RESOLVED: "No server was found with this name.",
  ERR_INTERNET_DISCONNECTED: "This computer is offline.",
  ERR_ADDRESS_UNREACHABLE: "The address can't be reached from this computer.",
  ERR_CONNECTION_TIMED_OUT: "The server took too long to answer.",
  ERR_TIMED_OUT: "The server took too long to answer.",
  ERR_BLOCKED_BY_CLIENT: "Review Assistant doesn't open this address in the browser pane.",
  ERR_TOO_MANY_REDIRECTS: "The page redirected too many times.",
};

/** ERR_ABORTED is a navigation the page or the reviewer replaced, not a failure. */
export const ABORTED = -3;

/** A failed main-frame load, in the reviewer's words. Certificate errors are never bypassed, so they say so. */
export function loadFailure(code: number, description: string, url: string): LoadFailure | null {
  if (code === ABORTED || code === 0) return null;
  const host = parse(url)?.host || "this page";
  const label = description || "ERR_FAILED";
  const detail = label.startsWith("ERR_CERT_") || label.startsWith("ERR_SSL_")
    ? "Its certificate isn't trusted, and the browser pane doesn't bypass certificate errors."
    : FAILURES[label] ?? "The page failed to load.";
  return { title: "Can't reach " + host, detail, code: label };
}

export type GuestKey = { readonly key: string; readonly shift: boolean; readonly meta: boolean; readonly control: boolean; readonly alt: boolean };
export type GuestKeyAction =
  | { readonly kind: "app"; readonly key: GuestKey; readonly focusHost: boolean }
  | { readonly kind: "address" }
  | { readonly kind: "reload" }
  | { readonly kind: "tab"; readonly action: "new" | "close" }
  | null;

/**
 * What a key pressed inside the page means to the app. Only the app's window shortcuts and the browser's own few are
 * taken; every other key, including every plain letter, stays with the page being tested.
 */
export function guestKeyAction(input: GuestKey, mac: boolean): GuestKeyAction {
  const command = mac ? input.meta && !input.control : input.control && !input.meta;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  if (key === "F6" && !input.meta && !input.control && !input.alt) return { kind: "app", key: { ...input, key }, focusHost: true };
  if (!command || input.alt) return null;
  if (key === "b" && !input.shift) return { kind: "app", key: { ...input, key }, focusHost: false };
  if (key === "l" && !input.shift) return { kind: "address" };
  if (key === "r") return { kind: "reload" };
  if (key === "t" && !input.shift) return { kind: "tab", action: "new" };
  if (key === "w" && !input.shift) return { kind: "tab", action: "close" };
  return null;
}

/** What lies under a right-click in the page, as Electron reports it. */
export type PageMenuTarget = {
  readonly linkURL: string;
  readonly mediaType: string;
  readonly srcURL: string;
  readonly isEditable: boolean;
  readonly selectionText: string;
  readonly editFlags: { readonly canCut: boolean; readonly canCopy: boolean; readonly canPaste: boolean; readonly canSelectAll: boolean };
};
export type PageMenuAction =
  | "back" | "forward" | "reload" | "open-link" | "open-link-outside" | "copy-link" | "copy-image" | "copy-image-address"
  | "cut" | "copy" | "paste" | "select-all" | "inspect";
export type PageMenuItem = { readonly action: PageMenuAction; readonly label: string; readonly enabled: boolean };

/**
 * The page's right-click menu, as groups with a rule between them. An item that has nothing to act on is left out, and
 * so is any action on an address the pane would not open itself. Editing items that don't apply just now are dimmed.
 */
export function pageMenu(target: PageMenuTarget, history: { readonly back: boolean; readonly forward: boolean }, appOrigin: string): PageMenuItem[][] {
  const item = (action: PageMenuAction, label: string, enabled = true): PageMenuItem => ({ action, label, enabled });
  const image = target.mediaType === "image";
  const flags = target.editFlags;
  return [
    [...(history.back ? [item("back", "Back")] : []), ...(history.forward ? [item("forward", "Forward")] : []), item("reload", "Reload")],
    guestMayOpen(target.linkURL, appOrigin)
      ? [item("open-link", "Open link in new tab"), item("open-link-outside", "Open link in your browser"), item("copy-link", "Copy link address")] : [],
    [...(image ? [item("copy-image", "Copy image")] : []), ...(image && guestMayOpen(target.srcURL, appOrigin) ? [item("copy-image-address", "Copy image address")] : [])],
    target.isEditable || target.selectionText.trim() !== ""
      ? [item("cut", "Cut", flags.canCut), item("copy", "Copy", flags.canCopy), item("paste", "Paste", flags.canPaste), item("select-all", "Select all", flags.canSelectAll)] : [],
    [item("inspect", "Inspect element")],
  ].filter((group) => group.length > 0);
}

export type Viewport = { readonly name: string; readonly width: number; readonly height: number };

/**
 * A short list from T3's device presets: one small phone, one current phone, one tablet and one small laptop. T3 has no
 * laptop by name: its 1280 × 800 preset is called Nest Hub Max, and here it stands for one.
 */
export const VIEWPORTS: readonly Viewport[] = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14 Pro Max", width: 430, height: 932 },
  { name: "iPad Mini", width: 768, height: 1024 },
  { name: "Laptop", width: 1280, height: 800 },
];

/**
 * A device viewport drawn in the room the pane has: the page is laid out at the device's size and scaled down to fit,
 * never up, centred in the room.
 */
export function fitViewport(room: { width: number; height: number }, viewport: Pick<Viewport, "width" | "height">) {
  const scale = room.width <= 0 || room.height <= 0 ? 1 : Math.min(1, room.width / viewport.width, room.height / viewport.height);
  const width = viewport.width * scale;
  const height = viewport.height * scale;
  return { scale, left: Math.max(0, (room.width - width) / 2), top: Math.max(0, (room.height - height) / 2), width, height };
}

export type BrowserTab = {
  readonly id: number;
  readonly url: string;
  /** How many times the app told the tab to load `url`, so the same address can be asked for twice. */
  readonly ask: number;
  /** The address the tab was last asked for and the one that request settled at, which differ when the page redirects. */
  readonly from?: string;
  readonly to?: string;
  /** Set on a tab a page opened: the tab of that page, or null when it has gone. */
  readonly opener?: number | null;
};
export type BrowserTabs = { readonly tabs: readonly BrowserTab[]; readonly active: number; readonly next: number };
/** Each tab is a page with its own process, so the pane stops at a number a reviewer can still read in the strip. */
export const MAX_TABS = 8;

const blank = (id: number): BrowserTab => ({ id, url: "", ask: 0 });
export const NO_TABS: BrowserTabs = { tabs: [blank(1)], active: 1, next: 2 };

const replaceTab = (state: BrowserTabs, id: number, change: (tab: BrowserTab) => BrowserTab): BrowserTabs =>
  ({ ...state, tabs: state.tabs.map((tab) => (tab.id === id ? change(tab) : tab)) });

/**
 * A page link from the review. The tab already showing that page comes forward as it is, so what the reviewer typed
 * there stays. So does the tab the link's own redirect left somewhere else, until it goes elsewhere again. Otherwise the
 * page takes an empty tab, or a new one, or the current one when the strip is full.
 */
export function openPage(state: BrowserTabs, url: string): BrowserTabs {
  // The page reports its address in full form, so a link spelled another way (no trailing slash) is still that page.
  const wanted = canonical(url);
  const showing = state.tabs.find((tab) => tab.url !== "" && canonical(tab.url) === wanted)
    ?? state.tabs.find((tab) => tab.url !== "" && tab.from === wanted && tab.to === canonical(tab.url));
  if (showing) return { ...state, active: showing.id };
  const current = state.tabs.find((tab) => tab.id === state.active);
  if (current && (current.url === "" || state.tabs.length >= MAX_TABS)) return replaceTab(state, current.id, (tab) => ({ ...tab, url, ask: tab.ask + 1 }));
  return { tabs: [...state.tabs, { id: state.next, url, ask: 1 }], active: state.next, next: state.next + 1 };
}

function canonical(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** An empty tab the reviewer asked for. A full strip stays as it is. */
export function newTab(state: BrowserTabs): BrowserTabs {
  return state.tabs.length < MAX_TABS ? { tabs: [...state.tabs, blank(state.next)], active: state.next, next: state.next + 1 } : state;
}

/**
 * A window a page asked for, as a tab. It comes to the front only when the page that asked is in front and did not ask
 * for it behind, so a page the reviewer has left can't take the pane back. A full strip stays as it is.
 */
export function openWindow(state: BrowserTabs, url: string, opener: number | null, background: boolean): BrowserTabs {
  if (state.tabs.length >= MAX_TABS) return state;
  const front = !background && opener === state.active;
  return { tabs: [...state.tabs, { id: state.next, url, ask: 1, opener }], active: front ? state.next : state.active, next: state.next + 1 };
}

/**
 * Closing the current tab shows the tab whose page opened it, if that is still here. Any other shows its right-hand
 * neighbour, or the left one at the end. The last tab leaves an empty one.
 */
export function closeTab(state: BrowserTabs, id: number): BrowserTabs {
  const at = state.tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return state;
  const opener = state.tabs[at]!.opener;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return { tabs: [blank(state.next)], active: state.next, next: state.next + 1 };
  const next = tabs.find((tab) => tab.id === opener) ?? tabs[at] ?? tabs[at - 1]!;
  return { ...state, tabs, active: state.active === id ? next.id : state.active };
}

/** Where a tab is now, as its page reported it. Nothing is loaded for this. */
export function tabNavigated(state: BrowserTabs, id: number, url: string): BrowserTabs {
  return state.tabs.some((tab) => tab.id === id && tab.url !== url) ? replaceTab(state, id, (tab) => ({ ...tab, url })) : state;
}

/**
 * The page a request ended at. `asked` is the address it was made for, or null when the page moved on by itself just
 * after. A tab sent back to the place an earlier address settled at still stands for that earlier address.
 */
export function tabSettled(state: BrowserTabs, id: number, asked: string | null, url: string): BrowserTabs {
  return replaceTab(state, id, (tab) => ({ ...tab, url, to: canonical(url), from: asked === null || canonical(asked) === tab.to ? tab.from : canonical(asked) }));
}

/** Every tab on the application's old origin is sent to the same page on the new one, with the address it was asked for. */
export function followTabs(state: BrowserTabs, from: string | null, to: string | null): BrowserTabs {
  const move = (url: string | undefined) => (url ? followOrigin(url, from, to) : null);
  const tabs = state.tabs.map((tab) => {
    const url = move(tab.url);
    return url === null ? tab : { ...tab, url, ask: tab.ask + 1, from: move(tab.from) ?? tab.from, to: move(tab.to) ?? tab.to };
  });
  return tabs.some((tab, i) => tab !== state.tabs[i]) ? { ...state, tabs } : state;
}

/** What the review remembers of the pane: the addresses in order and which was in front. */
export function savedTabs(state: BrowserTabs): { urls: string[]; active: number } {
  const open = state.tabs.filter((tab) => tab.url !== "");
  return { urls: open.map((tab) => tab.url), active: Math.max(0, open.findIndex((tab) => tab.id === state.active)) };
}

/** The remembered tabs, with anything that is no longer an address the pane may show left out. */
export function restoreTabs(saved: unknown, appOrigin: string): BrowserTabs {
  const record = saved as { urls?: unknown; active?: unknown } | null;
  const urls = Array.isArray(record?.urls) ? record.urls.filter((url): url is string => typeof url === "string" && guestMayOpen(url, appOrigin)).slice(0, MAX_TABS) : [];
  if (urls.length === 0) return NO_TABS;
  const tabs = urls.map((url, i) => ({ id: i + 1, url, ask: 0 }));
  const front = typeof record?.active === "number" && Number.isInteger(record.active) && record.active >= 0 && record.active < tabs.length ? record.active : 0;
  return { tabs, active: tabs[front]!.id, next: tabs.length + 1 };
}
