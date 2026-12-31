import { fetch } from "expo/fetch";
import { authHeaders, getSettings } from "./settings";

export type Screen = "app" | "diff" | "events" | "key";

/**
 * Record one measurement. It is printed to the log, and sent to the test server so the numbers can be read on the Mac
 * with no cable. A send that fails is dropped: the screen still shows the number.
 */
export function report(screen: Screen, name: string, data: Record<string, unknown> = {}): void {
  const line = { screen, name, ...data, at: Date.now() };
  console.log(`[spike] ${JSON.stringify(line)}`);
  const settings = getSettings();
  if (!settings.baseUrl) return;
  fetch(`${settings.baseUrl}/log`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(settings) },
    body: JSON.stringify(line),
  }).catch(() => {});
}
