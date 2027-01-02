import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientId } from "../../src/core/sync/client";
import type { ReadingPlace, ReadingPosition } from "../../src/core/sync/place";
import type { ItemId, ItemListing, Result, ReviewView } from "../../src/core/types";
import { fileMemory, restoreFile, reveal, visibleLine } from "../../src/renderer/inspection/position";
import { previous, visit, type Left, type Route } from "../../src/renderer/navigation/state";
import type { ViewerState } from "../../src/renderer/Viewer";
import { NO_TABS, openTab, shownTab, tabKey } from "../../src/renderer/viewerTabs";
import { ContinueFrom } from "../../src/renderer/workspace/ContinueFrom";
import {
  arrival, backTo, continued, FileScrolls, inTab, LONGEST_MS, MOMENT_MS, MoveOrder, offered, offerKey, opensIn, PAGE, PAUSE_MS, placeAt, PlaceWriter, PositionList, SETTLE_MS,
  type Move, type Offer,
} from "../../src/renderer/workspace/readingPlace";

const first = "i_first" as ItemId;
const second = "i_second" as ItemId;
const DESKTOP = "desktop" as ClientId;
const PHONE = "phone" as ClientId;
const TABLET = "tablet" as ClientId;

const item = (id: ItemId): ReadingPlace => ({ kind: "item", item: id });
const file = (path: string, line: number | null = null, of: ItemId | null = null): ReadingPlace => ({ kind: "file", path, line, item: of });
const diff = (path: string, of: ItemId | null = null, thread: number | null = null) => ({ kind: "diff", path, item: of, thread }) as ViewerState;
const inFile = (state: ViewerState): Move => ({ kind: "file", tab: tabKey(state) });
const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
const failed: Result<never> = { ok: false, error: { code: "unavailable", message: "The server didn't answer." } };

function position(client: ClientId, place: ReadingPlace | null, at: string): ReadingPosition {
  return { client, name: client === DESKTOP ? "Mac" : client === PHONE ? "iPhone" : "another device", mine: client === DESKTOP, place, at };
}
const review = (items: readonly ItemId[], files: readonly string[] = [], settledAt: string | null = null) =>
  ({ items: items.map((id) => ({ id })), files: files.map((path) => ({ path })), review: { settledAt } }) as unknown as ReviewView;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("when the desktop's place is written", () => {
  function writing() {
    const at: { place: ReadingPlace | null } = { place: item(first) };
    const sent: ReadingPlace[] = [];
    const writer = new PlaceWriter(() => at.place, (place) => sent.push(place));
    return { at, sent, writer };
  }

  it("writes the first move at once, with the place the page shows once it has settled", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    at.place = item(second);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(sent).toEqual([item(second)]);
  });

  it("writes the moves that follow a second after the last of them", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    for (const line of [10, 20, 30]) {
      at.place = file("src/a.ts", line);
      writer.moved();
      vi.advanceTimersByTime(PAUSE_MS - 1);
    }
    expect(sent).toEqual([item(first)]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([item(first), file("src/a.ts", 30)]);
  });

  it("writes every five seconds while the moves go on", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    for (let line = 1; line <= 60; line++) {
      at.place = file("src/a.ts", line);
      writer.moved();
      vi.advanceTimersByTime(200);
    }
    // Twelve seconds of scrolling with no pause as long as a second: a write for each five of them.
    expect(LONGEST_MS).toBe(5000);
    expect(sent).toEqual([item(first), file("src/a.ts", 25), file("src/a.ts", 50)]);
  });

  it("writes at once again after a quiet second", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS + PAUSE_MS);
    at.place = item(second);
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(sent).toEqual([item(first), item(second)]);
  });

  it("writes nothing while the user only reads, or when the page restores itself", () => {
    const { sent, writer } = writing();
    writer.flush();
    vi.advanceTimersByTime(60_000);
    writer.close();
    expect(sent).toEqual([]);
  });

  it("writes what is waiting at once when the page is hidden, and only then", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    at.place = item(second);
    writer.moved();
    writer.flush();
    expect(sent).toEqual([item(first), item(second)]);
    writer.flush();
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(2);
  });

  it("writes what is waiting when the review is left, and hears of no more moves", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    writer.close();
    expect(sent).toEqual([item(first)]);
    at.place = item(second);
    writer.moved();
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(1);
  });

  it("writes a place again that it wrote before, since another device may have read since", () => {
    const { at, sent, writer } = writing();
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS + PAUSE_MS);
    at.place = { ...item(first) };
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(sent).toEqual([item(first), item(first)]);
  });

  it("sets no write for a file that is still to show, and writes where the user is if they leave meanwhile", () => {
    const { sent, writer } = writing();
    writer.waits();
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
    writer.flush();
    expect(sent).toEqual([item(first)]);
    writer.flush();
    expect(sent).toHaveLength(1);
  });

  it("writes a file at once when it shows after a long wait", () => {
    const { at, sent, writer } = writing();
    writer.waits();
    vi.advanceTimersByTime(30_000);
    at.place = file("src/a.ts", 350);
    writer.moved();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(sent).toEqual([file("src/a.ts", 350)]);
  });

  it("writes nothing where there is no place, as on the overview", () => {
    const { at, sent, writer } = writing();
    at.place = null;
    writer.moved();
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
  });
});

