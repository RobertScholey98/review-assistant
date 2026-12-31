// The lock's rules, with nothing from React Native in them, so Node can check them
// (scripts/check-spike-signing.mjs). gate.tsx feeds this the events and carries out what it asks for.

/**
 * - `none`: the device holds no key, so nothing is guarded.
 * - `locked`: a key is stored and is not in memory.
 * - `unlocking`: the key is being read, so the system may be asking for Face ID.
 * - `unlocked`: the key is in memory.
 * - `failed`: the last read did not give the key.
 */
export type Phase = "none" | "locked" | "unlocking" | "unlocked" | "failed";

export type Trigger = "open" | "foreground" | "manual";

/** Why the key is not in memory, when something other than a failed read is the cause. */
export type Idle = "not-read-yet" | "dropped" | "locked-by-hand" | "interrupted";

export type Lock = {
  readonly phase: Phase;
  /** Counts reads. A result that carries an older number is thrown away. */
  readonly attempt: number;
  /** The wall-clock time the app went to the background, or null when it has been active since. */
  readonly backgroundedAt: number | null;
  /** Whether the app has been active at least once, so the read that belongs to opening the app is behind us. */
  readonly opened: boolean;
  readonly idle: Idle;
};

export type LockEvent =
  /** `status` is what AppState reports. `now` is Date.now(). */
  | { readonly type: "app"; readonly status: string; readonly now: number; readonly limitSeconds: number }
  /** The timer armed when the app went to the background has fired. */
  | { readonly type: "timer"; readonly now: number; readonly limitSeconds: number }
  | { readonly type: "unlock" }
  | { readonly type: "read-ok"; readonly attempt: number }
  | { readonly type: "read-failed"; readonly attempt: number }
  | { readonly type: "created" }
  | { readonly type: "deleted" }
  | { readonly type: "lock" };

export type Effect =
  | { readonly type: "read"; readonly trigger: Trigger; readonly attempt: number }
  | { readonly type: "drop"; readonly because: "background" | "manual" | "deleted"; readonly backgroundSeconds: number | null; readonly limitSeconds: number | null }
  | { readonly type: "arm"; readonly ms: number }
  | { readonly type: "disarm" };

export const initialLock = (keyExists: boolean): Lock => ({
  phase: keyExists ? "locked" : "none",
  attempt: 0,
  backgroundedAt: null,
  opened: false,
  idle: "not-read-yet",
});

/**
 * The background rule. Both times are wall-clock times, because a clock that counts running time stops while the
 * app is suspended. A wall clock can be set back, which gives a negative time away. Nothing can be known then, so
 * the key is dropped.
 */
export function shouldDrop(backgroundedAt: number, now: number, limitSeconds: number): boolean {
  const away = now - backgroundedAt;
  return away < 0 || away >= limitSeconds * 1000;
}

/** Whether a read that is coming back is still the one being waited for. */
export const isCurrent = (lock: Lock, attempt: number): boolean => lock.phase === "unlocking" && lock.attempt === attempt;

const seconds = (ms: number): number => Math.round(ms / 100) / 10;

