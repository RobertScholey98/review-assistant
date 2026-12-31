import { DESKTOP, type ClientId } from "./client";

/** What to call a client in a sentence, such as "Continue from Mac". `platform` is the host's `process.platform`. */
export function clientName(client: ClientId, platform: string): string {
  if (client !== DESKTOP) return "another device";
  return platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "computer";
}
