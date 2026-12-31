import { routesFor } from "./route";

/** What the desktop needs to show a host's window: the address with the UI token in its hash, and the parts of it. */
export type HostAttach = {
  readonly url: string;
  readonly uiToken: string;
  readonly port: number;
  /** The build the host is running, which the desktop compares with its own. */
  readonly build: string;
};

export type HostShutdown = { readonly stopping: true };

const { post } = routesFor("local");

/**
 * Routes for programs on this machine that can read the home's `authoring.key`. Each call carries a local signature
 * over its path and body in `x-review-grant`, and no bearer token.
 */
export const local = {
  /** Takes an empty object, so the signature always covers a body. */
  attach: post<HostAttach, Record<string, never>>()("/attach"),
  /** Refused while a writer, generation or test run is active, unless `force` is set. */
  shutdown: post<HostShutdown, { force?: boolean }>()("/shutdown"),
};
