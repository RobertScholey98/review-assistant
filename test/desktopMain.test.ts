import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostAttach } from "../src/core/http/local";
import { DEFAULT_SETTINGS } from "../src/core/prefs";
import { fail, ok } from "../src/core/types";

/** The desktop's main process with Electron and the host client stood in for, so that the order it does things in shows. */
const fakes = vi.hoisted(() => ({ connect: vi.fn(), attach: vi.fn(), stop: vi.fn(), ask: vi.fn(), log: [] as string[], windows: [] as { contents: { url: string } }[] }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Contents extends EventEmitter {
    url = "";
    setWindowOpenHandler() {}
    isDestroyed() { return false; }
    isCrashed() { return false; }
    isLoadingMainFrame() { return false; }
    getURL() { return this.url; }
    async executeJavaScript() { return true; }
    async loadURL(url: string) {
      fakes.log.push(url.startsWith("data:") ? `say ${decodeURIComponent(url).replace(/^.*<body>|<[^>]*>/gs, "").trim()}` : `load ${url}`);
      const within = url.includes("#");
      this.url = url;
      this.emit(within ? "did-navigate-in-page" : "did-navigate", {}, url, within ? true : 200);
    }
  }
  class BrowserWindow extends EventEmitter {
    readonly webContents = new Contents();
    constructor() {
      super();
      fakes.log.push("window");
      fakes.windows.push({ contents: this.webContents });
    }
    isDestroyed() { return false; }
    setBackgroundColor() {}
    setTitleBarOverlay() {}
  }
  return {
    app: { setPath() {}, setAppLogsPath() {}, setAppUserModelId() {}, on() {}, requestSingleInstanceLock: () => true, whenReady: async () => {}, exit: (code: number) => { fakes.log.push(`exit ${code}`); } },
    BrowserWindow, Menu: { setApplicationMenu() {} }, nativeTheme: { on() {}, shouldUseDarkColors: false }, ipcMain: { handle() {}, on() {} }, shell: {},
    session: { defaultSession: { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } } },
    dialog: { showErrorBox: (...words: string[]) => { fakes.log.push(words.join(" ")); }, showMessageBox: fakes.ask },
  };
});
vi.mock("../src/server/appData", () => ({ buildId: () => "new", configureLaunch: () => "rc", checkReviewHome() {}, reviewHome: () => "/nowhere/revdoc-home" }));
vi.mock("../src/server/launchRuntime", () => ({ reviewRuntime() {} }));
vi.mock("../src/server/hostClient", () => ({ connectHost: fakes.connect, attachHost: fakes.attach, stopHost: fakes.stop }));
vi.mock("../src/electron/dictation", () => ({ registerDictation: () => () => false }));
vi.mock("../src/electron/browser", () => ({ registerBrowser: () => () => {}, refuseStrayGuests() {} }));
vi.mock("../src/electron/paneWindows", () => ({ registerPaneWindows: () => ({ all: () => [] }) }));
vi.mock("../src/electron/paneLabel", () => ({ registerPaneLabel() {} }));

