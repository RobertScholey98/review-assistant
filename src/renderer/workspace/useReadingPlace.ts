import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { samePlace, type ReadingPlace, type ReadingPosition } from "../../core/sync/place";
import type { ItemId, ReviewId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { fileMemory, restoreFile, visibleLine, type FilePlaces, type Positions } from "../inspection/position";
import type { Target } from "../navigation/notifications";
import { isElement, listen } from "../panes/windows";
import type { ViewerState } from "../Viewer";
import { tabKey, type ViewerTabs } from "../viewerTabs";
import { FileScrolls, offered, offerKey, opensIn, PAGE, placeAt, PlaceWriter, PositionList, type Move, type Offer } from "./readingPlace";

/**
 * Keeps where the desktop is reading for the user's other devices, and offers the newest place of another one.
 *
 * A place is written after a move, and a move is something the user did: the open item changed, they opened a file or
 * chose its tab, which the workspace reports through `opened`, or they scrolled in it. What the page does by itself is
 * no move: the route it restores when the review opens, tabs that follow an item, a scroll put back. A position is no
 * words the user would lose, so nothing here asks before the app closes. A position that arrives changes the offer and
 * nothing else.
 */
export function useReadingPlace({ api, reviewId, review, positionsTurn, itemId, viewer, jump, pane, files, restored }: {
  api: Api;
  reviewId: ReviewId;
  review: ReviewView | null;
  positionsTurn: number;
  itemId: ItemId | null;
  /** The tab the panel shows. */
  viewer: ViewerState | null;
  jump: Target | undefined;
  /** What holds the file panel, in whichever window. */
  pane: HTMLElement;
  files: Positions;
  /** The tabs of the Back stop the route last returned to. */
  restored: ViewerTabs | undefined;
}) {
  const [positions, setPositions] = useState<readonly ReadingPosition[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [scrolls] = useState(() => new FileScrolls());
  const shown = useRef({ itemId, viewer });
  const move = useRef<Move | null>(null);
  const writer = useRef<PlaceWriter | null>(null);
  const list = useRef<PositionList | null>(null);

  const here = useCallback(() => placeAt(move.current, shown.current.itemId, shown.current.viewer, () => {
    const body = pane.querySelector<HTMLElement>("[data-viewer-body]");
    // A file that hasn't scrolled is at its start.
    return body && body.scrollTop > 0 ? visibleLine(body) ?? null : null;
  }), [pane]);

  useLayoutEffect(() => {
    const { positions: read, savePosition: save } = api;
    const heard = new PositionList(read && (() => read(reviewId)), setPositions);
    const written = new PlaceWriter(here, (place) => save ? heard.answer(save(reviewId, place)) : Promise.resolve(false));
    list.current = heard;
    writer.current = written;
    const flush = () => written.flush();
    const hidden = () => { if (document.hidden) flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      // Leaving the review writes what is waiting while the file is still on the page to read its line from.
      written.close();
      heard.close();
    };
  }, [api, reviewId, here]);
  useEffect(() => {
    list.current?.refresh();
  }, [api, reviewId, here, positionsTurn]);

  const moved = useCallback((next: Move) => {
    move.current = next;
    writer.current?.moved();
  }, []);
  // A link can open an item and a file in it in one step. The file is then where the user went, so the item's change
  // just after it is no move to the page.
  const withFile = useRef(false);
  /** The user opened this in the panel, chose its tab, or stepped to it. Nothing means they shut the panel. */
  const opened = useCallback((state: ViewerState | null) => {
    if (state?.kind !== "diff") return moved(PAGE);
    const tab = tabKey(state);
    // A file scrolls to its place once it has loaded, which is when its line can be read.
    scrolls.acted(tab);
    withFile.current = true;
    setTimeout(() => { withFile.current = false; });
    moved({ kind: "file", tab });
  }, [moved, scrolls]);

  // The item the review opens at is where the route was left, so only a change from it is a move.
  const item = useRef(itemId);
  useLayoutEffect(() => {
    shown.current = { itemId, viewer };
    if (item.current === itemId) return;
    item.current = itemId;
    moved(withFile.current && move.current ? move.current : PAGE);
  }, [itemId, viewer, moved]);
  // A link or a notification the user clicked brought them here, to the item the review opens at too.
  const followed = useRef<Target | undefined>(undefined);
  useEffect(() => {
    if (!jump || jump === followed.current) return;
    followed.current = jump;
    if (!withFile.current) moved(PAGE);
  }, [jump, moved]);

  useEffect(() => {
    const tab = () => {
      const { viewer } = shown.current;
      return viewer?.kind === "diff" ? tabKey(viewer) : null;
    };
    const inFile = (event: Event) => isElement(event.target) && event.target.closest("[data-viewer-body]") !== null;
    const act = (event: Event) => {
      const key = tab();
      if (key !== null && inFile(event)) scrolls.acted(key);
    };
    const press = (event: Event) => {
      const key = tab();
      if (key !== null && inFile(event)) scrolls.pressed(key);
    };
    const release = () => scrolls.released();
    // The end of a scrollbar's drag isn't always heard. A pointer that moves with no button down has let go.
    const idle = (event: PointerEvent) => { if (event.buttons === 0) release(); };
    const scroll = (event: Event) => {
      const key = tab();
      if (key !== null && isElement(event.target) && event.target.matches("[data-viewer-body]") && scrolls.scrolled(key)) moved({ kind: "file", tab: key });
    };
    const quiet = { capture: true, passive: true };
    pane.addEventListener("wheel", act, quiet);
    pane.addEventListener("touchmove", act, quiet);
    pane.addEventListener("keydown", act, quiet);
    pane.addEventListener("pointerdown", press, quiet);
    pane.addEventListener("pointermove", idle, quiet);
    pane.addEventListener("scroll", scroll, quiet);
    const stops = [listen("window", "pointerup", release, true), listen("window", "pointercancel", release, true)];
    return () => {
      pane.removeEventListener("wheel", act, quiet);
      pane.removeEventListener("touchmove", act, quiet);
      pane.removeEventListener("keydown", act, quiet);
      pane.removeEventListener("pointerdown", press, quiet);
      pane.removeEventListener("pointermove", idle, quiet);
      pane.removeEventListener("scroll", scroll, quiet);
      stops.forEach((stop) => stop());
    };
  }, [pane, scrolls, moved]);

  // Where the user is, read once the page shows it, and only while there is something to compare it with.
  const others = positions.some((position) => !position.mine);
  const [at, setAt] = useState<ReadingPlace | null>(null);
  useLayoutEffect(() => {
    if (!others) return;
    const next = here();
    setAt((old) => (samePlace(old, next) ? old : next));
  }, [others, positions, itemId, viewer, here]);
  const opens = useMemo(() => opensIn(review), [review]);
  const offer = useMemo(() => offered(positions, at, opens, dismissed), [positions, at, opens, dismissed]);
  const dismiss = useCallback((position: ReadingPosition) => setDismissed((old) => new Set(old).add(offerKey(position))), []);

  // Continuing in a file the panel has open moves it there, and Back has to put it where it was. The panel reads a
  // file's saved places as it draws, so they go back before it does.
  const detour = useRef<{ readonly tabs: ViewerTabs; readonly file: FilePlaces } | null>(null);
  if (detour.current !== null && restored === detour.current.tabs) restoreFile(files, detour.current.file);
  useLayoutEffect(() => {
    if (detour.current !== null && restored === detour.current.tabs) detour.current = null;
  }, [restored]);
  /** The user continued from an offer, with these tabs open. It is a move like any other, and the offer has done its work. */
  const taken = useCallback((offer: Offer, tabs: ViewerTabs) => {
    dismiss(offer);
    const { place } = offer;
    if (place.kind === "item") return moved(PAGE);
    detour.current = { tabs, file: fileMemory(files, place.path) };
    opened({ kind: "diff", path: place.path, thread: null, item: null });
  }, [dismiss, moved, opened, files]);

  return { offer, opened, dismiss, taken };
}
