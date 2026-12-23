import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ItemId, ItemListing, ItemView, ReviewId } from "../../core/types";
import type { Api } from "../api";
import type { ContentsGroup } from "../contents";
import { itemId, record } from "../navigation/state";
import { TrackedMap } from "../navigation/TrackedMap";
import type { ReviewMemory } from "../navigation/storage";
import { adrift, focused } from "../panes/windows";
import { automaticLayout, choiceOf, neighbours, type Choice } from "./reading";

export function useChapter(memory: ReviewMemory, group: ContentsGroup | undefined) {
  const [layouts, setLayouts] = useState(() => record(memory.fields.chapterLayouts));
  const choice = choiceOf(group && layouts[group.key]);
  const automatic = automaticLayout(group?.items ?? []);
  const layout = choice === "auto" ? automatic : choice;
  const select = (mode: Choice) => {
    if (!group) return;
    const chapterLayouts = { ...layouts, [group.key]: mode };
    memory.patch({ chapterLayouts });
    setLayouts(chapterLayouts);
  };
  return { choice, layout, automatic, select };
}

type Loaded = { version: string; item?: ItemView; error?: string };

/** Prefetching never marks an item as read. Only the workspace's active route can do that. */
export function useItemWindow(api: Api, review: ReviewId, listing: ItemListing | undefined, continuous: ContentsGroup | undefined,
  revision: number, turn: number) {
  const rows = useMemo(() => continuous ? neighbours(continuous, listing?.id ?? null) : listing ? [listing] : [], [continuous, listing]);
  const [loaded, setLoaded] = useState(new Map<ItemId, Loaded>());
  const requests = useRef(new Map<ItemId, { version: string }>());
  useEffect(() => {
    const live = new Set(rows.map(row => row.id));
    for (const id of requests.current.keys()) if (!live.has(id)) requests.current.delete(id);
    if ([...loaded.keys()].some(id => !live.has(id))) setLoaded(before => new Map([...before].filter(([id]) => live.has(id))));
    for (const row of rows) {
      const { id } = row;
      const version = JSON.stringify([revision, turn, row.decisionToken, row.updatedAt, row.status, row.freshness, row.approval.state]);
      if (loaded.get(id)?.version === version) {
        requests.current.delete(id);
        continue;
      }
      if (requests.current.get(id)?.version === version) continue;
      const request = { version };
      requests.current.set(id, request);
      void api.item(review, id).then(result => {
        if (requests.current.get(id) !== request) return;
        setLoaded(before => new Map(before).set(id, result.ok ? { version, item: result.data } :
          { version, item: before.get(id)?.item, error: result.error.message }));
      });
    }
  }, [api, review, rows, revision, turn, loaded]);
  useEffect(() => () => requests.current.clear(), []);
  const active = listing && loaded.get(listing.id);
  return { rows, loaded, item: active?.item ?? null, itemError: active?.error ?? null };
}

export const activeArticle = (pane: HTMLElement | null) => pane?.querySelector<HTMLElement>('[data-chapter-active="true"]') ?? null;

/** A detour put back the exact passage after the normal route restoration. */
export const PASSAGE_RESTORED = "passage-restored";

export function canApprove(pane: HTMLElement | null, id: ItemId) {
  const article = activeArticle(pane);
  if (!pane || !article || article.dataset.chapterItem !== id) return false;
  const rect = article.getBoundingClientRect();
  const frame = pane.getBoundingClientRect();
  const visible = Math.min(rect.bottom, frame.bottom) - Math.max(rect.top, frame.top);
  return visible > 0 && visible >= Math.min(frame.height / 2, rect.height / 2);
}

/** Restore relative to the item, not the height of earlier items. A change of
 * active item from scrolling replaces the route and keeps the same passage
 * visible when earlier neighbours are mounted or evicted. */
