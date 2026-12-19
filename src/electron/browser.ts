import { app, ipcMain, session, shell, type BrowserWindow, type NavigationEntry, type Session, type WebContents } from "electron";
import { guestKeyAction, guestMayLoad, guestMayOpen, guestRequestBlocked, isBrowserPartition, type PageNotice } from "../core/browser/browser";
import { keepHistories, returningToken, type PageHistory, type PagePast } from "../core/browser/history";
import { pageContextMenu } from "./browserMenu";
import { refusePrinting } from "./browserPrint";

/** Each project's session, hardened once, before the first page in it exists. A guest in any other is closed. */
const sessions = new Map<string, Session>();

/** Longer than Chromium takes to note the state of a loaded page: a second for one in view, five for one behind. */
const NOTED_MS = 7_000;

/**
 * The browser pane's guest pages, as the main process holds them. Every page in the pane is treated as hostile: it
 * gets its own session, no preload, no Node and no IPC, and it can never ask the app's own server for anything. The
 * shape follows T3 Code's desktop preview (apps/desktop/src/window/DesktopWindow.ts and src/preview), cut down to one
 * pane with no agent control. See runtime/UPSTREAM.md.
 *
 * Only `main` runs the app, so it alone is told of anything and asks for anything, wherever the pane stands. Every
 * window of the app can hold the pane, and what this returns puts one window's guests under these rules.
 */
