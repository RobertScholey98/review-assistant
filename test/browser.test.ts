import { describe, expect, it } from "vitest";
import {
  browserPartition, closeTab, displayAddress, fitViewport, followOrigin, followTabs, guestKeyAction, guestMayLoad, guestMayOpen, guestRequestBlocked, isBrowserPartition,
  loadFailure, MAX_TABS, newTab, NO_TABS, onReviewCopy, openPage, openWindow, pageMenu, readAddress, restoreTabs, savedTabs, tabNavigated, tabSettled, VIEWPORTS, type PageMenuTarget,
} from "../src/core/browser/browser";
import { parseProjectId } from "../src/core/types";

const APP = "http://127.0.0.1:41873";
const key = (key: string, mods: Partial<{ shift: boolean; meta: boolean; control: boolean; alt: boolean }> = {}) =>
  ({ key, shift: false, meta: false, control: false, alt: false, ...mods });

describe("the browser pane's address bar", () => {
  it("reads a local address as http and any other bare host as https", () => {
    expect(readAddress("localhost:5173/settings?tab=a#top", APP)).toEqual({ kind: "ok", url: "http://localhost:5173/settings?tab=a#top" });
    expect(readAddress(" 127.0.0.1:3000 ", APP)).toEqual({ kind: "ok", url: "http://127.0.0.1:3000/" });
    expect(readAddress("[::1]:8080/x", APP)).toEqual({ kind: "ok", url: "http://[::1]:8080/x" });
    expect(readAddress("example.com/docs", APP)).toEqual({ kind: "ok", url: "https://example.com/docs" });
    expect(readAddress("https://example.com:8443/a?b=1#c", APP)).toEqual({ kind: "ok", url: "https://example.com:8443/a?b=1#c" });
    expect(readAddress("staging.internal:8080/health", APP)).toEqual({ kind: "ok", url: "https://staging.internal:8080/health" });
  });

  it("refuses what is not a web address, with a reason the reviewer can act on", () => {
    for (const typed of ["", "   ", "two words", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,<b>x</b>", "chrome://settings", "about:blank", "view-source:http://localhost:3000"]) {
      expect(readAddress(typed, APP).kind, typed).toBe("refused");
    }
    expect(readAddress("http://user:secret@localhost:3000/", APP)).toEqual({ kind: "refused", reason: "Leave the user name and password out of the address." });
  });

  it("never reads an address as the app's own server, whatever name the machine goes by", () => {
    for (const typed of ["127.0.0.1:41873", "http://127.0.0.1:41873/#ui=token", "localhost:41873/v1/ui/reviews", "http://[::1]:41873/", "https://127.0.0.1:41873/", "http://rebind.example.test:41873/"]) {
      expect(readAddress(typed, APP), typed).toEqual({ kind: "refused", reason: "That address is Review Assistant itself." });
    }
    expect(readAddress("127.0.0.1:41874", APP).kind).toBe("ok");
  });

  it("shows plain http without its scheme and keeps https visible", () => {
    expect(displayAddress("http://127.0.0.1:5173/a?b#c")).toBe("127.0.0.1:5173/a?b#c");
    expect(displayAddress("https://example.com/")).toBe("https://example.com/");
  });
});

describe("what a page in the pane may reach", () => {
  it("allows the web and sockets on any port but the app's", () => {
    expect(guestMayLoad("http://127.0.0.1:5173/app.js", APP)).toBe(true);
    expect(guestMayLoad("ws://localhost:5173/hmr", APP)).toBe(true);
    expect(guestMayLoad("https://cdn.example.com/x.css", APP)).toBe(true);
    for (const url of ["http://127.0.0.1:41873/v1/ui/reviews", "http://localhost:41873/", "ws://127.0.0.1:41873/live", "http://[::1]:41873/", "http://0.0.0.0:41873/", "https://anything.example:41873/"]) {
      expect(guestMayLoad(url, APP), url).toBe(false);
    }
  });

  it("refuses every scheme that is not the web", () => {
    for (const url of ["file:///etc/passwd", "chrome://gpu", "devtools://devtools/bundled/inspector.html", "javascript:1", "data:text/html,x", "blob:http://127.0.0.1:5173/1", "about:blank", "mailto:a@b.c", "vscode://file/x", "not a url"]) {
      expect(guestMayLoad(url, APP), url).toBe(false);
      expect(guestMayOpen(url, APP), url).toBe(false);
    }
  });

  it("opens web pages only, and none that carry credentials", () => {
    expect(guestMayOpen("http://127.0.0.1:5173/settings", APP)).toBe(true);
    expect(guestMayOpen("ws://127.0.0.1:5173/hmr", APP)).toBe(false);
    expect(guestMayOpen("http://user:pw@127.0.0.1:5173/", APP)).toBe(false);
    expect(guestMayOpen(APP + "/", APP)).toBe(false);
  });

  it("guards the default port of an app served without one", () => {
    expect(guestMayLoad("http://localhost/", "http://127.0.0.1")).toBe(false);
    expect(guestMayLoad("http://localhost:80/", "http://127.0.0.1")).toBe(false);
    expect(guestMayLoad("https://localhost/", "http://127.0.0.1")).toBe(true);
  });

  it("stops a request for the app's port or a local file, and leaves other schemes to Chromium", () => {
    for (const url of ["http://127.0.0.1:41873/", "https://localhost:41873/x", "ws://[::1]:41873/", "wss://any.example:41873/", "file:///etc/passwd", "not a url"]) {
      expect(guestRequestBlocked(url, APP), url).toBe(true);
    }
    for (const url of ["http://127.0.0.1:5173/", "wss://example.com/live", "devtools://devtools/bundled/devtools_app.html", "data:image/png;base64,AA==", "blob:http://127.0.0.1:5173/1"]) {
      expect(guestRequestBlocked(url, APP), url).toBe(false);
    }
  });

  it("keeps each project's pages in a session of their own that outlives the app", () => {
    const one = browserPartition(parseProjectId("p_0123456789ab")!);
    const other = browserPartition(parseProjectId("p_0123456789ac")!);
    expect(one).toMatch(/^persist:/);
    expect(one).not.toBe(other);
    expect(browserPartition(parseProjectId("p_0123456789ab")!)).toBe(one);
    expect(isBrowserPartition(one)).toBe(true);
  });

  it("takes no other name for a project's session", () => {
    for (const name of ["", "persist:review-browser", "persist:review-browser-", "persist:review-browser-p_0123", "persist:review-browser-p_0123456789AB", "review-browser-p_0123456789ab",
      "persist:review-browser-p_0123456789ab/../x", "persist:review-browser-p_0123456789ab\n", " persist:review-browser-p_0123456789ab", "persist:other", undefined, null, 7]) {
      expect(isBrowserPartition(name), String(name)).toBe(false);
    }
  });
});

describe("a page whose application moved", () => {
  it("follows the application to its new port with the path, query and fragment intact", () => {
    expect(followOrigin("http://127.0.0.1:5173/reports?team=fleet#totals", "http://127.0.0.1:5173", "http://127.0.0.1:5199"))
      .toBe("http://127.0.0.1:5199/reports?team=fleet#totals");
  });

  it("leaves a page that was somewhere else, or an application that did not move", () => {
    expect(followOrigin("https://example.com/docs", "http://127.0.0.1:5173", "http://127.0.0.1:5199")).toBeNull();
    expect(followOrigin("http://127.0.0.1:5173/", "http://127.0.0.1:5173", "http://127.0.0.1:5173")).toBeNull();
    expect(followOrigin("http://127.0.0.1:5173/", null, "http://127.0.0.1:5199")).toBeNull();
    expect(followOrigin("http://127.0.0.1:5173/", "http://127.0.0.1:5173", null)).toBeNull();
  });
});

describe("a link to the project's usual port while the review's copy runs elsewhere", () => {
  const copy = { usual: 3000, origin: "http://127.0.0.1:3001" };

  it("opens the same place on the review's copy, whatever name the link gives this machine", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "LOCALHOST"]) {
      expect(onReviewCopy("http://" + host + ":3000/orders/7?tab=open#total", copy), host).toBe("http://127.0.0.1:3001/orders/7?tab=open#total");
    }
    expect(onReviewCopy("http://localhost:3000", { usual: 3000, origin: "http://[::1]:5173" })).toBe("http://[::1]:5173/");
    expect(onReviewCopy("http://localhost/a", { usual: 80, origin: "http://127.0.0.1:3001" })).toBe("http://127.0.0.1:3001/a");
  });

  it("leaves every other address, and all of them while the copy is on its usual port", () => {
    for (const url of ["http://localhost:3001/", "http://localhost:4000/", "https://localhost:3000/", "http://example.com:3000/", "http://localhost.example.com:3000/", "http://192.168.1.4:3000/", "ws://localhost:3000/", "/orders", "javascript:alert(1)"]) {
      expect(onReviewCopy(url, copy), url).toBeNull();
    }
    expect(onReviewCopy("http://localhost:3000/", null)).toBeNull();
  });

  it("never leads a link out of the copy, however its path is written", () => {
    expect(onReviewCopy("http://localhost:3000//example.com/a", copy)).toBe("http://127.0.0.1:3001//example.com/a");
    expect(onReviewCopy("http://someone:secret@localhost:3000/a", copy)).toBe("http://127.0.0.1:3001/a");
  });
});