export function useFlowPosition(memory: ReviewMemory, scroller: RefObject<HTMLDivElement | null>, id: ItemId | null,
  activate: (id: ItemId) => void, inspecting: boolean) {
  const [places] = useState(() => {
    const places = new TrackedMap<ItemId, number>();
    places.limit = 256;
    const saved = memory.fields.chapterPlaces;
    if (Array.isArray(saved)) for (const row of saved) {
      const item = Array.isArray(row) && itemId(row[0]);
      if (item && Number.isFinite(row[1])) places.set(item, row[1]);
    }
    places.changed = () => memory.patch({ chapterPlaces: [...places] });
    return places;
  });
  const scrollingTo = useRef<ItemId | null>(null);
  const select = useCallback((article: HTMLElement, item: ItemId) => {
    const pane = scroller.current;
    if (!pane || !id) return;
    places.set(item, pane.getBoundingClientRect().top - article.getBoundingClientRect().top);
    if (item !== id) {
      scrollingTo.current = item;
      activate(item);
    }
  }, [places, scroller, id, activate]);
  // Only route changes can move focus here. Panel dismissal restores its
  // own trigger after this hook has put the article back in place.
  useLayoutEffect(() => {
    if (!id || scrollingTo.current === id) return;
    const pane = scroller.current;
    if (pane && (adrift(pane) || focused(pane)?.matches("[data-item-row]:not([aria-current])"))) {
      pane.focus({ preventScroll: true });
    }
  }, [id, scroller]);
  useLayoutEffect(() => {
    const pane = scroller.current;
    const article = activeArticle(pane);
    if (!pane || !id || !article) return;
    let manual = scrollingTo.current === id;
    scrollingTo.current = null;
    // On a panel transition, re-anchor before a scroll event from the
    // reflow can switch the active item to its taller neighbour. A pending
    // scroll event can also belong to the previous route.
    let programmatic: number | null = pane.scrollTop;
    const entries = [...pane.querySelectorAll<HTMLElement>("[data-chapter-item]")];
    const last = entries.at(-1);
    const column = last?.parentElement;
    const restore = () => {
      // Short chapters may fit entirely in the viewport. Leave room after
      // the last item so every heading can reach the reading position.
      // Keep this space outside the article used for the approval guard.
      if (last && column) column.style.paddingBottom = Math.max(32, pane.clientHeight - last.offsetHeight) + "px";
      const saved = places.get(id) ?? -12;
      // A selection from the bottom of the viewport needn't be the new
      // reading position the next time the user steps to this item.
      const within = manual || (saved > -pane.clientHeight / 2 && saved < article.offsetHeight - 12) ? saved : -12;
      const delta = article.getBoundingClientRect().top - pane.getBoundingClientRect().top + within;
      if (Math.abs(delta) < 1) return;
      pane.scrollTop += delta;
      programmatic = pane.scrollTop;
    };
    restore();
    const resize = new ResizeObserver(restore);
    resize.observe(pane);
    for (const el of entries) resize.observe(el);
    const returned = () => {
      // A neighbour can still be loading. Keep the returned offset even
      // when the active article starts near the bottom of the viewport.
      manual = true;
      programmatic = pane.scrollTop;
      select(article, id);
    };
    const onScroll = () => {
      const restoring = pane.scrollTop === programmatic;
      programmatic = null;
      if (restoring) return;
      const frame = pane.getBoundingClientRect();
      // Several short items can share the screen. Follow the first readable
      // heading instead of skipping to the middle item on the first wheel tick.
      const line = frame.top + Math.min(100, frame.height / 4);
      const box = focused(pane);
      const rect = box?.matches("input,textarea,[contenteditable=true]") ? box.getBoundingClientRect() : null;
      const typing = rect && rect.top < frame.bottom && rect.bottom > frame.top && article.contains(box);
      const visible = typing ? article : entries.find(el => el.getBoundingClientRect().bottom > line);
      const target = itemId(visible?.dataset.chapterItem);
      if (visible && target && visible.querySelector("[data-item-page]")) select(visible, target);
    };
    pane.addEventListener(PASSAGE_RESTORED, returned);
    pane.addEventListener("scroll", onScroll);
    return () => {
      pane.removeEventListener(PASSAGE_RESTORED, returned);
      pane.removeEventListener("scroll", onScroll);
      resize.disconnect();
      column?.style.removeProperty("padding-bottom");
    };
  }, [places, scroller, id, select, inspecting]);
  return select;
}
