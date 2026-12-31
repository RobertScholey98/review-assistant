import { reviewRuntime } from "../server/launchRuntime";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell, type BrowserWindowConstructorOptions, type MessageBoxOptions, type WebContents } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../core/packageRoot";
import { OPEN_HOME_PATH } from "../core/about";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/prefs";
import { windowColours } from "../core/appearance/reviewTheme";
import { chosenTheme, nativeThemeSource, type AppearanceSettings } from "../core/appearance/themeChoice";
import { buildId, checkReviewHome, reviewHome, configureLaunch } from "../server/appData";
import { attachHost, connectHost, stopHost } from "../server/hostClient";
import { registerDictation } from "./dictation";
import { refuseStrayGuests, registerBrowser } from "./browser";
import { registerPaneWindows, type PaneWindows } from "./paneWindows";
import { registerPaneLabel } from "./paneLabel";
import { attachDesktop, keepHost, olderApp, stillThere, type HostClient } from "./hostLink";
import { followSettings, readSettings } from "./hostSettings";
import { askedBy, mainPage, type MainPage } from "./page";

function launchProfile() {
  try {
    const candidate = configureLaunch() === "rc";
    const home = reviewHome();
    reviewRuntime();
    checkReviewHome(home);
    return { home, candidate };
  } catch (error) {
    dialog.showErrorBox("revdoc couldn't start", error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const { home, candidate } = launchProfile();
const icon = fileURLToPath(new URL("assets/icon.png", packageRoot()));
// Electron's profile defaults to %APPDATA%\<name>, which is REVIEW_HOME's default too. Keeping it under home also
// scopes the single-instance lock to one home, so a test app on a temp home never focuses the user's window.
app.setPath("userData", join(home, "electron"));
if (candidate) {
  app.setPath("sessionData", join(home, "electron"));
  app.setPath("crashDumps", join(home, "electron", "crashes"));
  app.setAppLogsPath(join(home, "electron", "logs"));
}

/**
 * The app draws its own header. On Windows and Linux the native buttons overlay its right end in the header's own
 * colours, 8 px shorter than the header, so they never draw over the inset card's top edge. On macOS the traffic lights
 * sit at the header's left end, and the page leaves them room (styles.css, data-traffic-lights).
 */
const HEADER_HEIGHT = 48;
const OVERLAY_HEIGHT = HEADER_HEIGHT - 8;
const MAC = process.platform === "darwin";
const TRAFFIC_LIGHT_RADIUS = 7;
/** A window of panes has no header, only a strip to move it by (panes.css, data-pane-strip). */
const STRIP_HEIGHT = 32;
/** The settings the window is drawn in, as the page has them, so the native frame takes the same colours. */
let appearance: AppearanceSettings = DEFAULT_SETTINGS;
const coloursIn = (shown: "light" | "dark") => windowColours(chosenTheme(appearance, shown), shown);
const theme = () => coloursIn(nativeTheme.shouldUseDarkColors ? "dark" : "light");
const overlay = (height = OVERLAY_HEIGHT) => ({ color: theme()["app"], symbolColor: theme()["fg"], height });
/** How every window of the app is dressed, round a title bar the page draws `height` tall. */
const frame = (height: number, buttons: number): BrowserWindowConstructorOptions => ({
  icon,
  backgroundColor: theme()["app"],
  ...(MAC
    ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: height / 2 - TRAFFIC_LIGHT_RADIUS } }
    : { titleBarStyle: "hidden", titleBarOverlay: overlay(buttons) }),
});

/** A page of the desktop's own that says one thing, for a window with no host to load a page from. The window is moved by it. */
const notice = (words: string) => `<!doctype html><meta charset="utf-8"><title>revdoc</title><style>
  html { height: 100%; background: ${theme()["app"]}; color: ${theme()["fg"]}; font: 14px system-ui; -webkit-app-region: drag }
  body { height: 100%; margin: 0; display: grid; place-items: center; user-select: none; cursor: default }
</style><body><p role="status">${words}</p>`;

// Windows shows a notification only for an app with a model id.
if (process.platform === "win32") app.setAppUserModelId("io.github.robertscholey98.review-assistant");

/** What a step answers once the app is on its way out, so that nothing carries on behind the exit. */
const gone = new Promise<never>(() => {});

if (app.requestSingleInstanceLock()) {
  run().catch((error: unknown) => {
    dialog.showErrorBox("revdoc couldn't carry on", error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
} else {
  // The copy that holds the lock brings its own window forward. When that copy predates the host split, the user is told
  // why this version didn't open.
  void olderApp(home, { connectHost, attachHost, stopHost }).then((told) => {
    if (told !== null) dialog.showErrorBox("revdoc couldn't start", told);
    app.quit();
  });
}

async function run(): Promise<void> {
  let window: BrowserWindow | null = null;
  let panes: PaneWindows | null = null;
  let page: MainPage | null = null;
  app.on("second-instance", () => {
    if (window === null) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  await app.whenReady();
  if (MAC) app.dock?.setIcon(icon);
  Menu.setApplicationMenu(null);

  const paintFrame = () => {
    for (const [shown, buttons] of [[window, OVERLAY_HEIGHT], ...(panes?.all() ?? []).map(pane => [pane, STRIP_HEIGHT] as const)] as const) {
      if (shown === null || shown.isDestroyed()) continue;
      if (!MAC) shown.setTitleBarOverlay(overlay(buttons));
      shown.setBackgroundColor(theme()["app"] ?? "#000000");
    }
  };
  // The page follows prefers-color-scheme, which is the same setting, so the frame needs no word from the renderer.
  nativeTheme.on("updated", paintFrame);

  let settings: AppSettings | null = null;
  // The theme the user picks is the native one, so the page's prefers-color-scheme and the title bar overlay follow it,
  // the same way they follow the OS. A palette can change with no change of native theme, so the frame is painted here too.
  const apply = (next: AppSettings) => {
    settings = next;
    appearance = next;
    nativeTheme.themeSource = nativeThemeSource(next);
    paintFrame();
  };

  // A host that comes back can be on another port, so every rule below reads the origin when it is used. Before the
  // first host it is empty, which no page's origin matches.
  const origin = (): string => page?.origin() ?? "";
  let recording = (): boolean => false;
  const ALLOWED = new Set(["clipboard-sanitized-write", "notifications"]);
  session.defaultSession.setPermissionRequestHandler((sender, permission, callback, details) => {
    const microphone = permission === "media" && sender === window?.webContents && recording()
      && "mediaTypes" in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
    callback((ALLOWED.has(permission) || microphone) && details.isMainFrame && new URL(details.requestingUrl).origin === origin());
  });

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => { callback({ cancel: page?.astray(details.url) ?? false }); });

  /**
   * Quit, the window's close button and a host that can't be reached all leave this way, one at a time. pagehide alone
   * can be too late, so the page confirms its queued writes first. The host is left running: its work outlives the
   * window. This settles only when the user chooses to keep reviewing.
   */
  let leaving: Promise<void> | null = null;
  const close = (): Promise<void> => leaving ??= (async () => {
    try {
      if (window !== null && page !== null && !await page.save() && !window.isDestroyed()) {
        const result = await dialog.showMessageBox(window, {
          type: "warning", message: "Some recent edits may not have been saved.",
          detail: "Keep the review open to check your drafts and try again. An approval or comment that got no answer may have gone through, so look before you repeat it.",
          buttons: ["Keep reviewing", "Quit anyway"], defaultId: 0, cancelId: 0,
        });
        if (result.response !== 1) return;
      }
    } catch {
      // The window went while it was being asked, so there is nothing left to keep open.
    }
    app.exit(0);
    return gone;
  })().finally(() => { leaving = null; });
  /** Waits out a close that is under way, which ends only if the user stays. */
  const staying = async (): Promise<void> => { while (leaving !== null) await leaving; };
  const requestClose = (event: { preventDefault(): void }) => {
    event.preventDefault();
    void close();
  };
  app.on("before-quit", requestClose);
  app.on("window-all-closed", () => app.quit());

  /**
   * Every question is asked on the window. On macOS a message box with no parent blocks the main process and the app
   * can't close it, so a question that comes before the first host opens the window, empty, to stand on. None is asked
   * over a close that is under way: it waits, and is asked if the user stayed.
   */
  const ask = async (options: MessageBoxOptions): Promise<number> => {
    await staying();
    return (await dialog.showMessageBox(open(), options)).response;
  };
  const lose = async (): Promise<boolean> => await ask({
    type: "warning", message: "Some recent edits couldn't be saved.",
    detail: "revdoc's server stopped, and this window has to load again to reach the new one. Keep the page open if you want to copy your words first. An approval or comment that got no answer may have gone through, so look before you repeat it.",
    buttons: ["Keep the page open", "Load again"], defaultId: 0, cancelId: 0,
  }) === 1;

  /**
   * The one window. It is made when the first host is attached, or sooner and empty when a question needs somewhere to
   * stand. Everything registered here is registered once, for the life of the process.
   */
  const open = (): BrowserWindow => {
    if (window !== null) return window;
    const shown = window = new BrowserWindow({
      ...frame(HEADER_HEIGHT, OVERLAY_HEIGHT),
      width: 1440,
      height: 900,
      minWidth: 1100,
      minHeight: 720,
      title: "revdoc",
      // The browser pane hosts pages under test in a <webview>; browser.ts overrules everything such a tag asks for.
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true,
        preload: join(__dirname, "preload.cjs"),
        additionalArguments: ["--review-dictation"] },
    });
    shown.on("close", requestClose);
    const contents = shown.webContents;
    page = mainPage(contents, { closing: () => leaving !== null, lose });
    // macOS can deliver a discrete three-finger page gesture instead of wheel events.
    if (process.platform === "darwin") shown.on("swipe", (_event, direction) => {
      if (direction === "right" || direction === "left") contents.send("sidebar:swipe", direction);
    });
    // Preview profiles can share verified speech weights. No recordings or transcripts live here.
    const sharedHome = candidate ? home : reviewHome({ ...process.env, REVIEW_HOME: undefined });
    recording = registerDictation(contents, origin, join(sharedHome, "speech", "models"));

    /**
     * The rules every window of the app lives under, the main one and those that hold its panes. A link opened in one
     * never opens a window: a folder link and the window's own commands are links the main process acts on, and anything
     * else on the web, a T3 thread included, goes to the browser. No window may leave the server's origin.
     */
    const guard = (contents: WebContents) => {
      contents.setWindowOpenHandler((details) => {
        const opened = details.url;
        // Only the main window's page has panes to put in a window.
        const granted = contents === shown.webContents ? panes?.request(details) : null;
        if (granted) return granted;
        const target = new URL(opened);
        if (target.origin === origin() && target.pathname === "/main-window/focus") {
          // A notification's click brings back the window it came from.
          if (shown.isMinimized()) shown.restore();
          shown.show();
          shown.focus();
        } else if (target.origin === origin() && target.pathname === OPEN_HOME_PATH) {
          void shell.openPath(home);
        } else if (/^https?:$/.test(target.protocol) && target.origin !== origin()) void shell.openExternal(opened).catch(() => {});
        return { action: "deny" };
      });
      contents.on("will-frame-navigate", (event) => {
        if (new URL(event.url).origin !== origin()) event.preventDefault();
      });
    };

    // macOS hides the traffic lights in full screen, so the page gives their room back.
    const markFullScreen = (window: BrowserWindow) => {
      if (!MAC) return;
      const { webContents } = window;
      const mark = (on: boolean) => void webContents.executeJavaScript(`document.documentElement.toggleAttribute("data-fullscreen", ${on})`).catch(() => {});
      window.on("enter-full-screen", () => mark(true));
      window.on("leave-full-screen", () => mark(false));
      webContents.on("did-finish-load", () => mark(window.isFullScreen()));
    };
    refuseStrayGuests();
    const hostGuests = registerBrowser(shown, origin);
    const adopt = (window: BrowserWindow) => {
      guard(window.webContents);
      hostGuests(window);
      markFullScreen(window);
    };
    adopt(shown);
    panes = registerPaneWindows(shown, origin, { frame: () => frame(STRIP_HEIGHT, STRIP_HEIGHT), adopt });
    registerPaneLabel(shown, origin, () => ({ light: coloursIn("light"), dark: coloursIn("dark"), textSize: settings?.textSize }));

    // The dialog is the desktop's own now that the server has no window, and only the app's page may ask for it.
    const asked = askedBy(contents, origin);
    ipcMain.handle("desktop:pick-folder", async (event) => {
      if (!asked(event)) throw new Error("Invalid folder request.");
      const picked = await dialog.showOpenDialog(shown, { title: "Choose a repository", buttonLabel: "Choose", properties: ["openDirectory"] });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    });
    return shown;
  };

  // Closing the app never stops a host, not even one that was about to be replaced.
  const client: HostClient = { connectHost, attachHost, stopHost: async (...asked) => { await staying(); return stopHost(...asked); } };
  await keepHost({
    attach: () => attachDesktop({
      home, build: buildId, client,
      // A question the signal closes answers like Quit, and so does one that never opened because the work had ended.
      ask: async (signal) => {
        const restart = await ask({
          type: "question", message: "revdoc was updated, but the earlier version is still working.",
          detail: "It has a writer, a review or tests under way. revdoc opens by itself when that work ends. Restarting now interrupts it. A writer that is cut off carries on when revdoc is back.",
          buttons: ["Restart now", "Quit"], defaultId: 1, cancelId: 1, signal,
        }) === 0;
        // Stopping the one and starting the other can take most of a minute, in a window that may hold no page yet.
        if (restart || signal.aborted) page?.say(notice("revdoc is restarting its server. Your reviews open when it is ready."));
        return restart ? "restart" : "quit";
      },
    }),
    show: async (address, running) => {
      // Read before the window is made, so it comes up in the user's colours. The stream brings every change after. Once
      // the host's process has gone another program can take its port, so it is looked for before the token is sent, and
      // again after each wait.
      if (settings === null && running()) {
        const saved = await readSettings(address);
        if (saved !== null) apply(saved);
      }
      await staying();
      if (!running()) return;
      open();
      await page?.show(address, running);
    },
    read: (address, running) => followSettings(address, apply, running),
    lost: () => page?.hold(),
    // A close under way is waited out first, so the answer is not an old one by the time it is used.
    there: async (host) => { await staying(); return stillThere(home, host.api, client); },
    retry: async (message) => {
      await staying();
      if (window === null) {
        dialog.showErrorBox("revdoc couldn't start", message);
        app.exit(1);
        return gone;
      }
      return await ask({
        type: "error", message: "revdoc's server stopped and couldn't be started again.", detail: message,
        buttons: ["Try again", "Quit"], defaultId: 0, cancelId: 1,
      }) === 0;
    },
    quit: close,
  });
}
