import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach } from "vitest";
import { parsePairLink, SIGNATURE_HEADER, type Capability, type PairLink, type PairReply, type SignInReply } from "../src/core/devices/protocol";
import type { DeviceCommand, DevicesView } from "../src/core/devices/types";
import type { DeviceAccessOptions } from "../src/server/deviceAccess";
import { readApi } from "../src/server/appData";
import { startServer, type RunningServer, type ServerOptions } from "../src/server/index";
import { OPERATION_HEADER } from "../src/core/sync/operations";
import type { Result } from "../src/core/types";
import { phoneRandom, testPhone, type TestPhone } from "./deviceClient";
import { FakeRuntime } from "./fakeRuntime";
import { fakeTailscale, TAILNET_NAME, type Serve } from "./fakeTailscale";
import { git, makeReviewedRepo, tempDir, until } from "./helpers";
import type { Ctx } from "./httpHarness";

/** The `Host` a phone's request carries: the stand-in machine's tailnet name and the Serve port. */
export const DEVICE_HOST = `${TAILNET_NAME}:7443`;
/** The Tailscale login the tests' phone arrives under. */
export const LOGIN = "owner@example.com";

/** A host with phone access, and a stand-in for Tailscale. It is also a `Ctx`, so the helpers of `httpHarness` work on it. */
export type DeviceCtx = Ctx & {
  readonly tailscale: ReturnType<typeof fakeTailscale>;
  /** The loopback address of the device listener, which Tailscale Serve would pass requests on to. */
  readonly deviceUrl: () => string;
};

const open: RunningServer[] = [];
const streams: (() => void)[] = [];
afterEach(async () => {
  for (const end of streams.splice(0)) end();
  for (const server of open.splice(0)) await server.close();
});

export type DeviceSetup = {
  /** What Tailscale Serve already does on this machine. */
  readonly serve?: Serve;
  /** What `tailscale status` answers, when it is not a connected machine with certificates. */
  readonly status?: unknown;
  readonly limits?: DeviceAccessOptions["limits"];
  readonly patience?: DeviceAccessOptions["patience"];
  readonly home?: string;
  readonly port?: number;
  /** Runs the host as the shared host that stops when idle. */
  readonly host?: ServerOptions["host"];
};

export async function deviceSetup(options: DeviceSetup = {}): Promise<DeviceCtx> {
  const repo = makeReviewedRepo();
  const home = options.home ?? tempDir("review-home-");
  const bridge = new FakeRuntime();
  bridge.onStart = (input) => {
    if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
  };
  const tailscale = options.status === undefined ? fakeTailscale(options.serve) : fakeTailscale(options.serve, options.status);
  const logged: string[] = [];
  const server = await serveDevices(home, bridge, logged, tailscale, options);
  const api = readApi(home);
  if (api === null) throw new Error("the server wrote no api.json");
  return { repo, home, bridge, logged, server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}`, tailscale, deviceUrl: () => `http://127.0.0.1:${server.devices.port}` };
}

export async function serveDevices(home: string, bridge: FakeRuntime, logged: string[], tailscale: ReturnType<typeof fakeTailscale>, options: DeviceSetup = {}): Promise<RunningServer> {
  const server = await startServer({
    home, bridge, trackerMs: 0, log: (line) => logged.push(line), openEditor: async () => ({ ok: true, data: null }),
    devicePort: options.port ?? 0, tailscale: tailscale.run, deviceLimits: options.limits, devicePatience: options.patience, ...(options.host && { host: options.host }),
  });
  open.push(server);
  return server;
}

/** The same home served again by a new host, as after a restart. The device listener keeps the port it had. */
export async function restartedDevices(ctx: DeviceCtx): Promise<DeviceCtx> {
  const port = ctx.server.devices.port;
  const at = open.indexOf(ctx.server);
  if (at !== -1) open.splice(at, 1);
  await ctx.server.close();
  const server = await serveDevices(ctx.home, ctx.bridge, ctx.logged, ctx.tailscale, { port });
  const api = readApi(ctx.home)!;
  return { ...ctx, server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}`, deviceUrl: () => `http://127.0.0.1:${server.devices.port}` };
}

