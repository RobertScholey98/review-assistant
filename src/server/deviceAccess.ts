import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Devices } from "../core/devices/devices";
import type { DeviceCommand, DevicesView } from "../core/devices/types";
import type { Reviews } from "../core/reviews";
import { fail, ok, reason, type Result } from "../core/types";
import { createDeviceHandler, type DeviceListenerOptions } from "./deviceListener";
import { SERVE_PORT, runTailscale, serveOff, serveOn, tailnetName, type RunTailscale } from "./tailscale";

/**
 * The loopback port the device listener binds, which Tailscale Serve passes port 7443 of the tailnet name on to. It is
 * fixed, because Serve's setting names it and outlives the host.
 */
export const DEVICE_PORT = 47443;

/** `REVIEW_DEVICE_PORT` moves the listener, for a machine where the port is taken and for tests. 0 takes any free port. */
export function devicePort(env: NodeJS.ProcessEnv = process.env): number {
  const text = env.REVIEW_DEVICE_PORT?.trim() ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isInteger(value) && value <= 65535 ? value : DEVICE_PORT;
}

/**
 * Nothing a phone sends takes long to arrive. A caller that is slow to send its headers or its body is dropped. Node
 * looks for one only every 30 seconds unless it is told to look more often.
 */
export const DEVICE_PATIENCE = { headersMs: 10_000, requestMs: 30_000, lookEveryMs: 1000 };

const TURNED_OFF = "Phone access was turned off meanwhile.";

export type DeviceAccessOptions = {
  readonly service: Reviews;
  readonly devices: Devices;
  readonly version: string;
  readonly hostName: string;
  readonly port?: number;
  /** How the `tailscale` command is run. Tests pass their own. */
  readonly tailscale?: RunTailscale;
  readonly onUse?: () => void;
  readonly log?: (line: string) => void;
  readonly limits?: DeviceListenerOptions["limits"];
  readonly patience?: typeof DEVICE_PATIENCE;
};

/**
 * Phone access as a whole: whether it is on, the listener for paired phones, and Tailscale Serve in front of it.
 *
 * The listener is a second HTTP server on loopback with its own routes. It is open only while phone access is on and
 * a phone is paired or a pairing is in progress. So a host that no phone was ever paired with listens on one port, as
 * it did before.
 */
