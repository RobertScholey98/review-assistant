import type { HostAttach } from "../core/http/local";
import { ui, uiEvents } from "../core/http/ui";
import type { AppSettings, UiPrefs } from "../core/prefs";
import type { Result } from "../core/types";

/**
 * The saved settings as the host has them, for the parts of the app the main process draws itself. The page reads the
 * same routes with the same token; see `events` in src/renderer/api.ts. Nothing here logs, because an error from a
 * request can carry its address.
 */

const LIMIT_MS = 5000;

const isSettings = (value: unknown): value is AppSettings =>
  typeof value === "object" && value !== null && typeof (value as { theme?: unknown }).theme === "string";

// A redirect would send the token to wherever it points.
const request = (address: HostAttach, { method, path }: { readonly method: string; readonly path: string }, signal: AbortSignal) =>
  fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: { authorization: `Bearer ${address.uiToken}` }, redirect: "error", signal });

/** The saved settings, or null when the host does not answer with them in time. */
export async function readSettings(address: HostAttach): Promise<AppSettings | null> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), LIMIT_MS);
  try {
    const res = await request(address, ui.prefs(), limit.signal);
    const answer = (await res.json()) as Result<UiPrefs> | null;
    return res.ok && answer?.ok === true && isSettings(answer.data?.settings) ? answer.data.settings : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    // Lets go of an answer that was not read to its end.
    limit.abort();
  }
}

/** The settings a `settings` event carries. Null for any other event, a comment, or one that does not read. */
function settingsIn(frame: string): AppSettings | null {
  const data = /^event: settings$/m.test(frame) ? /^data: (.*)$/m.exec(frame)?.[1] : undefined;
  if (data === undefined) return null;
  try {
    const value: unknown = JSON.parse(data);
    return isSettings(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Tells `hear` the settings now and after each saved change, until the host's event stream ends. False when it never
 * opened. `running` says whether the host's process is still there: once it isn't, another program can have its port.
 */
export async function followSettings(address: HostAttach, hear: (settings: AppSettings) => void, running: () => boolean): Promise<boolean> {
  const stream = new AbortController();
  // Only the headers are timed: an open stream says nothing new for as long as nothing changes. Node's fetch ends a
  // body that is silent for five minutes, which the host's heartbeat keeps from happening.
  const headers = setTimeout(() => stream.abort(), LIMIT_MS);
  let opened = false;
  let heard = false;
  const tell = (settings: AppSettings) => {
    try {
      hear(settings);
    } catch {
      // What the listener does with one change must not cost it the next.
    }
  };
  try {
    const res = await request(address, uiEvents(), stream.signal);
    clearTimeout(headers);
    const type = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!res.ok || res.body === null || type !== "text/event-stream") return false;
    opened = true;
    // A change saved while no stream was open sent its event to nobody. An event that arrives before this answer is
    // newer than it, and an answer that comes after the stream has ended would race the next stream's.
    if (running()) void readSettings(address).then(saved => { if (saved !== null && !heard && !stream.signal.aborted) tell(saved); });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const settings = settingsIn(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (settings === null) continue;
        heard = true;
        tell(settings);
      }
    }
  } catch {
    // The host went, or the headers never came.
  } finally {
    clearTimeout(headers);
    stream.abort();
  }
  return opened;
}
