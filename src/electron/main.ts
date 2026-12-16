import { app, BrowserWindow, dialog, Menu, nativeTheme, session, shell, type BrowserWindowConstructorOptions, type WebContents } from "electron";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../core/packageRoot";
import { installSkill, SKILL_NAME } from "../core/skillInstall";
import { OPENABLE, type Openable, type SkillHost } from "../core/about";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/prefs";
import { windowColours } from "../renderer/appearance/reviewTheme";
import { chosenTheme, nativeThemeSource, type AppearanceSettings } from "../renderer/appearance/themeChoice";
import { reviewHome, usePrivatePreview } from "../server/appData";
import { startServer, type RunningServer } from "../server/index";
import { createUpdater } from "./updater";
import { PREPARE_CLOSE } from "../core/types";

if (app.isPackaged) usePrivatePreview();
const home = reviewHome();
const icon = fileURLToPath(new URL("assets/owl.png", packageRoot()));
// Electron's profile defaults to %APPDATA%\<name>, which is REVIEW_HOME's default too. Keeping it under home also
// scopes the single-instance lock to one home, so a test app on a temp home never focuses the user's window.
app.setPath("userData", join(home, "electron"));

/**
 * The app draws its own header. On Windows and Linux the native buttons overlay its right end in the header's own
 * colours, 8 px shorter than the header, so they never draw over the inset card's top edge. On macOS the traffic lights
 * sit at the header's left end, and the page leaves them room (styles.css, data-traffic-lights).
 */
const HEADER_HEIGHT = 48;
const OVERLAY_HEIGHT = HEADER_HEIGHT - 8;
const MAC = process.platform === "darwin";
const TRAFFIC_LIGHT_RADIUS = 7;
/** The settings the window is drawn in, as the page has them, so the native frame takes the same colours. */
let appearance: AppearanceSettings = DEFAULT_SETTINGS;
const theme = () => windowColours(chosenTheme(appearance), nativeTheme.shouldUseDarkColors ? "dark" : "light");
const overlay = () => ({ color: theme()["app"], symbolColor: theme()["fg"], height: OVERLAY_HEIGHT });
const titleBar = (): Pick<BrowserWindowConstructorOptions, "titleBarStyle" | "titleBarOverlay" | "trafficLightPosition"> =>
  MAC
    ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: HEADER_HEIGHT / 2 - TRAFFIC_LIGHT_RADIUS } }
    : { titleBarStyle: "hidden", titleBarOverlay: overlay() };

/**
 * The app keeps ~/.claude/skills/use-review on the version it ships, so the agents it starts can drive it. A
 * REVIEW_HOME marks a test or otherwise isolated app, which leaves the user's skills alone.
 */
const claudeDir = join(homedir(), ".claude");
const skill: SkillHost | null = !process.env.REVIEW_HOME && process.env.REVIEW_RUNTIME !== "private"
  ? {
      target: join(claudeDir, "skills", SKILL_NAME),
      backups: join(claudeDir, "skill-backups"),
      install: () => installSkill(fileURLToPath(new URL(`skills/${SKILL_NAME}`, packageRoot())), claudeDir),
    }
  : null;

