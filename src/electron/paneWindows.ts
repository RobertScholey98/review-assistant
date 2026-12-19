import { ipcMain, screen, type BrowserWindow, type BrowserWindowConstructorOptions, type HandlerDetails, type WindowOpenHandlerResponse } from "electron";
import { isPaneRequest, PANE_PAGE, PANE_WINDOW_MIN, PANE_WINDOWS, placeDropped, placeWindow, readBounds, readPlace, type Bounds } from "../core/panes/window";

/** Long enough that a window being dragged or resized is written down once, when it has stopped. */
const SETTLED_MS = 250;
/** The longest a closing window keeps another from opening. */
const CLOSING_MS = 1000;

export type PaneWindows = {
  /** Answers a request for a window of panes, or null for any other request, which the app's link rules take. */
  request(details: HandlerDetails): WindowOpenHandlerResponse | null;
  all(): BrowserWindow[];
};

/**
 * The windows that hold panes moved out of the main one. The main window's page opens each, draws everything in it and
 * moves its panes, so it runs no script of its own and has no preload. What the page may ask for is a window at the
 * one empty page, and where it would like it; everything else about the window is decided here.
 */
export function registerPaneWindows(main: BrowserWindow, origin: string, { frame, adopt }: {
  /** How the app's windows look: the title bar, the colours and the icon. */
  frame: () => BrowserWindowConstructorOptions;
  /** Puts a new window under the rules every app window keeps. */
  adopt: (window: BrowserWindow) => void;
}): PaneWindows {
  const host = main.webContents;
  const windows = new Map<string, BrowserWindow>();
  /** Where a window still to be shown was dropped. macOS brings a window wholly on to the screen as it shows, so it is put there again after. */
  const dropped = new WeakMap<BrowserWindow, Bounds>();
  let asked = 0;
  /** Windows on their way out. The page still has to take their panes back, and never hears of it if it is waiting for a window just then. */
  const closing = new Set<BrowserWindow>();
  const tell = (channel: string, ...args: unknown[]) => { if (!host.isDestroyed()) host.send(channel, ...args); };
  /** The free room of every screen, the main window's first. */
  const areas = () => [screen.getDisplayMatching(main.getBounds()), ...screen.getAllDisplays()].map(display => display.workArea);
  const all = () => [...windows.values()].filter(window => !window.isDestroyed());

  const request: PaneWindows["request"] = (details) => {
    if (!isPaneRequest(details, origin)) return null;
    if (closing.size || windows.size + asked >= PANE_WINDOWS || windows.has(details.frameName)) return { action: "deny" };
    asked++;
    return {
      action: "allow",
      // Its panes are part of the main window's page, so a window must never outlive that page.
      outlivesOpener: false,
      overrideBrowserWindowOptions: {
        ...frame(),
        ...placeWindow(readBounds(details.features), areas()),
        minWidth: PANE_WINDOW_MIN.width,
        minHeight: PANE_WINDOW_MIN.height,
        title: "Review Assistant",
        // It is shown once its panes are in it.
        show: false,
        // Nothing is inherited from the main window, so each of these is said here. With no preload the window has no
        // bridge of its own: whatever it asks of the main process is asked by the main window's page.
        webPreferences: {
          contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
          sandbox: true, webSecurity: true, webviewTag: true, preload: undefined,
        },
      },
    };
  };

  host.on("did-create-window", (window, { frameName }) => {
    asked = Math.max(0, asked - 1);
    windows.set(frameName, window);
    // The main window's page draws every window, and a covered window's page is slowed down unless it is told not to be.
    if (windows.size === 1) host.setBackgroundThrottling(false);
    window.on("close", () => {
      closing.add(window);
      // One that stays after all must not keep every later window away.
      setTimeout(() => closing.delete(window), CLOSING_MS);
    });
    window.once("closed", () => {
      closing.delete(window);
      clearTimeout(timer);
      windows.delete(frameName);
      if (windows.size === 0 && !host.isDestroyed()) host.setBackgroundThrottling(true);
    });
    adopt(window);
    // It loads its page once. Anything after that has thrown away what the app drew, so the window goes with it.
    let loaded = false;
    const contents = window.webContents;
    contents.on("will-frame-navigate", event => { if (loaded || !event.isMainFrame || event.url !== origin + PANE_PAGE) event.preventDefault(); });
    contents.on("did-navigate", (_event, url) => {
      if (loaded || url !== origin + PANE_PAGE) return window.destroy();
      loaded = true;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (!window.isDestroyed() && window.isVisible() && !window.isFullScreen() && !window.isMinimized()) tell("panes:bounds", frameName, window.getBounds()); }, SETTLED_MS);
    };
    window.on("move", settled);
    window.on("resize", settled);
    watch(window, frameName);
  });
  /** What the page can't see for itself of where a window is: which had the keyboard last, and which are put away in the Dock. */
  const watch = (window: BrowserWindow, name: string) => {
    window.on("focus", () => tell("panes:focus", name));
    window.on("minimize", () => tell("panes:away", name, true));
    window.on("restore", () => tell("panes:away", name, false));
  };
  watch(main, "");

  // The page that drew these windows has gone, and left alone they would stay on the screen with nobody behind them.
  const clear = () => { asked = 0; for (const window of all()) window.destroy(); };
  host.on("did-navigate", clear);
  host.on("render-process-gone", clear);
  main.once("closed", clear);

  const trusted = (event: Electron.IpcMainInvokeEvent) => event.sender === host && event.senderFrame === host.mainFrame && new URL(event.senderFrame.url).origin === origin;
  /** The main window goes by no name. */
  const named = (name: unknown) => {
    const window = name === "" ? main : typeof name === "string" ? windows.get(name) : undefined;
    return window && !window.isDestroyed() ? window : null;
  };
  /** Brings a window to the front, with the keyboard or without taking it, shows a pane window where it stands, or hides one. */
  ipcMain.handle("panes:show", (event, name: unknown, how: unknown) => {
    const window = trusted(event) ? named(name) : null;
    if (!window) return false;
    if (how === "front") {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    } else if (how === "raise") {
      if (window.isMinimized()) window.restore();
      else window.moveTop();
    } else if (window === main) return false;
    else if (how === "hide") window.hide();
    else if (!window.isVisible()) window.showInactive();
    const place = dropped.get(window);
    if (place && window.isVisible()) {
      dropped.delete(window);
      window.setBounds(place);
    }
    return true;
  });
  /** Puts a pane window where one of its panes was let go. Answers where it stands, or null when it can't. */
  ipcMain.handle("panes:place", (event, name: unknown, at: unknown) => {
    const window = trusted(event) && name !== "" ? named(name) : null;
    const wanted = readPlace(at);
    if (!window || !wanted) return null;
    const place = placeDropped(wanted, areas());
    if (window.isVisible()) window.setBounds(place);
    else dropped.set(window, place);
    return place;
  });
  return { request, all };
}
