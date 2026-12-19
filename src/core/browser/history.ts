import { guestMayOpen, isBrowserPartition, MAX_TABS } from "./browser";
import { leadsTo } from "./pageState";

/**
 * A tab's history on its way to another window, kept free of Electron so the tests share it. A page can't change window,
 * so its tab gets a new one, and the new one is given the history of the old. The history stays in the main process: the
 * app's page only ever holds a token for it, which works once, for a tab of the same project, and not for long unless the
 * pane is hidden.
 */

const RETURNING = "about:blank#returning-";
const TOKEN = /^about:blank#returning-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** The address a tab is made with when its history is to come back. The main process takes it off before anything loads. */
export const returningAddress = (token: string): string => RETURNING + token;
export const returningToken = (address: string): string | null => TOKEN.exec(address)?.[1] ?? null;

/** Longer than a window takes to open, and short enough that a history nobody came for is soon gone. */
export const KEPT_MS = 10_000;

type Entry = { readonly url: string; readonly title: string; readonly pageState?: string };
export type PageHistory<E> = { readonly entries: E[]; readonly index: number };
/** A history still with its page, read one entry at a time, since reading one at all is what costs. */
export type PagePast<E> = { readonly length: number; readonly index: number; at(index: number): E };

/**
 * The most that is read of the histories that leave together, in characters. A page can put megabytes in every entry, and
 * each is copied out of Chromium while the whole app waits. A form's words are a few thousand.
 */
export const CARRIED = 8 * 1024 * 1024;
/** As many entries as Chromium keeps for a page. */
const MOST = 50;

/**
 * As much of a page's history as `room` allows, from the page it stands on outwards, and null when that page is one the
 * pane doesn't load. An address the pane doesn't load is left out. So is a page's state when it leads anywhere but to the
 * address it is listed under, or is too large: that page then comes back by its address alone. What is past the room is
 * left out whole, for it can't be read without its state.
 */
function carried<E extends Entry>({ length, index, at }: PagePast<E>, appOrigin: string, room: number): { history: PageHistory<E>; used: number } | null {
  if (!Number.isInteger(index) || index < 0 || index >= length) return null;
  const found = new Map<number, E>();
  let used = 0;
  for (let step = 0; step < 2 * length && found.size < MOST && used < room; step++) {
    const n = index + (step % 2 ? -(step + 1) / 2 : step / 2);
    if (n < 0 || n >= length) continue;
    const entry = at(n);
    const { pageState = "", ...bare } = entry;
    used += entry.url.length + entry.title.length + pageState.length;
    if (guestMayOpen(entry.url, appOrigin)) found.set(n, used <= room && leadsTo(pageState, entry.url) ? entry : bare as E);
    else if (n === index) return null;
  }
  const order = [...found.keys()].sort((a, b) => a - b);
  return { history: { entries: order.map((n) => found.get(n)!), index: order.indexOf(index) }, used };
}

/** Holds each history between the page that left and the one that takes its place. */
export function keepHistories<E extends Entry>(appOrigin: string) {
  const kept = new Map<string, { partition: string; history: PageHistory<E>; timer: ReturnType<typeof setTimeout> | undefined }>();
  const drop = (token: string) => {
    const one = kept.get(token);
    clearTimeout(one?.timer);
    kept.delete(token);
    return one;
  };
  const forget = (partition?: string): void => {
    for (const [token, one] of kept) if (partition === undefined || one.partition === partition) drop(token);
  };
  return {
    /**
     * Takes in the histories of the tabs that lose their pages together, and answers a token for each, or null where there
     * is nothing the pane would show. The room is shared out, so that no page can take another's. Whatever an earlier
     * leaving left unclaimed goes. Those of a `hidden` pane wait for as long as it is hidden.
     */
    keep(leaving: readonly ({ readonly partition: string; readonly past: PagePast<E> } | null)[], hidden = false): (string | null)[] {
      forget();
      let left = CARRIED;
      return leaving.slice(0, MAX_TABS).map((tab, n, { length }) => {
        const room = left / (length - n);
        const taken = tab && isBrowserPartition(tab.partition) ? carried(tab.past, appOrigin, room) : null;
        if (!tab || !taken) return null;
        left -= Math.min(taken.used, room);
        const token = crypto.randomUUID();
        kept.set(token, { partition: tab.partition, history: taken.history, timer: hidden ? undefined : setTimeout(() => drop(token), KEPT_MS) });
        return token;
      });
    },
    /** Gives a history up to the tab that has its token. Right or wrong, a token is good for one try. */
    claim(token: string, partition: string): PageHistory<E> | null {
      const one = drop(token);
      return one?.partition === partition ? one.history : null;
    },
    /** Forgets every history, or a project's. */
    forget,
  };
}
