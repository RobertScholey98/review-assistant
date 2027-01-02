import { connect, createServer, type Server } from "node:net";
import { existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { PAIRING_MS, TOKEN_MS } from "../src/core/devices/protocol";
import { deviceKeyFile } from "../src/server/appData";
import { DEVICE_PATIENCE } from "../src/server/deviceAccess";
import { command, deviceSetup, deviceStream, LOGIN, pairPhone, restartedDevices, send, showCode, signIn, type DeviceCtx } from "./deviceHarness";
import { TAILNET_NAME, type Serve } from "./fakeTailscale";
import { disposeTemps, until } from "./helpers";
import { good, rows, seeded, ui } from "./httpHarness";

afterAll(disposeTemps);
afterEach(() => {
  vi.useRealTimers();
});

const HOST = `${TAILNET_NAME}:7443`;
/** Another program's Serve on 443, as a machine that serves something else has. */
const OTHER_ON_443: Serve = { TCP: { "443": { HTTPS: true } }, Web: { [`${TAILNET_NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } } } };

/** Whether anything accepts a connection on this port, of loopback unless another address is given. */
const accepts = async (port: number, address = "127.0.0.1"): Promise<boolean> =>
  new Promise((done) => {
    const socket = connect(port, address);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

const refusal = async (ctx: DeviceCtx, asked: Parameters<typeof command>[1]): Promise<string> => {
  const done = await ctx.server.devices.handle(asked);
  if (done.ok) throw new Error("expected a refusal");
  return done.error.message;
};

describe("phone access on a computer", () => {
  it("is off until it is turned on: a host nobody paired with opens no second port, asks Tailscale nothing and makes no key", async () => {
    const ctx = await deviceSetup();
    await seeded(ctx);
    expect(ctx.server.devices.view()).toEqual({ enabled: false, host: null, listening: false, problem: null, devices: [], pairing: null });
    expect(ctx.tailscale.asked).toEqual([]);
    expect(existsSync(deviceKeyFile(ctx.home))).toBe(false);
    expect(await refusal(ctx, { kind: "pair" })).toBe("Turn phone access on first.");
    expect(ctx.server.devices.view().listening).toBe(false);
  });

  it("turns on by pointing Tailscale Serve's port 7443 at the listener, beside whatever else Serve does, and still listens for nobody", async () => {
    const ctx = await deviceSetup({ serve: OTHER_ON_443 });
    const view = await command(ctx, { kind: "enable" });
    expect(view).toMatchObject({ enabled: true, host: HOST, listening: false, problem: null });
    const port = ctx.server.devices.port;
    expect(ctx.tailscale.asked).toEqual(["status --json", "serve status --json", `serve --bg --https=7443 http://127.0.0.1:${port}`, "serve status --json"]);
    expect(ctx.tailscale.serve().Web).toMatchObject({ ...OTHER_ON_443.Web, [HOST]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } });
    // Nothing is paired and no code is showing, so the port Serve names is closed again.
    expect(await accepts(port)).toBe(false);
    // The window is told, so a Settings page that is open shows it.
    expect(await good(ui(ctx, "GET", "/v1/ui/devices"))).toEqual(view);
  });

  it("opens the listener for a pairing, and closes it when the pairing is cancelled or runs out", async () => {
    const ctx = await deviceSetup();
    await showCode(ctx);
    const port = ctx.server.devices.port;
    expect(ctx.server.devices.view().listening).toBe(true);
    expect(await accepts(port)).toBe(true);
    expect((await command(ctx, { kind: "cancel" })).listening).toBe(false);
    expect(await accepts(port)).toBe(false);

    // A code nobody scans is gone after five minutes, and the listener with it, with nobody asking.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    expect((await command(ctx, { kind: "pair" })).listening).toBe(true);
    await vi.advanceTimersByTimeAsync(PAIRING_MS + 1000);
    vi.useRealTimers();
    await until(() => !ctx.server.devices.view().listening, "the listener to close");
    expect(ctx.server.devices.view().pairing).toBeNull();
    expect(await accepts(port)).toBe(false);
  });

  it("stays open while a phone is paired, and closes when the last one is revoked", async () => {
    const ctx = await deviceSetup();
    const first = await pairPhone(ctx, undefined, "First");
    const second = await pairPhone(ctx, undefined, "Second");
    const port = ctx.server.devices.port;
    expect(ctx.server.devices.view()).toMatchObject({ listening: true, pairing: null });
    expect((await command(ctx, { kind: "revoke", device: first.device })).listening).toBe(true);
    const after = await command(ctx, { kind: "revoke", device: second.device });
    expect(after.listening).toBe(false);
    expect(after.devices.map((device) => device.revokedAt !== null)).toEqual([true, true]);
    expect(await accepts(port)).toBe(false);
    // A revoked phone is not paired again by what it holds. It has to scan a new code and be allowed.
    await command(ctx, { kind: "pair" });
    const again = await signIn(ctx, first.phone, first.host, first.device).catch(() => null);
    expect(again?.result.ok ?? false).toBe(false);
    expect(await refusal(ctx, { kind: "revoke", device: `d_${"z".repeat(22)}` })).toBe("No phone with that ID is paired with this computer.");
  });

  it("turns off by closing the listener, ending every session and taking its own port off Serve, and nothing else's", async () => {
    const ctx = await deviceSetup({ serve: OTHER_ON_443 });
    const phone = await pairPhone(ctx);
    const stream = await deviceStream(ctx, phone.token);
    const port = ctx.server.devices.port;
    ctx.tailscale.asked.length = 0;

    const off = await command(ctx, { kind: "disable" });
    expect(off).toMatchObject({ enabled: false, listening: false, problem: null, devices: [{ id: phone.device, revokedAt: null }] });
    expect(ctx.tailscale.asked).toEqual(["serve status --json", "serve --https=7443 off"]);
    expect(ctx.tailscale.serve()).toEqual({ TCP: OTHER_ON_443.TCP, Web: OTHER_ON_443.Web });
    await until(() => stream.ended(), "the phone's stream to end");
    expect(await accepts(port)).toBe(false);

    // Turned on again, the phone is still paired, and has to sign in again: its old token died with the sessions.
    await command(ctx, { kind: "enable" });
    expect(ctx.server.devices.view().listening).toBe(true);
    expect((await phone.get("/v1/device/about")).status).toBe(401);
    expect((await send(ctx, "/v1/device/about", { token: await phone.signIn() })).status).toBe(200);
  });

  it("leaves a port 7443 that does something else as it is, and stays off", async () => {
    const taken: Serve = { TCP: { "7443": { HTTPS: true } }, Web: { [HOST]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
    const ctx = await deviceSetup({ serve: taken });
    expect(await refusal(ctx, { kind: "enable" })).toContain("already uses port 7443");
    expect(ctx.tailscale.serve()).toEqual(taken);
    expect(ctx.server.devices.view()).toMatchObject({ enabled: false, listening: false });
    expect(await accepts(ctx.server.devices.port)).toBe(false);

    const published = await deviceSetup({ serve: { AllowFunnel: { [HOST]: true } } });
    expect(await refusal(published, { kind: "enable" })).toContain("Funnel");
    expect(published.server.devices.view().enabled).toBe(false);
  });

  it("says why it can't be turned on when Tailscale is not ready, and changes nothing", async () => {
    for (const [status, says] of [
      [{ BackendState: "Stopped", Self: { DNSName: `${TAILNET_NAME}.` }, CertDomains: [TAILNET_NAME] }, "not connected"],
      [{ BackendState: "Running", Self: { DNSName: "" }, CertDomains: [] }, "no name in the tailnet"],
      [{ BackendState: "Running", Self: { DNSName: `${TAILNET_NAME}.` }, CertDomains: null }, "HTTPS certificates are off"],
    ] as const) {
      const ctx = await deviceSetup({ status });
      expect(await refusal(ctx, { kind: "enable" }), says).toContain(says);
      expect(ctx.tailscale.asked).toEqual(["status --json"]);
      expect(ctx.server.devices.view()).toMatchObject({ enabled: false, host: null, listening: false });
    }
  });

  it("shows no code that no phone could use: its port is taken, or Serve's port does something else now", async () => {
    const ctx = await deviceSetup();
    await command(ctx, { kind: "enable" });
    const port = ctx.server.devices.port;
    const other: Server = createServer();
    await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
    try {
      expect(await refusal(ctx, { kind: "pair" })).toContain(`Port ${port} on this computer could not be opened`);
      expect(ctx.server.devices.view()).toMatchObject({ enabled: true, listening: false, pairing: null });
    } finally {
      await new Promise((done) => other.close(done));
    }
    const taken: Serve = { TCP: { "7443": { HTTPS: true } }, Web: { [HOST]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
    ctx.tailscale.setServe(taken);
    expect(await refusal(ctx, { kind: "pair" })).toContain("already uses port 7443");
    expect(ctx.server.devices.view()).toMatchObject({ enabled: true, listening: false, pairing: null, problem: expect.stringContaining("already uses port 7443") });
    expect(ctx.tailscale.serve()).toEqual(taken);
    // Once both are free a code is shown, and nothing is wrong any more.
    ctx.tailscale.setServe({});
    expect(await command(ctx, { kind: "pair" })).toMatchObject({ listening: true, problem: null, pairing: { link: expect.stringContaining("revdoc://") } });
  });

  it("does not point Serve at a port it could not open", async () => {
    const other: Server = createServer();
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", () => done()));
    try {
      const port = (other.address() as { port: number }).port;
      const ctx = await deviceSetup({ port });
      expect(await refusal(ctx, { kind: "enable" })).toContain(`Port ${port} on this computer could not be opened`);
      expect(ctx.tailscale.asked).toEqual(["status --json"]);
      expect(ctx.server.devices.view()).toMatchObject({ enabled: false, listening: false });
    } finally {
      await new Promise((done) => other.close(done));
    }
  });
});

describe("phone access after the host starts again", () => {
  it("listens on the same port for the phones that were paired, which sign in again with the keys they hold", async () => {
    const first = await deviceSetup();
    const id = await seeded(first);
    await first.server.service.idle();
    const phone = await pairPhone(first);
    const port = first.server.devices.port;
    const key = rows(first, "SELECT public_key FROM device")[0]!.public_key;

    const ctx = await restartedDevices(first);
    expect(ctx.server.devices.view()).toMatchObject({ enabled: true, host: HOST, listening: true, problem: null, devices: [{ id: phone.device, login: LOGIN }] });
    expect(ctx.server.devices.port).toBe(port);
    expect(rows(ctx, "SELECT public_key FROM device")[0]!.public_key).toBe(key);
    // A session lives in the host's memory alone, so the old token is gone. The host's own key is the one the phone pinned.
    expect((await send(ctx, `/v1/device/reviews/${id}`, { token: phone.token })).status).toBe(401);
    const signedIn = await signIn(ctx, phone.phone, phone.host, phone.device);
    expect(signedIn.result).toMatchObject({ ok: true, data: { state: "ready" } });
    const token = signedIn.result.ok && signedIn.result.data.state === "ready" ? signedIn.result.data.token : "";
    expect((await send(ctx, `/v1/device/reviews/${id}`, { token })).status).toBe(200);
  });

  it("puts its port back on Serve when Serve lost it, and says so when it can't", async () => {
    const first = await deviceSetup();
    await pairPhone(first);
    first.tailscale.setServe({});
    const ctx = await restartedDevices(first);
    const port = ctx.server.devices.port;
    await until(() => ctx.tailscale.serve().Web?.[HOST] !== undefined, "Serve to be pointed at the listener again");
    expect(ctx.tailscale.serve().Web![HOST]).toEqual({ Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } });
    expect(ctx.server.devices.view().problem).toBeNull();

    // Someone gave the port to another program in the meantime. It is theirs now, and phone access says what is wrong.
    const taken: Serve = { TCP: { "7443": { HTTPS: true } }, Web: { [HOST]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
    ctx.tailscale.setServe(taken);
    const third = await restartedDevices(ctx);
    await until(() => third.server.devices.view().problem !== null, "the problem to be said");
    expect(third.server.devices.view()).toMatchObject({ enabled: true, listening: true, problem: expect.stringContaining("already uses port 7443") });
    expect(third.tailscale.serve()).toEqual(taken);
  });

  it("puts its port back on Serve before it shows a code, when Serve lost it while nobody was paired", async () => {
    const first = await deviceSetup();
    await command(first, { kind: "enable" });
    first.tailscale.setServe({});
    const ctx = await restartedDevices(first);
    const view = await command(ctx, { kind: "pair" });
    expect(view).toMatchObject({ enabled: true, listening: true, problem: null });
    expect(ctx.tailscale.serve().Web?.[HOST]).toEqual({ Handlers: { "/": { Proxy: `http://127.0.0.1:${ctx.server.devices.port}` } } });
  });

  it("says that the computer was renamed in the tailnet, since the phones hold the old name", async () => {
    const first = await deviceSetup();
    await pairPhone(first);
    first.tailscale.setStatus({ BackendState: "Running", Self: { DNSName: "renamed.example.ts.net." }, CertDomains: ["renamed.example.ts.net"] });
    first.tailscale.asked.length = 0;
    const ctx = await restartedDevices(first);
    await until(() => ctx.server.devices.view().problem !== null, "the problem to be said");
    expect(ctx.server.devices.view().problem).toContain("is now renamed.example.ts.net");
    expect(ctx.tailscale.asked).toEqual(["status --json"]);
  });

  it("asks Tailscale nothing when phone access is off or nobody is paired", async () => {
    const first = await deviceSetup();
    await command(first, { kind: "enable" });
    first.tailscale.asked.length = 0;
    const ctx = await restartedDevices(first);
    await new Promise((done) => setTimeout(done, 50));
    expect(ctx.tailscale.asked).toEqual([]);
    expect(ctx.server.devices.view()).toMatchObject({ enabled: true, listening: false });
  });
});

/** The same home served by a new host, on a machine where Tailscale does not answer until `answer` is called. */
async function restartedWithSlowTailscale(first: DeviceCtx): Promise<{ ctx: DeviceCtx; answer: () => void }> {
  let answer = (): void => {};
  const slow = new Promise<void>((done) => (answer = done));
  const { run } = first.tailscale;
  const ctx = await restartedDevices({ ...first, tailscale: { ...first.tailscale, run: async (args) => slow.then(() => run(args)) } });
  return { ctx, answer };
}

describe("phone access while Tailscale is slow to answer", () => {
  it("revokes a phone at once, and answers that it did", async () => {
    const first = await deviceSetup();
    const phone = await pairPhone(first);
    await pairPhone(first, undefined, "Kept");
    const { ctx, answer } = await restartedWithSlowTailscale(first);
    const signedIn = await signIn(ctx, phone.phone, phone.host, phone.device);
    const token = signedIn.result.ok && signedIn.result.data.state === "ready" ? signedIn.result.data.token : "";
    const stream = await deviceStream(ctx, token);
    expect((await send(ctx, "/v1/device/about", { token })).status).toBe(200);

    const after = await command(ctx, { kind: "revoke", device: phone.device });
    expect(after.devices.find((d) => d.id === phone.device)?.revokedAt).not.toBeNull();
    expect((await send(ctx, "/v1/device/about", { token })).status).toBe(401);
    await until(() => stream.ended(), "the revoked phone's stream to end");
    answer();
  });

  it("turns off at once, and takes the port off Serve when its turn comes", async () => {
    const first = await deviceSetup();
    await pairPhone(first);
    const port = first.server.devices.port;
    const { ctx, answer } = await restartedWithSlowTailscale(first);
    expect(await accepts(port)).toBe(true);
    const off = command(ctx, { kind: "disable" });
    expect(ctx.server.devices.view()).toMatchObject({ enabled: false, listening: false });
    await until(async () => !(await accepts(port)), "the port to close");
    answer();
    expect(await off).toMatchObject({ enabled: false, listening: false, problem: null });
    expect(ctx.tailscale.serve().Web?.[HOST]).toBeUndefined();
  });

  it("stays off when it was being turned on, and leaves nothing of that on Serve", async () => {
    const first = await deviceSetup();
    const { ctx, answer } = await restartedWithSlowTailscale(first);
    const on = ctx.server.devices.handle({ kind: "enable" });
    const off = command(ctx, { kind: "disable" });
    const code = ctx.server.devices.handle({ kind: "pair" });
    answer();
    expect(await on).toMatchObject({ ok: false, error: { message: "Phone access was turned off meanwhile." } });
    expect(await off).toMatchObject({ enabled: false, listening: false });
    expect(await code).toMatchObject({ ok: false, error: { message: "Turn phone access on first." } });
    expect(ctx.tailscale.serve().Web?.[HOST]).toBeUndefined();
    expect(await command(ctx, { kind: "enable" })).toMatchObject({ enabled: true });
  });
});

describe("the door a phone comes in by", () => {
  it("opens on loopback alone", async () => {
    const ctx = await deviceSetup();
    await showCode(ctx);
    const { port } = ctx.server.devices;
    expect(await accepts(port)).toBe(true);
    const outside = Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter((at) => !at.internal && at.family === "IPv4").map((at) => at.address);
    for (const address of outside) expect(await accepts(port, address), address).toBe(false);
  });

  it("drops a caller that is slow over its headers or its body", async () => {
    // Node looks at its limits every half minute unless it is told otherwise, which made ten seconds thirty.
    expect(DEVICE_PATIENCE).toEqual({ headersMs: 10_000, requestMs: 30_000, lookEveryMs: 1000 });
    const ctx = await deviceSetup({ patience: { headersMs: 200, requestMs: 400, lookEveryMs: 50 } });
    await showCode(ctx);
    const { port } = ctx.server.devices;
    const dropped = (start: string) => new Promise<boolean>((done) => {
      const socket = connect(port, "127.0.0.1", () => socket.write(start));
      const timer = setTimeout(() => {
        done(false);
        socket.destroy();
      }, 15_000);
      socket.on("error", () => {});
      socket.resume();
      socket.once("close", () => {
        clearTimeout(timer);
        done(true);
      });
    });
    expect(await dropped(`GET /v1/device/about HTTP/1.1\r\nHost: ${HOST}\r\nX-Slow: `)).toBe(true);
    expect(await dropped(`POST /v1/device/pair HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: 50\r\n\r\n{`)).toBe(true);
  });

  it("starts no pairing when the host's key can't be read, and says why", async () => {
    const ctx = await deviceSetup();
    await command(ctx, { kind: "enable" });
    writeFileSync(deviceKeyFile(ctx.home), "not a key");
    expect(await refusal(ctx, { kind: "pair" })).toContain("is not the device key revdoc wrote");
    expect(ctx.server.devices.view()).toMatchObject({ pairing: null, listening: false });
  });
});

describe("a host that stops when idle", () => {
  it("stays up while the listener for phones is open, and stops once nobody is paired", async () => {
    const stop = vi.fn<() => void>();
    const ctx = await deviceSetup({ host: { idleMs: 150, stop, signal: new AbortController().signal } });
    const phone = await pairPhone(ctx);
    // Nothing calls for several idle limits. A phone may call at any moment, and nothing else would start the host for it.
    await new Promise((done) => setTimeout(done, 700));
    expect(stop).not.toHaveBeenCalled();
    await command(ctx, { kind: "revoke", device: phone.device });
    await until(() => stop.mock.calls.length > 0, "the idle host to stop");
  });
});

describe("a phone's event stream", () => {
  it("ends when the token that opened it runs out, so a revoked login can't listen on", async () => {
    const ctx = await deviceSetup();
    const phone = await pairPhone(ctx);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const stream = await deviceStream(ctx, phone.token);
    expect(stream.status).toBe(200);
    await vi.advanceTimersByTimeAsync(TOKEN_MS - 60_000);
    expect(stream.ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    vi.useRealTimers();
    await until(() => stream.ended(), "the stream to end");
  });
});