/** What the computer's user asks of phone access, as Settings does. */
export async function command(ctx: DeviceCtx, asked: DeviceCommand): Promise<DevicesView> {
  const done = await ctx.server.devices.handle(asked);
  if (!done.ok) throw new Error(`${done.error.code}: ${done.error.message}`);
  return done.data;
}

export type Sent = {
  readonly method?: "GET" | "POST" | "DELETE" | "PUT" | "OPTIONS" | "HEAD";
  readonly token?: string;
  readonly body?: unknown;
  /** The exact text to send as the body, in place of `body` as JSON. */
  readonly text?: string;
  /** The `Host` header. The right one unless a test forges it. */
  readonly host?: string | null;
  /** The Tailscale login Serve would add. The right one unless a test changes it, and null for none. */
  readonly login?: string | null;
  readonly operation?: string;
  readonly signature?: string;
  readonly headers?: Record<string, string>;
};

export type Answered<T> = { readonly status: number; readonly headers: IncomingHttpHeaders; readonly result: Result<T>; readonly text: string };

/**
 * One request to the device listener, as it arrives from Tailscale Serve: on loopback, with the `Host` the phone named
 * and the login Serve adds. It is sent with Node's own client, which sets `Host` and `Origin` as told.
 */
export function send<T = unknown>(ctx: DeviceCtx, path: string, sent: Sent = {}, to: string = ctx.deviceUrl()): Promise<Answered<T>> {
  const text = sent.text ?? (sent.body === undefined ? undefined : JSON.stringify(sent.body));
  const headers: Record<string, string> = {
    ...(sent.host !== null && { host: sent.host ?? DEVICE_HOST }),
    ...(sent.login !== null && { "tailscale-user-login": sent.login ?? LOGIN }),
    ...(sent.token !== undefined && { authorization: `Bearer ${sent.token}` }),
    ...(text !== undefined && { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }),
    ...(sent.operation !== undefined && { [OPERATION_HEADER]: sent.operation }),
    ...(sent.signature !== undefined && { [SIGNATURE_HEADER]: sent.signature }),
    ...sent.headers,
  };
  const url = new URL(path, to);
  return new Promise((done, failed) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: sent.method ?? (text === undefined ? "GET" : "POST"), headers, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let result: Result<T>;
        try {
          result = JSON.parse(body) as Result<T>;
        } catch {
          result = { ok: false, error: { code: "internal", message: `not JSON: ${body.slice(0, 80)}` } };
        }
        done({ status: res.statusCode ?? 0, headers: res.headers, result, text: body });
      });
    });
    req.on("error", failed);
    req.end(text);
  });
}

/** A paired phone that is signed in: what it is, and how it calls. */
export type PairedPhone = {
  readonly phone: TestPhone;
  readonly device: string;
  readonly host: string;
  readonly link: PairLink;
  /** A live session token. */
  readonly token: string;
  /** A read. */
  get<T = unknown>(path: string, over?: Sent): Promise<Answered<T>>;
  /** A write, with a new operation ID unless one is given. */
  post<T = unknown>(path: string, body: unknown, over?: Sent): Promise<Answered<T>>;
  /** A write that directs the writer: it is signed, over exactly what is sent. */
  direct<T = unknown>(path: string, body: unknown, over?: Sent & { readonly time?: number }): Promise<Answered<T>>;
  /** Signs in again for a new token. */
  signIn(): Promise<string>;
};

export const operationId = (): string => randomUUID();

/** Starts a pairing on the computer and answers the link its QR code holds. Phone access is turned on first when it is off. */
export async function showCode(ctx: DeviceCtx, capabilities?: readonly Capability[]): Promise<PairLink> {
  if (!ctx.server.devices.view().enabled) await command(ctx, { kind: "enable" });
  const view = await command(ctx, { kind: "pair", ...(capabilities && { capabilities }) });
  const link = parsePairLink(view.pairing!.link);
  if (link === null) throw new Error("the pairing link could not be read");
  return link;
}

