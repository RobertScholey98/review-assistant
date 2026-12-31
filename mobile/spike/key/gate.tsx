import * as Linking from "expo-linking";
import * as LocalAuthentication from "expo-local-authentication";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, AppState, Platform, StyleSheet, Text, View } from "react-native";
import { report } from "../report";
import { Button, MONO, Note, useTheme } from "../ui";
import {
  classifyLocalAuthentication,
  classifyStoreError,
  failure,
  initialLock,
  isCurrent,
  linkSettings,
  step,
  type Effect,
  type Failure,
  type Idle,
  type Lock,
  type LockEvent,
  type Phase,
  type Trigger,
} from "./lock";
import { fromHex, toHex } from "./signing";
import { canUseBiometrics, createKey, deleteKey, getDebug, readMarker, readPrivateKey, setDebug, useDebug, type DebugSettings, type Marker } from "./store";

/** Which part of the system was asked to check the user before the key was read. */
export type AskedThrough = "keychain" | "local-authentication";

export type Attempt = {
  readonly trigger: Trigger;
  /** `unlocked`, or the kind of failure. */
  readonly outcome: string;
  readonly ms: number;
  readonly askedThrough: AskedThrough;
  /** The app had stopped waiting for this read when it answered. */
  readonly late: boolean;
  readonly at: number;
};

export type Drop = {
  readonly because: "background" | "manual" | "deleted";
  readonly backgroundSeconds: number | null;
  readonly limitSeconds: number | null;
  readonly at: number;
};

export type KeyView = {
  /** Whether the app has been active, so the read that belongs to opening it has at least begun. */
  readonly ready: boolean;
  readonly phase: Phase;
  readonly idle: Idle;
  readonly failure: Failure | null;
  readonly marker: Marker | null;
  /** Reads started in this run. Each one is a moment the system may have put a prompt on the screen. */
  readonly attempts: number;
  readonly lastAttempt: Attempt | null;
  /** When the key was last read from the store, or null when the key in memory was made in this run. */
  readonly lastReadAt: number | null;
  readonly lastDrop: Drop | null;
};

const BIOMETRICS = Platform.OS === "ios" ? "Face ID" : "a fingerprint or face";

// The private key. It is held here and nowhere else: not in React state, where the developer tools could show it,
// and not in anything that is logged or reported. `wipe` writes zeros over it before letting it go. The hex text
// that the store hands over cannot be overwritten, because JavaScript strings cannot be changed, so it is used at
// once and not kept.
let secret: Uint8Array | null = null;

function wipe(): void {
  secret?.fill(0);
  secret = null;
}

let marker = readMarker();
let lock: Lock = initialLock(marker !== null);
let lastFailure: Failure | null = null;
let attempts = 0;
let lastAttempt: Attempt | null = null;
let lastReadAt: number | null = null;
let lastDrop: Drop | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** A native read that has not answered yet, including one the app has stopped waiting for. */
let outstanding: Promise<void> | null = null;

const snapshot = (): KeyView => ({ ready: lock.opened, phase: lock.phase, idle: lock.idle, failure: lastFailure, marker, attempts, lastAttempt, lastReadAt, lastDrop });
let view = snapshot();
const listeners = new Set<() => void>();

