import { BrowserWindow, ipcMain, screen } from "electron";
import { LABEL_ROOM, labelPage, labelPlace, type LabelColours } from "../core/panes/label";
import { readCarried, type Carried } from "../core/panes/window";
import type { AppSettings } from "../core/prefs";

/** Enough for any label until its page says how large it is. */
const ROOMY = { width: 2 * LABEL_ROOM + 160, height: 2 * LABEL_ROOM + 40 };
type Label = { readonly window: BrowserWindow; readonly shows: string; size: { width: number; height: number }; ready: boolean };

/**
 * The label that follows a pane dragged outside every window, where the page has nothing to draw on. It is a picture and
 * not a window of the app: it takes no focus, no press and no key, runs no script, and the app's windows never count it.
 * The page says which of four panes is being dragged and where, and what the label shows is written here.
 */
export function registerPaneLabel(main: BrowserWindow, origin: string, look: () => { light: LabelColours; dark: LabelColours; textSize: AppSettings["textSize"] }): void {
  const host = main.webContents;
  let label: Label | null = null;
  let at: Carried | null = null;

  const place = () => {
    if (!label?.ready || label.window.isDestroyed()) return;
    if (at === null) return label.window.hide();
    const { x, y } = labelPlace(at, label.size, screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).bounds);
    label.window.setBounds({ x, y, ...label.size });
    // Showing a window twice would bring it up again over whatever the reviewer has put on top since.
    if (!label.window.isVisible()) label.window.showInactive();
  };
  const end = () => {
    at = null;
    const gone = label?.window;
    label = null;
    if (gone && !gone.isDestroyed()) gone.destroy();
  };
  const draw = (carried: Carried) => {
    const shows = carried.pane + (carried.refused ? " refused" : "");
    at = carried;
    if (label?.shows === shows) return place();
    end();
    at = carried;
    const { textSize, ...colours } = look();
    const window = new BrowserWindow({
      ...ROOMY, show: false, frame: false, transparent: true, hasShadow: false, roundedCorners: false, focusable: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hiddenInMissionControl: true, title: "Review Assistant",
      webPreferences: { javascript: false, contextIsolation: true, nodeIntegration: false, sandbox: true, preload: undefined, devTools: false, enablePreferredSizeMode: true },
    });
    const made: Label = { window, shows, size: ROOMY, ready: false };
    label = made;
    window.setAlwaysOnTop(true, "pop-up-menu");
    window.setIgnoreMouseEvents(true);
    const { webContents } = window;
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-frame-navigate", event => event.preventDefault());
    webContents.on("preferred-size-changed", (_event, { width, height }) => {
      made.size = { width, height };
      if (label === made) place();
    });
    void window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(labelPage(carried, colours, textSize))).then(() => {
      made.ready = true;
      if (label === made) place();
    }, () => { if (label === made) end(); });
  };

  const trusted = (event: Electron.IpcMainEvent) => event.sender === host && event.senderFrame === host.mainFrame && new URL(event.senderFrame.url).origin === origin;
  ipcMain.on("panes:carry", (event, said: unknown) => {
    const carried = trusted(event) ? readCarried(said) : null;
    if (carried) draw(carried);
  });
  // The pointer is over a window again, where the page draws its own label, or the drag has ended.
  ipcMain.on("panes:carried", (event, done: unknown) => {
    if (!trusted(event)) return;
    if (done === true) return end();
    at = null;
    place();
  });
  // The drag belongs to the page, and nothing is left to end it once the page has gone.
  host.on("did-start-navigation", event => { if (event.isMainFrame && !event.isSameDocument) end(); });
  host.on("did-navigate", end);
  host.on("render-process-gone", end);
  // Nor to move it while the page has stopped answering, and a drag has no business over a window put away in the Dock.
  main.on("unresponsive", end);
  main.on("minimize", end);
  main.once("closed", end);
}
