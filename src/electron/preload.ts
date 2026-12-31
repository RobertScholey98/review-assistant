import { contextBridge, ipcRenderer } from "electron";
import { PAGE_NOTICES } from "../core/browser/browser";
import type { Dictation } from "../core/dictation";

const voice: Dictation = {
  start: id => ipcRenderer.invoke("dictation:start", id),
  feed: (id, samples) => ipcRenderer.invoke("dictation:feed", id, samples),
  finish: id => ipcRenderer.invoke("dictation:finish", id),
  cancel: id => ipcRenderer.invoke("dictation:cancel", id),
  progress(listener) {
    const relay = (_event: Electron.IpcRendererEvent, id: string, status: string) => listener(id, status);
    ipcRenderer.on("dictation:progress", relay);
    return () => ipcRenderer.removeListener("dictation:progress", relay);
  },
};
if (process.argv.includes("--review-dictation")) contextBridge.exposeInMainWorld("reviewVoice", voice);

// Dispatch only a direction on the shared DOM, without exposing IPC to the renderer.
declare const window: EventTarget;
ipcRenderer.on("sidebar:swipe", (_event, direction: string) => {
  if (direction === "left" || direction === "right") window.dispatchEvent(new Event("review-swipe-" + direction));
});

/**
 * The browser pane. The page can ask for a few things about a guest it hosts, by the guest's id, and for its project's
 * site data to be cleared, and the main process checks each one. What comes back from a guest is only ever a key the app already owns, one of a few fixed notices and
 * commands dispatched on the shared DOM like the swipe above, a web address a page wanted a new window for, with the
 * id of the guest that asked, or the id of a guest the reviewer has begun to use. A guest's history never comes here:
 * the page gets a token for it, and hears whether the token was good.
 */
type Opened = { url: string; opener: number; background: boolean };
type RelayedKey = { key: string; shift: boolean; meta: boolean; control: boolean };
const browser = {
  onOpen(listener: (opened: Opened) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, opened: Partial<Record<keyof Opened, unknown>> | null) => {
      if (typeof opened?.url === "string" && typeof opened.opener === "number") listener({ url: opened.url, opener: opened.opener, background: opened.background === true });
    };
    ipcRenderer.on("browser:open", relay);
    return () => ipcRenderer.removeListener("browser:open", relay);
  },
  onPress(listener: (id: number) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, id: unknown) => { if (typeof id === "number") listener(id); };
    ipcRenderer.on("browser:pressed", relay);
    return () => ipcRenderer.removeListener("browser:pressed", relay);
  },
  /** A key the app owns, pressed in a page. The app's page presses it again in the window that holds the pane. */
  onKey(listener: (key: RelayedKey) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, key: Partial<Record<keyof RelayedKey, unknown>> | null) => {
      if (typeof key?.key === "string") listener({ key: key.key, shift: key.shift === true, meta: key.meta === true, control: key.control === true });
    };
    ipcRenderer.on("browser:key", relay);
    return () => ipcRenderer.removeListener("browser:key", relay);
  },
  keep(ids: number[], hidden: boolean): (string | null)[] {
    const tokens: unknown = ipcRenderer.sendSync("browser:keep", ids, hidden);
    return Array.isArray(tokens) ? tokens.map((token: unknown) => typeof token === "string" ? token : null) : [];
  },
  onReturned(listener: (token: string, good: boolean) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, token: unknown, good: unknown) => { if (typeof token === "string") listener(token, good === true); };
    ipcRenderer.on("browser:returned", relay);
    return () => ipcRenderer.removeListener("browser:returned", relay);
  },
  reload: (id: number, fresh: boolean): Promise<boolean> => ipcRenderer.invoke("browser:reload", id, fresh),
  clear: (partition: string): Promise<boolean> => ipcRenderer.invoke("browser:clear", partition),
  devtools: (id: number): Promise<boolean> => ipcRenderer.invoke("browser:devtools", id),
  capture: (id: number): Promise<Uint8Array | null> => ipcRenderer.invoke("browser:capture", id),
  external: (url: string): Promise<boolean> => ipcRenderer.invoke("browser:external", url),
};
contextBridge.exposeInMainWorld("reviewBrowser", browser);

/**
 * The windows that hold panes moved out of this one, each by the frame name the page opened it with. The page draws them
 * itself; showing one, putting it where a pane was dropped, and hearing where the reviewer put it, are the main process's
 * to do. An empty name is this window. So is the label that follows a pane dragged outside them all, which the page only
 * says the pane and the place for.
 */
type Place = { x: number; y: number; width: number; height: number };
contextBridge.exposeInMainWorld("reviewPanes", {
  show: (name: string, how: "front" | "raise" | "still" | "hide"): Promise<boolean> => ipcRenderer.invoke("panes:show", name, how),
  place: (name: string, at: Place): Promise<Place | null> => ipcRenderer.invoke("panes:place", name, { x: at.x, y: at.y, width: at.width, height: at.height }),
  carry: (pane: string, refused: boolean, x: number, y: number): void => ipcRenderer.send("panes:carry", { pane, refused, x, y }),
  carried: (done: boolean): void => ipcRenderer.send("panes:carried", done),
  onAway(listener: (name: string, away: boolean) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, name: unknown, away: unknown) => { if (typeof name === "string") listener(name, away === true); };
    ipcRenderer.on("panes:away", relay);
    return () => ipcRenderer.removeListener("panes:away", relay);
  },
  onBounds(listener: (name: string, bounds: Place) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, name: unknown, bounds: Place) => {
      const { x, y, width, height } = bounds;
      if (typeof name === "string" && [x, y, width, height].every(Number.isFinite)) listener(name, { x, y, width, height });
    };
    ipcRenderer.on("panes:bounds", relay);
    return () => ipcRenderer.removeListener("panes:bounds", relay);
  },
  onFocus(listener: (name: string) => void): () => void {
    const relay = (_event: Electron.IpcRendererEvent, name: unknown) => { if (typeof name === "string") listener(name); };
    ipcRenderer.on("panes:focus", relay);
    return () => ipcRenderer.removeListener("panes:focus", relay);
  },
});

/** The folder dialog is the main process's to show. It answers the folder's path, or null when the reviewer chose none. */
contextBridge.exposeInMainWorld("reviewDesktop", {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("desktop:pick-folder"),
});

ipcRenderer.on("browser:notice", (_event, kind: unknown) => {
  if (typeof kind === "string" && Object.hasOwn(PAGE_NOTICES, kind)) window.dispatchEvent(new Event("review-browser-" + kind));
});
ipcRenderer.on("browser:command", (_event, command: unknown) => {
  if (command === "address" || command === "new-tab" || command === "close-tab") window.dispatchEvent(new Event("review-browser-" + command));
});
