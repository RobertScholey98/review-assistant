import { PREPARE_CLOSE } from "../core/types";

/** The desktop app waits for these local saves before it quits or loads the page again. The server runs on in its own
 * process either way. Ordinary browser reloads still use pagehide. No server token or document content crosses here. */
export function onDesktopClose(save: () => Promise<void | boolean>) {
  const wait = (event: Event) => {
    const writes = (event as CustomEvent<unknown>).detail;
    if (Array.isArray(writes)) writes.push(save());
  };
  window.addEventListener(PREPARE_CLOSE, wait);
  return () => window.removeEventListener(PREPARE_CLOSE, wait);
}
