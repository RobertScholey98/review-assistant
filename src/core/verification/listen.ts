/** Where a service's own processes listen, and whether they answer HTTP there. */
import { execFile } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";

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

export type Listener = { readonly host: string; readonly port: number };

function lsof(command: string, group: number): Promise<string | null> {
  return new Promise((done) => {
    execFile(command, ["-nP", "-a", "-g", String(group), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeout: 5000, encoding: "utf8" }, (error, stdout) => {
      // It exits with 1 when the group listens nowhere, and only a missing program gives a word for a code.
      done(error !== null && typeof error.code === "string" ? null : stdout);
    });
  });
}

/** The addresses the group's processes listen on, or null when the platform has no `lsof` to ask. */
export async function listenersOf(group: number): Promise<readonly Listener[] | null> {
  if (process.platform === "win32") return null;
  const out = (await lsof("/usr/sbin/lsof", group)) ?? (await lsof("lsof", group));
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
 * The address to open, from the group's own listeners: the port the app gave it, else the one the service printed, else
 * its only one. Null when there is none yet, when it isn't reachable on loopback, or when several fit equally.
 */
export function chooseAddress(listeners: readonly Listener[] | null, given: number, printed: readonly number[]): Address | null {
  if (listeners === null) return { host: "127.0.0.1", port: given, exposure: "unknown" };
  const ports = new Set(listeners.map((l) => l.port));
  const port = [given, ...printed].find((p) => ports.has(p)) ?? (ports.size === 1 ? [...ports][0] : undefined);
  const hosts = listeners.filter((l) => l.port === port).map((l) => l.host);
  if (port === undefined || hosts.length === 0) return null;
  const host = hosts.some((h) => isEverywhere(h) || /^127\.0\.0\.1$|^localhost$/.test(h)) ? "127.0.0.1" : hosts.includes("[::1]") ? "[::1]" : null;
  return host === null ? null : { host, port, exposure: hosts.every(isLoopback) ? "loopback" : "network" };
}

/** `status` is null when nothing there speaks HTTP, or not in time. */
export type Answer = { readonly status: number | null; readonly location: string | null; readonly timedOut: boolean };

/** One GET. A redirect is not followed, since it may lead to another site. */
export function probe(address: Pick<Address, "host" | "port">, path: string, signal: AbortSignal, timeout = 3000): Promise<Answer> {
  return new Promise((done) => {
    let timedOut = false;
    const req = request({ host: address.host.replace(/^\[|\]$/g, ""), port: address.port, path, method: "GET", agent: false, timeout, signal, headers: { accept: "text/html,*/*" } }, (res) => {
      done({ status: res.statusCode ?? null, location: res.headers.location ?? null, timedOut: false });
      res.destroy();
    });
    req.on("timeout", () => {
      timedOut = true;
      req.destroy(new Error("timeout"));
    });
    req.on("error", () => done({ status: null, location: null, timedOut }));
    req.end();
  });
}
