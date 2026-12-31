import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

export type Settings = {
  /** Where the test server answers, with no slash at the end. */
  readonly baseUrl: string;
  /** The bearer token the test server printed when it started. */
  readonly token: string;
};

/** The test server's own address, which the Simulator reaches because it shares the Mac's network. */
export const DEFAULTS: Settings = { baseUrl: "http://127.0.0.1:8787", token: "" };

// The spike has no other store on the device. These two are kept without authentication, so reading them never asks
// for Face ID.
const KEY = "spike.settings";

function load(): Settings {
  try {
    const saved = SecureStore.getItem(KEY);
    if (saved) return { ...DEFAULTS, ...(JSON.parse(saved) as Partial<Settings>) };
  } catch {
    // An unreadable value is the same as none.
  }
  return DEFAULTS;
}

let current = load();
const listeners = new Set<() => void>();

export const getSettings = (): Settings => current;

export function setSettings(next: Partial<Settings>): void {
  const baseUrl = (next.baseUrl ?? current.baseUrl).trim().replace(/\/+$/, "");
  const token = (next.token ?? current.token).trim();
  if (baseUrl === current.baseUrl && token === current.token) return;
  current = { baseUrl, token };
  SecureStore.setItemAsync(KEY, JSON.stringify(current)).catch(() => {});
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useSettings = (): Settings => useSyncExternalStore(subscribe, getSettings);

/** The headers every request to the test server carries. */
export const authHeaders = (settings: Settings = current): Record<string, string> =>
  settings.token ? { Authorization: `Bearer ${settings.token}` } : {};
