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

const pending = (): never => {
  throw new Error("The host client isn't built yet.");
};

/** Finds the home's healthy server, or starts a host and waits for it to answer. */
export async function connectHost(_options: ConnectOptions = {}): Promise<ApiInfo | Failure> {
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
