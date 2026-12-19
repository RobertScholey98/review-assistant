import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRoute } from "../src/core/verification";
import { routeCheck } from "../src/core/verification/health";
import { chooseAddress, findPage, NO_ANSWER, ownHost, portTaken, saysPortInUse, type Answer, type Found, type Listener } from "../src/core/verification/listen";
import { Log, secretsOf } from "../src/core/verification/log";
import { disposeTemps, tempDir } from "./helpers";

afterEach(disposeTemps);

describe("resolveRoute", () => {
  const origin = "http://127.0.0.1:4100";

  it("joins a route to the running application", () => {
    expect(resolveRoute(origin, "/vehicle/configuration/telematics")).toEqual({ kind: "ok", url: `${origin}/vehicle/configuration/telematics` });
    expect(resolveRoute("http://[::1]:5173", "/a?tab=1#b")).toEqual({ kind: "ok", url: "http://[::1]:5173/a?tab=1#b" });
  });

  it("asks for the parameters a route needs, and keeps each to its own segment", () => {
    expect(resolveRoute(origin, "/vehicles/:id/[tab]/{unit}?from=:id")).toEqual({ kind: "needs", params: ["id", "tab", "unit"] });
    expect(resolveRoute(origin, "/vehicles/:id", { id: "../admin?x=1" })).toEqual({ kind: "ok", url: `${origin}/vehicles/..%2Fadmin%3Fx%3D1` });
    expect(resolveRoute(origin, "/vehicles/:id/edit", { id: ".." })).toEqual({ kind: "needs", params: ["id"] });
    expect(resolveRoute(origin, "/:constructor")).toEqual({ kind: "needs", params: ["constructor"] });
  });

  it("has no address for a value that can't be written in one", () => {
    expect(resolveRoute(origin, "/vehicles/:id", { id: "\ud800" })).toEqual({ kind: "needs", params: ["id"] });
  });

  it("refuses a route to anywhere else, and an application that isn't on this machine", () => {
    for (const route of ["//evil.example/a", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "vehicle", "", "/\t/evil.example", "/a\nb"]) {
      expect(resolveRoute(origin, route).kind, route).toBe("refused");
    }
    for (const bad of ["http://evil.example:80", "https://127.0.0.1:4100", "http://127.0.0.1", "file:///etc", "", "http://127.0.0.1:4100/base", "http://127.0.0.1.evil.example:4100"]) {
      expect(resolveRoute(bad, "/a").kind, bad).toBe("refused");
    }
  });
});

describe("routeCheck", () => {
  const check = (status: number | null, location: string | null = null, timedOut = false) => routeCheck("http://127.0.0.1:4100/vehicles?tab=1", { status, location, type: null, timedOut }, "now", []);

  it("calls only an actual page working", () => {
    const outcomes = [200, 204, 304, 302, 404, 410, 401, 500, 503, null].map((status) => check(status).outcome);
    expect(outcomes).toEqual(["working", "working", "working", "redirected", "not_found", "not_found", "rejected", "error", "error", "unreachable"]);
    expect(check(404)).toMatchObject({ path: "/vehicles?tab=1", status: 404, detail: expect.stringContaining("has no page here") });
    expect(check(null, null, true).detail).toContain("in time");
  });

  it("says where a redirect leads, without its query, and when it leaves the application", () => {
    expect(check(302, "/login?next=secret").detail).toBe("It redirects to /login.");
    expect(check(302, "http://localhost:4100/login").detail).toBe("It redirects to /login.");
    for (const away of ["https://evil.example/a?b", "//evil.example/a", "http://127.0.0.1:9999/a"]) expect(check(302, away).detail, away).toMatch(/outside the application/);
    for (const none of [null, "http://"]) expect(check(302, none).detail).toContain("without a usable address");
  });
});