export function registerBrowser(main: BrowserWindow, origin: string): (window: BrowserWindow) => void {
  const host = main.webContents;
  const guests = new Set<WebContents>();
  const reloads = new WeakMap<WebContents, (fresh: boolean) => void>();
  const histories = keepHistories<NavigationEntry>(origin);
  // No page asks for a history that the app's own page left behind when it went.
  host.on("did-navigate", () => histories.forget());
  const mac = process.platform === "darwin";
  const tell = (channel: string, ...args: unknown[]) => { if (!host.isDestroyed()) host.send(channel, ...args); };

  const notice = (kind: PageNotice) => tell("browser:notice", kind);
  const sessionOf = (partition: string): Session => {
    const known = sessions.get(partition);
    if (known) return known;
    const made = session.fromPartition(partition);
    hardenSession(made, origin, notice);
    sessions.set(partition, made);
    return made;
  };

  /**
   * The history each page was brought back with. Chromium notes what stands in a page's forms only some seconds after it
   * loads, so a pane that moves again before then would leave with the forms empty.
   */
  const arrived = new WeakMap<WebContents, { readonly history: PageHistory<NavigationEntry>; settled: number | null }>();
  /** The history a page leaves with: the one it came with, while it is the same page, untouched and newly loaded. */
  const leaving = (guest: WebContents): PagePast<NavigationEntry> => {
    const now = guest.navigationHistory;
    const [length, index] = [now.length(), now.getActiveIndex()];
    const one = arrived.get(guest);
    const { entries } = one?.history ?? { entries: [] };
    const same = one && (one.settled === null || Date.now() - one.settled <= NOTED_MS) && one.history.index === index && entries.length === length && entries[index]?.url === guest.getURL();
    return { length, index, at: (n) => same ? entries[n]! : now.getEntryAtIndex(n) };
  };

  const hostGuests = (window: BrowserWindow) => {
    const embedder = window.webContents;
    /** The history for the page being attached. Electron asks, makes the page and says so in one turn, so it is always the next one's. */
    let returning: PageHistory<NavigationEntry> | null = null;
    // The page asks for a webview by writing the tag, so this is where its wishes are overruled. Nothing it set survives
    // except the size and the project's partition: no preload, no Node and its own renderer sandbox.
    embedder.on("will-attach-webview", (event, preferences, params) => {
      const src = params.src ?? "";
      const partition: unknown = params.partition;
      const token = returningToken(src);
      returning = null;
      if (!isBrowserPartition(partition) || (src !== "" && src !== "about:blank" && token === null && !guestMayOpen(src, origin))) {
        event.preventDefault();
        return;
      }
      if (token !== null) {
        returning = histories.claim(token, partition);
        tell("browser:returned", token, returning !== null);
        // Refused, the tab has no page at all until the pane loads its address afresh.
        if (returning === null) return event.preventDefault();
        // A page that has loaded anything can't be given a history, so it starts with none of its own.
        params.src = "";
      }
      sessionOf(partition);
      delete preferences.preload;
      delete (preferences as Record<string, unknown>).preloadURL;
      // Blink features named on the tag could hand the page raw browser interfaces.
      delete preferences.enableBlinkFeatures;
      // The page gets no native picker onto the reviewer's files or folders beyond an ordinary file input.
      preferences.disableBlinkFeatures = "FileSystemAccessLocal";
      preferences.safeDialogs = true;
      delete (params as Record<string, unknown>).preload;
      preferences.nodeIntegration = false;
      preferences.nodeIntegrationInSubFrames = false;
      preferences.nodeIntegrationInWorker = false;
      preferences.contextIsolation = true;
      preferences.sandbox = true;
      preferences.webSecurity = true;
      preferences.allowRunningInsecureContent = false;
      preferences.experimentalFeatures = false;
      preferences.plugins = false;
      preferences.webviewTag = false;
      preferences.navigateOnDragDrop = false;
      preferences.disableHtmlFullscreenWindowResize = true;
      preferences.additionalArguments = [];
      preferences.partition = partition;
      preferences.zoomFactor = 1;
      // The tag allows popups only so a page's request for a window reaches the guest's handler, which denies every
      // one and loads a web address in the pane instead. Without it Chromium drops the request unseen.
    });

    embedder.on("did-attach-webview", (_event, guest) => {
      guests.add(guest);
      guest.once("destroyed", () => guests.delete(guest));
      const openTab = (url: string, background: boolean) => tell("browser:open", { url, opener: guest.id, background });
      hardenGuest(guest, origin, notice, openTab);
      // Under the rules above from its first load. What it was sent with a form is not sent again: it is only fetched.
      // A page that can't be reached any more says so itself, as it does for any load.
      if (returning !== null) {
        arrived.set(guest, { history: returning, settled: null });
        guest.once("did-stop-loading", () => { const one = arrived.get(guest); if (one) one.settled = Date.now(); });
        guest.on("input-event", (_event, input) => { if (/^(?:mouseDown|mouseWheel|rawKeyDown|keyDown|char|touchStart)$/.test(input.type)) arrived.delete(guest); });
        guest.navigationHistory.restore(returning).catch(() => {});
      }
      returning = null;
      refusePrinting(guest, () => notice("print"));
      stopFloods(guest, () => notice("flood"));
      const reload = reloader(guest, () => notice("form"));
      reloads.set(guest, reload);
      // A link opened from the menu goes behind, as it does in any browser.
      pageContextMenu(window, guest, origin, { reload: () => reload(false), openTab: (url) => openTab(url, true) });

      // The reviewer's first press in a page: from then on, where it goes is their doing and not where a link led.
      let pressed = false;
      guest.on("did-navigate", () => { pressed = false; });
      guest.on("input-event", (_event, input) => {
        if (pressed || !/^(?:mouseDown|rawKeyDown|keyDown|touchStart)$/.test(input.type)) return;
        pressed = true;
        tell("browser:pressed", guest.id);
      });

      // The app keeps its window shortcuts while the page has focus. Everything else stays with the page.
      guest.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown") return;
        const action = guestKeyAction({ key: input.key, shift: input.shift, meta: input.meta, control: input.control, alt: input.alt }, mac);
        if (action === null) return;
        event.preventDefault();
        if (input.isAutoRepeat) return;
        if (action.kind === "reload") {
          reload(input.shift);
        } else if (action.kind === "address") {
          embedder.focus();
          tell("browser:command", "address");
        } else if (action.kind === "tab") {
          tell("browser:command", action.action === "new" ? "new-tab" : "close-tab");
        } else {
          // Focus can't be handed from the guest by the page, so the window takes it back before a pane change.
          if (action.focusHost) embedder.focus();
          tell("browser:key", action.key);
        }
      });
    });
  };

  const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    event.sender === host && event.senderFrame === host.mainFrame && safeOrigin(event.senderFrame?.url ?? "") === origin;
  const guestOf = (id: unknown) => [...guests].find((guest) => guest.id === id && !guest.isDestroyed()) ?? null;

  ipcMain.handle("browser:devtools", (event, id: unknown) => {
    const guest = trusted(event) ? guestOf(id) : null;
    if (guest === null) return false;
    if (guest.isDevToolsOpened()) guest.devToolsWebContents?.focus();
    else guest.openDevTools({ mode: "detach" });
    return true;
  });
  ipcMain.handle("browser:reload", (event, id: unknown, fresh: unknown) => {
    const guest = trusted(event) ? guestOf(id) : null;
    if (guest === null) return false;
    reloads.get(guest)?.(fresh === true);
    return true;
  });
  // The tabs are about to lose their pages, to a change of window or with a window that closes over a hidden pane. It
  // answers at once, so that nothing moves on between this and the pages going, and with tokens alone: a history is never
  // the app's page's to read or to write.
  const keep = (ids: readonly unknown[], hidden: boolean) => histories.keep(ids.map((id) => {
    const guest = guestOf(id);
    const partition = guest && [...sessions].find(([, own]) => own === guest.session)?.[0];
    return partition ? { partition, past: leaving(guest) } : null;
  }), hidden);
  ipcMain.on("browser:keep", (event, ids: unknown, hidden: unknown) => { event.returnValue = trusted(event) && Array.isArray(ids) ? keep(ids, hidden === true) : []; });
  // Everything the project's pages have kept. The pane loads its tabs again afterwards.
  ipcMain.handle("browser:clear", async (event, partition: unknown) => {
    if (!trusted(event) || !isBrowserPartition(partition)) return false;
    const pane = sessionOf(partition);
    histories.forget(partition);
    try {
      await pane.clearStorageData();
      await Promise.all([pane.clearCache(), pane.clearCodeCaches({}), pane.clearAuthCache()]);
    } catch {
      return false;
    }
    // A tab's session storage belongs to its page, not to the session. A page that doesn't answer is not waited for.
    await Promise.all([...guests].filter((guest) => !guest.isDestroyed() && guest.session === pane).map((guest) => Promise.race([
      guest.executeJavaScript("sessionStorage.clear()").catch(() => undefined),
      new Promise((done) => setTimeout(done, ANSWER_MS)),
    ])));
    return true;
  });
  // The picture is the page's pixels and nothing else, handed over as PNG bytes for the reviewer to attach.
  ipcMain.handle("browser:capture", async (event, id: unknown) => {
    const guest = trusted(event) ? guestOf(id) : null;
    if (guest === null) return null;
    const image = await guest.capturePage();
    return image.isEmpty() ? null : new Uint8Array(image.toPNG());
  });
  ipcMain.handle("browser:external", (event, url: unknown) => {
    if (!trusted(event) || typeof url !== "string" || !guestMayOpen(url, origin)) return false;
    void shell.openExternal(url);
    return true;
  });
  return hostGuests;
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const MAX_ADDRESS = 4096;
const POPUP_GAP_MS = 1000;
const RELOAD_START_MS = 400;
const ANSWER_MS = 500;
const FLOOD_LINES = 10_000;
const FLOOD_MS = 1000;

