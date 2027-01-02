import { DESKTOP, type ClientId } from "./client";

/**
 * What to call a client in a sentence, such as "Continue from Mac". `platform` is the host's `process.platform`.
 * `device` is the name a paired phone gave itself, or null for a client no phone's row names.
 */
export function clientName(client: ClientId, platform: string, device: string | null = null): string {
  if (client !== DESKTOP) return device ?? "another device";
  return platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "computer";
}
