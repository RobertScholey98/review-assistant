/** Where a service's own processes listen, and whether they answer HTTP there. */
import { execFile } from "node:child_process";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

/** A port nothing listens on now. Another program could take it before the service does, which then fails to start or isn't found there. */
export function freePort(): Promise<number> {
  return new Promise((done, failed) => {
    const server = createServer();
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? done(address.port) : failed(new Error("No port is free."))));
    });
  });
}

/** Whether anything accepts a connection there. Nothing is sent. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port, timeout: 500 });
    const end = (taken: boolean) => () => {
      socket.destroy();
      done(taken);
    };
    socket.once("connect", end(true)).once("timeout", end(false)).once("error", end(false));
  });
}

/**
 * Whether a program holds `port` on this machine. A bind can't tell on macOS, where two programs may share a port, so it
 * connects. A port is only called taken once it has been for `withinMs`, since the copy being restarted may still be letting go of it.
 */
export async function portTaken(port: number, withinMs = 1500): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    if (!(await Promise.all([answers("127.0.0.1", port), answers("::1", port)])).includes(true)) return false;
    if (Date.now() >= deadline) return true;
    await delay(100);
  }
}

/** Whether a line of output says that `port` is in use. A server that says so and tries another port has not failed, and one that names another port says nothing of this one. */
export function saysPortInUse(line: string, port: number): boolean {
  if (!/EADDRINUSE|address (?:is )?already in use|port (?:\d+ )?is already (?:in use|allocated)|already running on port/i.test(line) || /\btrying\b/i.test(line)) return false;
  const named = [...line.matchAll(/(?::|\bport )(\d{2,5})\b/gi)].map((found) => Number(found[1])).filter((n) => n >= 1000 || n === port);
  return named.length === 0 || named.includes(port);
}

export type Listener = { readonly host: string; readonly port: number };

async function lsof(args: readonly string[]): Promise<string | null> {
  if (process.platform === "win32") return null;
  return (await run("/usr/sbin/lsof", args)) ?? (await run("lsof", args));
}
function run(command: string, args: readonly string[]): Promise<string | null> {
  return new Promise((done) => {
    execFile(command, [...args], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
      // It exits with 1 when it finds no listener, and only a missing program gives a word for a code.
      done(error !== null && typeof error.code === "string" ? null : stdout);
    });
  });
}

/** The addresses the group's processes listen on, or null when the platform has no `lsof` to ask. */
export async function listenersOf(group: number): Promise<readonly Listener[] | null> {
  const out = await lsof(["-nP", "-a", "-g", String(group), "-iTCP", "-sTCP:LISTEN", "-Fn"]);
  if (out === null) return null;
  return out.split("\n").flatMap((line) => {
    const found = /^n(.+):(\d+)$/.exec(line);
    return found ? [{ host: found[1] ?? "", port: Number(found[2]) }] : [];
  });
}

const isLoopback = (host: string): boolean => host === "[::1]" || host === "localhost" || /^127\./.test(host);
const isEverywhere = (host: string): boolean => host === "*" || host === "0.0.0.0" || host === "[::]";

export type Address = { readonly host: string; readonly port: number; readonly exposure: "loopback" | "network" | "unknown" };

/**
 * The loopback address where `group` itself answers on a port, from `lsof -Fgtn` for that port. Two programs can listen on
 * one port, one on 127.0.0.1 and one on every interface, and the system then gives a connection to the more exact one.
 * 127.0.0.1 wins when the group answers on both, and null means that each address leads to another program or to none.
 */
export function ownHost(listing: string, group: number): "127.0.0.1" | "[::1]" | null {
  let owner = 0;
  let family = "";
  const found: { readonly owner: number; readonly family: string; readonly host: string }[] = [];
  for (const line of listing.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("g")) owner = Number(value);
    else if (line.startsWith("t")) family = value;
    else if (line.startsWith("n")) found.push({ owner, family, host: value.replace(/:\d+$/, "") });
  }
  const owns = (nearest: readonly ((l: (typeof found)[number]) => boolean)[]): boolean => {
    const first = nearest.map((matches) => found.filter(matches)).find((some) => some.length > 0) ?? [];
    return first.length > 0 && first.every((l) => l.owner === group);
  };
  const every = (kind: string) => (l: (typeof found)[number]) => l.family === kind && isEverywhere(l.host);
  if (owns([(l) => l.host === "127.0.0.1" || l.host === "localhost", every("IPv4"), every("IPv6")])) return "127.0.0.1";
  return owns([(l) => l.host === "[::1]", every("IPv6")]) ? "[::1]" : null;
}

