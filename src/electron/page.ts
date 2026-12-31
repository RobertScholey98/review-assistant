import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from "electron";
import type { HostAttach } from "../core/http/local";
import { PREPARE_CLOSE, STOP_INPUT } from "../core/types";

/** How long a load that failed waits before it is tried again, and how often one put off by a close looks again. */
const RETRY_MS = 1000;
/** Chromium's code for a load that was stopped, as a newer load does to the one before it. */
const ABORTED = -3;
/** The longest the page is waited for while it saves. */
const SAVE_MS = 3500;
/** Long enough to copy the words out of a page that could not save them. */
const KEEP_MS = 60_000;

/** Tells the page, in a script it is sent, whether to take no more keys and clicks. */
const stopInput = (stop: boolean) => `window.dispatchEvent(new CustomEvent(${JSON.stringify(STOP_INPUT)}, { detail: ${stop} }));`;

const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

function read(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
/** An address as the network is asked for it, without its hash. */
const bare = (url: string): string | null => {
  const address = read(url);
  if (address !== null) address.hash = "";
  return address?.href ?? null;
};

/**
 * Whether a message came from the app's own page: the main frame of `page`, on the origin the app is served from now.
 * A page in the browser pane, a frame inside the app's page and a page left over from another address are all refused.
 */
export const askedBy = (page: WebContents, origin: () => string) => (event: IpcMainInvokeEvent | IpcMainEvent): boolean => {
  const frame = event.senderFrame;
  return event.sender === page && frame !== null && frame === page.mainFrame && read(frame.url)?.origin === origin();
};

export type MainPage = {
  /** The origin whose pages are the app's. "" before the first host. */
  origin(): string;
  /** Puts the page on a host. `running` says whether that host's process is still there. */
  show(address: HostAttach, running: () => boolean): Promise<void>;
  /** Shows a page of the desktop's own while there has been no host to load the app's from. It gives way to the first. */
  say(html: string): void;
  /** The host has gone, or may have: load nothing from its address, and let nothing be sent there, until `show`. */
  hold(): void;
  /**
   * Whether a request is for a host that has gone. Another program can take the port, and would be sent the page's
   * drafts. The process is looked for on each request, because the page can write before anyone has noticed the host go.
   */
  astray(url: string): boolean;
  /** Asks the page to save what it has not. True when nothing would be lost. */
  save(): Promise<boolean>;
};

/**
 * The main window's page, kept on whichever host the app is attached to. The page holds the UI token in memory only and
 * wipes it from its address, and the token never travels in a network load: Electron prints a failed load's whole
 * address to stderr, which can be a log file. So every load asks for the address without it, and the page is then
 * given it as a move within the page.
 */
export function mainPage(contents: WebContents, o: { closing: () => boolean; lose: () => Promise<boolean> }): MainPage {
  let address: HostAttach | null = null;
  let origin = "";
  /** The address every load asks for. */
  let home = "";
  let held = false;
  let there = (): boolean => true;
  /** Where the app's page has been and no host is now. A page saves as it is replaced, which is after the app has moved on. */
  const left = new Set<string>();
  /** Nothing of the app's is on the page: nothing has loaded yet, its process has gone, or its load failed. */
  let down = true;
  /** The address the page on screen was last given, and the build that served it. */
  let fed = "";
  let built = "";
  /** This document has taken a token once. It has a script, then, and can hold words the user has typed. */
  let taken = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** How often the page has been asked to save. */
  let asks = 0;

  const take = (next: HostAttach, at: URL, running: () => boolean): void => {
    at.hash = "";
    left.add(origin);
    left.delete(at.origin);
    [address, origin, home, held, there] = [next, at.origin, at.href, false, running];
  };
  /** Loads the page from the network. A close puts it off rather than drops it, in case the user stays after all. */
  const load = (): void => {
    clearTimeout(timer);
    if (held || address === null || contents.isDestroyed()) return;
    if (o.closing()) return void (timer = setTimeout(load, RETRY_MS));
    void contents.loadURL(home).catch(() => {
      // A newer load goes on in place of one it aborted. With none, as when the answer held no page, the page that was
      // given up is still on screen and takes no input, so its replacement is asked for again. Only this tells of it.
      clearTimeout(timer);
      timer = setTimeout(() => { if (down && !contents.isDestroyed() && !contents.isLoadingMainFrame()) load(); }, RETRY_MS);
    });
  };
  /**
   * Looks whether the page took its token, which it wipes from its address as it does. One that has never done so and
   * still shows it after it has loaded has no script to take it with: its host went between the page and its script, and
   * nothing on it would ever answer. A page that took one before is only busy, and is never loaded again from here.
   */
  const check = (): void => void setTimeout(() => {
    if (taken || down || contents.isDestroyed() || contents.isLoadingMainFrame() || !read(contents.getURL())?.hash.startsWith("#ui=")) return;
    down = true;
    load();
  }, RETRY_MS);
  /** Gives the page its token. Only a page already at the address takes it as a move within itself. */
  const feed = async (): Promise<void> => {
    if (address === null || held || down || fed === address.url || contents.isDestroyed() || bare(contents.getURL()) !== home) return;
    fed = address.url;
    await contents.loadURL(address.url).catch(() => {});
    check();
  };

  // A page that loads again (a reload, or a renderer brought back after a crash) comes up without the token.
  contents.on("did-navigate", (_event, at) => {
    if (address === null || bare(at) !== home) return;
    [down, taken, built, fed] = [false, false, address.build, at];
    void feed();
  });
  contents.on("did-navigate-in-page", (_event, at, isMainFrame) => {
    // Only a page with a script moves by itself, so one given up a moment too soon is not down after all.
    if (isMainFrame && bare(at) === home && !read(at)?.hash.startsWith("#ui=")) [taken, down] = [true, false];
  });
  contents.on("did-finish-load", check);
  contents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    down = true;
    load();
  });
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    if (!isMainFrame || code === ABORTED) return;
    down = true;
    clearTimeout(timer);
    timer = setTimeout(load, RETRY_MS);
  });

  /** Lets the page take input again because it stays, or stops it. An answer the page still owes can't change that. */
  const input = async (takes: boolean): Promise<void> => {
    if (down || contents.isDestroyed()) return;
    await contents.executeJavaScript(`(() => { window.reviewAsked = null; ${stopInput(!takes)} })()`).catch(() => {});
  };
  /**
   * pagehide alone can be too late when the app quits or the page is replaced, so the page is asked and waited for. The
   * only result accepted from it is a boolean. With `last` the page takes no input from the moment it answers that all is
   * saved, so nothing is typed into it before it goes. Any later ask gives the input back.
   */
  const save = async (last = false): Promise<boolean> => {
    asks++;
    if (down || contents.isDestroyed() || contents.isCrashed() || read(contents.getURL())?.origin !== origin) return true;
    let limit: ReturnType<typeof setTimeout> | undefined;
    try {
      const saved = contents.executeJavaScript(`(async () => {
        const asked = window.reviewAsked = {};
        ${stopInput(false)}
        const writes = [];
        window.dispatchEvent(new CustomEvent(${JSON.stringify(PREPARE_CLOSE)}, { detail: writes }));
        const safe = (await Promise.all(writes)).every(result => result !== false);
        if (${last} && safe && window.reviewAsked === asked) ${stopInput(true)}
        return safe;
      })()`);
      const late = new Promise<boolean>(resolve => { limit = setTimeout(() => resolve(false), SAVE_MS); });
      return (await Promise.race([saved, late])) === true;
    } catch {
      return contents.isDestroyed() || contents.isCrashed();
    } finally {
      clearTimeout(limit);
    }
  };
  /**
   * Replaces the page with `go` once it may be: it has saved, or the user gives up what it could not. It takes no input
   * from then on. A quit comes first: until the user stays nothing changes, and what the page or the user answered before
   * then is out of date. Nothing is replaced for a host that has gone meanwhile.
   */
  const replace = async (running: () => boolean, go: () => void): Promise<void> => {
    while (running()) {
      if (o.closing()) {
        await wait(RETRY_MS);
        continue;
      }
      const ask = asks + 1;
      const quit = () => o.closing() || asks !== ask;
      const saved = await save(true);
      if (quit()) continue;
      if (!saved) {
        void input(true);
        if (!await o.lose()) {
          await wait(KEEP_MS);
          continue;
        }
        if (quit()) continue;
        // Waited for, because keys that are on their way reach the page before a script does. A page that hangs isn't.
        await Promise.race([input(false), wait(SAVE_MS)]);
        if (quit()) continue;
      }
      if (running()) return go();
    }
    void input(true);
  };

  return {
    origin: () => origin,
    async show(next, running) {
      const at = new URL(next.url);
      if (address === null || down) {
        // The load that is under way goes on. A host seen again every second would otherwise start it over each time.
        const under = address?.url === next.url && contents.isLoadingMainFrame();
        take(next, at, running);
        return under ? undefined : load();
      }
      if (at.origin === origin) {
        // First, because the page can save to this host only with its token.
        take(next, at, running);
        const given = feed();
        // On the same build the page keeps everything on it, reopens its own stream and saves its drafts again.
        if (built === next.build) return;
        // A page that has stopped answering is not waited for longer than its save would be.
        await Promise.race([given, wait(SAVE_MS)]);
        return replace(running, () => {
          // A page that crashed meanwhile has loaded again by itself, from this build.
          if (built === next.build) return void input(true);
          down = true;
          load();
        });
      }
      // Still against the origin the page is on, which stays the app's until its words are safe.
      return replace(running, () => {
        take(next, at, running);
        down = true;
        load();
      });
    },
    say(html) {
      if (address === null && !contents.isDestroyed()) void contents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {});
    },
    hold() {
      held = true;
      clearTimeout(timer);
    },
    astray(url) {
      const to = read(url)?.origin;
      return to !== undefined && (left.has(to) || (to === origin && (held || !there())));
    },
    save: () => save(),
  };
}