describe("a scroll of a file", () => {
  const tab = tabKey(diff("src/a.ts"));
  const other = tabKey(diff("src/b.ts"));

  it("is no move when the page made it: a restored offset, a revealed line, a shifted layout", () => {
    expect(new FileScrolls().scrolled(tab)).toBe(false);
  });

  it("is the user's for a moment after a wheel, a touch, a key or a click in the file's panel", () => {
    const scrolls = new FileScrolls();
    scrolls.acted(tab);
    vi.advanceTimersByTime(MOMENT_MS);
    expect(scrolls.scrolled(tab)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(scrolls.scrolled(tab)).toBe(false);
  });

  it("is the user's for as long as a pointer is down in the file, and a moment after", () => {
    const scrolls = new FileScrolls();
    scrolls.pressed(tab);
    vi.advanceTimersByTime(30_000);
    expect(scrolls.scrolled(tab)).toBe(true);
    scrolls.released();
    vi.advanceTimersByTime(MOMENT_MS);
    expect(scrolls.scrolled(tab)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(scrolls.scrolled(tab)).toBe(false);
  });

  it("is no move in a tab the user didn't act in, as when a key moves to another item and its file follows", () => {
    const scrolls = new FileScrolls();
    scrolls.acted(tab);
    expect(scrolls.scrolled(other)).toBe(false);
    scrolls.pressed(tab);
    expect(scrolls.scrolled(other)).toBe(false);
  });

  it("is no move once the user acted where the file's lines aren't, as when they close its editor and the lines come back", () => {
    const scrolls = new FileScrolls();
    scrolls.pressed(tab);
    scrolls.away();
    expect(scrolls.scrolled(tab)).toBe(false);
    // The pointer that was down is let go.
    scrolls.released();
    expect(scrolls.scrolled(tab)).toBe(false);
  });
});

describe("the place that is written", () => {
  const line = () => 42;

  it("is the file with its line while the last move was in it and its tab is the one shown", () => {
    const shown = diff("src/a.ts", first);
    expect(placeAt(inFile(shown), first, shown, line)).toEqual(file("src/a.ts", 42, first));
    expect(placeAt(inFile(shown), null, diff("src/a.ts"), () => null)).toEqual(file("src/a.ts"));
  });

  it("is the open item after a move to a page, whatever file a tab shows", () => {
    expect(placeAt(PAGE, first, diff("src/a.ts", first), line)).toEqual(item(first));
  });

  it("is the open item when the route was restored and nothing has moved", () => {
    expect(placeAt(null, first, diff("src/a.ts", first), line)).toEqual(item(first));
  });

  it("is the open item once another tab is shown, as when the tabs followed an item by themselves", () => {
    expect(placeAt(inFile(diff("src/a.ts", first)), second, diff("src/b.ts", second), line)).toEqual(item(second));
    expect(placeAt(inFile(diff("src/a.ts", first)), first, null, line)).toEqual(item(first));
  });

  it("is the open item for a thread's own diff and for a screenshot, which no other device can open", () => {
    const thread = diff("src/a.ts", null, 3);
    const shot: ViewerState = { kind: "shot", item: first, index: 0, side: "both" };
    expect(placeAt(inFile(thread), first, thread, line)).toEqual(item(first));
    expect(placeAt(PAGE, first, shot, line)).toEqual(item(first));
  });

  it("is the open item while the file's lines are loading or failed to, when the panel shows nothing", () => {
    expect(placeAt(inFile(diff("src/a.ts", first)), first, null, line)).toEqual(item(first));
    expect(placeAt(inFile(diff("src/a.ts")), null, null, line)).toBeNull();
  });

  it("is nothing on the overview with no file", () => {
    expect(placeAt(PAGE, null, null, line)).toBeNull();
    expect(placeAt(PAGE, null, diff("src/a.ts"), line)).toBeNull();
    expect(placeAt(inFile(diff("src/a.ts", null, 3)), null, diff("src/a.ts", null, 3), line)).toBeNull();
  });
});

describe("a file the user opened", () => {
  const before = diff("src/a.ts", first);
  const opened = { ...before, focusLine: 120, focusRequest: 7 } as ViewerState;
  const tab = tabKey(opened);

  it("is no place yet while the page still shows what it did, even the same file's own lines", () => {
    expect(arrival({ tab, from: before }, before, true)).toBe("later");
    expect(arrival({ tab, from: null }, null, false)).toBe("later");
  });

  it("is awaited while its lines are loading, and after it failed", () => {
    expect(arrival({ tab, from: before }, opened, false)).toBe("loading");
    expect(arrival({ tab }, opened, false)).toBe("loading");
  });

  it("is a place once its lines are shown, however late", () => {
    expect(arrival({ tab, from: before }, opened, true)).toBe("shown");
    expect(arrival({ tab }, before, true)).toBe("shown");
  });

  it("is given up once the panel shows something else or shuts", () => {
    expect(arrival({ tab }, diff("src/b.ts", second), true)).toBe("gone");
    expect(arrival({ tab, from: before }, null, false)).toBe("gone");
    expect(arrival({ tab }, { kind: "shot", item: first, index: 0, side: "both" }, true)).toBe("gone");
    expect(arrival({ tab }, diff("src/a.ts", null, 3), true)).toBe("gone");
  });
});

describe("going Back", () => {
  it("waits for the file it shows when the user's last move was in a file", () => {
    expect(backTo(undefined, inFile(diff("src/b.ts")), diff("src/a.ts", first))).toBe(tabKey(diff("src/a.ts")));
  });

  it("is to the item when the last move was to a page, or no file is shown", () => {
    expect(backTo(undefined, PAGE, diff("src/a.ts", first))).toBeNull();
    expect(backTo(undefined, null, diff("src/a.ts", first))).toBeNull();
    expect(backTo(undefined, inFile(diff("src/a.ts")), null)).toBeNull();
    expect(backTo(undefined, inFile(diff("src/a.ts")), { kind: "shot", item: first, index: 0, side: "both" })).toBeNull();
  });

  it("is to where the user was when they left the stop, if it says so, whatever they did since", () => {
    const a = tabKey(diff("src/a.ts"));
    expect(backTo({ tab: a, files: [] }, PAGE, diff("src/a.ts", first))).toBe(a);
    expect(backTo({ tab: a, files: [] }, null, null)).toBe(a);
    expect(backTo({ tab: null, files: [] }, inFile(diff("src/b.ts")), diff("src/a.ts", first))).toBeNull();
  });
});

describe("the file a Back stop is in", () => {
  const [a, b] = [diff("src/a.ts", first), diff("src/b.ts", first)];
  const mine = file("src/a.ts", 7, first);

  it("is the one the user opened, or the one of their last move", () => {
    expect(inTab({ tab: tabKey(b), from: a }, inFile(a), a, mine)).toBe(tabKey(b));
    expect(inTab(null, inFile(b), b, mine)).toBe(tabKey(b));
    expect(inTab(null, PAGE, a, mine)).toBeNull();
  });

  it("is the one the desktop was left in, when the review was opened again and the user hasn't moved", () => {
    expect(inTab(null, null, a, mine)).toBe(tabKey(a));
    expect(inTab(null, null, b, mine)).toBeNull();
    expect(inTab(null, null, diff("src/a.ts", first, 3), mine)).toBeNull();
    expect(inTab(null, null, a, item(first))).toBeNull();
    expect(inTab(null, null, null, mine)).toBeNull();
    expect(inTab(null, null, a, null)).toBeNull();
  });
});

describe("the offer to continue", () => {
  const opens = opensIn(review([first, second]));
  const none = null;
  const mine = position(DESKTOP, item(first), "2026-06-01T08:00:00.000Z");
  const phone = position(PHONE, item(second), "2026-06-01T08:30:00.000Z");

  it("is the newest position that isn't the desktop's own", () => {
    const tablet = position(TABLET, file("src/a.ts", 7), "2026-06-01T08:10:00.000Z");
    expect(offered([tablet, mine, phone], [item(first)], opens, none)).toEqual(phone);
    expect(offered([phone], [], opens, none)).toEqual(phone);
  });

  it("is none when the desktop read later", () => {
    expect(offered([{ ...mine, at: "2026-06-01T08:30:00.001Z" }, phone], [item(first)], opens, none)).toBeNull();
  });

  it("is none when the user is there already", () => {
    expect(offered([mine, phone], [item(second)], opens, none)).toBeNull();
    const there = position(PHONE, file("src/a.ts", 7, first), phone.at);
    expect(offered([mine, there], [file("src/a.ts", 7, first)], opens, none)).toBeNull();
    expect(offered([mine, there], [file("src/a.ts", 90, first)], opens, none)).toEqual(there);
    // The page shows an item and a file beside it, and either can be the place.
    expect(offered([mine, there], [item(first), file("src/a.ts", 7, first)], opens, none)).toBeNull();
    expect(offered([mine, phone], [item(second), file("src/a.ts", 7, second)], opens, none)).toBeNull();
    // A file that came with no item is the same lines beside any. One that came with another item is on another page.
    const alone = position(PHONE, file("src/a.ts", 7), phone.at);
    expect(offered([mine, alone], [item(first), file("src/a.ts", 7, first)], opens, none)).toBeNull();
    expect(offered([mine, alone], [item(first), file("src/a.ts", 8, first)], opens, none)).toEqual(alone);
    expect(offered([mine, there], [item(first), file("src/a.ts", 7)], opens, none)).toBeNull();
    expect(offered([mine, there], [item(second), file("src/a.ts", 7, second)], opens, none)).toEqual(there);
    // The start of a file has no line, and is where its first line is shown.
    expect(offered([mine, position(PHONE, file("src/a.ts", 1, first), phone.at)], [item(first), file("src/a.ts", null, first)], opens, none)).toBeNull();
  });

  it("is none when the place can no longer be opened", () => {
    expect(offered([mine, { ...phone, place: null }], [item(first)], opens, none)).toBeNull();
    expect(offered([mine, position(PHONE, item("i_gone" as ItemId), phone.at)], [item(first)], opens, none)).toBeNull();
    expect(offered([mine, position(PHONE, file("src/a.ts", 7, "i_gone" as ItemId), phone.at)], [item(first)], opens, none)).toBeNull();
    // A settled review shows no files.
    expect(offered([mine, position(PHONE, file("src/a.ts", 7), phone.at)], [item(first)], opensIn(review([first], [], "2026-05-01T00:00:00.000Z")), none)).toBeNull();
    expect(offered([mine, phone], [item(first)], opensIn(null), none)).toBeNull();
  });

  it("allows a file outside the comparison", () => {
    const shared = position(PHONE, file("docs/guide.md", 12), phone.at);
    expect(offered([mine, shared], [item(first)], opens, none)).toEqual(shared);
  });

  it("is none once dismissed, until the same device reads somewhere later", () => {
    const dismissed = offerKey(phone);
    expect(offered([mine, phone], [item(first)], opens, dismissed)).toBeNull();
    const later = position(PHONE, item(second), "2026-06-01T08:45:00.000Z");
    expect(offered([mine, later], [item(first)], opens, dismissed)).toEqual(later);
  });

  it("never falls back to an older position when the newest isn't offered", () => {
    const tablet = position(TABLET, file("src/a.ts", 7), "2026-06-01T08:10:00.000Z");
    expect(offered([mine, tablet, phone], [item(first)], opens, offerKey(phone))).toBeNull();
    expect(offered([mine, tablet, { ...phone, place: null }], [item(first)], opens, none)).toBeNull();
    expect(offered([mine, tablet, phone], [item(second)], opens, none)).toBeNull();
  });
});

describe("the positions as last heard", () => {
  function reading() {
    const waiting: ((result: Result<ReadingPosition[]>) => void)[] = [];
    const heard: (readonly ReadingPosition[])[] = [];
    const read = vi.fn(() => new Promise<Result<ReadingPosition[]>>((resolve) => waiting.push(resolve)));
    const list = new PositionList(read, (positions) => heard.push(positions));
    const answer = async (result: Result<ReadingPosition[]>) => {
      waiting.shift()!(result);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { list, read, heard, answer };
  }
  const early = [position(PHONE, item(first), "2026-06-01T08:00:00.000Z")];
  const late = [position(PHONE, item(second), "2026-06-01T08:30:00.000Z")];

  it("are read one at a time, with at most one more read waiting", async () => {
    const { list, read, heard, answer } = reading();
    list.refresh();
    list.refresh();
    list.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    await answer(ok(early));
    expect(read).toHaveBeenCalledTimes(2);
    await answer(ok(late));
    expect(read).toHaveBeenCalledTimes(2);
    expect(heard).toEqual([early, late]);
  });

  it("stay as they were when a read fails, and the next read is still made", async () => {
    const { list, read, heard, answer } = reading();
    list.refresh();
    await answer(ok(early));
    list.refresh();
    await answer(failed);
    expect(heard).toEqual([early]);
    list.refresh();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("take the answer to the desktop's own write, and not a read that was asked before it and answered after", async () => {
    const { list, heard, answer } = reading();
    list.refresh();
    expect(await list.answer(Promise.resolve(ok(late)))).toBe(true);
    await answer(ok(early));
    expect(heard).toEqual([late]);
  });

  it("say that a write failed, whether it was refused or never answered", async () => {
    const { list, heard } = reading();
    expect(await list.answer(Promise.resolve(failed))).toBe(false);
    expect(await list.answer(Promise.reject(new Error("offline")))).toBe(false);
    expect(heard).toEqual([]);
  });

  it("ask nothing of a client that can't read them", () => {
    const heard = vi.fn();
    new PositionList(undefined, heard).refresh();
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("the number the desktop gives each write of its place", () => {
  const mine = (order?: number): ReadingPosition => ({ ...position(DESKTOP, item(first), "2026-03-01T10:00:00.000Z"), mine: true, ...(order !== undefined && { order }) });

  it("is the clock, and still rises when the clock stands still or goes back", () => {
    vi.setSystemTime(5000);
    const order = new MoveOrder();
    expect([order.next(), order.next()]).toEqual([5000, 5001]);
    vi.setSystemTime(4000);
    expect(order.next()).toBe(5002);
    vi.setSystemTime(9000);
    expect(order.next()).toBe(9000);
  });

  it("goes on above the page before it after a reload, with nothing remembered", () => {
    vi.setSystemTime(5000);
    const before = new MoveOrder();
    const sent = [before.next(), before.next(), before.next()];
    vi.setSystemTime(5400);
    expect(new MoveOrder().next()).toBeGreaterThan(Math.max(...sent));
  });

  it("goes on from the number the host holds when that is the higher one, as after the clock was set back", () => {
    // The page before sent up to 90000. The clock has gone back since, and this page has read the positions.
    vi.setSystemTime(5000);
    const order = new MoveOrder();
    order.heard([position(PHONE, item(second), "2026-03-01T10:00:01.000Z"), mine(90_000)]);
    expect([order.next(), order.next()]).toEqual([90_001, 90_002]);
    // A lower number in a late answer, a position with no number and another client's position take nothing back.
    order.heard([mine(70_000)]);
    order.heard([mine()]);
    order.heard([{ ...position(PHONE, item(second), "2026-03-01T10:00:01.000Z"), order: 500_000 } as ReadingPosition]);
    expect(order.next()).toBe(90_003);
  });

  it("is passed over once when a write goes out before the host's number was heard, and the answer puts the next one right", () => {
    vi.setSystemTime(5000);
    const order = new MoveOrder();
    const sent = order.next();
    expect(sent).toBe(5000);
    // The host held 90000 and took nothing. Its answer lists the desktop's position with that number.
    order.heard([mine(90_000)]);
    expect(order.next()).toBe(90_001);
  });
});

describe("continuing from a place", () => {
  const shown = diff("src/a.ts", first);
  const at: Route = { page: { kind: "item", item: first }, tabs: openTab(NO_TABS, shown), back: [] };
  const left: Left = { tab: tabKey(shown), files: [["focus:" + tabKey(shown), [7, 20]]] };
  const open = review([first, second], ["src/a.ts", "src/b.ts"]);

  it("opens the item and leaves a Back stop at the page, tabs and scroll the user was at", () => {
    const next = continued(at, item(second), open, left, 340);
    expect(next.page).toEqual({ kind: "item", item: second });
    expect(next.back).toEqual([{ page: at.page, tabs: at.tabs, top: 340, left }]);
    expect(previous(next)).toMatchObject({ page: at.page, tabs: at.tabs, restored: { top: 340, left }, back: [] });
  });

  it("opens the file at its line through a citation, with its item behind it", () => {
    const next = continued(at, file("src/b.ts", 120, second), open, left, 0);
    expect(next.page).toEqual({ kind: "item", item: second });
    expect(shownTab(next.tabs)).toMatchObject({ kind: "diff", path: "src/b.ts", thread: null, item: second, focusLine: 120, focusRequest: Date.now() });
    expect(next.tabs.open).toHaveLength(2);
    expect(previous(next).tabs).toBe(at.tabs);
  });

  it("leaves a Back stop when only the line changes", () => {
    const next = continued(at, file("src/a.ts", 300, first), open, left, 12);
    expect(next.page).toEqual(at.page);
    expect(next.tabs.open).toHaveLength(1);
    expect(shownTab(next.tabs)).toMatchObject({ path: "src/a.ts", focusLine: 300 });
    expect(next.back).toEqual([{ page: at.page, tabs: at.tabs, top: 12, left }]);
  });

  it("keeps where the files of the newest stops stood, as far as the saved layout has room for them", () => {
    const large: Left = { tab: tabKey(shown), files: [["focus:" + "a".repeat(30_000), [7, 20]]] };
    let next = at;
    for (let n = 0; n < 60; n++) next = continued(next, item(n % 2 ? first : second), open, large, n);
    expect(next.back).toHaveLength(50);
    expect(next.back.map((stop) => stop.left)).toEqual([...Array(44).fill(undefined), ...Array(6).fill(large)]);
    expect(JSON.stringify(next).length).toBeLessThan(250_000);
  });

  it("adds nothing to stops whose open tabs fill the layout by themselves, and counts what is written and not its characters", () => {
    // In UTF-8 each of these is three bytes.
    const wide = (tabs: number): Route => ({ ...at, tabs: { active: 0, open: Array.from({ length: tabs }, (_, n) => diff("字".repeat(50) + n)) } });
    const filled = (tabs: number) => {
      let next = wide(tabs);
      for (let n = 0; n < 50; n++) next = continued(next, item(n % 2 ? first : second), open, left, n);
      return next.back;
    };
    expect(filled(20).every((stop) => stop.left === left)).toBe(true);
    expect(filled(200).some((stop) => stop.left)).toBe(false);
    expect(new TextEncoder().encode(JSON.stringify(filled(200))).length).toBeGreaterThan(1_500_000);
    expect(JSON.stringify(filled(200)).length).toBeLessThan(1_500_000);
  });

  it("takes places off old stops when ordinary visits fill the layout after them", () => {
    let next = at;
    for (let n = 0; n < 16; n++) next = continued(next, item(n % 2 ? first : second), open, left, n);
    expect(next.back.every((stop) => stop.left === left)).toBe(true);
    const wide: Route = { ...next, tabs: { active: 0, open: Array.from({ length: 400 }, (_, n) => diff("src/" + "a".repeat(150) + n)) } };
    next = wide;
    for (let n = 0; n < 34; n++) next = visit(next, { kind: "item", item: n % 2 ? first : second });
    expect(next.back).toHaveLength(50);
    expect(new TextEncoder().encode(JSON.stringify(next.back)).length).toBeGreaterThan(1_500_000);
    expect(next.back.some((stop) => stop.left)).toBe(false);
  });

  it("stays on the page for a file with no item, and opens a file with no line at its start", () => {
    const next = continued(at, file("src/b.ts"), open, left);
    expect(next.page).toEqual(at.page);
    expect(shownTab(next.tabs)).toMatchObject({ path: "src/b.ts", item: null, focusLine: 1 });
  });

  it("opens a file outside the comparison as shared source, which follows no item", () => {
    const next = continued(at, file("docs/guide.md", 12, second), open, left);
    expect(next.page).toEqual({ kind: "item", item: second });
    expect(shownTab(next.tabs)).toMatchObject({ path: "docs/guide.md", item: null, focusLine: 12 });
  });
});

describe("the strip that offers to continue", () => {
  const items = [{ id: first, title: "Retry `fetch` **sooner**" }] as ItemListing[];
  const render = (offer: Offer, onContinue = vi.fn(), onDismiss = vi.fn()) =>
    renderToStaticMarkup(createElement(ContinueFrom, { offer, items, onContinue, onDismiss }));

  it("names an item by its title in plain words, and the device to continue from", () => {
    const html = render(position(PHONE, item(first), "2026-06-01T08:30:00.000Z") as Offer);
    expect(html).toMatch(/^<div role="status" data-continue-from="phone"/);
    expect(html).toContain("Retry fetch sooner");
    expect(html).toMatch(/<button[^>]*data-continue[^>]*>Continue from iPhone<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-label="Dismiss the place from iPhone"/);
    expect(html).not.toContain("autofocus");
  });

  it("names a file by its name and line, and by its name alone at its start", () => {
    const html = render(position(TABLET, file("src/server/eventStream.ts", 120), "2026-06-01T08:30:00.000Z") as Offer);
    expect(html).toContain("data-source-name");
    expect(html).toContain("eventStream.ts");
    expect(html).toContain(":120");
    expect(html).not.toContain("src/server/");
    expect(html).toContain("Continue from another device");
    expect(render(position(PHONE, file("src/server/eventStream.ts"), "2026-06-01T08:30:00.000Z") as Offer)).not.toMatch(/:\d/);
  });

  it("does nothing by being shown", () => {
    const onContinue = vi.fn();
    const onDismiss = vi.fn();
    render(position(PHONE, item(first), "2026-06-01T08:30:00.000Z") as Offer, onContinue, onDismiss);
    expect(onContinue).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("the line being read in a file", () => {
  /** A file of rows `height` tall in a viewport 300 tall. Like a browser, it keeps a scroll offset to the pixel. */
  function fileBody({ rows = 200, height = 20, controls = 0, lead = 0 }: { rows?: number; height?: number; controls?: number; lead?: number } = {}) {
    let top = 0;
    const body = {
      clientHeight: 300,
      get scrollTop() { return top; },
      set scrollTop(value: number) { top = Math.round(Math.min(Math.max(0, value), lead + rows * height - 300)); },
      getBoundingClientRect: () => ({ top: 50, bottom: 350 }),
      querySelector: () => (controls ? { offsetHeight: controls } : null),
      querySelectorAll: () => lines,
    };
    const lines = Array.from({ length: rows }, (_, i) => ({
      dataset: { new: String(i + 1) },
      getBoundingClientRect: () => ({ top: 50 + lead + i * height - top, bottom: 50 + lead + (i + 1) * height - top }),
    }));
    const row = (line: number) => lines[line - 1] as unknown as HTMLElement;
    return { body: body as unknown as HTMLElement, row };
  }

  it.each([
    ["rows that meet at a whole pixel", {}],
    ["rows of a height that scrolling rounds", { height: 18.4 }],
    ["controls taller than a third of the viewport", { controls: 150 }],
  ])("is the line that was revealed, with %s", (_, shape) => {
    const { body, row } = fileBody(shape);
    for (const line of [40, 41, 97, 150]) {
      reveal(body, row(line));
      expect(visibleLine(body)).toBe(line);
    }
  });

  it("stays where it is when the line read is revealed again", () => {
    const { body, row } = fileBody();
    body.scrollTop = 1234;
    const line = visibleLine(body)!;
    reveal(body, row(line));
    expect(Math.abs(body.scrollTop - 1234)).toBeLessThan(20);
    expect(visibleLine(body)).toBe(line);
  });

  it("is none when no row is in view", () => {
    // The rows begin below the viewport, under a long note about the file.
    expect(visibleLine(fileBody({ lead: 900 }).body)).toBeUndefined();
    // The last row ends above where reading is.
    expect(visibleLine(fileBody({ rows: 2 }).body)).toBeUndefined();
    expect(visibleLine(fileBody({ rows: 0 }).body)).toBeUndefined();
    expect(visibleLine(null)).toBeUndefined();
  });
});

describe("a file's saved places", () => {
  // The panel's keys: a scroll for each layout, the panned window, the layout chosen, and the citation last shown.
  const scroll = (path: string, thread: number | null = null, mode = "unified") => JSON.stringify(["r_1", path, thread, "base..tip", undefined, mode]);
  const mode = (path: string) => "mode:" + JSON.stringify(["r_1", path, null, "base..tip", undefined]);
  const focus = (path: string, thread: number | null = null) => "focus:" + tabKey(diff(path, null, thread));

  it("go back as they were after a visit elsewhere in the file, and other files keep theirs", () => {
    const [a, other] = [scroll("src/a.ts"), scroll("src/b.ts", null, "file")];
    const positions = { current: new Map<string, [number, number]>([
      [a, [840, 3]], [a + ":window", [12, 0]], [mode("src/a.ts"), [1, 0]], [focus("src/a.ts"), [7, 20]], [other, [100, 1]], ["layout", [1, 0]],
    ]) };
    const before = fileMemory(positions, "src/a.ts", "base..tip");
    expect(before.map(([key]) => key)).toEqual([a, a + ":window", mode("src/a.ts"), focus("src/a.ts")]);

    positions.current.set(a, [60, 0]).set(mode("src/a.ts"), [0, 0]).set(focus("src/a.ts"), [99, 300]).set(other, [555, 4]).set("layout", [2, 0]);
    restoreFile(positions, before);
    expect(positions.current.get(a)).toEqual([840, 3]);
    expect(positions.current.get(mode("src/a.ts"))).toEqual([1, 0]);
    expect(positions.current.get(focus("src/a.ts"))).toEqual([7, 20]);
    expect(positions.current.get(other)).toEqual([555, 4]);
    expect(positions.current.get("layout")).toEqual([2, 0]);
  });

  it("are those of that path as it is compared now: not of a file whose path ends with it, other commits, a thread's diff of it, or a screenshot", () => {
    const others = [
      scroll("lib/a.ts"), scroll("lib/a.ts") + ":window", mode("lib/a.ts"), focus("lib/a.ts"), scroll("a.tsx"), mode("a.tsx"),
      scroll("a.ts", 3), focus("a.ts", 3), scroll("a.ts").replace("base..tip", "base..old"), mode("a.ts").replace("base..tip", "base..old"), JSON.stringify(["r_1", "shot:a.ts:0", "both", "fit"]), "layout", "a.ts",
    ];
    const own = [scroll("a.ts"), scroll("a.ts", null, "plain") + ":window", mode("a.ts"), focus("a.ts")];
    const positions = { current: new Map<string, [number, number]>([...others, ...own].map((key) => [key, [1, 1]])) };
    expect(fileMemory(positions, "a.ts", "base..tip").map(([key]) => key)).toEqual(own);
  });
});
