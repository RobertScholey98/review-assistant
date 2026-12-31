import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { HostAttach } from "../src/core/http/local";
import { ui } from "../src/core/http/ui";
import type { AppSettings, UiPrefs } from "../src/core/prefs";
import { fail, type Result } from "../src/core/types";
import { attachDesktop, stillThere, type AskRestart, type HostClient, type Outcome } from "../src/electron/hostLink";
import { followSettings, readSettings } from "../src/electron/hostSettings";
import { buildId, readApi, type ApiInfo } from "../src/server/appData";
import { attachHost, connectWith, hostHealth, stopHost, type ConnectWaits } from "../src/server/hostClient";
import { startServer, type RunningServer } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, tempDir, until } from "./helpers";

/**
 * test/desktopHost.test.ts and test/desktopSettings.test.ts meet stand-ins. Here the desktop's own steps meet the real
 * server, started in this process the way the host process starts it, and the real host client. No process is ever
 * started: a test that needs a second host starts it here too.
 */
describe("the desktop against the real host", () => {
  const servers: RunningServer[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
  });
  afterAll(disposeTemps);

  /** A host on `home`. `stop` is what its shutdown route calls once it has answered, which the host process closes on. */
  async function host(home = tempDir("review-home-"), stop: (server: RunningServer) => void = server => void server.close()) {
    const made: { server?: RunningServer } = {};
    const server = made.server = await startServer({
      home, bridge: new FakeRuntime(), trackerMs: 0, log: () => {},
      host: { idleMs: 0, stop: () => { if (made.server) stop(made.server); }, signal: new AbortController().signal },
    });
    servers.push(server);
    const api = readApi(home);
    if (api === null) throw new Error("the host wrote no api.json");
    return { home, server, api };
  }

  // This process is the host's, so it never goes, and every wait for it is kept short. `closeMs` is how long the
  // client waits for a closing host's process before it starts another, which here would be the whole of its limit.
  const waits: Partial<ConnectWaits> = { pollMs: 20, closeMs: 100 };
  /** What the desktop asks before it sends a host its token: whether that host's process is still there. Here it always is. */
  const there = () => true;

  /** The real client, on `home` alone. Where it would start a host process it calls `start`, which by default refuses. */
  const real = (home: string, start: () => void = () => { throw new Error("This test starts no host."); }): HostClient => ({
    connectHost: options => connectWith(() => {
      start();
      return { exited: () => false };
    }, { ...options, home, env: { REVIEW_HOME: home } }, waits),
    attachHost,
    stopHost: (at, api, options) => stopHost(at, api, { ...options, timeoutMs: 200 }),
  });

  async function address(home: string, api: ApiInfo): Promise<HostAttach> {
    const attached = await attachHost(home, api);
    if (!attached.ok) throw new Error(attached.error.message);
    return attached.data;
  }

  /** Saves settings as a window does. */
  async function save(to: HostAttach, settings: Partial<AppSettings>): Promise<void> {
    const { method, path, body } = ui.setPrefs({ settings });
    const res = await fetch(`http://127.0.0.1:${to.port}${path}`, { method, headers: { authorization: `Bearer ${to.uiToken}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(((await res.json()) as Result<UiPrefs>).ok).toBe(true);
  }

  it("takes the address of a host of its own build, which stops nothing and asks nothing", async () => {
    const { home, server, api } = await host();
    const client = real(home);
    const stop = vi.spyOn(client, "stopHost");
    const ask = vi.fn<AskRestart>();
    expect(await attachDesktop({ home, build: buildId, client, ask })).toEqual({
      kind: "attached",
      host: { api, address: { url: server.url, uiToken: server.uiToken, port: server.port, build: buildId() } },
    });
    expect(stop).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("ends on a new host when one of another build takes longer to close than the stop waits for it", async () => {
    const home = tempDir("review-home-");
    // The older host answers the stop at once and then takes its time, holding the home and refusing every request.
    const older = await host(home, server => void setTimeout(() => void server.close(), 600));
    const first = await address(home, older.api);
    const client = real(home, () => void host(home).catch(() => {}));
    const stops: Result<null>[] = [];
    const stop = client.stopHost;
    client.stopHost = async (...asked) => {
      const result = await stop(...asked);
      stops.push(result);
      return result;
    };
    const ask = vi.fn<AskRestart>();
    // Only the first look finds another build. The host started next is of this one.
    const build = vi.fn(buildId).mockReturnValueOnce("a later build");

    const outcome = await attachDesktop({ home, build, client, ask });
    expect(stops).toEqual([fail("unavailable", expect.stringContaining("didn't stop within"))]);
    expect(outcome.kind).toBe("attached");
    const { address: second } = (outcome as Extract<Outcome, { kind: "attached" }>).host;
    // The same address, served by another host: the older one's token is not the new one's.
    expect([second.port, second.build]).toEqual([first.port, buildId()]);
    expect(second.uiToken).not.toBe(first.uiToken);
    expect(await readSettings(second)).not.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("does not take a closing host for one that is there, nor the next host on the home for the one before", async () => {
    const home = tempDir("review-home-");
    // Its stop does nothing, so it stays as a host is while it closes.
    const first = await host(home, () => {});
    const client = real(home);
    expect(await stillThere(home, first.api, client)).toBe(true);

    expect(await client.stopHost(home, first.api)).toEqual(fail("unavailable", expect.stringContaining("didn't stop within")));
    expect(await stillThere(home, first.api, client)).toBe(false);
    expect(await attachHost(home, first.api)).toMatchObject({ ok: false, error: { code: "unavailable" } });

    await first.server.close();
    expect(await stillThere(home, first.api, client)).toBe(false);
    const second = await host(home);
    // Both run in this process, so the second has the first one's process id, as a host can be given a dead one's.
    expect([second.api.pid, second.api.port]).toEqual([first.api.pid, first.api.port]);
    expect(await stillThere(home, first.api, client)).toBe(false);
    expect(await stillThere(home, second.api, client)).toBe(true);
  });

  it("finds a host that came back at the same address and build with another token, which is refused the old one", async () => {
    const home = tempDir("review-home-");
    const first = await host(home);
    const before = await address(home, first.api);
    await first.server.close();
    const second = await host(home);
    const outcome = await attachDesktop({ home, build: buildId, client: real(home), ask: vi.fn<AskRestart>() });
    expect(outcome.kind).toBe("attached");
    const { address: after } = (outcome as Extract<Outcome, { kind: "attached" }>).host;
    // What the page needs to carry on as it stands: the same origin and build, and a token to be handed.
    expect([new URL(after.url).origin, after.build]).toEqual([new URL(before.url).origin, before.build]);
    expect(after.uiToken).toBe(second.server.uiToken);
    expect(after.uiToken).not.toBe(before.uiToken);
    expect(await readSettings(before)).toBeNull();
    expect(await followSettings(before, () => {}, there)).toBe(false);
    expect((await readSettings(after))?.theme).toBe("system");
  });

  it("hears every saved change of the settings, whichever side of the stream's opening it falls", async () => {
    const home = tempDir("review-home-");
    const first = await host(home);
    const at = await address(home, first.api);
    // As the window is made: one read, then the page is loaded, and only then is the stream asked for.
    expect((await readSettings(at))?.theme).toBe("system");
    await save(at, { theme: "dark" });
    const got: AppSettings[] = [];
    const following = followSettings(at, settings => void got.push(settings), there);
    await until(() => got.length === 1, "the settings saved before the stream opened");
    expect(got.map(s => s.theme)).toEqual(["dark"]);

    await save(at, { theme: "light" });
    await until(() => got.length === 2, "the settings saved after the stream opened");
    expect(got.map(s => s.theme)).toEqual(["dark", "light"]);

    // A save sent in the same moment as the stream is asked for is in the answer read once the stream is open, or
    // comes as an event, and the last thing heard is never older than it.
    const themes = ["dark", "system", "light", "dark", "light"] as const;
    for (const theme of themes) {
      const heard: AppSettings[] = [];
      void followSettings(at, settings => void heard.push(settings), there);
      await save(at, { theme });
      await until(() => heard.at(-1)?.theme === theme, `the stream opened as ${theme} was saved`);
      expect((await readSettings(at))?.theme).toBe(theme);
      expect(heard.at(-1)?.theme).toBe(theme);
    }

    // A host that comes back is read the same way, so a change no stream was open for is heard from the new one.
    await first.server.close();
    expect(await following).toBe(true);
    const second = await host(home);
    // The desktop looks for its host before it attaches, and so does this. Both hosts ran in this process, which has
    // not yet had a turn to see that the first one dropped its connections. A request sent straight onto a kept one is
    // reset. The look tries again on a new connection, and an attach, which is a POST, does not.
    await until(async () => (await hostHealth(second.api)) !== null, "the host that came back to answer");
    const again = await address(home, second.api);
    await save(again, { theme: "system" });
    const later: AppSettings[] = [];
    void followSettings(again, settings => void later.push(settings), there);
    await until(() => later.length === 1, "the settings from the host that came back");
    expect(later.map(s => s.theme)).toEqual(["system"]);
  });
});
