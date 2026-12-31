import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostAttach } from "../src/core/http/local";
import { PREPARE_CLOSE, STOP_INPUT } from "../src/core/types";
import { askedBy, mainPage } from "../src/electron/page";

const host = (port: number, token: string, build = "b1"): HostAttach => ({ url: `http://127.0.0.1:${port}/#ui=${token}`, uiToken: token, port, build });
const A = host(4100, "first");
const B = host(4200, "other");
const HOME = "http://127.0.0.1:4100/";
const there = () => true;
const bare = (url: string) => url.replace(/#.*$/, "");

/**
 * The window's page as the main process meets it, behaving as Electron 44 was seen to: an address that differs from the
 * page's only by its hash moves within the page and asks the network for nothing, any other is a load that stands until
 * the test lets it `arrive` or makes it `fail`, and a newer load aborts the one before it. The page takes a token from
 * its hash and wipes it, as src/renderer/api.ts does.
 */
class Page extends EventEmitter {
  url = "";
  /** The token the page holds in memory. */
  token = "";
  destroyed = false;
  crashed = false;
  /** Everything asked of the page, in order: `load <address>` for the network, then `give <token>`, `save` and `reload`. */
  readonly log: string[] = [];
  /** False for a page whose script never came, so nothing on it takes a token. */
  script = true;
  /** The page's unsaved work: each answers false when it could not be written. */
  writes: (() => Promise<unknown>)[] = [];
  readonly window = new EventTarget();
  /** Whether the page takes no keys or clicks, as src/renderer/panes/windows.ts has it. */
  stopped = false;
  readonly mainFrame: { url: string } | null;
  #pending: { url: string; done: () => void; fail: (error: Error) => void } | null = null;

  constructor() {
    super();
    const page = this;
    this.mainFrame = { get url() { return page.url; } };
    this.window.addEventListener(PREPARE_CLOSE, event => { (event as CustomEvent<unknown[]>).detail.push(...this.writes.map(write => write())); });
    this.window.addEventListener(STOP_INPUT, event => { this.stopped = (event as CustomEvent<boolean>).detail; });
  }
  get loads() { return this.log.filter(line => /^(?:load|reload)/.test(line)); }
  getURL = () => this.url;
  isDestroyed = () => this.destroyed;
  isCrashed = () => this.crashed;
  isLoadingMainFrame = () => this.#pending !== null;
  loadURL = (url: string): Promise<void> => {
    if (this.url !== "" && !this.crashed && url.includes("#") && bare(url) === bare(this.url)) {
      this.url = url;
      this.emit("did-navigate-in-page", {}, url, true);
      const token = new URLSearchParams(new URL(url).hash.slice(1)).get("ui");
      if (token && this.script) {
        this.log.push("give " + token);
        [this.token, this.url] = [token, bare(url)];
        this.emit("did-navigate-in-page", {}, this.url, true);
      }
      return Promise.resolve();
    }
    this.log.push("load " + url);
    return this.#start(url);
  };
  /** The page asks to be loaded again, as a script in it can. */
  reload = (): void => {
    this.log.push("reload");
    this.#start(bare(this.url)).catch(() => {});
  };
  executeJavaScript = async (script: string): Promise<unknown> => {
    if (script.includes(PREPARE_CLOSE)) this.log.push("save");
    return new Function("window", "return " + script)(this.window);
  };
  #start(url: string): Promise<void> {
    this.abort();
    return new Promise((done, fail) => { this.#pending = { url, done, fail }; });
  }
  #end() {
    const load = this.#pending;
    if (load === null) throw new Error("No load is under way.");
    this.#pending = null;
    return load;
  }
  /** The server answers the load under way. */
  arrive(): void {
    const { url, done } = this.#end();
    [this.url, this.token, this.crashed] = [url, "", false];
    this.emit("did-navigate", {}, url, 200, "OK");
    this.emit("did-finish-load");
    done();
  }
  /** The load under way fails. Its promise rejects with the address in it, so one left uncaught fails the run. */
  fail(code = -102, name = "ERR_CONNECTION_REFUSED"): void {
    const { url, fail } = this.#end();
    // An aborted load leaves the page that was there. Any other puts Chromium's error page in its place.
    if (code !== -3) [this.url, this.token] = [url, ""];
    this.emit("did-fail-load", {}, code, name, url, true);
    fail(new Error(`${name} (${code}) loading '${url}'`));
  }
  /** The server answers the load under way with no page. Electron rejects the load and tells of no failure. */
  empty(): void {
    const { url, fail } = this.#end();
    fail(new Error(`ERR_FAILED (-2) loading '${url}'`));
  }
  abort(): void {
    if (this.#pending !== null) this.fail(-3, "ERR_ABORTED");
  }
  crash(reason = "crashed"): void {
    [this.crashed, this.token] = [true, ""];
    this.emit("render-process-gone", {}, { reason, exitCode: 1 });
  }
}

const pages: Page[] = [];
function setup() {
  const page = new Page();
  pages.push(page);
  const state = { closing: false };
  const lose = vi.fn(async () => true);
  const main = mainPage(page as unknown as WebContents, { closing: () => state.closing, lose });
  return { page, main, lose, state };
}
/** A window with A's page on it, token in hand. */
async function shown() {
  const made = setup();
  await made.main.show(A, there);
  made.page.arrive();
  return made;
}
const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  // A failed load's whole address is printed by Electron, so no load may ever carry a token.
  for (const page of pages.splice(0)) expect(page.loads.join("\n")).not.toMatch(/#|ui=|first|second|other/);
});

describe("the main window's page and its token", () => {
  it("first loads an address without the token, and the page is then given it", async () => {
    const { page, main } = setup();
    expect(main.origin()).toBe("");
    await main.show(A, there);
    expect(main.origin()).toBe("http://127.0.0.1:4100");
    expect(page.log).toEqual(["load " + HOME]);
    page.arrive();
    expect(page.log).toEqual(["load " + HOME, "give first"]);
    expect([page.token, page.url]).toEqual(["first", HOME]);
  });

  it("gets it back when the page loads again", async () => {
    const { page } = await shown();
    page.reload();
    page.arrive();
    expect(page.token).toBe("first");
    expect(page.log.slice(2)).toEqual(["reload", "give first"]);
  });

  it("is not given it by a page somewhere else, nor twice by one that came with it", async () => {
    const { page } = await shown();
    page.url = "http://127.0.0.1:4100/pane";
    page.emit("did-navigate", {}, page.url, 200, "OK");
    page.url = "http://127.0.0.1:9999/";
    page.emit("did-navigate", {}, page.url, 200, "OK");
    page.url = A.url;
    page.emit("did-navigate", {}, A.url, 200, "OK");
    expect(page.log).toEqual(["load " + HOME, "give first"]);
  });
});

describe("words of the desktop's own", () => {
  it("stand in the window until the first host, and hold up neither its page nor a quit", async () => {
    for (const landed of [true, false]) {
      const { page, main } = setup();
      main.say("<p>50% of it</p>");
      expect(page.log).toEqual(["load data:text/html;charset=utf-8,%3Cp%3E50%25%20of%20it%3C%2Fp%3E"]);
      if (landed) page.arrive();
      expect(await main.save()).toBe(true);
      await main.show(A, there);
      page.arrive();
      await passes(5000);
      expect(page.log.slice(1)).toEqual(["load " + HOME, "give first"]);
    }
  });

  it("never take the place of a page of the app's", async () => {
    const { page, main } = await shown();
    main.hold();
    main.say("words");
    expect(page.loads).toEqual(["load " + HOME]);
  });
});

describe("a host shown to a window that has a page", () => {
  it("does nothing when it is the same one", async () => {
    const { page, main } = await shown();
    await main.show({ ...A }, there);
    expect(page.log).toEqual(["load " + HOME, "give first"]);
  });

  it("hands a new token on the same origin and build to the page as it stands", async () => {
    const { page, main } = await shown();
    await main.show(host(4100, "second"), there);
    expect(page.log.slice(2)).toEqual(["give second"]);
    expect(page.token).toBe("second");
  });

  it("saves with the new token and then loads again for another build, once", async () => {
    const { page, main } = await shown();
    const next = host(4100, "second", "b2");
    await main.show(next, there);
    expect(page.log.slice(2)).toEqual(["give second", "save", "load " + HOME]);
    page.arrive();
    expect(page.token).toBe("second");
    await main.show(next, there);
    expect(page.log.slice(5)).toEqual(["give second"]);
  });

  it("asks for the save once the page has the new token, and waits no longer than a save for one that hangs", async () => {
    for (const hangs of [false, true]) {
      const { page, main } = await shown();
      const move = page.loadURL;
      let deliver = () => {};
      page.loadURL = url => url.includes("#") ? new Promise(done => { deliver = () => void move(url).then(done); }) : move(url);
      void main.show(host(4100, "second", "b2"), there);
      await passes(3499);
      expect(page.log.slice(2)).toEqual([]);
      if (!hangs) deliver();
      await passes(hangs ? 1 : 0);
      expect(page.log.slice(2)).toEqual([...(hangs ? [] : ["give second"]), "save", "load " + HOME]);
    }
  });

  it("saves against the origin the page is on before it loads another", async () => {
    const { page, main } = await shown();
    const during: string[] = [];
    page.writes = [async () => { during.push(main.origin()); }];
    await main.show(B, there);
    expect(during).toEqual(["http://127.0.0.1:4100"]);
    expect(page.log.slice(2)).toEqual(["save", "load http://127.0.0.1:4200/"]);
    expect(main.origin()).toBe("http://127.0.0.1:4200");
    page.arrive();
    expect(page.token).toBe("other");
  });

  it("asks when the save is refused, and loads once the user gives the page up", async () => {
    const { page, main, lose } = await shown();
    page.writes = [async () => false];
    await main.show(B, there);
    expect(lose).toHaveBeenCalledTimes(1);
    expect(page.log.slice(2)).toEqual(["save", "load http://127.0.0.1:4200/"]);
  });

  it("leaves a page the user keeps alone for a minute, then saves and asks again, loading nothing meanwhile", async () => {
    const { page, main, lose } = await shown();
    page.writes = [async () => false];
    lose.mockResolvedValueOnce(false);
    let done = false;
    void main.show(B, there).then(() => { done = true; });
    await passes(59_999);
    expect(lose).toHaveBeenCalledTimes(1);
    expect(page.log.slice(2)).toEqual(["save"]);
    expect([main.origin(), page.token, done]).toEqual(["http://127.0.0.1:4100", "first", false]);
    await passes(1);
    expect(lose).toHaveBeenCalledTimes(2);
    expect(page.log.slice(2)).toEqual(["save", "save", "load http://127.0.0.1:4200/"]);
    expect(done).toBe(true);
  });
});

describe("a host shown while the app is asked to quit", () => {
  const answers = () => {
    let give!: (saved: boolean) => void;
    const answer = new Promise<boolean>(done => { give = done; });
    return { give, write: () => answer };
  };
  const OLD = "http://127.0.0.1:4100";

  it("changes nothing until the user has stayed and the page has saved again, so a second quit asks about it too", async () => {
    const { page, main, state } = await shown();
    main.hold();
    const first = answers();
    page.writes = [first.write];
    const showing = main.show(B, there);
    // The quit is asked while the page saves, and by then the user has typed what can't be saved.
    state.closing = true;
    page.writes = [async () => false];
    expect(await main.save()).toBe(false);
    first.give(true);
    await passes(5000);
    expect([main.origin(), page.loads.length]).toEqual([OLD, 1]);
    // They stay, and quit again at once.
    state.closing = false;
    expect(await main.save()).toBe(false);
    page.writes = [async () => true];
    await passes(1000);
    await showing;
    expect(page.log.slice(2)).toEqual(["save", "save", "save", "save", "load http://127.0.0.1:4200/"]);
  });

  it("asks the page again when a quit came and went while it saved, which can be longer ago than the last words", async () => {
    const { page, main, state, lose } = await shown();
    const first = answers();
    page.writes = [first.write];
    const showing = main.show(B, there);
    state.closing = true;
    page.writes = [async () => false];
    await main.save();
    state.closing = false;
    lose.mockResolvedValueOnce(false);
    first.give(true);
    await passes(0);
    expect(lose).toHaveBeenCalledTimes(1);
    expect(page.log.slice(2)).toEqual(["save", "save", "save"]);
    page.writes = [];
    await passes(60_000);
    await showing;
    expect(page.log.at(-1)).toBe("load http://127.0.0.1:4200/");
  });

  it("asks again after a quit that began while the user was asked to give the page up", async () => {
    const { page, main, state, lose } = await shown();
    page.writes = [async () => false];
    lose.mockImplementationOnce(async () => { state.closing = true; return true; });
    const showing = main.show(B, there);
    await passes(5000);
    expect([main.origin(), page.loads.length]).toEqual([OLD, 1]);
    [page.writes, state.closing] = [[], false];
    await passes(1000);
    await showing;
    expect(page.log.slice(2)).toEqual(["save", "save", "load http://127.0.0.1:4200/"]);
  });

  it("asks again after a quit that came and went while the user was asked to give the page up", async () => {
    const { page, main, state, lose } = await shown();
    page.writes = [async () => false];
    lose.mockImplementationOnce(async () => {
      state.closing = true;
      await main.save();
      state.closing = false;
      return true;
    }).mockResolvedValueOnce(false);
    void main.show(B, there);
    await passes(5000);
    expect(page.log.slice(2)).toEqual(["save", "save", "save"]);
    expect(lose).toHaveBeenCalledTimes(2);
  });

  it("leaves the page where it is when the next host has gone by the time it may be replaced", async () => {
    for (const next of [B, host(4100, "second", "b2")]) {
      const { page, main } = await shown();
      const gate = answers();
      let running = true;
      page.writes = [gate.write];
      const showing = main.show(next, () => running);
      await passes(0);
      running = false;
      gate.give(true);
      await showing;
      expect([page.loads.length, main.origin(), page.stopped]).toEqual([1, OLD, false]);
      // The page is still the app's, so a quit asks it.
      page.writes = [async () => false];
      expect(await main.save()).toBe(false);
    }
  });
});

describe("typing between the page's last answer and its load", () => {
  it("is stopped as the page answers that all is saved, and only for a load", async () => {
    const { page, main } = await shown();
    await main.save();
    expect(page.stopped).toBe(false);
    let during: boolean | null = null;
    page.writes = [async () => { during = page.stopped; }];
    const move = page.loadURL;
    let atLoad: boolean | null = null;
    page.loadURL = url => { atLoad = page.stopped; return move(url); };
    await main.show(B, there);
    expect([during, atLoad]).toEqual([false, true]);
  });

  it("is stopped as well once the user gives the page up, before its load begins", async () => {
    for (const next of [B, host(4100, "second", "b2")]) {
      const { page, main, lose } = await shown();
      page.writes = [async () => false];
      // A script reaches the page after the keys that were pressed when it was sent.
      const run = page.executeJavaScript;
      page.executeJavaScript = async script => { await new Promise(done => setTimeout(done, 50)); return run(script); };
      const move = page.loadURL;
      const atLoad: boolean[] = [];
      page.loadURL = url => { if (!url.includes("#")) atLoad.push(page.stopped); return move(url); };
      const showing = main.show(next, there);
      await passes(1000);
      await showing;
      expect(lose).toHaveBeenCalledTimes(1);
      expect([atLoad, page.isLoadingMainFrame()]).toEqual([[true], true]);
    }
  });

  it("does not hold up the load of a page that has hung and was given up", async () => {
    const { page, main } = await shown();
    page.executeJavaScript = () => new Promise(() => {});
    void main.show(B, there);
    await passes(7000);
    expect(page.loads.at(-1)).toBe("load http://127.0.0.1:4200/");
  });

  it("goes on when a quit begins as the page is given up", async () => {
    const { page, main, state } = await shown();
    page.writes = [async () => false];
    const run = page.executeJavaScript;
    page.executeJavaScript = async script => { await new Promise(done => setTimeout(done, 50)); return run(script); };
    void main.show(B, there);
    await passes(75);
    state.closing = true;
    void main.save();
    await passes(5000);
    expect([page.stopped, page.loads.length, main.origin()]).toEqual([false, 1, "http://127.0.0.1:4100"]);
  });

  it("goes on in a page that keeps its words, and after an answer that came too late to be used", async () => {
    const { page, main, lose } = await shown();
    lose.mockResolvedValue(false);
    page.writes = [async () => false];
    void main.show(B, there);
    await passes(0);
    expect(page.stopped).toBe(false);
    let late!: () => void;
    page.writes = [() => new Promise<void>(done => { late = done; })];
    await passes(60_000 + 3500);
    expect(lose).toHaveBeenCalledTimes(2);
    late();
    await passes(0);
    expect([page.stopped, page.loads.length]).toEqual([false, 1]);
  });

  it("goes on in a page that came back from a crash with the next build, which needs no other load", async () => {
    const { page, main, lose } = await shown();
    page.writes = [async () => false];
    lose.mockImplementationOnce(async () => {
      page.crash();
      page.arrive();
      page.writes = [];
      return false;
    });
    const showing = main.show(host(4100, "second", "b2"), there);
    await passes(60_000);
    await showing;
    expect([page.stopped, page.loads.length]).toEqual([false, 2]);
  });

  it("stays stopped while the page of another build on the same address is on its way, whatever asks then", async () => {
    const { page, main } = await shown();
    await main.show(host(4100, "second", "b2"), there);
    expect(await main.save()).toBe(true);
    expect([page.stopped, page.isLoadingMainFrame()]).toEqual([true, true]);
  });

  it("goes on once a quit asks the page, whichever of the two answers last", async () => {
    for (const quitFirst of [false, true]) {
      const { page, main, state } = await shown();
      let answer!: () => void;
      page.writes = [() => new Promise<void>(done => { answer = done; })];
      void main.show(B, there);
      await passes(0);
      if (!quitFirst) answer();
      state.closing = true;
      page.writes = [async () => false];
      const quit = main.save();
      if (quitFirst) answer();
      expect(await quit).toBe(false);
      await passes(0);
      expect([page.stopped, page.loads.length], String(quitFirst)).toEqual([false, 1]);
    }
  });
});

describe("a page that is lost", () => {
  it("comes back by itself after a crash, but not after its process ends cleanly", async () => {
    const { page } = await shown();
    page.crash("clean-exit");
    expect(page.loads).toHaveLength(1);
    page.crash();
    expect(page.log.slice(2)).toEqual(["load " + HOME]);
    page.arrive();
    expect(page.token).toBe("first");
  });

  it("is tried again a second after a load fails", async () => {
    const { page, main } = setup();
    await main.show(A, there);
    page.fail();
    await passes(999);
    expect(page.loads).toHaveLength(1);
    await passes(1);
    expect(page.loads).toEqual(["load " + HOME, "load " + HOME]);
    page.fail();
    await passes(1000);
    page.arrive();
    expect(page.token).toBe("first");
    await passes(5000);
    expect(page.loads).toHaveLength(3);
  });

  it("waits while the host is gone, and comes back when one is shown", async () => {
    const crashed = await shown();
    crashed.main.hold();
    crashed.page.crash();
    const failed = await shown();
    failed.page.reload();
    failed.main.hold();
    failed.page.fail();
    await passes(5000);
    expect([crashed.page.loads, failed.page.loads]).toEqual([["load " + HOME], ["load " + HOME, "reload"]]);

    const next = host(4100, "second");
    for (const { page, main } of [crashed, failed]) {
      await main.show(next, there);
      expect(page.loads.at(-1)).toBe("load " + HOME);
      page.arrive();
      expect(page.token).toBe("second");
    }
  });

  it("loads again when it came without its script, which leaves the token lying in its address", async () => {
    const { page, main } = setup();
    page.script = false;
    await main.show(A, there);
    page.arrive();
    expect(page.url).toBe(A.url);
    await passes(1000);
    expect(page.log).toEqual(["load " + HOME, "load " + HOME]);
    page.script = true;
    page.arrive();
    expect(page.token).toBe("first");
    await passes(60_000);
    expect(page.loads).toHaveLength(2);
  });

  it("without its script is loaded from the next host when its own has gone, not handed a token it can't take", async () => {
    const { page, main } = setup();
    page.script = false;
    await main.show(A, there);
    page.arrive();
    main.hold();
    await passes(1000);
    expect(page.loads).toHaveLength(1);
    page.script = true;
    await main.show(host(4100, "second"), there);
    expect(page.loads).toHaveLength(2);
    page.arrive();
    expect(page.token).toBe("second");
  });

  it("loads again when it can't take a token handed over after it had loaded", async () => {
    const { page, main } = setup();
    page.script = false;
    await main.show(A, there);
    main.hold();
    page.arrive();
    await main.show(host(4100, "second"), there);
    await passes(1000);
    expect(page.loads).toHaveLength(2);
  });

  it("is left alone when it is only slow to take a new token, since it can hold unsaved words", async () => {
    const { page, main } = await shown();
    page.script = false;
    main.hold();
    await main.show(host(4100, "second"), there);
    expect(page.url).toBe("http://127.0.0.1:4100/#ui=second");
    await passes(5000);
    expect(page.loads).toHaveLength(1);
    // The next document is judged by itself.
    page.reload();
    page.arrive();
    await passes(1000);
    expect(page.loads).toHaveLength(3);
  });

  it("is not down after all when it takes its token late, so its words are still asked for", async () => {
    const { page, main } = setup();
    page.script = false;
    await main.show(A, there);
    main.hold();
    page.arrive();
    await main.show(A, there);
    main.hold();
    await passes(1000);
    // The page gets to it only now.
    [page.token, page.url] = ["first", HOME];
    page.emit("did-navigate-in-page", {}, HOME, true);
    page.writes = [async () => false];
    expect(await main.save()).toBe(false);
    await main.show(A, there);
    expect(page.loads).toHaveLength(1);
  });

  it("goes on with a load that is under way when the same host is shown again", async () => {
    const { page, main } = setup();
    await main.show(A, there);
    for (let n = 0; n < 5; n++) {
      main.hold();
      await main.show(A, there);
      await passes(1000);
    }
    expect(page.loads).toHaveLength(1);
    page.arrive();
    expect(page.token).toBe("first");
    // Another host's page is another load.
    const other = setup();
    await other.main.show(A, there);
    await other.main.show(host(4100, "second"), there);
    expect(other.page.loads).toHaveLength(2);
  });

  it("carries on when the same host is shown again after a pause, and is given what it missed", async () => {
    const { page, main } = await shown();
    main.hold();
    await main.show(A, there);
    expect(page.log).toEqual(["load " + HOME, "give first"]);
    expect(main.astray(HOME)).toBe(false);
    main.hold();
    page.crash();
    page.reload();
    page.arrive();
    expect(page.token).toBe("");
    await main.show(A, there);
    expect(page.token).toBe("first");
  });

  it("sends nothing to the address of a host that has gone, whoever answers there now", async () => {
    const { page, main, lose } = await shown();
    const draft = HOME + "v1/ui/reviews/r_1/navigation";
    expect(main.astray(draft)).toBe(false);
    main.hold();
    expect([draft, "https://example.com/", "http://127.0.0.1:4200/", "data:text/html,"].map(main.astray)).toEqual([true, false, false, false]);
    // The words are still kept from the old port while the page is asked for them.
    page.writes = [async () => !main.astray(draft)];
    await main.show(B, there);
    expect(lose).toHaveBeenCalledTimes(1);
    main.hold();
    expect(main.astray("http://127.0.0.1:4200/v1/ui/home")).toBe(true);
    await main.show(B, there);
    expect(main.astray("http://127.0.0.1:4200/v1/ui/home")).toBe(false);
  });

  it("sends nothing to a host whose process has died, before anyone has noticed", async () => {
    const { main, page } = setup();
    let running = true;
    await main.show(A, () => running);
    page.arrive();
    expect(main.astray(HOME + "v1/ui/home")).toBe(false);
    running = false;
    expect(main.astray(HOME + "v1/ui/home")).toBe(true);
  });

  it("sends nothing to an address it has moved from, which the old page saves to as it goes, until a host is there again", async () => {
    const { main } = await shown();
    main.hold();
    await main.show(B, there);
    expect([HOME, "http://127.0.0.1:4200/"].map(main.astray)).toEqual([true, false]);
    main.hold();
    await main.show(host(4100, "third"), there);
    expect([HOME, "http://127.0.0.1:4200/"].map(main.astray)).toEqual([false, true]);
  });

  it("is given no token by a load that lands while the host is gone", async () => {
    const { page, main } = setup();
    await main.show(A, there);
    main.hold();
    page.arrive();
    expect(page.token).toBe("");
    await main.show(A, there);
    expect(page.log).toEqual(["load " + HOME, "give first"]);
  });

  it("is not tried again after a load in a frame, nor one that a newer load aborted", async () => {
    const { page, main } = setup();
    await main.show(A, there);
    page.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://127.0.0.1:4100/frame", false);
    page.reload();
    await passes(5000);
    expect(page.loads).toHaveLength(2);
    page.arrive();
    await passes(5000);
    expect(page.loads).toHaveLength(2);
  });

  it("is tried again after a load that ended with no page and no other to follow, since the one on screen has been given up", async () => {
    for (const [next, end] of [[B, "abort"], [B, "empty"], [host(4100, "second", "b2"), "empty"]] as const) {
      const { page, main } = await shown();
      await main.show(next, there);
      page[end]();
      expect(page.stopped).toBe(true);
      await passes(1000);
      expect([page.loads.length, page.isLoadingMainFrame()]).toEqual([3, true]);
      page.arrive();
      expect(page.token).toBe(next.uiToken);
    }
  });

  it("is left as it is when it was loading again by itself and that was aborted", async () => {
    const { page } = await shown();
    page.reload();
    page.abort();
    await passes(5000);
    expect(page.loads).toHaveLength(2);
  });

  it("is loaded by nothing while the app is closing, and comes back if the user stays", async () => {
    const crashed = await shown();
    const failed = await shown();
    const moved = await shown();
    for (const { state } of [crashed, failed, moved]) state.closing = true;
    crashed.page.crash();
    failed.page.reload();
    failed.page.fail();
    void moved.main.show(host(4100, "second", "b2"), there);
    void moved.main.show(B, there);
    await passes(5000);
    expect(crashed.page.loads).toEqual(["load " + HOME]);
    expect(failed.page.loads).toEqual(["load " + HOME, "reload"]);
    expect(moved.page.loads).toEqual(["load " + HOME]);

    for (const { state } of [crashed, failed, moved]) state.closing = false;
    await passes(1000);
    expect(crashed.page.loads.at(-1)).toBe("load " + HOME);
    expect(failed.page.loads.at(-1)).toBe("load " + HOME);
    expect(moved.page.loads.at(-1)).toBe("load http://127.0.0.1:4200/");
  });
});

describe("saving before the page goes", () => {
  it("answers what the page's own saves answer", async () => {
    const { page, main } = await shown();
    expect(await main.save()).toBe(true);
    page.writes = [async () => {}, async () => true];
    expect(await main.save()).toBe(true);
    page.writes = [async () => true, async () => false];
    expect(await main.save()).toBe(false);
    page.writes = [() => Promise.reject(new Error("offline"))];
    expect(await main.save()).toBe(false);
  });

  it("takes nothing but true from the page", async () => {
    const { page, main } = await shown();
    for (const said of ["true", 1, {}, null, undefined]) {
      page.executeJavaScript = async () => said;
      expect(await main.save(), JSON.stringify(said)).toBe(false);
    }
  });

  it("waits three and a half seconds for it and no longer", async () => {
    const { page, main } = await shown();
    page.writes = [() => new Promise(() => {})];
    let saved: boolean | null = null;
    void main.save().then(answer => { saved = answer; });
    await passes(3499);
    expect(saved).toBeNull();
    await passes(1);
    expect(saved).toBe(false);
  });

  it("has nothing to lose in a page that crashed, was destroyed or never loaded", async () => {
    const never = setup();
    const crashed = await shown();
    crashed.page.crashed = true;
    const destroyed = await shown();
    destroyed.page.destroyed = true;
    const failed = await shown();
    failed.main.hold();
    failed.page.reload();
    failed.page.fail();
    const dying = await shown();
    dying.page.executeJavaScript = async () => { dying.page.crashed = true; throw new Error("Render frame was disposed"); };
    for (const { main } of [never, crashed, destroyed, failed, dying]) expect(await main.save()).toBe(true);
    for (const { page } of [never, crashed, destroyed, failed]) expect(page.log).not.toContain("save");
  });

  it("asks nothing of a page on another origin", async () => {
    const { page, main } = await shown();
    page.url = "http://127.0.0.1:4200/";
    expect(await main.save()).toBe(true);
    expect(page.log).not.toContain("save");
  });
});

describe("who a message is taken from", () => {
  const from = (sender: unknown, senderFrame: unknown) => ({ sender, senderFrame }) as IpcMainInvokeEvent;
  const made = () => {
    const page = new Page();
    page.url = HOME;
    let origin = "http://127.0.0.1:4100";
    return { page, asked: askedBy(page as unknown as WebContents, () => origin), serve: (next: string) => { origin = next; } };
  };

  it("is the main frame of the app's own page", () => {
    const { page, asked } = made();
    expect(asked(from(page, page.mainFrame))).toBe(true);
  });

  it("is not another sender, a frame inside the page, or a frame that has gone", () => {
    const { page, asked } = made();
    const other = new Page();
    other.url = HOME;
    expect(asked(from(other, other.mainFrame))).toBe(false);
    expect(asked(from(other, page.mainFrame))).toBe(false);
    expect(asked(from(page, { url: HOME }))).toBe(false);
    expect(asked(from(page, null))).toBe(false);
    const gone = Object.assign(new Page(), { mainFrame: null, url: HOME });
    expect(askedBy(gone as unknown as WebContents, () => "http://127.0.0.1:4100")(from(gone, null))).toBe(false);
  });

  it("is not a page on another origin, or on none", () => {
    const { page, asked, serve } = made();
    for (const url of ["http://127.0.0.1:4200/", "http://localhost:4100/", "https://127.0.0.1:4100/", "about:blank", "data:text/html,x", "", "not a url"]) {
      page.url = url;
      expect(asked(from(page, page.mainFrame)), url).toBe(false);
    }
    serve("");
    for (const url of ["", "about:blank", HOME]) {
      page.url = url;
      expect(asked(from(page, page.mainFrame)), url).toBe(false);
    }
  });

  it("follows the origin the app moves to", async () => {
    const { page, main } = await shown();
    const asked = askedBy(page as unknown as WebContents, main.origin);
    expect(asked(from(page, page.mainFrame))).toBe(true);
    await main.show(B, there);
    expect(asked(from(page, page.mainFrame))).toBe(false);
    page.arrive();
    expect(asked(from(page, page.mainFrame))).toBe(true);
    page.url = HOME;
    expect(asked(from(page, page.mainFrame))).toBe(false);
  });
});