export function step(lock: Lock, event: LockEvent): { readonly lock: Lock; readonly effects: readonly Effect[] } {
  const effects: Effect[] = [];
  const read = (from: Lock, trigger: Trigger): Lock => {
    const attempt = from.attempt + 1;
    effects.push({ type: "read", trigger, attempt });
    return { ...from, phase: "unlocking", attempt };
  };

  switch (event.type) {
    case "app": {
      if (event.status === "background") {
        // A second report keeps the first time. The app has not been active in between.
        let next: Lock = { ...lock, backgroundedAt: lock.backgroundedAt ?? event.now };
        if (lock.phase === "unlocking") {
          // The system takes its prompt away when the app leaves the screen. The read may never answer, so it is
          // given up here, and its number is retired so a late answer is thrown away.
          next = { ...next, phase: "locked", attempt: lock.attempt + 1, idle: "interrupted" };
        }
        if (lock.phase === "unlocked" && lock.backgroundedAt === null) effects.push({ type: "arm", ms: event.limitSeconds * 1000 });
        return { lock: next, effects };
      }
      // `inactive` is what iOS reports while the Face ID prompt or the app switcher is showing. It changes nothing,
      // or the prompt would lock the app it is unlocking.
      if (event.status !== "active") return { lock, effects };

      const wasAway = lock.backgroundedAt !== null;
      let next: Lock = { ...lock, backgroundedAt: null, opened: true };
      if (wasAway) effects.push({ type: "disarm" });
      if (lock.backgroundedAt !== null && lock.phase === "unlocked" && shouldDrop(lock.backgroundedAt, event.now, event.limitSeconds)) {
        effects.push({ type: "drop", because: "background", backgroundSeconds: seconds(event.now - lock.backgroundedAt), limitSeconds: event.limitSeconds });
        next = { ...next, phase: "locked", idle: "dropped" };
      }
      // A read starts by itself only when the app opens or comes back from the background. Coming back from
      // `inactive` alone must not start one: that is how a cancelled prompt ends, and it would ask again for ever.
      if ((next.phase === "locked" || next.phase === "failed") && (!lock.opened || wasAway)) {
        next = read(next, lock.opened ? "foreground" : "open");
      }
      return { lock: next, effects };
    }

    case "timer": {
      // This runs only where the system lets the app keep running in the background. A suspended app learns the
      // time on its return, through the `active` branch above.
      if (lock.phase !== "unlocked" || lock.backgroundedAt === null) return { lock, effects };
      if (!shouldDrop(lock.backgroundedAt, event.now, event.limitSeconds)) {
        // The timer and the wall clock do not agree to the millisecond, and the limit may have been raised since.
        effects.push({ type: "arm", ms: lock.backgroundedAt + event.limitSeconds * 1000 - event.now });
        return { lock, effects };
      }
      effects.push({ type: "drop", because: "background", backgroundSeconds: seconds(event.now - lock.backgroundedAt), limitSeconds: event.limitSeconds });
      return { lock: { ...lock, phase: "locked", idle: "dropped" }, effects };
    }

    case "unlock":
      // While a read is under way a second one would put a second prompt on the screen.
      if (lock.phase !== "locked" && lock.phase !== "failed") return { lock, effects };
      return { lock: read(lock, "manual"), effects };

    case "read-ok":
      return { lock: isCurrent(lock, event.attempt) ? { ...lock, phase: "unlocked" } : lock, effects };

    case "read-failed":
      return { lock: isCurrent(lock, event.attempt) ? { ...lock, phase: "failed" } : lock, effects };

    case "created":
      // A new key is in memory from the moment it is made. Retiring the number throws away a read of the old key.
      return { lock: { ...lock, phase: "unlocked", attempt: lock.attempt + 1 }, effects };

    case "deleted":
      effects.push({ type: "disarm" }, { type: "drop", because: "deleted", backgroundSeconds: null, limitSeconds: null });
      return { lock: { ...lock, phase: "none", attempt: lock.attempt + 1, idle: "not-read-yet" }, effects };

    case "lock":
      if (lock.phase !== "unlocked") return { lock, effects };
      effects.push({ type: "disarm" }, { type: "drop", because: "manual", backgroundSeconds: null, limitSeconds: null });
      return { lock: { ...lock, phase: "locked", idle: "locked-by-hand" }, effects };
  }
}

export type FailureKind =
  | "cancelled"
  | "no-match"
  | "not-enrolled"
  | "locked-out"
  | "gone"
  | "interrupted"
  | "not-on-screen"
  | "unavailable"
  | "other";

export type Failure = {
  readonly kind: FailureKind;
  /** What the lock screen says. */
  readonly message: string;
  /** What the system said, word for word, for whoever is debugging. */
  readonly detail: string;
};