export function createDeviceAccess(options: DeviceAccessOptions) {
  const { devices } = options;
  const log = options.log ?? (() => {});
  // Tailscale can take many seconds to answer when it is unwell. Closing does not wait for it: an answer that comes
  // after the close is left unread.
  let stop: (e: Error) => void = () => {};
  const stopped = new Promise<never>((_done, failed) => (stop = failed));
  stopped.catch(() => {});
  const asked = options.tailscale ?? runTailscale();
  const run: RunTailscale = (args) => Promise.race([asked(args), stopped]);
  /** How often phone access was turned off. What was asked for before that is not carried on with after it. */
  let offs = 0;
  /** Runs `tailscale` for one piece of work, which starts no other command once phone access was turned off after `since`. */
  const runSince = (since: number): RunTailscale => async (args) => {
    if (offs !== since) throw new Error(TURNED_OFF);
    return run(args);
  };
  let port = options.port ?? devicePort();
  let server: Server | null = null;
  let handler: ReturnType<typeof createDeviceHandler> | null = null;
  /** Why phone access is on and not working, for the user. */
  let problem: string | null = null;
  let closed = false;
  let pairingTimer: NodeJS.Timeout | null = null;
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** One change to the listener at a time, in the order they were asked for. */
  let turn: Promise<unknown> = Promise.resolve();
  /** How many pieces of work are under way or wait for their turn. */
  let waiting = 0;
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    waiting += 1;
    const next = turn.then(work, work).finally(() => (waiting -= 1));
    turn = next.catch(() => {});
    return next;
  };

  const view = (): DevicesView => {
    const access = devices.access();
    return { enabled: access.enabled, host: access.host, listening: server !== null, problem, devices: devices.list(), pairing: devices.pairing() };
  };

  /** The `Host` a phone's request has to carry, or null while phone access is off, when no request is taken. */
  const reachedBy = (): string | null => {
    const { enabled, host } = devices.access();
    return enabled ? host : null;
  };

  async function openListener(): Promise<void> {
    const made = createDeviceHandler({
      service: options.service, devices, host: reachedBy, hostName: options.hostName, version: options.version,
      onUse: options.onUse, log, limits: options.limits,
    });
    const { headersMs, requestMs, lookEveryMs } = options.patience ?? DEVICE_PATIENCE;
    const listening = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: headersMs, requestTimeout: requestMs, connectionsCheckingInterval: lookEveryMs }, made.listener);
    listening.maxHeadersCount = 64;
    // Plain HTTP only, as on the other listener.
    listening.on("upgrade", (_req, socket) => socket.destroy());
    try {
      await new Promise<void>((done, failed) => {
        listening.once("error", failed);
        // Loopback only. Tailscale Serve is what a phone talks to.
        listening.listen(port, "127.0.0.1", () => done());
      });
    } catch (e) {
      made.close();
      throw e;
    }
    port = (listening.address() as AddressInfo).port;
    server = listening;
    handler = made;
  }

  /** Ends with the closing that is under way, whoever began it. */
  let closing: Promise<void> = Promise.resolve();
  /** From the call on nothing is listening. What it answers is when the port is free again. */
  function closeListener(): Promise<void> {
    const listening = server;
    if (listening === null) return closing;
    server = null;
    handler?.close();
    handler = null;
    closing = new Promise<void>((done) => {
      listening.close(() => done());
      listening.closeAllConnections();
    });
    return closing;
  }

  /** Opens or closes the listener so that it is open exactly while it is wanted, and then says that things may have changed. */
  async function settle(): Promise<void> {
    try {
      await match();
    } finally {
      tell();
    }
  }

  /** Opens the listener unless it is open. When it can't be, `problem` says why. */
  async function opened(): Promise<boolean> {
    if (server !== null) return true;
    try {
      await openListener();
      if (problem?.startsWith("Port ")) problem = null;
      return true;
    } catch (e) {
      problem = `Port ${port} on this computer could not be opened for phones: ${reason(e)}`;
      log(`device listener: ${problem}`);
      return false;
    }
  }

  async function match(): Promise<void> {
    if (pairingTimer !== null) clearTimeout(pairingTimer);
    pairingTimer = null;
    const access = devices.access();
    const wanted = !closed && access.enabled && access.host !== null && devices.wanted();
    if (!wanted) return closeListener();
    if (!(await opened())) return;
    // A pairing that nobody finishes must not keep the listener open. When it runs out, look again.
    const ends = devices.pairingEnds();
    if (ends !== null) {
      pairingTimer = setTimeout(() => void inTurn(settle), Math.max(0, ends - Date.now()) + 50);
      pairingTimer.unref();
    }
  }

  async function enable(since: number): Promise<Result<null>> {
    const run = runSince(since);
    const name = await tailnetName(run);
    if (offs !== since) return fail("invalid_action", TURNED_OFF);
    if (!name.ok) return name;
    // The listener must hold the port before Serve is pointed at it, so that the port Serve names is the one that is ours.
    const before = devices.access();
    devices.setAccess({ enabled: true, host: `${name.data}:${SERVE_PORT}` });
    const probe = server === null;
    if (probe) {
      try {
        await openListener();
      } catch (e) {
        if (offs === since) devices.setAccess(before);
        return fail("unavailable", `Port ${port} on this computer could not be opened for phones: ${reason(e)}`);
      }
    }
    const served = offs === since ? await serveOn(run, name.data, port) : fail("invalid_action", TURNED_OFF);
    if (offs !== since) {
      // It was turned off while this was under way. Everything here is undone but the name, by which the turning off,
      // whose turn is next, finds what Serve was already told.
      await closeListener();
      return fail("invalid_action", TURNED_OFF);
    }
    if (!served.ok) {
      devices.setAccess(before);
      if (probe) await closeListener();
      return served;
    }
    problem = null;
    log(`phone access turned on`);
    return ok(null);
  }

  /**
   * Turns phone access off at once, whatever else is under way: what Tailscale is being asked can take a minute, and a
   * phone must not go on for as long. Every session ends with it, and a pairing in progress too.
   */
  function turnOff(): void {
    offs += 1;
    devices.setAccess({ enabled: false, host: devices.access().host });
    devices.forget();
    void closeListener();
    log(`phone access turned off`);
    tell();
  }

  /** Takes the port off Serve once phone access is off. */
  async function withdraw(): Promise<Result<null>> {
    await closeListener();
    const { host } = devices.access();
    if (host === null) return ok(null);
    const off = await serveOff(run, host.replace(/:\d+$/, ""), port);
    // Phone access is off either way: nothing listens. What Serve still holds is said, and is harmless.
    if (!off.ok) problem = off.error.message;
    else problem = null;
    return ok(null);
  }

  /**
   * Shows a code for a new phone. The way to this computer is looked at first. Nothing was listening while no phone was
   * paired, so the port may have been taken and Serve may have been cleared since phone access was turned on, and a
   * code is only worth scanning when the phone can then connect.
   */
  async function pair(capabilities: Extract<DeviceCommand, { kind: "pair" }>["capabilities"]): Promise<Result<unknown>> {
    const { enabled, host } = devices.access();
    if (!enabled || host === null) return fail("invalid_action", "Turn phone access on first.");
    const since = offs;
    if (await opened()) await confirm();
    if (closed) return fail("unavailable", "revdoc is closing.");
    if (offs !== since) return fail("invalid_action", TURNED_OFF);
    if (problem !== null) return fail("unavailable", problem);
    return devices.offer(`https://${host}`, capabilities);
  }

  /** Revokes a phone at once, as `turnOff` does. The listener can wait for its turn to close: nobody is let in by it. */
  async function revoke(device: string): Promise<Result<DevicesView>> {
    const idle = waiting === 0;
    const done = devices.revoke(device);
    if (!done.ok) return done;
    log(`device revoked: ${device}`);
    const settled = inTurn(settle);
    // Behind work that waits for Tailscale the answer would come as much as a minute after the phone was revoked.
    if (idle) await settled;
    else {
      settled.catch(() => {});
      tell();
    }
    return ok(view());
  }

  /** What takes its turn. `since` is how often phone access had been turned off when this was asked for. */
  async function handle(command: Exclude<DeviceCommand, { kind: "revoke" }>, since: number): Promise<Result<DevicesView>> {
    if (closed) return fail("unavailable", "revdoc is closing.");
    let done: Result<unknown>;
    switch (command.kind) {
      case "enable":
        done = offs === since ? await enable(since) : fail("invalid_action", TURNED_OFF);
        break;
      case "disable":
        // It is off already, since the moment it was asked for.
        done = await withdraw();
        break;
      case "pair":
        done = await pair(command.capabilities);
        if (done.ok) log("a pairing code was shown");
        break;
      case "answer": {
        const waiting = devices.pairing()?.candidate ?? null;
        done = devices.answer(command.allow, command.code);
        if (done.ok && waiting) log(`pairing ${command.allow ? "allowed" : "refused"}: ${JSON.stringify(waiting.name)} (${waiting.platform}), ${waiting.login}`);
        break;
      }
      case "cancel":
        devices.cancel();
        done = ok(null);
        break;
    }
    await settle();
    return done.ok ? ok(view()) : done;
  }

  /**
   * Looks at whether Tailscale Serve still passes phones on to the listener, and puts it back when the port is free.
   * Serve keeps its settings across restarts, but a user can clear them and a machine can be renamed, and then phone
   * access would say it is on while no phone could connect.
   */
  async function confirm(): Promise<void> {
    const access = devices.access();
    if (closed || !access.enabled || access.host === null || server === null) return;
    const since = offs;
    const run = runSince(since);
    const name = await tailnetName(run);
    if (closed || offs !== since) return;
    const stored = access.host.replace(/:\d+$/, "");
    const found: Result<null> = !name.ok ? name
      : name.data !== stored ? fail("unavailable", `This computer's name in the tailnet is now ${name.data}. Phones were paired with ${stored} and can't reach it. Turn phone access off and on, then pair them again.`)
      : await serveOn(run, name.data, port);
    if (closed || offs !== since) return;
    const was = problem;
    problem = found.ok ? null : found.error.message;
    if (problem !== null && problem !== was) log(`device listener: ${problem}`);
    if (problem !== was) tell();
  }

  // A pairing that runs out, and a revocation, change what is wanted without anyone asking this module.
  const unsubscribe = devices.subscribe(() => void inTurn(settle));

  return {
    view,
    /** Hears when phone access may have changed: a phone scanned, was allowed or revoked, or the listener opened or closed. */
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Does what the computer's user asked, and answers how phone access stands after it. */
    handle: async (command: DeviceCommand): Promise<Result<DevicesView>> => {
      if (closed) return fail("unavailable", "revdoc is closing.");
      if (command.kind === "revoke") return revoke(command.device);
      if (command.kind === "disable") turnOff();
      const since = offs;
      return inTurn(() => handle(command, since));
    },
    /** Opens the listener when the stored settings and the paired phones call for it. The host calls it once as it starts. */
    start: async (): Promise<void> => {
      await inTurn(settle);
      // Tailscale can take seconds to answer, and the host does not wait for it to start.
      void inTurn(confirm).catch((e: unknown) => log(`device listener: Tailscale Serve could not be checked: ${reason(e)}`));
    },
    /** The port the listener has, or would have. */
    get port(): number {
      return port;
    },
    /** True while a phone's request is unfinished or its event stream is open. */
    busy: (): boolean => handler?.busy() ?? false,
    /** True while the listener is open: a phone may call at any time, and nothing else would start the host for it. */
    listening: (): boolean => server !== null,
    close: (): Promise<void> => {
      closed = true;
      stop(new Error("revdoc is closing."));
      unsubscribe();
      if (pairingTimer !== null) clearTimeout(pairingTimer);
      handler?.close();
      return inTurn(closeListener);
    },
  };
}

export type DeviceAccess = ReturnType<typeof createDeviceAccess>;