describe("chooseAddress", () => {
  it("prefers the port it gave, then the printed one, then an only one, and guesses at nothing", () => {
    const at = (host: string, port: number) => ({ host, port });
    expect(chooseAddress([at("127.0.0.1", 9229), at("127.0.0.1", 4000)], 4000, [9229])).toEqual({ host: "127.0.0.1", port: 4000, exposure: "loopback" });
    expect(chooseAddress([at("[::1]", 5173), at("127.0.0.1", 9229)], 4000, [5173])).toEqual({ host: "[::1]", port: 5173, exposure: "loopback" });
    expect(chooseAddress([at("*", 5173)], 4000, [])).toEqual({ host: "127.0.0.1", port: 5173, exposure: "network" });
    expect(chooseAddress([at("127.0.0.1", 1), at("127.0.0.1", 2)], 4000, [])).toBeNull();
    expect(chooseAddress([at("192.168.1.4", 4000)], 4000, [])).toBeNull();
    expect(chooseAddress([], 4000, [4000])).toBeNull();
    expect(chooseAddress(null, 4000, [])).toEqual({ host: "127.0.0.1", port: 4000, exposure: "unknown" });
  });
});

describe("where a project with a usual port listens", () => {
  const HTML: Partial<Answer> = { status: 200, type: "text/html; charset=utf-8" };
  const JSON_OK: Partial<Answer> = { status: 200, type: "application/json" };
  const MISSING: Partial<Answer> = { status: 404, type: "application/json" };
  /** Which port is chosen and what it answered, and every port that was asked. */
  const choose = async (answers: Record<number, Partial<Answer>>, over: { taken?: boolean; settled?: boolean; printed?: number[]; offered?: number; hosts?: Record<number, string> } = {}) => {
    const { taken = true, settled = false, printed = [], offered = taken ? 51234 : 3000, hosts = {} } = over;
    const listeners: Listener[] = Object.keys(answers).map((port) => ({ host: hosts[Number(port)] ?? "127.0.0.1", port: Number(port) }));
    const asked: number[] = [];
    const ask = (address: Found["address"]): Promise<Found> => {
      asked.push(address.port);
      return Promise.resolve({ address, answer: { ...NO_ANSWER, ...answers[address.port] } });
    };
    const found = await findPage(listeners, { usual: 3000, offered, taken, printed, settled }, ask);
    return { port: found?.address.port ?? null, status: found?.answer.status ?? null, asked };
  };

  it("keeps to the usual port once the project listens there, whatever else it opens or answers", async () => {
    expect(await choose({ 3000: HTML, 3001: HTML, 4000: JSON_OK }, { taken: false })).toEqual({ port: 3000, status: 200, asked: [3000] });
    expect(await choose({ 3000: { status: 503 }, 4000: HTML }, { taken: false, settled: true })).toMatchObject({ port: 3000, status: 503, asked: [3000] });
  });

  it("takes the PORT it offered at once, before any port above the usual one, and waits for it while it fails", async () => {
    expect(await choose({ 3001: HTML, 51234: MISSING })).toEqual({ port: 51234, status: 404, asked: [51234] });
    expect(await choose({ 3001: HTML, 51234: { status: 500 } }, { settled: true })).toMatchObject({ port: 51234, status: 500 });
  });

  it("takes a page that counted up from a taken port at once, the nearest first", async () => {
    expect(await choose({ 3002: HTML, 3001: HTML })).toMatchObject({ port: 3001 });
    expect(await choose({ 3100: HTML })).toMatchObject({ port: 3100 });
    expect(await choose({ 3101: HTML })).toEqual({ port: null, status: null, asked: [] });
    expect(await choose({ 2999: HTML })).toMatchObject({ port: null });
  });

  it("doesn't take an API just above the usual port for the page, whether or not that port was taken", async () => {
    expect(await choose({ 3001: MISSING })).toEqual({ port: null, status: null, asked: [3001] });
    expect(await choose({ 3001: JSON_OK })).toMatchObject({ port: null });
    expect(await choose({ 3001: MISSING, 3002: HTML })).toMatchObject({ port: 3002 });
    expect(await choose({ 3001: HTML }, { taken: false })).toEqual({ port: null, status: null, asked: [] });
  });

  it("takes the best answer once the listeners have settled: a page, then any good answer, then one without this page", async () => {
    const all = { 4000: MISSING, 4001: JSON_OK, 5173: HTML, 9229: {} };
    expect(await choose(all, { taken: false })).toMatchObject({ port: null, asked: [] });
    expect(await choose(all, { taken: false, settled: true })).toMatchObject({ port: 5173 });
    expect(await choose({ 4000: MISSING, 4001: JSON_OK }, { settled: true })).toMatchObject({ port: 4001 });
    expect(await choose({ 4000: MISSING }, { settled: true })).toMatchObject({ port: 4000, status: 404 });
    expect(await choose({ 5173: HTML }, { taken: false, settled: true })).toMatchObject({ port: 5173 });
    expect(await choose({ 5173: { status: 307 }, 4000: MISSING }, { settled: true })).toMatchObject({ port: 5173, status: 307 });
  });

  it("breaks a tie by the port printed last, then the lowest", async () => {
    const both = { 5173: HTML, 6006: HTML };
    expect(await choose(both, { settled: true })).toMatchObject({ port: 5173 });
    expect(await choose(both, { settled: true, printed: [6006] })).toMatchObject({ port: 6006 });
    expect(await choose(both, { settled: true, printed: [5173, 6006, 5173] })).toMatchObject({ port: 5173 });
  });

  it("has only a failure to report when nothing answers, and nothing at all without a listener on this machine", async () => {
    expect(await choose({ 4000: { status: 500 } }, { settled: true })).toMatchObject({ port: 4000, status: 500 });
    expect(await choose({}, { settled: true })).toMatchObject({ port: null });
    expect(await choose({ 4000: HTML }, { settled: true, hosts: { 4000: "192.168.1.4" } })).toEqual({ port: null, status: null, asked: [] });
  });
});

