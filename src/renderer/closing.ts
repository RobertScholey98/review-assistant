import { PREPARE_CLOSE } from "../core/types";

/** The desktop host waits for these local saves before stopping the server. Ordinary
 * browser reloads still use pagehide. No server token or document content crosses here. */
export function onDesktopClose(save: () => Promise<void | boolean>) {
  const wait = (event: Event) => {
    const writes = (event as CustomEvent<unknown>).detail;
    if (Array.isArray(writes)) writes.push(save());
  };
  window.addEventListener(PREPARE_CLOSE, wait);
  return () => window.removeEventListener(PREPARE_CLOSE, wait);
}