/**
 * Reloads a page, whoever asked. Electron holds a page that came from a submitted form until someone agrees to send the
 * form again, and nobody is asked, so a reload that starts nothing loads the page's address afresh instead.
 */
function reloader(guest: WebContents, notice: () => void): (fresh: boolean) => void {
  let settle = () => {};
  return (fresh) => {
    settle();
    const started = (event: { isMainFrame: boolean; isSameDocument: boolean }) => { if (event.isMainFrame && !event.isSameDocument) settle(); };
    const timer = setTimeout(() => {
      settle();
      // A page still being asked whether it may be left counts as loading: its reload is on the way.
      if (guest.isDestroyed() || guest.isLoadingMainFrame() || !/^https?:/.test(guest.getURL())) return;
      // With its fragment the same address would only move within the page that is there.
      void guest.loadURL(guest.getURL().replace(/#.*$/, "")).catch(() => {});
      notice();
    }, RELOAD_START_MS);
    settle = () => {
      clearTimeout(timer);
      guest.off("did-start-navigation", started);
      settle = () => {};
    };
    guest.on("did-start-navigation", started);
    if (fresh) guest.reloadIgnoringCache();
    else guest.reload();
  };
}

/**
 * Stops a page that logs without end. Chromium hands every line of a page's console to the main process, and a page in a
 * loop writes them several times faster than they can be taken, so the window and the server both wait behind them for
 * as long as it goes on. Chromium has no switch for it, so a page over the limit loses its process. The pane then treats it
 * as any page that crashed: it loads once more by itself, and after that waits for the reviewer.
 */
function stopFloods(guest: WebContents, notice: () => void): void {
  // Electron's own listener sends each line on to the window's webview element, where nothing hears it. That is
  // about a third of what a line costs here. DevTools has its own way to the console and loses nothing.
  guest.removeAllListeners("console-message");
  let since = 0;
  let lines = 0;
  guest.on("console-message", () => {
    const now = Date.now();
    if (now - since >= FLOOD_MS) { since = now; lines = 0; }
    if (++lines !== FLOOD_LINES) return;
    guest.forcefullyCrashRenderer();
    notice();
  });
}

/** The session a project's pages share. It grants nothing and reaches everything on the web except the app. */
function hardenSession(guestSession: Session, origin: string, notice: (kind: PageNotice) => void): void {
  // A page under test gets no camera, microphone, location, notifications, clipboard read or anything else. The one
  // thing granted is writing plain text or markup to the clipboard, so a page's own Copy button works.
  const granted = (permission: string) => permission === "clipboard-sanitized-write";
  guestSession.setPermissionRequestHandler((_contents, permission, callback) => callback(granted(permission)));
  guestSession.setPermissionCheckHandler((_contents, permission) => granted(permission));
  guestSession.setDevicePermissionHandler(() => false);
  // Subresources, fetches, frames and sockets pass here too, so no request from the pane reaches the app's server.
  guestSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: guestRequestBlocked(details.url, origin) });
  });
  // The pane shows the web. A local file never loads in it, whoever asks.
  guestSession.protocol.handle("file", () => new Response(null, { status: 403 }));
  // Nothing a page offers is written to disk.
  guestSession.on("will-download", (event) => {
    event.preventDefault();
    notice("download");
  });
}