function publish(): void {
  view = snapshot();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The state of the key and its lock, for code that runs outside a component. */
export const getKey = (): KeyView => view;

/** The state of the key and its lock. */
export const useKey = (): KeyView => useSyncExternalStore(subscribe, getKey);

function disarm(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function run(effect: Effect): void {
  switch (effect.type) {
    case "read":
      void read(effect.trigger, effect.attempt);
      return;
    case "drop":
      wipe();
      lastDrop = { because: effect.because, backgroundSeconds: effect.backgroundSeconds, limitSeconds: effect.limitSeconds, at: Date.now() };
      report("key", "dropped", { because: effect.because, backgroundSeconds: effect.backgroundSeconds, limitSeconds: effect.limitSeconds });
      return;
    case "arm":
      // A suspended app runs no timers, so this fires only where the system lets the app keep running. The return
      // to the screen checks the clock in any case.
      disarm();
      timer = setTimeout(() => dispatch({ type: "timer", now: Date.now(), limitSeconds: getDebug().dropAfterSeconds }), effect.ms);
      return;
    case "disarm":
      disarm();
      return;
  }
}

function dispatch(event: LockEvent): void {
  const before = lock;
  const result = step(lock, event);
  lock = result.lock;
  if (lock.phase !== "failed") lastFailure = null;
  for (const effect of result.effects) run(effect);
  if (before.phase !== lock.phase) {
    report("key", "state", { from: before.phase, to: lock.phase, because: event.type === "app" ? `app:${event.status}` : event.type, idle: lock.idle, attempt: lock.attempt });
  }
  publish();
}

const describe = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? `${code}: ${error.message}` : error.message;
};

async function ask(askFirst: boolean): Promise<{ readonly bytes: Uint8Array } | { readonly failure: Failure }> {
  try {
    if (askFirst) {
      // The stand-in for the Simulator. Biometrics only, with no passcode to fall back on, which is what the
      // Keychain item's own access control asks for on a phone.
      const asked = await LocalAuthentication.authenticateAsync({
        promptMessage: "Unlock the signing key",
        cancelLabel: "Cancel",
        fallbackLabel: "",
        disableDeviceFallback: true,
        biometricsSecurityLevel: "strong",
      });
      if (!asked.success) return { failure: classifyLocalAuthentication(String(asked.error)) };
    }
    const hex = await readPrivateKey();
    if (hex === null) return { failure: failure("gone", "The store gave no value for the private key.") };
    let bytes: Uint8Array;
    try {
      bytes = fromHex(hex);
    } catch {
      // The parser's own message quotes the text it could not read, which here is part of the key.
      return { failure: failure("other", "The stored private key is not hex.") };
    }
    if (bytes.length !== 32) {
      bytes.fill(0);
      return { failure: failure("other", `The stored private key is ${bytes.length} bytes, not 32.`) };
    }
    return { bytes };
  } catch (error) {
    return { failure: classifyStoreError(describe(error), canUseBiometrics()) };
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function read(trigger: Trigger, attempt: number): Promise<void> {
  // A read that was given up when the app left the screen may still have its prompt up. Starting another on top of
  // it would show two, so wait for it. The wait has an end, so that a read that never answers cannot block for ever.
  if (outstanding !== null) await Promise.race([outstanding, pause(2000)]);
  if (!isCurrent(lock, attempt)) return;

  const askedThrough: AskedThrough = getDebug().askFirst ? "local-authentication" : "keychain";
  attempts += 1;
  publish();
  const started = performance.now();
  const work = ask(askedThrough === "local-authentication");
  const mine = work.then(() => undefined);
  outstanding = mine;
  const result = await work;
  if (outstanding === mine) outstanding = null;

  const ms = Math.round(performance.now() - started);
  const late = !isCurrent(lock, attempt);
  const outcome = "bytes" in result ? "unlocked" : result.failure.kind;
  lastAttempt = { trigger, outcome, ms, askedThrough, late, at: Date.now() };
  report("key", "unlock", { trigger, outcome, ms, askedThrough, attempt, late, attempts, ...("failure" in result ? { detail: result.failure.detail } : {}) });

  if (late) {
    if ("bytes" in result) result.bytes.fill(0);
    publish();
    return;
  }
  if ("bytes" in result) {
    wipe();
    secret = result.bytes;
    lastReadAt = Date.now();
    dispatch({ type: "read-ok", attempt });
  } else {
    lastFailure = result.failure;
    dispatch({ type: "read-failed", attempt });
  }
}

/** Read the key now. This is what the Unlock button does. */
export const unlock = (): void => dispatch({ type: "unlock" });

/** Drop the key from memory and show the lock. */
export const lockNow = (): void => dispatch({ type: "lock" });

/** Delete the key from the device. */
export async function removeKey(): Promise<void> {
  try {
    await deleteKey();
  } finally {
    // The marker is read back and not assumed, in case the store removed only part of the key.
    marker = readMarker();
    if (marker === null) dispatch({ type: "deleted" });
    else publish();
  }
}

/**
 * Store a key that was just made and keep it in memory, in place of any old one. It gives the time the store took.
 * The caller's copy of the private key stays the caller's to wipe.
 */
export async function adoptNewKey(privateKey: Uint8Array, publicKey: Uint8Array, keyId: string): Promise<{ readonly storeMs: number; readonly marker: Marker }> {
  const next: Marker = { keyId, publicKey: toHex(publicKey), createdAt: Date.now() };
  const started = performance.now();
  try {
    await createKey(toHex(privateKey), next);
  } catch (error) {
    // Storing deletes the old key first, so a failure can leave the device with no key at all.
    marker = readMarker();
    if (marker === null) dispatch({ type: "deleted" });
    const why = classifyStoreError(describe(error), canUseBiometrics());
    throw new Error(`The key could not be stored. ${why.kind === "other" ? "" : `${why.message} `}${why.detail}`);
  }
  const storeMs = performance.now() - started;
  wipe();
  secret = privateKey.slice();
  marker = next;
  lastReadAt = null;
  dispatch({ type: "created" });
  return { storeMs, marker: next };
}

/** Use the private key without taking it out of this module. It throws when the key is not in memory. */
export function withSecret<T>(use: (privateKey: Uint8Array) => T): T {
  if (secret === null) throw new Error("The key is not in memory.");
  return use(secret);
}

/** Change the debug settings and say so in the log. `from` names who asked. */
export function applyDebug(next: Partial<DebugSettings>, from: "open-link" | "link" | "screen"): void {
  if (setDebug(next)) report("key", "debug-settings", { ...getDebug(), from });
}

function start(): () => void {
  // The link that opened the app is read here and not through the router, because these two settings have to be in
  // place before the first read, and the key screen has not been drawn by then.
  const applyLink = (url: string | null, from: "open-link" | "link") => {
    const settings = linkSettings(url);
    if (Object.keys(settings).length > 0) applyDebug(settings, from);
  };
  try {
    applyLink(Linking.getLinkingURL(), "open-link");
  } catch (error) {
    report("key", "error", { where: "opening link", message: describe(error) });
  }
  const links = Linking.addEventListener("url", (event) => applyLink(event.url, "link"));

  const onAppState = (status: string | null | undefined) => {
    report("key", "app-state", { status, phase: lock.phase });
    dispatch({ type: "app", status: status ?? "unknown", now: Date.now(), limitSeconds: getDebug().dropAfterSeconds });
  };
  const states = AppState.addEventListener("change", onAppState);
  report("key", "gate-started", { phase: lock.phase, keyId: marker?.keyId ?? null, biometrics: canUseBiometrics(), ...getDebug() });
  // When the app opens with a key, this starts the one read that asks for Face ID. An app that is not yet `active`
  // waits for the change, so the read is made only once the app is on the screen.
  onAppState(AppState.currentState);

  return () => {
    links.remove();
    states.remove();
  };
}

const IDLE: Record<Idle, string> = {
  "not-read-yet": "The key has not been read yet.",
  dropped: "The key was dropped from memory after too long in the background.",
  "locked-by-hand": "The key was dropped from memory because Lock now was pressed.",
  interrupted: "The prompt was taken away because the app left the screen.",
};

function LockScreen({ state }: { state: KeyView }) {
  const theme = useTheme();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const debug = useDebug();

  const confirmDelete = () =>
    Alert.alert("Delete the key?", "The device forgets its signing key. A new one can be made on the key screen.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          removeKey().catch((error: unknown) => {
            setDeleteError(describe(error));
            report("key", "error", { where: "delete from the lock screen", message: describe(error) });
          });
        },
      },
    ]);

  const drop = state.lastDrop;
  const why =
    state.phase === "unlocking"
      ? `Waiting for ${BIOMETRICS}.`
      : state.phase === "failed"
        ? (state.failure?.message ?? "The key could not be read.")
        : state.idle === "dropped" && drop?.backgroundSeconds != null
          ? `The key was dropped from memory because the app spent ${drop.backgroundSeconds} seconds in the background. The limit is ${drop.limitSeconds} seconds.`
          : IDLE[state.idle];
  const last = state.lastAttempt;

  return (
    <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, styles.lock, { backgroundColor: theme.background }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
        {state.phase === "unlocking" ? "Unlocking" : "Locked"}
      </Text>
      <Text style={[styles.why, { color: theme.text }]}>{why}</Text>
      {state.phase === "failed" && state.failure ? (
        <Text selectable style={[styles.detail, { color: theme.muted }]}>
          {state.failure.kind}: {state.failure.detail}
        </Text>
      ) : null}
      <Button label={state.phase === "unlocking" ? "Unlocking" : "Unlock"} disabled={state.phase === "unlocking"} onPress={unlock} />
      <Button label="Delete the key" quiet onPress={confirmDelete} />
      {deleteError ? <Note tone="bad">{deleteError}</Note> : null}
      <Text selectable style={[styles.detail, { color: theme.muted }]}>
        {`key ${state.marker?.keyId ?? "unknown"}\n`}
        {`reads started this run: ${state.attempts}\n`}
        {last ? `last read: ${last.trigger}, ${last.outcome}${last.late ? " (not waited for)" : ""}, ${last.ms} ms, asked through ${last.askedThrough}\n` : ""}
        {`drop limit: ${debug.dropAfterSeconds} seconds`}
        {debug.askFirst ? "\nThe Simulator stand-in is on: LocalAuthentication asks before the Keychain is read." : ""}
      </Text>
    </View>
  );
}

/**
 * Guards the spike's screens. While a key exists and is not in memory, the lock screen covers them. With no key,
 * everything is let through.
 *
 * The screens stay mounted under the cover. Taking them out of the tree would throw away what each screen has
 * measured every time the app came back from the background, and that return is what screen 2 measures.
 */
export function KeyGate({ children }: { children: ReactNode }) {
  const state = useKey();
  useEffect(start, []);
  const covered = state.phase !== "none" && state.phase !== "unlocked";
  return (
    <View style={styles.fill}>
      <View style={styles.fill} accessibilityElementsHidden={covered} importantForAccessibility={covered ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {covered ? <LockScreen state={state} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  lock: { justifyContent: "center", padding: 24, gap: 14 },
  title: { fontSize: 28, fontWeight: "700" },
  why: { fontSize: 17, lineHeight: 24 },
  detail: { fontSize: 13, lineHeight: 18, fontFamily: MONO },
});