describe("a page that failed to load", () => {
  it("says the application may have stopped when nothing answers", () => {
    expect(loadFailure(-102, "ERR_CONNECTION_REFUSED", "http://127.0.0.1:5173/settings")).toEqual({
      title: "Can't reach 127.0.0.1:5173",
      detail: "Nothing is listening at this address. The application may have stopped.",
      code: "ERR_CONNECTION_REFUSED",
    });
  });

  it("is silent about a navigation that was replaced", () => {
    expect(loadFailure(-3, "ERR_ABORTED", "http://127.0.0.1:5173/")).toBeNull();
  });

  it("says a certificate error is not bypassed, and gives any other failure its code", () => {
    expect(loadFailure(-202, "ERR_CERT_AUTHORITY_INVALID", "https://self-signed.test/")?.detail).toMatch(/doesn't bypass certificate errors/);
    expect(loadFailure(-999, "ERR_SOMETHING_NEW", "http://x.test/")).toEqual({ title: "Can't reach x.test", detail: "The page failed to load.", code: "ERR_SOMETHING_NEW" });
  });
});

describe("keys pressed inside the page", () => {
  it("gives the app its window shortcuts on a Mac", () => {
    expect(guestKeyAction(key("b", { meta: true }), true)).toMatchObject({ kind: "app", focusHost: false, key: { key: "b", meta: true } });
    expect(guestKeyAction(key("F6"), true)).toMatchObject({ kind: "app", focusHost: true, key: { key: "F6", shift: false } });
    expect(guestKeyAction(key("F6", { shift: true }), true)).toMatchObject({ kind: "app", key: { shift: true } });
    expect(guestKeyAction(key("l", { meta: true }), true)).toEqual({ kind: "address" });
    expect(guestKeyAction(key("r", { meta: true }), true)).toEqual({ kind: "reload" });
    expect(guestKeyAction(key("R", { meta: true, shift: true }), true)).toEqual({ kind: "reload" });
    expect(guestKeyAction(key("t", { meta: true }), true)).toEqual({ kind: "tab", action: "new" });
    expect(guestKeyAction(key("w", { meta: true }), true)).toEqual({ kind: "tab", action: "close" });
  });

  it("uses Control elsewhere, and leaves the other platform's modifier to the page", () => {
    expect(guestKeyAction(key("b", { control: true }), false)).toMatchObject({ kind: "app" });
    expect(guestKeyAction(key("b", { meta: true }), false)).toBeNull();
    expect(guestKeyAction(key("b", { control: true }), true)).toBeNull();
  });

  it("leaves typing and the page's own shortcuts alone", () => {
    for (const input of [key("b"), key("B", { shift: true }), key("l"), key("r"), key("Enter"), key("Escape"), key("Tab"), key("/"), key("k"), key("j"),
      key("c", { meta: true }), key("v", { meta: true }), key("a", { meta: true }), key("z", { meta: true }), key("f", { meta: true }), key("s", { meta: true }),
      key("b", { meta: true, alt: true }), key("b", { meta: true, shift: true }), key("F5"), key("F6", { meta: true }), key("ArrowLeft", { alt: true })]) {
      expect(guestKeyAction(input, true), JSON.stringify(input)).toBeNull();
    }
  });
});

describe("the page's right-click menu", () => {
  const none = { canCut: false, canCopy: false, canPaste: false, canSelectAll: false };
  const bare: PageMenuTarget = { linkURL: "", mediaType: "none", srcURL: "", isEditable: false, selectionText: "", editFlags: none };
  const labels = (target: Partial<PageMenuTarget>, history = { back: false, forward: false }) =>
    pageMenu({ ...bare, ...target }, history, APP).map((group) => group.map((item) => item.label));

  it("offers only a reload and the inspector on an empty part of a page with no history", () => {
    expect(labels({})).toEqual([["Reload"], ["Inspect element"]]);
  });

  it("offers Back and Forward when there is somewhere to go", () => {
    expect(labels({}, { back: true, forward: false })[0]).toEqual(["Back", "Reload"]);
    expect(labels({}, { back: true, forward: true })[0]).toEqual(["Back", "Forward", "Reload"]);
  });

  it("offers a link's actions on a web address, and none on one the pane wouldn't open", () => {
    expect(labels({ linkURL: "http://127.0.0.1:5173/a" })[1]).toEqual(["Open link in new tab", "Open link in your browser", "Copy link address"]);
    for (const linkURL of [APP + "/", "http://localhost:41873/v1", "mailto:a@b.c", "javascript:alert(1)", "file:///etc/passwd", "http://user:pw@example.com/"]) {
      expect(labels({ linkURL }), linkURL).toEqual([["Reload"], ["Inspect element"]]);
    }
  });

  it("copies any image, and its address only when that is a web address", () => {
    expect(labels({ mediaType: "image", srcURL: "http://127.0.0.1:5173/a.png" })[1]).toEqual(["Copy image", "Copy image address"]);
    expect(labels({ mediaType: "image", srcURL: "data:image/png;base64,AA==" })[1]).toEqual(["Copy image"]);
    expect(labels({ mediaType: "video", srcURL: "http://127.0.0.1:5173/a.mp4" })).toEqual([["Reload"], ["Inspect element"]]);
  });

  it("offers editing for a field or a selection, with what doesn't apply dimmed", () => {
    const editing = (target: Partial<PageMenuTarget>) => pageMenu({ ...bare, ...target }, { back: false, forward: false }, APP)[1];
    expect(editing({ selectionText: "words", editFlags: { ...none, canCopy: true, canSelectAll: true } })!.map((item) => [item.label, item.enabled]))
      .toEqual([["Cut", false], ["Copy", true], ["Paste", false], ["Select all", true]]);
    expect(editing({ isEditable: true, editFlags: { ...none, canPaste: true } })!.filter((item) => item.enabled).map((item) => item.label)).toEqual(["Paste"]);
    expect(labels({ selectionText: "  \n" })).toEqual([["Reload"], ["Inspect element"]]);
  });
});

describe("a device viewport in the pane", () => {
  it("scales a device that is too big down to the room, centred, and never scales one up", () => {
    const phone = VIEWPORTS.find((v) => v.name === "iPhone SE")!;
    expect(fitViewport({ width: 600, height: 900 }, phone)).toEqual({ scale: 1, left: 112.5, top: 116.5, width: 375, height: 667 });
    const laptop = fitViewport({ width: 640, height: 900 }, { width: 1280, height: 800 });
    expect(laptop).toEqual({ scale: 0.5, left: 0, top: 250, width: 640, height: 400 });
    const tall = fitViewport({ width: 800, height: 512 }, { width: 768, height: 1024 });
    expect(tall.scale).toBe(0.5);
    expect(tall.left).toBe(208);
  });

  it("draws at full size before the room is measured", () => {
    expect(fitViewport({ width: 0, height: 0 }, { width: 375, height: 667 }).scale).toBe(1);
  });
});

describe("the pane's tabs", () => {
  const A = "http://127.0.0.1:5173/settings";
  const B = "http://127.0.0.1:5173/settings/alerts";
  const urls = (state: { tabs: readonly { url: string }[] }) => state.tabs.map((tab) => tab.url);

  it("opens the first page in the empty tab and each further page in its own", () => {
    const one = openPage(NO_TABS, A);
    expect(urls(one)).toEqual([A]);
    expect(one.tabs[0]!.ask).toBe(1);
    const two = openPage(one, B);
    expect(urls(two)).toEqual([A, B]);
    expect(two.active).toBe(two.tabs[1]!.id);
  });

  it("brings the tab already showing a page forward without loading it again", () => {
    const two = openPage(openPage(NO_TABS, A), B);
    const back = openPage(two, A);
    expect(back.tabs).toEqual(two.tabs);
    expect(back.active).toBe(two.tabs[0]!.id);
  });

  it("stops adding tabs when the strip is full and uses the current one", () => {
    let state = NO_TABS;
    for (let i = 0; i < MAX_TABS; i++) state = openPage(state, A + "/" + i);
    expect(state.tabs).toHaveLength(MAX_TABS);
    const more = openPage(state, B);
    expect(more.tabs).toHaveLength(MAX_TABS);
    expect(more.tabs.at(-1)).toMatchObject({ url: B, ask: 2 });
    expect(newTab(state)).toBe(state);
  });

  it("gives an empty new tab nothing to load", () => {
    expect(newTab(openPage(NO_TABS, A)).tabs.at(-1)).toMatchObject({ url: "", ask: 0 });
  });

  it("puts a window the front page asks for in front", () => {
    const one = openPage(NO_TABS, A);
    const popup = openWindow(one, B, one.active, false);
    expect(popup.tabs.at(-1)).toMatchObject({ url: B, ask: 1 });
    expect(popup.active).toBe(popup.tabs.at(-1)!.id);
  });

  it("puts a window behind when its page is not in front, has gone, or asked for it behind", () => {
    const two = openPage(openPage(NO_TABS, A), B);
    const [behind, front] = two.tabs.map((tab) => tab.id) as [number, number];
    for (const [opener, background] of [[behind, false], [null, false], [front, true]] as const) {
      const after = openWindow(two, A + "/new", opener, background);
      expect(urls(after)).toEqual([A, B, A + "/new"]);
      expect(after.active).toBe(front);
    }
  });

  it("gives a page no window when the strip is full", () => {
    let state = NO_TABS;
    for (let i = 0; i < MAX_TABS; i++) state = openPage(state, A + "/" + i);
    expect(openWindow(state, B, state.active, false)).toBe(state);
  });

  it("goes back to the page that opened a tab when that tab closes, or to its neighbour once the page has gone", () => {
    const three = { ...openPage(openPage(openPage(NO_TABS, A), B), A + "/c"), active: 1 };
    const popup = openWindow(three, B + "/popup", 1, false);
    expect(closeTab(popup, popup.active).active).toBe(1);
    const orphan = closeTab(popup, 1);
    expect(closeTab(orphan, popup.active).active).toBe(3);
  });

  it("brings a redirected link's tab forward for as long as it stays where the link led", () => {
    const home = "http://127.0.0.1:5173/";
    const login = "http://127.0.0.1:5173/login";
    const opened = openPage(openPage(NO_TABS, B), home);
    const id = opened.active;
    const settled = { ...tabSettled(opened, id, home, login), active: 1 };
    expect(openPage(settled, home)).toMatchObject({ active: id, tabs: { length: 2 } });
    expect(openPage(settled, login).active).toBe(id);
    const moved = tabNavigated(settled, id, A);
    expect(openPage(moved, home).tabs).toHaveLength(3);
    expect(openPage(tabNavigated(moved, id, login), home).tabs).toHaveLength(2);
  });

  it("counts the place a page moves itself to straight after loading as where the link led", () => {
    const home = "http://127.0.0.1:5173/";
    const opened = openPage(NO_TABS, home);
    const routed = tabSettled(tabSettled(opened, 1, home, home), 1, null, A);
    expect(openPage(routed, home).tabs).toHaveLength(1);
    expect(openPage(routed, A).tabs).toHaveLength(1);
  });

  it("still knows a redirected link's tab after the application moves and its pages load again", () => {
    const opened = tabSettled(openPage(NO_TABS, "http://127.0.0.1:5173/"), 1, "http://127.0.0.1:5173/", "http://127.0.0.1:5173/login");
    const moved = followTabs(opened, "http://127.0.0.1:5173", "http://127.0.0.1:5199");
    expect(openPage(moved, "http://127.0.0.1:5199/").tabs).toHaveLength(1);
    const loaded = tabSettled(moved, 1, "http://127.0.0.1:5199/login", "http://127.0.0.1:5199/login");
    expect(openPage(loaded, "http://127.0.0.1:5199/").tabs).toHaveLength(1);
  });

  it("shows the neighbour of a closed tab, and leaves one empty tab when the last one closes", () => {
    const three = openPage(openPage(openPage(NO_TABS, A), B), A + "/c");
    const [first, second, third] = three.tabs.map((tab) => tab.id) as [number, number, number];
    expect(closeTab({ ...three, active: second }, second).active).toBe(third);
    expect(closeTab(three, third).active).toBe(second);
    expect(closeTab(three, first).active).toBe(third);
    const empty = closeTab(openPage(NO_TABS, A), 1);
    expect(urls(empty)).toEqual([""]);
    expect(empty.tabs[0]!.id).not.toBe(1);
    expect(closeTab(three, 99)).toBe(three);
  });

  it("notes where a page went without asking the tab to load", () => {
    const one = openPage(NO_TABS, A);
    const moved = tabNavigated(one, 1, B);
    expect(moved.tabs[0]).toEqual({ id: 1, url: B, ask: 1 });
    expect(tabNavigated(moved, 1, B)).toBe(moved);
  });

  it("moves every tab of the application to its new origin and leaves the others", () => {
    const state = openPage(openPage(openPage(NO_TABS, A), "https://example.com/docs"), B + "?x=1#y");
    const moved = followTabs(state, "http://127.0.0.1:5173", "http://127.0.0.1:5199");
    expect(urls(moved)).toEqual(["http://127.0.0.1:5199/settings", "https://example.com/docs", "http://127.0.0.1:5199/settings/alerts?x=1#y"]);
    expect(moved.tabs.map((tab) => tab.ask)).toEqual([2, 1, 2]);
    expect(followTabs(state, "http://127.0.0.1:5173", "http://127.0.0.1:5173")).toBe(state);
  });

  it("remembers the open pages and which was in front, and restores only addresses the pane may show", () => {
    const state = { ...openPage(openPage(newTab(NO_TABS), A), B), active: 3 };
    expect(savedTabs(state)).toEqual({ urls: [A, B], active: 1 });
    const back = restoreTabs({ urls: [A, "file:///etc/passwd", APP + "/#ui=token", B, 7], active: 1 }, APP);
    expect(urls(back)).toEqual([A, B]);
    expect(back.active).toBe(back.tabs[1]!.id);
    expect(back.tabs.every((tab) => tab.ask === 0)).toBe(true);
    for (const junk of [null, undefined, "x", { urls: "x" }, { urls: [] }, { urls: [A], active: 9 }]) {
      const restored = restoreTabs(junk, APP);
      expect(restored.tabs.length).toBeGreaterThan(0);
      expect(restored.tabs.some((tab) => tab.id === restored.active)).toBe(true);
    }
  });
});

describe("the browser pane's rules when something is off", () => {
  it("refuses every address when the app's own address is unknown", () => {
    expect(guestMayLoad("http://127.0.0.1:3000/", "")).toBe(false);
    expect(guestMayOpen("http://127.0.0.1:3000/", "not an address")).toBe(false);
    expect(guestRequestBlocked("http://127.0.0.1:3000/", "")).toBe(true);
  });

  it("refuses a user name even with no password beside it", () => {
    expect(guestMayOpen("http://someone@example.com/", APP)).toBe(false);
    expect(readAddress("http://someone@example.com/", APP).kind).toBe("refused");
  });

  it("counts a secure socket with no port as port 443", () => {
    expect(guestMayLoad("wss://localhost/", "http://127.0.0.1:443")).toBe(false);
    expect(guestRequestBlocked("wss://localhost/", "http://127.0.0.1:443")).toBe(true);
  });

  it("restores neither a socket address nor one that carries a password", () => {
    const back = restoreTabs({ urls: ["ws://example.com/", "http://user:pw@example.com/", "http://example.com/a"], active: 0 }, APP);
    expect(back.tabs.map((tab) => tab.url)).toEqual(["http://example.com/a"]);
  });

  it("takes a link without its trailing slash for the page already open", () => {
    const first = openPage(NO_TABS, "http://127.0.0.1:5173");
    const shown = tabNavigated(first, first.active, "http://127.0.0.1:5173/");
    expect(openPage(shown, "http://127.0.0.1:5173").tabs).toHaveLength(1);
  });
});