const after = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const on = (pid: number, build = "new") => ({ host: true, pid, port: 4000 + pid, build, startedAt: "2026-12-31T09:00:00.000Z", version: "2.1.0", agentToken: "agent" });
const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The processes that are there. */
let alive: Set<number>;
/** What a host answers for its saved settings. Its events stay open for as long as its process is there. */
let prefs: () => Promise<Response>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  fakes.log.length = fakes.windows.length = 0;
  alive = new Set([1, 2]);
  prefs = async () => Response.json(ok({ settings: DEFAULT_SETTINGS }));
  fakes.connect.mockReset().mockImplementation(() => new Promise(() => {}));
  fakes.stop.mockReset();
  fakes.ask.mockReset();
  fakes.attach.mockReset().mockImplementation(async (_home, api: ReturnType<typeof on>) =>
    ok<HostAttach>({ url: `http://127.0.0.1:${api.port}/#ui=token-${api.pid}`, uiToken: `token-${api.pid}`, port: api.port, build: api.build }));
  vi.spyOn(process, "kill").mockImplementation((pid) => {
    if (!alive.has(pid)) throw Object.assign(new Error("No such process"), { code: "ESRCH" });
    return true;
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const { port, pathname } = new URL(url);
    fakes.log.push(`${pathname} ${(init.headers as Record<string, string>)["authorization"]}`);
    if (pathname === "/v1/ui/prefs") return prefs();
    return new Response(new ReadableStream({
      async start(stream) {
        while (alive.has(Number(port) - 4000)) await after(100);
        stream.close();
      },
    }), { headers: { "content-type": "text/event-stream" } });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const launch = () => import("../src/electron/main");

describe("the desktop's own requests to a host", () => {
  const sentTo = (pid: number) => fakes.log.filter(line => line.endsWith(`Bearer token-${pid}`));

  it("are not sent once its process has died, however soon that is, and its address is not shown", async () => {
    alive.delete(1);
    fakes.connect.mockResolvedValueOnce(on(1)).mockResolvedValueOnce(on(2));
    await launch();
    await passes(5000);
    expect(sentTo(1)).toEqual([]);
    expect(fakes.log).not.toContain("load http://127.0.0.1:4001/");
    expect(sentTo(2)[0]).toBe("/v1/ui/prefs Bearer token-2");
    expect(fakes.log).toContain("load http://127.0.0.1:4002/");
  });

  it("stop with the one its process died under, and its address is not shown", async () => {
    fakes.connect.mockResolvedValueOnce(on(1)).mockResolvedValueOnce(on(2));
    prefs = async () => {
      alive.delete(1);
      throw new Error("The connection was reset.");
    };
    await launch();
    await passes(5000);
    expect(sentTo(1)).toEqual(["/v1/ui/prefs Bearer token-1"]);
    expect(fakes.log).not.toContain("load http://127.0.0.1:4001/");
    expect(fakes.log).toContain("load http://127.0.0.1:4002/");
  });
});

describe("a host of another build that is busy when the desktop opens", () => {
  const busy = fail("invalid_action", "A writer is still working.");
  const words = "say revdoc is restarting its server. Your reviews open when it is ready.";
  /** The old host takes 14 seconds to stop once it must, and the new one 18 to start. */
  const slow = () => {
    fakes.connect.mockImplementationOnce(async () => {
      await after(18_000);
      return on(2);
    });
    return async () => {
      await after(14_000);
      return ok(null);
    };
  };

  it("leaves words in the window until the page comes, not an empty window, when the user restarts it", async () => {
    fakes.connect.mockResolvedValueOnce(on(1, "old")).mockResolvedValueOnce(on(1, "old"));
    fakes.stop.mockResolvedValueOnce(busy).mockImplementationOnce(slow());
    fakes.ask.mockResolvedValueOnce({ response: 0 });
    await launch();
    await passes(0);
    expect(fakes.log).toEqual(["window", words]);
    await passes(31_999);
    expect(fakes.log).toEqual(["window", words]);
    await passes(1000);
    expect(fakes.log).toContain("load http://127.0.0.1:4002/");
    expect(fakes.log.filter(line => line === words)).toHaveLength(1);
  });

  it("does the same when its work ends by itself, which closes the question", async () => {
    fakes.connect.mockResolvedValueOnce(on(1, "old")).mockResolvedValueOnce(on(1, "old"));
    fakes.stop.mockResolvedValueOnce(busy).mockResolvedValueOnce(ok(null));
    fakes.ask.mockImplementationOnce((_window, { signal }: { signal: AbortSignal }) => new Promise(done => { signal.addEventListener("abort", () => done({ response: 1 })); }));
    slow();
    await launch();
    await passes(1999);
    expect(fakes.log).toEqual(["window"]);
    await passes(1);
    expect(fakes.log).toEqual(["window", words]);
    await passes(19_000);
    expect(fakes.log).toContain("load http://127.0.0.1:4002/");
  });

  it("says nothing of a restart when the user quits", async () => {
    fakes.connect.mockResolvedValueOnce(on(1, "old"));
    fakes.stop.mockResolvedValueOnce(busy);
    fakes.ask.mockResolvedValueOnce({ response: 1 });
    await launch();
    await passes(5000);
    expect(fakes.log).toEqual(["window", "exit 0"]);
  });

  it("leaves a review page that is open where it is", async () => {
    fakes.connect.mockResolvedValueOnce(on(1));
    await launch();
    await passes(1000);
    const { contents } = fakes.windows[0]!;
    expect(contents.url).toBe("http://127.0.0.1:4001/#ui=token-1");
    // The host goes, and one of another build that is busy has taken the home by the time this one looks.
    alive.add(3);
    fakes.connect.mockResolvedValueOnce(on(3, "old")).mockResolvedValueOnce(on(3, "old"));
    fakes.stop.mockResolvedValueOnce(busy).mockImplementationOnce(slow());
    fakes.ask.mockResolvedValueOnce({ response: 0 });
    alive.delete(1);
    await passes(31_000);
    expect(fakes.ask).toHaveBeenCalledTimes(1);
    expect(contents.url).toBe("http://127.0.0.1:4001/#ui=token-1");
    expect(fakes.log.filter(line => /^say|^window/.test(line))).toEqual(["window"]);
    await passes(3000);
    expect(contents.url).toBe("http://127.0.0.1:4002/#ui=token-2");
  });
});