describe("ownHost", () => {
  /** Each is a process group, the address family and the host it listens on, as lsof lists them. */
  const on = (...rows: [number, string, string][]) => ownHost(rows.map(([group, family, host]) => `p${group}\ng${group}\nf12\nt${family}\nn${host}:3000`).join("\n"), 7);

  it("finds the address that leads to the group when another program shares the port", () => {
    expect(on([7, "IPv4", "127.0.0.1"])).toBe("127.0.0.1");
    expect(on([7, "IPv6", "*"])).toBe("127.0.0.1");
    expect(on([7, "IPv6", "*"], [8, "IPv4", "127.0.0.1"])).toBe("[::1]");
    expect(on([7, "IPv6", "*"], [8, "IPv4", "*"])).toBe("[::1]");
    expect(on([7, "IPv6", "*"], [8, "IPv6", "[::1]"])).toBe("127.0.0.1");
    expect(on([7, "IPv4", "127.0.0.1"], [8, "IPv6", "*"])).toBe("127.0.0.1");
    expect(on([7, "IPv4", "*"], [8, "IPv4", "127.0.0.1"])).toBeNull();
    expect(on([7, "IPv6", "*"], [8, "IPv4", "127.0.0.1"], [8, "IPv6", "[::1]"])).toBeNull();
    expect(on()).toBeNull();
  });
});

describe("portTaken", () => {
  const listen = (host: string, port = 0) => new Promise<{ server: Server; port: number }>((done, failed) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", failed).listen(port, host, () => done({ server, port: (server.address() as { port: number }).port }));
  });

  it("sees a listener on either loopback address, and waits for one that is letting go", async () => {
    const { server, port } = await listen("127.0.0.1");
    expect(await portTaken(port, 200)).toBe(true);
    setTimeout(() => server.close(), 300);
    const from = Date.now();
    expect(await portTaken(port, 5000)).toBe(false);
    expect(Date.now() - from).toBeLessThan(2500);
    const six = await listen("::1").catch(() => null);
    if (six === null) return;
    expect(await portTaken(six.port, 0)).toBe(true);
    await new Promise((done) => six.server.close(done));
    expect(await portTaken(six.port, 0)).toBe(false);
  });
});

describe("saysPortInUse", () => {
  it("knows the ways a server says it, and tells the usual port from another one and from a server that moved on", () => {
    for (const line of ["Error: listen EADDRINUSE: address already in use 127.0.0.1:3000", "Error: listen EADDRINUSE: address already in use :::3000", "Error: Port 3000 is already in use", "OSError: [Errno 48] Address already in use", "Error: That port is already in use.", "Something is already running on port 3000."]) {
      expect(saysPortInUse(line, 3000), line).toBe(true);
    }
    for (const line of ["Error: listen EADDRINUSE: address already in use :::8080", "Port 3000 is in use, trying another one...", "Port 3000 is already in use, trying 3001 instead.", "ready on http://localhost:3000", "[Review Assistant] Port 3000 is in use by another program, so PORT is 51234 for this run."]) {
      expect(saysPortInUse(line, 3000), line).toBe(false);
    }
  });
});