/** One page of the pane: where it may go, and what a new window from it does. */
function hardenGuest(guest: WebContents, origin: string, notice: (kind: PageNotice) => void, openTab: (url: string, background: boolean) => void): void {
  const stay = (event: { preventDefault(): void }, url: string) => {
    if (url === "about:blank" || guestMayOpen(url, origin)) return;
    event.preventDefault();
    notice("blocked");
  };
  guest.on("will-navigate", (event, url) => stay(event, url));
  guest.on("will-redirect", (event, url) => stay(event, url));
  // A load the window itself asked for skips the two events above, so a page that is not the web is stopped as it
  // starts. Chromium's own error page is what a failed load shows under the pane's message.
  guest.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument || event.url === "about:blank" || event.url.startsWith("chrome-error://")) return;
    if (!guestMayOpen(event.url, origin)) {
      // Stopping inside the notification itself brings Electron down, so it waits for the next turn.
      setImmediate(() => { if (!guest.isDestroyed()) guest.stop(); });
      notice("blocked");
    }
  });
  guest.on("will-frame-navigate", (event) => {
    // Electron asks here first, and a navigation refused here never reaches will-navigate.
    if (event.isMainFrame) return stay(event, event.url);
    if (event.url !== "about:blank" && event.url !== "about:srcdoc" && !guestMayLoad(event.url, origin) && !/^(?:data|blob):/.test(event.url)) event.preventDefault();
  });
  // No page opens a window. A web address that asked for one opens as a tab of the pane; any other scheme (mailto,
  // file, a custom protocol) is dropped rather than handed to the system.
  // A page can ask as often as it likes, so one tab a second is the most it gets.
  let opened = 0;
  guest.setWindowOpenHandler(({ url, disposition }) => {
    const now = Date.now();
    if (url.length > MAX_ADDRESS || !guestMayOpen(url, origin)) notice("blocked");
    else if (now - opened < POPUP_GAP_MS) notice("windows");
    else {
      opened = now;
      openTab(url, disposition === "background-tab");
    }
    return { action: "deny" };
  });
  // A page that asks "leave this page?" would otherwise hold the address bar, Back and Reload: Electron cancels the
  // navigation unseen. The reviewer's controls win.
  guest.on("will-prevent-unload", (event) => event.preventDefault());
}

/**
 * A certificate error is never bypassed and an HTTP auth prompt is never answered: the app registers no
 * `certificate-error` or `login` listener, so Electron rejects the certificate and cancels the prompt. The one app-wide
 * rule added here is that a guest outside the pane's sessions doesn't live.
 */
export function refuseStrayGuests(): void {
  // Without a listener Electron answers a server's request for a client certificate with the first one in the
  // keychain. A page in the pane is never given one.
  app.on("select-client-certificate", (event, contents, _url, _list, callback) => {
    if (contents?.getType() !== "webview") return;
    event.preventDefault();
    (callback as (certificate?: Electron.Certificate) => void)();
  });
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() !== "webview") return;
    // From its first moment no guest opens a window. The pane's own handler replaces this one when it attaches.
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    // A guest that somehow attached outside every session hardened above is closed, not trusted.
    if (![...sessions.values()].includes(contents.session)) contents.close();
  });
}
