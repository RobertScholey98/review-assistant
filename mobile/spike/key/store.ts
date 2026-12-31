import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

/** The public half of the key. It is stored without protection, and its presence is how the app knows a key exists. */
export type Marker = {
  readonly keyId: string;
  /** 64 hex characters. */
  readonly publicKey: string;
  readonly createdAt: number;
};

const PRIVATE = "spike.key.private";
const MARKER = "spike.key.public";
const DEBUG = "spike.key.debug";

// What expo-secure-store 58.0.4 does with these options, read from its native code.
//
// iOS (ios/SecureStoreModule.swift): the value becomes a Keychain item whose access control is `biometryCurrentSet`.
// Adding it does not ask. Reading it makes the system ask for Face ID, with `authenticationPrompt` as the reason.
// Writing over an existing item is an update, and an update asks, so `createKey` deletes first. The item cannot be
// read after the set of enrolled faces changes, and a read then gives null, the same as no item.
//
// Android (android/.../SecureStoreModule.kt, encryptors/AESEncryptor.kt): the value is encrypted with a Keystore key
// that needs authentication for every use, so storing asks as well as reading. A key the system has invalidated
// reads as null there too.
const PROTECTED: SecureStore.SecureStoreOptions = {
  requireAuthentication: true,
  authenticationPrompt: "Unlock the signing key",
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

// The marker does not travel to another device either, because the private key it describes does not.
const OPEN: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** Whether a key exists. This never asks for Face ID. */
export function readMarker(): Marker | null {
  try {
    const saved = SecureStore.getItem(MARKER);
    if (!saved) return null;
    const marker = JSON.parse(saved) as Partial<Marker>;
    if (typeof marker.keyId !== "string" || typeof marker.publicKey !== "string") return null;
    return { keyId: marker.keyId, publicKey: marker.publicKey, createdAt: typeof marker.createdAt === "number" ? marker.createdAt : 0 };
  } catch {
    return null;
  }
}

/** Store a new key in place of any old one. On iOS this does not ask. On Android it asks once. */
export async function createKey(privateKeyHex: string, marker: Marker): Promise<void> {
  await deleteKey();
  // The private key goes first. If the system refuses it, no marker is left behind to claim that a key exists.
  await SecureStore.setItemAsync(PRIVATE, privateKeyHex, PROTECTED);
  await SecureStore.setItemAsync(MARKER, JSON.stringify(marker), OPEN);
}

/**
 * Read the private key as hex. This is the call that makes the system ask. It gives null when the marker says a key
 * exists and the system no longer has it.
 */
export const readPrivateKey = (): Promise<string | null> => SecureStore.getItemAsync(PRIVATE, PROTECTED);

/** Remove the key. Deleting needs no authentication on either system. */
export async function deleteKey(): Promise<void> {
  await SecureStore.deleteItemAsync(MARKER);
  await SecureStore.deleteItemAsync(PRIVATE);
}

/** Whether the device has a face or fingerprint enrolled that the store accepts. */
export function canUseBiometrics(): boolean {
  try {
    return SecureStore.canUseBiometricAuthentication();
  } catch {
    return false;
  }
}

export type DebugSettings = {
  /** How long the app may stay in the background before the key is dropped. */
  readonly dropAfterSeconds: number;
  /**
   * Ask through expo-local-authentication before reading the key. This is a stand-in for the Simulator only, where
   * the Keychain may hand over a protected value without asking. On a phone it stays off, so that the Keychain is
   * the only thing that asks.
   */
  readonly askFirst: boolean;
};

export const DEBUG_DEFAULTS: DebugSettings = { dropAfterSeconds: 300, askFirst: false };

function loadDebug(): DebugSettings {
  try {
    const saved = SecureStore.getItem(DEBUG);
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<DebugSettings>;
      return {
        dropAfterSeconds: typeof parsed.dropAfterSeconds === "number" && parsed.dropAfterSeconds >= 0 ? parsed.dropAfterSeconds : DEBUG_DEFAULTS.dropAfterSeconds,
        askFirst: parsed.askFirst === true,
      };
    }
  } catch {
    // An unreadable value is the same as none.
  }
  return DEBUG_DEFAULTS;
}

let debug = loadDebug();
const listeners = new Set<() => void>();

export const getDebug = (): DebugSettings => debug;

/** Change the debug settings. It gives true when something changed. */
export function setDebug(next: Partial<DebugSettings>): boolean {
  const merged = { ...debug, ...next };
  if (merged.dropAfterSeconds === debug.dropAfterSeconds && merged.askFirst === debug.askFirst) return false;
  debug = merged;
  SecureStore.setItemAsync(DEBUG, JSON.stringify(debug)).catch(() => {});
  for (const listener of listeners) listener();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useDebug = (): DebugSettings => useSyncExternalStore(subscribe, getDebug);