function installBundledSkill(host: SkillHost): void {
  try {
    const result = host.install();
    if (result.kind === "installed") console.error(`installed the ${SKILL_NAME} skill to ${result.target}${result.backup ? `; the old copy is in ${result.backup}` : ""}`);
  } catch (e) {
    console.error(`couldn't install the ${SKILL_NAME} skill: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The folders Settings opens, by the name its link carries, so a link can't open any other. */
const FOLDERS: Record<Openable, string | null> = {
  home,
  skill: skill?.target ?? null,
  "skill-backups": skill?.backups ?? null,
};
const folderOf = (pathname: string): string | null => {
  const name = /^\/open-folder\/([a-z-]+)$/.exec(pathname)?.[1];
  return name !== undefined && (OPENABLE as readonly string[]).includes(name) ? FOLDERS[name as Openable] : null;
};

// Windows shows a notification only for an app with a model id.
if (process.platform === "win32") app.setAppUserModelId("io.github.robertscholey98.review-assistant");

if (app.requestSingleInstanceLock()) void run();
else app.quit();

/** pagehide alone can be too late on Quit. Keep the local server and page alive until the
 * page confirms the queued writes. The only result accepted from the page is a boolean. */
async function saveBeforeClose(contents: WebContents, origin: string): Promise<boolean> {
  if (contents.isDestroyed() || contents.isCrashed() || !contents.getURL()) return true;
  if (new URL(contents.getURL()).origin !== origin) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const saved = contents.executeJavaScript(`(async () => {
      const writes = [];
      window.dispatchEvent(new CustomEvent(${JSON.stringify(PREPARE_CLOSE)}, { detail: writes }));
      return (await Promise.all(writes)).every(result => result !== false);
    })()`);
    const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 3500); });
    return (await Promise.race([saved, timeout])) === true;
  } catch {
    return contents.isDestroyed() || contents.isCrashed();
  } finally {
    clearTimeout(timer);
  }
}

async function run(): Promise<void> {
  let window: BrowserWindow | null = null;
  app.on("second-instance", () => {
    if (window === null) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  await app.whenReady();
  if (MAC) app.dock?.setIcon(icon);
  Menu.setApplicationMenu(null);

  const paintFrame = () => {
    if (window === null || window.isDestroyed()) return;
    if (!MAC) window.setTitleBarOverlay(overlay());
    window.setBackgroundColor(theme()["app"] ?? "#000000");
  };

  let server: RunningServer;
  let settings: AppSettings | null = null;
  try {
    // The renderer has no preload, so the window asks for a folder through the server, which opens the dialog here.
    const pickFolder = async (): Promise<string | null> => {
      const options = { title: "Choose a repository", buttonLabel: "Choose", properties: ["openDirectory" as const] };
      const picked = window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    };
    const updates = createUpdater();
    // The theme the user picks is the native one, so the page's prefers-color-scheme and the title bar overlay follow it,
    // the same way they follow the OS. A palette can change with no change of native theme, so the frame is painted here too.
    const onSettings = (next: AppSettings) => {
      settings = next;
      appearance = next;
      nativeTheme.themeSource = nativeThemeSource(next);
      paintFrame();
      updates.setAutoDownload(next.autoUpdate);
    };
    server = await startServer({ home, updates, pickFolder, skill: skill ?? undefined, onSettings });
  } catch (e) {
    dialog.showErrorBox("Review Assistant couldn't start", e instanceof Error ? e.message : String(e));
    app.exit(1);
    return;
  }
  if (skill !== null && (settings as AppSettings | null)?.skillUpdate !== false) installBundledSkill(skill);
  const origin = new URL(server.url).origin;
  // The copy buttons write the clipboard and a thread that couldn't start raises a notification; everything else is denied.
  const ALLOWED = new Set(["clipboard-sanitized-write", "notifications"]);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(ALLOWED.has(permission) && details.isMainFrame && new URL(details.requestingUrl).origin === origin),
  );

  let closing = false;
  const shutdown = async () => {
    if (window && !window.isDestroyed() && !await saveBeforeClose(window.webContents, origin) && !window.isDestroyed()) {
      const result = await dialog.showMessageBox(window, {
        type: "warning", message: "Some recent edits may not have been saved.",
        detail: "Keep the review open to check your drafts and try again.",
        buttons: ["Keep reviewing", "Quit anyway"], defaultId: 0, cancelId: 0,
      });
      if (result.response !== 1) {
        closing = false;
        return;
      }
    }
    try { await server.close(); } finally { app.exit(0); }
  };
  const requestClose = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    void shutdown();
  };
  app.on("before-quit", requestClose);
  app.on("window-all-closed", () => app.quit());

  window = new BrowserWindow({
    icon,
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: "Review Assistant",
    ...titleBar(),
    backgroundColor: theme()["app"],
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const shown = window;
  shown.on("close", requestClose);
  // The page follows prefers-color-scheme, which is the same setting, so the frame needs no word from the renderer.
  nativeTheme.on("updated", paintFrame);
  const contents = window.webContents;

  /**
   * The rules the page lives under. A link the page opens never opens a window: a folder link and the window's own
   * commands are links the main process acts on, and anything else on the web, a T3 thread included, goes to the
   * browser. The page may not leave the server's origin, and a page that loads again without its token goes back to
   * the URL that carries it.
   */
  const guard = (contents: WebContents, url: string) => {
    contents.setWindowOpenHandler(({ url: opened }) => {
      const target = new URL(opened);
      const folder = target.origin === origin ? folderOf(target.pathname) : null;
      if (target.origin === origin && target.pathname === "/main-window/focus") {
        // A notification's click brings back the window it came from.
        if (shown.isMinimized()) shown.restore();
        shown.show();
        shown.focus();
      } else if (folder !== null) {
        // A folder nothing has written yet, such as skill-backups before the first backup, opens its parent instead.
        void shell.openPath(existsSync(folder) ? folder : dirname(folder));
      } else if (/^https?:$/.test(target.protocol) && target.origin !== origin) void shell.openExternal(opened);
      return { action: "deny" };
    });
    contents.on("will-frame-navigate", (event) => {
      if (new URL(event.url).origin !== origin) event.preventDefault();
    });
    // The page keeps the UI token only in memory and wipes it from the URL, so a page that loads again (a reload, or a
    // renderer brought back after a crash) would come up without it. Each such load goes back to the URL that carries it.
    contents.on("did-navigate", (_event, at) => {
      const target = new URL(at);
      if (target.origin === origin && !target.hash.startsWith("#ui=")) void contents.loadURL(url);
    });
    contents.on("render-process-gone", (_event, details) => {
      if (!closing && details.reason !== "clean-exit") void contents.loadURL(url);
    });
  };

  // macOS hides the traffic lights in full screen, so the page gives their room back. The renderer has no preload, so
  // the main process marks the page itself.
  if (MAC) {
    const mark = (on: boolean) => void contents.executeJavaScript(`document.documentElement.toggleAttribute("data-fullscreen", ${on})`).catch(() => {});
    shown.on("enter-full-screen", () => mark(true));
    shown.on("leave-full-screen", () => mark(false));
    contents.on("did-finish-load", () => mark(shown.isFullScreen()));
  }
  guard(contents, server.url);
  await window.loadURL(server.url);
}