/** `address` with the host that leads to the group and not to another program on the same port, or null when none does. */
export async function ownAddress(group: number, address: Address): Promise<Address | null> {
  if (address.exposure === "unknown") return address;
  const out = await lsof(["-nP", "-iTCP:" + address.port, "-sTCP:LISTEN", "-Fgtn"]);
  const host = out === null ? address.host : ownHost(out, group);
  return host === null ? null : { ...address, host };
}

function addressAt(listeners: readonly Listener[], port: number): Address | null {
  const hosts = listeners.filter((l) => l.port === port).map((l) => l.host);
  const host = hosts.some((h) => isEverywhere(h) || /^127\.0\.0\.1$|^localhost$/.test(h)) ? "127.0.0.1" : hosts.includes("[::1]") ? "[::1]" : null;
  return host === null ? null : { host, port, exposure: hosts.every(isLoopback) ? "loopback" : "network" };
}

/**
 * The address to open, from the group's own listeners: the port the app gave it, else the one the service printed, else
 * its only one. Null when there is none yet, when it isn't reachable on loopback, or when several fit equally.
 */
export function chooseAddress(listeners: readonly Listener[] | null, given: number, printed: readonly number[]): Address | null {
  if (listeners === null) return { host: "127.0.0.1", port: given, exposure: "unknown" };
  const ports = new Set(listeners.map((l) => l.port));
  const port = [given, ...printed].find((p) => ports.has(p)) ?? (ports.size === 1 ? [...ports][0] : undefined);
  return port === undefined ? null : addressAt(listeners, port);
}

/** `status` is null when nothing there speaks HTTP, or not in time. `type` is the content type it gives. */
export type Answer = { readonly status: number | null; readonly location: string | null; readonly type: string | null; readonly timedOut: boolean };
export const NO_ANSWER: Answer = { status: null, location: null, type: null, timedOut: false };
/** A server that answers with an error of its own may still be starting. */
export const usable = ({ status }: Answer): boolean => status !== null && status < 500;

export type Found = { readonly address: Address; readonly answer: Answer };
/** How far above the usual port a server that counts upward may end. */
const COUNTED = 100;

/** 0 is a page, 1 another good answer, 2 a server without this page, and 3 nothing to use. */
function rank({ answer }: Found): number {
  const { status, type } = answer;
  if (status === null || status >= 500) return 3;
  if (status >= 400) return 2;
  return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type ?? "") ? 0 : 1;
}

/** Whether a web page came back, and not an API's answer or an error. */
export const isPage = (found: Found): boolean => rank(found) === 0;

/**
 * Where a project that names a usual port really listens, from the group's own listeners. `ask` requests the preview page at
 * one of them. Null means that it is too early to say. An answer that isn't `usable` comes back only to say what went wrong.
 *
 * The usual port comes first, then the `PORT` it was offered. With the usual port taken, a page on a port just above it is
 * a server that counted up. Anything else could be an API that started before the page, so it waits until the listeners
 * have `settled`, and then the best answer wins.
 */
export async function findPage(
  listeners: readonly Listener[],
  { usual, offered, taken, printed, settled }: { readonly usual: number; readonly offered: number; readonly taken: boolean; readonly printed: readonly number[]; readonly settled: boolean },
  ask: (address: Address) => Promise<Found>,
): Promise<Found | null> {
  for (const port of [usual, offered]) {
    const address = addressAt(listeners, port);
    if (address !== null) return ask(address);
  }
  const ports = [...new Set(listeners.map((l) => l.port))].sort((a, b) => a - b);
  const all: Found[] = [];
  for (const port of ports) {
    const address = addressAt(listeners, port);
    const counted = taken && port > usual && port <= usual + COUNTED;
    if (address === null || (!counted && !settled)) continue;
    const found = await ask(address);
    if (counted && isPage(found)) return found;
    all.push(found);
  }
  if (!settled) return null;
  const said = ({ address }: Found): number => printed.lastIndexOf(address.port);
  return all.sort((a, b) => rank(a) - rank(b) || said(b) - said(a) || a.address.port - b.address.port)[0] ?? null;
}

/** One GET. A redirect is not followed, since it may lead to another site. */
export function probe(address: Pick<Address, "host" | "port">, path: string, signal: AbortSignal, timeout = 3000): Promise<Answer> {
  return new Promise((done) => {
    let timedOut = false;
    const req = request({ host: address.host.replace(/^\[|\]$/g, ""), port: address.port, path, method: "GET", agent: false, timeout, signal, headers: { accept: "text/html,*/*" } }, (res) => {
      done({ status: res.statusCode ?? null, location: res.headers.location ?? null, type: res.headers["content-type"] ?? null, timedOut: false });
      res.destroy();
    });
    req.on("timeout", () => {
      timedOut = true;
      req.destroy(new Error("timeout"));
    });
    req.on("error", () => done({ ...NO_ANSWER, timedOut }));
    req.end();
  });
}