const MESSAGES: Record<FailureKind, string> = {
  cancelled: "The prompt was cancelled.",
  "no-match": "The face or finger did not match, or the system refused to check it for this app.",
  "not-enrolled": "No face or fingerprint is enrolled on this device, so the key cannot be read.",
  "locked-out": "The device has stopped checking faces and fingers after too many failures. Unlock the device with its passcode, then try again.",
  gone: "The stored key cannot be read any more. The system discards it when the enrolled faces or fingerprints change. Delete the key and make a new one.",
  interrupted: "The prompt was taken away before it finished.",
  "not-on-screen": "The system does not show the prompt while the app is not on the screen.",
  unavailable: "This device cannot check a face or a fingerprint right now.",
  other: "The key could not be read.",
};

export const failure = (kind: FailureKind, detail: string): Failure => ({ kind, message: MESSAGES[kind], detail });

/**
 * Name a failure that expo-secure-store threw while reading or storing a value that needs authentication. The texts
 * come from its native code: ios/SecureStoreExceptions.swift, android/.../AuthenticationPrompt.kt and
 * android/.../AuthenticationHelper.kt. iOS gives one text, "Authentication failed", for a face that never matched,
 * for Face ID being switched off for the app and for a device with nothing enrolled, so `biometricsUsable` (from
 * canUseBiometricAuthentication) is what tells the last of these apart.
 */
export function classifyStoreError(detail: string, biometricsUsable: boolean): Failure {
  const text = detail.toLowerCase();
  const has = (...parts: string[]) => parts.some((part) => text.includes(part));
  if (has("user canceled", "user cancelled")) return failure("cancelled", detail);
  if (has("no biometrics")) return failure("not-enrolled", detail);
  if (has("lockout")) return failure("locked-out", detail);
  if (has("interaction is not allowed", "not in the foreground")) return failure("not-on-screen", detail);
  // Android reports 5 when the system cancels its own prompt, for example because the app left the screen.
  if (has("(code: 5)")) return failure("interrupted", detail);
  if (has("no hardware", "hardware not present", "hardware unavailable", "unsupported", "update is required")) return failure("unavailable", detail);
  if (has("authentication failed")) return failure(biometricsUsable ? "no-match" : "not-enrolled", detail);
  return failure("other", detail);
}

/** Name what expo-local-authentication answered when it did not succeed (ios/LocalAuthenticationModule.swift). */
export function classifyLocalAuthentication(error: string): Failure {
  switch (error) {
    case "user_cancel":
    case "user_fallback":
      return failure("cancelled", error);
    case "system_cancel":
    case "app_cancel":
      return failure("interrupted", error);
    case "authentication_failed":
      return failure("no-match", error);
    case "not_enrolled":
    case "passcode_not_set":
      return failure("not-enrolled", error);
    case "lockout":
      return failure("locked-out", error);
    case "not_available":
      return failure("unavailable", error);
    default:
      return failure("other", error);
  }
}

export type LinkSettings = { readonly dropAfterSeconds?: number; readonly askFirst?: boolean };

/** One day. A longer limit is a mistake in the link. */
const LONGEST = 86400;

export function parseDropAfter(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,5}$/.test(value)) return undefined;
  const parsed = Number(value);
  return parsed <= LONGEST ? parsed : undefined;
}

export const parseAskFirst = (value: string | undefined): boolean | undefined => (value === "1" ? true : value === "0" ? false : undefined);

/**
 * The two debug settings a link can carry, read straight from the link's text. The gate reads the link that opened
 * the app this way, because the key screen, which would read them from the router, is not there yet when the gate
 * makes its first read.
 */
export function linkSettings(url: string | null): LinkSettings {
  if (!url) return {};
  const value = (name: string) => new RegExp(`[?&]${name}=([^&#]*)`).exec(url)?.[1];
  const dropAfterSeconds = parseDropAfter(value("dropAfter"));
  const askFirst = parseAskFirst(value("askFirst"));
  return { ...(dropAfterSeconds !== undefined ? { dropAfterSeconds } : {}), ...(askFirst !== undefined ? { askFirst } : {}) };
}
