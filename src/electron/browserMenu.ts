import { clipboard, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from "electron";
import { guestMayOpen, pageMenu, type PageMenuAction } from "../core/browser/browser";

/**
 * The page's right-click menu, drawn by the system. `pageMenu` decides what is in it; each action is carried out here on
 * the guest itself. Cut down from T3 Code's (apps/desktop/src/window/DesktopWindow.ts).
 */
export function pageContextMenu(window: BrowserWindow, guest: WebContents, origin: () => string, does: { reload: () => void; openTab: (url: string) => void }): void {
  guest.on("context-menu", (event, params) => {
    event.preventDefault();
    if (guest.isDestroyed() || window.isDestroyed()) return;
    // Without this the window's own page can keep the focus, and the editing items would act on it.
    guest.focus();
    const history = guest.navigationHistory;
    const link = (act: (url: string) => void) => () => { if (guestMayOpen(params.linkURL, origin())) act(params.linkURL); };
    const actions: Record<PageMenuAction, () => void> = {
      back: () => history.goBack(),
      forward: () => history.goForward(),
      reload: does.reload,
      "open-link": link(does.openTab),
      "open-link-outside": link((url) => void shell.openExternal(url)),
      "copy-link": link((url) => clipboard.writeText(url)),
      "copy-image": () => guest.copyImageAt(params.x, params.y),
      "copy-image-address": () => { if (guestMayOpen(params.srcURL, origin())) clipboard.writeText(params.srcURL); },
      cut: () => guest.cut(),
      copy: () => guest.copy(),
      paste: () => guest.paste(),
      "select-all": () => guest.selectAll(),
      inspect: () => {
        if (!guest.isDevToolsOpened()) guest.openDevTools({ mode: "detach" });
        guest.inspectElement(params.x, params.y);
      },
    };
    const template = pageMenu(params, { back: history.canGoBack(), forward: history.canGoForward() }, origin()).flatMap((group, i): MenuItemConstructorOptions[] => [
      ...(i > 0 ? [{ type: "separator" as const }] : []),
      // The page can go while its menu is open.
      ...group.map(({ action, label, enabled }) => ({ id: action, label, enabled, click: () => { if (!guest.isDestroyed()) actions[action](); } })),
    ]);
    Menu.buildFromTemplate(template).popup({ window, sourceType: params.menuSourceType });
  });
}
