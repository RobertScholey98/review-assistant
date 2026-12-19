import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserPartition, MAX_TABS } from "../src/core/browser/browser";
import { parseProjectId } from "../src/core/types";
import { CARRIED, KEPT_MS, keepHistories, returningAddress, returningToken } from "../src/core/browser/history";
import { pageState } from "./pageStates";

const origin = "http://127.0.0.1:4321";
const site = "http://localhost:3000";
const project = browserPartition(parseProjectId("p_0123456789ab")!);
const other = browserPartition(parseProjectId("p_0123456789ac")!);
type Page = { url: string; title: string; pageState?: string };
const pages = (...paths: string[]): Page[] => paths.map(path => { const url = path.includes(":") ? path : site + path; return { url, title: path, pageState: pageState(url) }; });
const bare = (...paths: string[]) => pages(...paths).map(({ url, title }) => ({ url, title }));
/** A tab whose page is about to go, and which of its entries were read. */
const tab = (entries: Page[], index: number, partition = project, read: number[] = []) =>
  ({ partition, past: { length: entries.length, index, at: (n: number) => { read.push(n); return entries[n]!; } } });

describe("a page's history on its way to another window", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const kept = (entries = pages("/a", "/b", "/c"), index = 1, hidden = false) => {
    const histories = keepHistories<Page>(origin);
    return { histories, token: histories.keep([tab(entries, index)], hidden)[0]! };
  };

  it("comes back whole, with what the pages had in them, to the tab that has its token", () => {
    const { histories, token } = kept();
    expect(histories.claim(token, project)).toEqual({ entries: pages("/a", "/b", "/c"), index: 1 });
  });

  it("comes back once", () => {
    const { histories, token } = kept();
    histories.claim(token, project);
    expect(histories.claim(token, project)).toBeNull();
  });

  it("comes back for no other token, and leaves the right one good", () => {
    const { histories, token } = kept();
    for (const wrong of ["", "0", crypto.randomUUID(), token.toUpperCase() + " "]) expect(histories.claim(wrong, project)).toBeNull();
    expect(histories.claim(token, project)).not.toBeNull();
  });

  it("never reaches another project, and the try spends the token", () => {
    const { histories, token } = kept();
    expect(histories.claim(token, other)).toBeNull();
    expect(histories.claim(token, project)).toBeNull();
  });

  it("is dropped when nobody comes for it in time", () => {
    const histories = keepHistories<Page>(origin);
    const [late, token] = histories.keep([tab(pages("/late"), 0), tab(pages("/a"), 0)]);
    vi.advanceTimersByTime(KEPT_MS - 1);
    expect(histories.claim(late!, project)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(histories.claim(token!, project)).toBeNull();
  });

  it("waits for as long as its pane is hidden", () => {
    const { histories, token } = kept(undefined, 1, true);
    vi.advanceTimersByTime(100 * KEPT_MS);
    expect(histories.claim(token, project)?.index).toBe(1);
  });

  it("leaves out every address the pane doesn't load, and still stands on the same page", () => {
    const { histories, token } = kept(pages(origin + "/", "/a", "file:///etc/hosts", "javascript:alert(1)", "/b", "/a"), 4);
    expect(histories.claim(token, project)).toEqual({ entries: pages("/a", "/b", "/a"), index: 1 });
  });

  it("is not kept at all from a page the pane doesn't load, or from no page", () => {
    const histories = keepHistories<Page>(origin);
    expect(histories.keep([tab(pages("/a", origin + "/settings"), 1)])).toEqual([null]);
    for (const index of [-1, 2, NaN, 0.5]) expect(histories.keep([tab(pages("/a", "/b"), index)])).toEqual([null]);
    expect(histories.keep([tab(pages("/a"), 0, "persist:anything"), null])).toEqual([null, null]);
  });

  it("comes back by its address alone where a page's state leads to another", () => {
    const crooked = [origin + "/pane", "file:///etc/hosts", "chrome://version/", "data:text/html,x", site + "/other"].map((inside, n) => ({ url: site + "/" + n, title: "", pageState: pageState(inside) }));
    const { histories, token } = kept([...pages("/a"), ...crooked, ...pages("/b")], 3);
    expect(histories.claim(token, project)).toEqual({ entries: [...pages("/a"), ...crooked.map(({ url, title }) => ({ url, title })), ...pages("/b")], index: 3 });
  });

  it("is read from the page it stands on outwards, and no further than there is room for", () => {
    const heavy = pages(..."abcdefghi".split("").map(name => "/" + name)).map(page => ({ ...page, pageState: pageState(page.url, CARRIED / 4) }));
    const read: number[] = [];
    const histories = keepHistories<Page>(origin);
    const [token] = histories.keep([tab(heavy, 4, project, read)]);
    expect(read).toEqual([4, 3, 5]);
    const { entries, index } = histories.claim(token!, project)!;
    expect(entries.map(({ url }) => url)).toEqual(["/d", "/e", "/f"].map(path => site + path));
    expect(index).toBe(1);
    expect(entries.map(page => "pageState" in page)).toEqual([true, true, false]);
    expect(entries.reduce((sum, page) => sum + (page.pageState?.length ?? 0), 0)).toBeLessThanOrEqual(CARRIED);
  });

  it("keeps the address of a page whose state is too large by itself", () => {
    const histories = keepHistories<Page>(origin);
    const [token] = histories.keep([tab([...pages("/a"), { url: site + "/vast", title: "/vast", pageState: pageState(site + "/vast", CARRIED) }], 1)]);
    expect(histories.claim(token!, project)).toEqual({ entries: bare("/vast"), index: 0 });
  });

  it("takes no more room than its share, so one page never costs another its history", () => {
    const histories = keepHistories<Page>(origin);
    const vast = Array.from({ length: 50 }, (_, n) => ({ url: site + "/" + n, title: "", pageState: pageState(site + "/" + n, CARRIED / 8) }));
    const tokens = histories.keep([tab(vast, 49), tab(pages("/a", "/b", "/c"), 2), tab(vast, 49)]);
    expect(histories.claim(tokens[1]!, project)).toEqual({ entries: pages("/a", "/b", "/c"), index: 2 });
  });

  it("is never more than a page's own fifty entries", () => {
    const many = pages(...Array.from({ length: 200 }, (_, n) => "/" + n));
    const { histories, token } = kept(many, 100);
    expect(histories.claim(token, project)!.entries).toHaveLength(50);
  });

  it("is forgotten with the project's data, and no other's", () => {
    const histories = keepHistories<Page>(origin);
    const [token, others] = histories.keep([tab(pages("/a"), 0), tab(pages("/a"), 0, other)]);
    histories.forget(project);
    expect(histories.claim(token!, project)).toBeNull();
    expect(histories.claim(others!, other)).not.toBeNull();
  });

  it("is forgotten when the pane leaves again, and no more are held than it has tabs", () => {
    const { histories, token } = kept(undefined, 1, true);
    const tokens = histories.keep(Array.from({ length: MAX_TABS + 1 }, (_, n) => tab(pages("/" + n), 0)));
    expect(tokens).toHaveLength(MAX_TABS);
    expect(histories.claim(token, project)).toBeNull();
    for (const one of tokens) expect(histories.claim(one!, project)).not.toBeNull();
  });

  it("is asked for by an address that holds the token and nothing else", () => {
    const { token } = kept();
    expect(returningToken(returningAddress(token))).toBe(token);
    for (const address of ["", "about:blank", "about:blank#returning-", returningAddress("x"), returningAddress(token) + "x", returningAddress(token).replace("about:blank", site + "/"), " " + returningAddress(token)]) {
      expect(returningToken(address), address).toBeNull();
    }
  });
});