describe("the log", () => {
  const read = (text: string, secrets: readonly string[] = []): string => {
    const log = new Log(secrets);
    // One byte at a time, so nothing may depend on how the output was split.
    for (const byte of Buffer.from(text)) log.write("out", Buffer.from([byte]));
    log.end();
    return log.text();
  };

  it("hides secrets by value and by shape, and leaves ordinary output alone", () => {
    const hidden = [
      "Authorization: Bearer abc.def.ghi-123",
      "postgres://admin:hunter2222@db.internal/app",
      'api_key="abcdef123456"',
      "DB_PASSWORD=correct-horse",
      "pushed with ghp_0123456789abcdefghijABCDEFGHIJ",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
      "found s3cr3t-value here",
    ];
    for (const line of hidden) {
      const shown = read(line, ["s3cr3t-value"]);
      expect(shown, line).toContain("[redacted]");
      expect(shown).not.toMatch(/ghi-123|hunter2222|abcdef123456|correct-horse|ghp_0|c2lnbmF0dXJl|s3cr3t/);
    }
    expect(read("a\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\nb")).toBe("a\n[redacted private key]\nb");
    const plain = "✔ adds 2 numbers (0.4ms)\n  at http://127.0.0.1:4100/vehicle é\n\n# tests 1";
    expect(read(plain)).toBe(plain);
  });

  it("finds the values to hide in the environment and in .env files", () => {
    const folder = tempDir("review-env-");
    writeFileSync(join(folder, ".env.local"), `export SESSION_SECRET="from the file"\nNAME=ordinary-value\nSHORT_TOKEN=abc\n`);
    expect(secretsOf({ STRIPE_API_KEY: "sk_live_0123456789", GIT_AUTHOR_NAME: "A Reviewer", PATH: "/usr/bin" }, folder)).toEqual(["sk_live_0123456789", "from the file"]);
    expect(secretsOf({}, join(folder, "nowhere"))).toEqual([]);
  });

  it("names the first error, though the output has dropped it, and keeps secrets out of it", () => {
    const log = new Log(["s3cr3t-value"]);
    const say = (stream: "out" | "err", line: string): void => log.write(stream, Buffer.from(`${line}\n`));
    say("out", "ready, 0 errors");
    say("err", "(node:1) DeprecationWarning: old");
    expect(log.cause).toBeNull();
    say("err", "no database");
    expect(log.cause).toBe("no database");
    say("out", "TypeError [ERR_X]: can't use s3cr3t-value");
    for (let i = 0; i < 1000; i += 1) say("err", `Error: retry ${i}`);
    expect(log.text()).not.toContain("TypeError");
    expect(log.cause).toBe("TypeError [ERR_X]: can't use [redacted]");
    log.forgetCause();
    say("err", "sh: vite: command not found");
    expect(log.cause).toBe("sh: vite: command not found");
  });

  it("drops control codes and redrawn progress, and keeps only the end of long output", () => {
    expect(read("\u001b[32mgreen\u001b[0m\u0007 \u001b]0;title\u0007ok‮\r\n")).toBe("green ok");
    expect(read("10%\r50%\r100%\n")).toBe("100%");

    const log = new Log([]);
    log.write("out", Buffer.from("x".repeat(5_000_000)));
    log.write("err", Buffer.from("between\n"));
    log.write("out", Buffer.from("\n"));
    expect(log.text()).toBe(`between\n${"x".repeat(2000)}…`);
    log.write("out", Buffer.from(Array.from({ length: 10_000 }, (_, i) => `line ${i}\n`).join("")));
    const text = log.text();
    expect(text.startsWith("… earlier output dropped\n")).toBe(true);
    expect(text.endsWith("line 9999")).toBe(true);
    expect(text.split("\n").length).toBeLessThanOrEqual(501);
    expect(log.text(100).length).toBeLessThan(140);
  });
});
