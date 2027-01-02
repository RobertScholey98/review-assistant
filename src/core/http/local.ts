import type { DeviceCommand, DevicesView } from "../devices/types";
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

/**
 * The host a caller means: the `pid` and `startedAt` of the `api.json` it read. One host can end and the next take
 * its port between that read and the call, and the address alone wouldn't tell them apart.
 */
export type HostIdentity = { readonly pid: number; readonly startedAt: string };

const { post } = routesFor("local");

/**
 * Routes for programs on this machine that can read the home's `authoring.key`. Each call carries a local signature
 * over its path and body in `x-review-grant`, and no bearer token. Each names the host it means, and a host that
 * isn't that one answers `not_found` and does nothing else.
 */
export const local = {
  attach: post<HostAttach, HostIdentity>()("/attach"),
  /** Refused while a writer, generation or test run is active, unless `force` is set. */
  shutdown: post<HostShutdown, HostIdentity & { force?: boolean }>()("/shutdown"),
  /** Phone access, for `review device`: how it stands, or a change to it. Only a program that can read the home can pair or revoke a phone. */
  devices: post<DevicesView, HostIdentity & { command: DeviceCommand | { readonly kind: "status" } }>()("/devices"),
};
