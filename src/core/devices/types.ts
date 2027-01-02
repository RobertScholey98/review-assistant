import type { Capability, DevicePlatform } from "./protocol";

/** A paired phone, as the computer's settings and `review device list` show it. Nothing here is a secret. */
export type DeviceView = {
  readonly id: string;
  readonly name: string;
  readonly platform: DevicePlatform;
  /** The Tailscale login it was paired under. */
  readonly login: string;
  readonly capabilities: readonly Capability[];
  readonly pairedAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
};

/** The phone that answered a pairing code and waits to be allowed. The computer's user compares `code` with the phone's screen. */
export type PairingCandidate = {
  readonly name: string;
  readonly platform: DevicePlatform;
  readonly login: string;
  readonly code: string;
};

/** A pairing in progress. `link` holds the single-use secret and is what the QR code shows. */
export type PairingView = {
  readonly link: string;
  readonly expiresAt: string;
  readonly capabilities: readonly Capability[];
  readonly candidate: PairingCandidate | null;
};

/** Everything the computer shows about phone access. */
export type DevicesView = {
  /** Whether the user turned phone access on. */
  readonly enabled: boolean;
  /** The name and port phones reach this computer by, or null before phone access was ever turned on. */
  readonly host: string | null;
  /** Whether the device listener is open now. It is open only while a phone is paired or a pairing is in progress. */
  readonly listening: boolean;
  /** Why phone access is on and not working, in a sentence for the user, or null. */
  readonly problem: string | null;
  readonly devices: readonly DeviceView[];
  readonly pairing: PairingView | null;
};

/** What the computer's user can ask of phone access, from Settings or from `review device`. */
export type DeviceCommand =
  | { readonly kind: "enable" }
  | { readonly kind: "disable" }
  | { readonly kind: "pair"; readonly capabilities?: readonly Capability[] }
  /** Answers the phone that is waiting. `code` is the one the user was shown, so nothing else can be allowed by it. */
  | { readonly kind: "answer"; readonly allow: boolean; readonly code: string }
  | { readonly kind: "cancel" }
  | { readonly kind: "revoke"; readonly device: string };
