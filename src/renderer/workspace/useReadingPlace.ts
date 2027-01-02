import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { samePlace, type ReadingPlace, type ReadingPosition } from "../../core/sync/place";
import type { ItemId, ReviewId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { comparedCommits, fileMemory, restoreFile, visibleLine, type Positions } from "../inspection/position";
import type { Target } from "../navigation/notifications";
import type { Left, Route } from "../navigation/state";
import type { ReviewMemory } from "../navigation/storage";
import { isElement, listen } from "../panes/windows";
import type { ViewerState } from "../Viewer";
import { tabKey } from "../viewerTabs";
import { arrival, backTo, FileScrolls, inTab, MoveOrder, offered, offerKey, opensIn, PAGE, placeAt, PlaceWriter, PositionList, type Awaited, type Move, type Offer } from "./readingPlace";

/** The file's lines in the panel, once it shows them: not while its diff is loading, when that failed, or while its editor stands in their place. */
function shownFile(pane: HTMLElement): HTMLElement | null {
  const body = pane.querySelector<HTMLElement>("[data-viewer-body]");
  return body !== null && !Array.from(body.children).some((part) => part.matches("[data-diff-loading], [data-diff-failed], [data-working-copy]")) ? body : null;
}

/** Whether the file's editor stands in the place of its lines. */
const editing = (pane: HTMLElement): boolean => pane.querySelector("[data-viewer-body] > [data-working-copy]") !== null;

/** The line being read. A file that hasn't scrolled is at its start, which is null. Undefined where none of its lines is in view, as inside a long deletion. */
const lineRead = (body: HTMLElement): number | null | undefined => (body.scrollTop > 0 ? visibleLine(body) : null);

/**
 * Keeps where the desktop is reading for the user's other devices, and offers the newest place of another one.
 *
 * A place is written after a move, and a move is something the user did: the open item changed, they went Back, they
 * scrolled in a file, or they opened a file or chose its tab, which the workspace reports through `opened`. A file is
 * where they are only once the panel shows it, so opening one becomes a move when its lines arrive, however long that
 * takes, and never if it fails. What the page does by itself is no move: the route it restores when the review opens,
 * tabs that follow an item, a scroll put back. A position is no words the user would lose, so nothing here asks before
 * the app closes. A position that arrives changes the offer and nothing else.
 */
export function useReadingPlace({ api, reviewId, review, memory, positionsTurn, itemId, viewer, jump, pane, files, restored }: {
  api: Api;
  reviewId: ReviewId;
  review: ReviewView | null;
  memory: ReviewMemory;
  positionsTurn: number;
  itemId: ItemId | null;
  /** The tab the panel shows. */
  viewer: ViewerState | null;
  jump: Target | undefined;
  /** What holds the file panel, in whichever window. */
  pane: HTMLElement;
  files: Positions;
  /** The Back stop the route last returned to. */
  restored: Route["restored"];
}) {
  const [positions, setPositions] = useState<readonly ReadingPosition[]>([]);
  const [scrolls] = useState(() => new FileScrolls());
  const shown = useRef({ itemId, viewer });
  const move = useRef<Move | null>(null);
  const writer = useRef<PlaceWriter | null>(null);
  const list = useRef<PositionList | null>(null);

  const after = useCallback((move: Move | null) => {
    const body = shownFile(pane);
    return placeAt(move, shown.current.itemId, body ? shown.current.viewer : null, () => (body && lineRead(body)) ?? null);
  }, [pane]);
  const here = useCallback(() => after(move.current), [after]);

  useLayoutEffect(() => {
    const { positions: read, savePosition: save } = api;
    // Each write carries the number of its move. The answers say which number the host holds, for the next one.
    const order = new MoveOrder();
    const heard = new PositionList(read && (() => read(reviewId)), (positions) => {
      order.heard(positions);
      setPositions(positions);
    });
    const written = new PlaceWriter(here, (place) => save && heard.answer(save(reviewId, { ...place, order: order.next() })));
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

  // A file the user opened, until the panel shows it. Its lines can come long after, so the panel is watched for them.
  const awaited = useRef<Awaited | null>(null);
  const watch = useRef<MutationObserver | null>(null);
  const forget = useCallback(() => {
    awaited.current = null;
    watch.current?.disconnect();
    watch.current = null;
  }, []);
  const arrive = useCallback(() => {
    const waiting = awaited.current;
    if (waiting === null) return;
    const state = arrival(waiting, shown.current.viewer, shownFile(pane) !== null);
    if (state === "later") return;
    if (state === "loading") {
      awaited.current = { tab: waiting.tab };
      if (watch.current === null) {
        watch.current = new MutationObserver(arrive);
        watch.current.observe(pane, { childList: true, subtree: true });
      }
      return;
    }
    forget();
    if (state === "shown") moved({ kind: "file", tab: waiting.tab });
  }, [pane, moved, forget]);
  useLayoutEffect(() => forget, [forget]);

  /** The user opened this in the panel, chose its tab, or stepped to it. Nothing means they shut the panel. */
  const opened = useCallback((state: ViewerState | null) => {
    forget();
    if (state?.kind !== "diff") return moved(PAGE);
    const tab = tabKey(state);
    const { viewer } = shown.current;
    // Until the page draws what was opened, the panel still holds the last file's lines.
    awaited.current = state === viewer ? { tab } : { tab, from: viewer };
    writer.current?.waits();
    arrive();
  }, [moved, forget, arrive]);

  // A link or a notification the user clicked brought them here, to the item the review opens at too.
  const followed = useRef<Target | undefined>(undefined);
  useLayoutEffect(() => {
    if (!jump || jump === followed.current) return;
    followed.current = jump;
    moved(PAGE);
  }, [jump, moved]);
  // Continuing in a file the panel has open moves it there, and Back has to put it where it was. The panel reads a
  // file's saved places as it draws, so they go back before it does, and `restores` has it draw a file it already shows.
  const last = useRef({ itemId, restored });
  const restores = useRef(0);
  if (restored?.left && restored !== last.current.restored) {
    restoreFile(files, restored.left.files);
    restores.current++;
  }
  // The item the review opens at is where the route was left, so only a change from it is a move. Back is one even to
  // the same item: it puts back the file and the line the user left.
  useLayoutEffect(() => {
    shown.current = { itemId, viewer };
    const before = last.current;
    last.current = { itemId, restored };
    if (restored !== undefined && restored !== before.restored) {
      const tab = backTo(restored.left, move.current, viewer);
      forget();
      if (tab !== null) awaited.current = { tab };
      moved(PAGE);
    } else if (itemId !== before.itemId) {
      // A file opened in the same step as the item is still to come. One the page drew before this was left behind.
      if (awaited.current !== null && !("from" in awaited.current)) forget();
      moved(PAGE);
    }
    arrive();
  }, [itemId, viewer, restored, moved, forget, arrive]);

  useEffect(() => {
    const tab = () => {
      const { viewer } = shown.current;
      return viewer?.kind === "diff" && shownFile(pane) !== null ? tabKey(viewer) : null;
    };
    // Once the user acts in the editor, a file that was opened behind it, or that Back returned to, is no longer awaited:
    // its lines come when they close the editor, which is no move. A file they open closes the editor by itself.
    const away = () => {
      scrolls.away();
      if (editing(pane)) forget();
    };
    // The panel's buttons and keys step through the file from outside its lines.
    const act = (event: Event) => {
      const key = tab();
      if (key === null) return away();
      scrolls.acted(key);
      // The editor takes the place of the lines, so a place that is due is written from them before it opens.
      if (event.type === "click" && isElement(event.target) && event.target.closest("[data-edit-source]")) writer.current?.flush();
    };
    // Only a press on the file itself can be holding its scrollbar.
    const press = (event: Event) => {
      const key = tab();
      if (key === null) return away();
      if (isElement(event.target) && event.target.closest("[data-viewer-body]") !== null) scrolls.pressed(key);
      else scrolls.acted(key);
    };
    const release = () => scrolls.released();
    // The end of a scrollbar's drag isn't always heard. A pointer that moves with no button down has let go.
    const idle = (event: PointerEvent) => { if (event.buttons === 0) release(); };
    const scroll = (event: Event) => {
      const key = tab();
      if (key !== null && isElement(event.target) && event.target.matches("[data-viewer-body]") && scrolls.scrolled(key)) moved({ kind: "file", tab: key });
    };
    const quiet = { capture: true, passive: true };
    const acts = ["wheel", "touchmove", "keydown", "click"];
    for (const type of acts) pane.addEventListener(type, act, quiet);
    pane.addEventListener("pointerdown", press, quiet);
    pane.addEventListener("pointermove", idle, quiet);
    pane.addEventListener("scroll", scroll, quiet);
    const stops = [listen("window", "pointerup", release, true), listen("window", "pointercancel", release, true)];
    return () => {
      for (const type of acts) pane.removeEventListener(type, act, quiet);
      pane.removeEventListener("pointerdown", press, quiet);
      pane.removeEventListener("pointermove", idle, quiet);
      pane.removeEventListener("scroll", scroll, quiet);
      stops.forEach((stop) => stop());
    };
  }, [pane, scrolls, moved, forget]);

  // What the page shows, whether the user moved there or it was restored: the open item, and the file in the panel. It
  // is read once the page has drawn it, and only while there is something to compare it with.
  const others = positions.some((position) => !position.mine);
  const [at, setAt] = useState<readonly ReadingPlace[]>([]);
  useLayoutEffect(() => {
    if (!others) return;
    const look = () => {
      const body = shownFile(pane);
      const read = viewer !== null && body !== null && lineRead(body) !== undefined;
      const places = [after(PAGE), read ? after({ kind: "file", tab: tabKey(viewer) }) : null].filter((place) => place !== null);
      setAt((old) => (old.length === places.length && old.every((place, n) => samePlace(place, places[n]!)) ? old : places));
    };
    look();
    if (viewer?.kind !== "diff" || shownFile(pane) !== null) return;
    // Its lines are still to come.
    const watch = new MutationObserver(() => {
      if (shownFile(pane) === null) return;
      watch.disconnect();
      look();
    });
    watch.observe(pane, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [others, positions, itemId, viewer, after, pane]);
  // The review's memory keeps the dismissal, so the same offer isn't made again when the review is next opened.
  const [dismissed, setDismissed] = useState(() => (typeof memory.fields.offerDismissed === "string" ? memory.fields.offerDismissed : null));
  const opens = useMemo(() => opensIn(review), [review]);
  const offer = useMemo(() => offered(positions, at, opens, dismissed), [positions, at, opens, dismissed]);
  const dismiss = useCallback((position: ReadingPosition) => {
    setDismissed(offerKey(position));
    memory.patch({ offerDismissed: offerKey(position) });
  }, [memory]);

  /**
   * The user continued from an offer. It is a move like any other, and the offer has done its work. Answers where they
   * were, for the Back stop.
   */
  const taken = useCallback((offer: Offer): Left => {
    const { place } = offer;
    const { viewer } = shown.current;
    const tab = inTab(awaited.current, move.current, viewer, positions.find((position) => position.mine)?.place ?? null);
    // The scroll of the file that is shown is kept, and that of the one they go to. Both can be moved before they come back.
    const paths = new Set([...(viewer?.kind === "diff" ? [viewer.path] : []), ...(place.kind === "file" ? [place.path] : [])]);
    const commits = review ? comparedCommits(review) : "none";
    const left: Left = { tab, files: [...paths].flatMap((path) => fileMemory(files, path, commits)) };
    dismiss(offer);
    if (place.kind === "file") opened({ kind: "diff", path: place.path, thread: null, item: null });
    else {
      forget();
      moved(PAGE);
    }
    return left;
  }, [dismiss, opened, moved, forget, files, positions, review]);

  return { offer, opened, dismiss, taken, restores: restores.current };
}
