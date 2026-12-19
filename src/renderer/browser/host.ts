/** What the Electron preload gives the browser pane. Absent in a plain browser, where a page link opens a tab as before. */
export type BrowserHost = {
  /** Loads the page again, past the cache when `fresh`. A page that came from a submitted form is loaded without it. */
  reload(id: number, fresh: boolean): Promise<boolean>;
  /**
   * Keeps the pages' histories as their guests are about to go, each for a token good for one try, and null where there is
   * none to keep. A `hidden` pane's wait until it shows again. Any kept before are forgotten, so none at all forgets them.
   */
  keep(ids: number[], hidden: boolean): (string | null)[];
  /** Hears whether the token a guest was made with brought its history back. One that didn't leaves no guest. Returns how to stop. */
  onReturned(listener: (token: string, good: boolean) => void): () => void;
  /** Clears the cookies, storage, service workers and cache of one project's pages. */
  clear(partition: string): Promise<boolean>;
  devtools(id: number): Promise<boolean>;
  capture(id: number): Promise<Uint8Array | null>;
  external(url: string): Promise<boolean>;
  /** A page asked for a new window, or the reviewer opened one of its links in a tab. Returns how to stop listening. */
  onOpen(listener: (opened: { url: string; opener: number; background: boolean }) => void): () => void;
  /** The reviewer pressed a key or button in this guest's page for the first time since it loaded. */
  onPress(listener: (id: number) => void): () => void;
  /** A key pressed in a page that belongs to the app, for the window the page is in. Returns how to stop listening. */
  onKey(listener: (key: RelayedKey) => void): () => void;
  readonly reloadShortcut: string;
  readonly freshReloadShortcut: string;
  readonly tabShortcut: string;
};
export type RelayedKey = { readonly key: string; readonly shift: boolean; readonly meta: boolean; readonly control: boolean };

/** The parts of Electron's <webview> element the pane uses. Each needs `dom-ready` first. */
export type Guest = HTMLElement & {
  loadURL(url: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  stop(): void;
  getTitle(): string;
  getWebContentsId(): number;
};

const mac = typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);

export function browserHost(): BrowserHost | null {
  const host = (globalThis as { reviewBrowser?: Omit<BrowserHost, "reloadShortcut" | "freshReloadShortcut" | "tabShortcut"> }).reviewBrowser;
  if (!host || typeof host.clear !== "function") return null;
  return { reload: host.reload, keep: host.keep, onReturned: host.onReturned, clear: host.clear, devtools: host.devtools, capture: host.capture, external: host.external, onOpen: host.onOpen, onPress: host.onPress, onKey: host.onKey,
    reloadShortcut: mac ? "⌘R" : "Ctrl+R", freshReloadShortcut: mac ? "⇧⌘R" : "Ctrl+Shift+R", tabShortcut: mac ? "⌘T" : "Ctrl+T" };
}
