import type { HostAttach } from "../core/http/local";
import type { Failure, Result } from "../core/types";
import type { ApiInfo } from "./appData";

/**
 * How the CLI and the desktop reach the home's host. docs/v2/host-split.md holds the contract. These are the agreed
 * signatures, and team B owns the bodies.
 */

export type ConnectOptions = {
  /** Defaults to the launch environment's review home. */
  readonly home?: string;
  /** False only looks for a running server and never starts one. Defaults to true. */
  readonly start?: boolean;
  readonly env?: NodeJS.ProcessEnv;
};

/** What `/health` answers. An older app's server reports neither `build` nor `clients`. */
export type HostHealth = { readonly pid: number; readonly version: string; readonly build?: string; readonly clients?: number };

/** A program to run and the environment it runs in. */
export type Launch = { readonly command: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv };

/** Where a launch is made from. The defaults describe this process and this install, and a test passes its own. */
export type LaunchFrom = {
  /** The folder that holds package.json. */
  readonly root: string;
  readonly execPath: string;
  /** Whether `execPath` is Electron, as it is for the desktop and for a CLI the app's executable runs. */
  readonly electron: boolean;
  readonly platform: NodeJS.Platform;
};

/** A host that was just started. `exited` answers true once its process has gone. */
export type StartedHost = { readonly exited: () => boolean };

/** How long `connectWith` waits. A test shortens them. */
export type ConnectWaits = { readonly startMs: number; readonly exitGraceMs: number; readonly pollMs: number };

const pending = (): never => {
  throw new Error("The host client isn't built yet.");
};

/** What the server `api.json` names answers on `/health`. Null when nothing answers there, or another process does. */
export async function hostHealth(_api: ApiInfo): Promise<HostHealth | null> {
  return pending();
}

/** The command that runs the host for `home`. Throws when the host isn't built. */
export function hostLaunch(_home: string, _env: NodeJS.ProcessEnv = process.env, _from: Partial<LaunchFrom> = {}): Launch {
  return pending();
}

/** The command that opens the desktop app's window for `home`. */
export function desktopLaunch(_home: string, _env: NodeJS.ProcessEnv = process.env, _from: Partial<LaunchFrom> = {}): Launch {
  return pending();
}

/** Finds the home's healthy server, or starts a host and waits for it to answer. */
export async function connectHost(_options: ConnectOptions = {}): Promise<ApiInfo | Failure> {
  return pending();
}

/** `connectHost` with the step that starts the host replaced, so a test can stand a fake host in for a real one. */
export async function connectWith(
  _start: (home: string, env: NodeJS.ProcessEnv) => StartedHost,
  _options: ConnectOptions = {},
  _waits: Partial<ConnectWaits> = {},
): Promise<ApiInfo | Failure> {
  return pending();
}

/** Asks a running host for the window's address and UI token. Fails with `unavailable` on a server that has no host routes. */
export async function attachHost(_home: string, _api: ApiInfo): Promise<Result<HostAttach>> {
  return pending();
}

/** Asks the host to stop and waits until its process has gone. A refusal while work is active comes back as `invalid_action`. */
export async function stopHost(_home: string, _api: ApiInfo, _options: { readonly force?: boolean; readonly timeoutMs?: number } = {}): Promise<Result<null>> {
  return pending();
}

/** Opens the desktop app's window for this home, which then attaches to the host. */
export function openDesktop(_home: string, _env: NodeJS.ProcessEnv = process.env): void {
  pending();
}