export async function signIn(ctx: DeviceCtx, phone: TestPhone, host: string, device: string, login: string | null = LOGIN): Promise<Answered<SignInReply>> {
  const challenge = await send<{ nonce: string }>(ctx, "/v1/device/session/challenge", { body: { device, random: phoneRandom() }, login });
  if (!challenge.result.ok) throw new Error(`no challenge: ${challenge.result.error.message}`);
  return send<SignInReply>(ctx, "/v1/device/session", { body: phone.signIn(host, device, challenge.result.data.nonce), login });
}

/** Pairs a phone all the way over HTTP: the computer shows a code, the phone scans it, the user allows it, the phone signs in. */
export async function pairPhone(ctx: DeviceCtx, capabilities?: readonly Capability[], name = "Test phone"): Promise<PairedPhone> {
  const link = await showCode(ctx, capabilities);
  const phone = testPhone(name);
  const paired = await send<PairReply>(ctx, "/v1/device/pair", { body: phone.pairRequest(link) });
  if (!paired.result.ok) throw new Error(`not paired: ${paired.result.error.message}`);
  const reply = paired.result.data;
  if (!phone.trusts(link, reply)) throw new Error("the phone does not trust the host's answer");
  await command(ctx, { kind: "answer", allow: true, code: reply.code });
  const device = reply.device;
  const tokenOf = async (): Promise<string> => {
    const signedIn = await signIn(ctx, phone, link.host, device);
    if (!signedIn.result.ok) throw new Error(`not signed in: ${signedIn.result.error.message}`);
    if (signedIn.result.data.state !== "ready") throw new Error("the phone is still waiting");
    return signedIn.result.data.token;
  };
  const token = await tokenOf();
  return {
    phone, device, host: link.host, link, token,
    get: (path, over = {}) => send(ctx, path, { token, ...over }),
    post: (path, body, over = {}) => send(ctx, path, { token, body, operation: operationId(), ...over }),
    direct: (path, body, over = {}) => {
      const operation = over.operation ?? operationId();
      const text = over.text ?? JSON.stringify(body);
      const signature = over.signature ?? phone.signature({ host: link.host, device, method: "POST", path, body: text, operation, time: over.time });
      return send(ctx, path, { token, text, operation, signature, ...over });
    },
    signIn: tokenOf,
  };
}

/** One event as it came down a stream. */
export type Heard = { readonly id: string | null; readonly event: string; readonly data: unknown };

/** Opens a device's event stream and answers what it hears. The request is refused with `status` when the listener does not open it. */
export async function deviceStream(ctx: DeviceCtx, token: string, over: Sent = {}): Promise<{ readonly status: number; events(): Heard[]; next(count: number): Promise<Heard[]>; ended(): boolean; close(): void }> {
  let heard = "";
  let over_ = false;
  let status = 0;
  const url = new URL("/v1/device/events", ctx.deviceUrl());
  const req = httpRequest({
    host: url.hostname, port: url.port, path: url.pathname, method: "GET", setHost: false,
    headers: {
      ...(over.host !== null && { host: over.host ?? DEVICE_HOST }),
      ...(over.login !== null && { "tailscale-user-login": over.login ?? LOGIN }),
      authorization: `Bearer ${token}`, ...over.headers,
    },
  });
  const opened = new Promise<void>((done, failed) => {
    req.on("response", (res) => {
      status = res.statusCode ?? 0;
      res.on("data", (chunk: Buffer) => (heard += chunk.toString("utf8")));
      res.on("end", () => (over_ = true));
      res.on("close", () => (over_ = true));
      res.on("error", () => (over_ = true));
      done();
    });
    req.on("error", (error) => {
      over_ = true;
      failed(error);
    });
  });
  req.end();
  await opened;
  const frames = (): string[] => heard.split("\n\n").slice(0, -1);
  const field = (frame: string, name: string): string | null => frame.split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? null;
  const events = (): Heard[] => frames().flatMap((frame) => {
    const event = field(frame, "event");
    return event === null ? [] : [{ id: field(frame, "id"), event, data: JSON.parse(field(frame, "data") ?? "null") as unknown }];
  });
  const close = (): void => void req.destroy();
  streams.push(close);
  if (status === 200) await until(() => frames().length > 0 || over_, "the stream to open");
  return {
    status,
    events,
    async next(count) {
      await until(() => events().length >= count || over_, `${count} events on the stream`);
      return events();
    },
    ended: () => over_,
    close,
  };
}
