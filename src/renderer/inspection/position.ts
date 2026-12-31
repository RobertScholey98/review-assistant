import { useLayoutEffect, type RefObject } from "react";
import type { ReviewView } from "../../core/types";
import { tabKey } from "../viewerTabs";

export type Positions = RefObject<Map<string, [number, number]>>;

/** How far down the code viewport a revealed row stands, which is also where reading is taken to be. Sticky controls can wrap to several lines in a narrow pane. */
function readingOffset(body: HTMLElement) {
  const controls = body.querySelector<HTMLElement>("[data-inspection-controls]");
  return Math.max((controls?.offsetHeight ?? 0) + 8, body.clientHeight / 3);
}

/** Move only the code viewport. */
export function reveal(body: HTMLElement, target: HTMLElement) {
  const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  body.scrollTop = Math.max(0, top - readingOffset(body));
}

/** An explicit jump also returns to the start of a horizontally panned line. */
export function revealBlock(root: HTMLElement, index: number) {
  const body = root.closest<HTMLElement>("[data-viewer-body]");
  const target = root.querySelector<HTMLElement>(`[data-block="${index}"]`);
  if (!body || !target) return;
  body.scrollLeft = 0;
  reveal(body, target);
  target.querySelector("button")?.focus({ preventScroll: true });
}

/** Save the horizontal pan and rendered window separately so older [top, block] positions still work. */
export function savePosition(positions: Positions, key: string, body: HTMLElement, index: number, anchor: number) {
  const save = (name: string, x: number, y: number) => {
    const old = positions.current.get(name);
    if (old?.[0] !== x || old[1] !== y) positions.current.set(name, [x, y]);
  };
  save(key, Math.max(body.scrollTop, 0), index);
  const windowKey = key + ":window";
  if (anchor || body.scrollLeft || positions.current.has(windowKey)) save(windowKey, Math.max(body.scrollLeft, 0), anchor);
}

/**
 * The line being read, even if the reader scrolled away from the active change: the row that stands where `reveal`
 * would put it, so revealing the answer moves nothing. A row that only touches that height from above is the one
 * before it, to within the pixel a scroll offset rounds by. Nothing when the first such row is below the viewport.
 */
export function visibleLine(body: HTMLElement | null) {
  if (!body) return;
  const frame = body.getBoundingClientRect().top;
  const at = frame + readingOffset(body);
  for (const row of body.querySelectorAll<HTMLElement>("[data-new]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom > at + 1) return box.top < frame + body.clientHeight ? Number(row.dataset.new) : undefined;
  }
}

/** One file's saved places: its layout, the citation it last showed, and its scroll in each layout. */
export type FilePlaces = readonly (readonly [string, [number, number]])[];

/** The commits that a review compares, as the panel's keys name them. */
export const comparedCommits = ({ git }: Pick<ReviewView, "git">): string => (git.kind === "ok" ? `${git.mergeBase}..${git.tipSha}` : "none");

/**
 * Whether a key is one the panel keeps for the review's own comparison of a file: the comparison and its layout as JSON
 * for a scroll, the same with `:window` after it for the panned window, and `mode:` before the comparison for the
 * layout chosen. A thread's diff of the same path is another file, and so is the comparison of other commits.
 */
function compares(key: string, path: string, commits: string): boolean {
  const json = key.startsWith("mode:") ? key.slice(5) : key.endsWith(":window") ? key.slice(0, -7) : key;
  if (!json.startsWith("[")) return false;
  try {
    const parts: unknown = JSON.parse(json);
    return Array.isArray(parts) && parts[1] === path && parts[2] === null && parts[3] === commits;
  } catch {
    return false;
  }
}

/** What the panel remembers of a file as it is compared now, to put back with `restoreFile` after a visit elsewhere in it. */
export function fileMemory(positions: Positions, path: string, commits: string): FilePlaces {
  const cited = "focus:" + tabKey({ kind: "diff", path, thread: null, item: null });
  return [...positions.current].filter(([key]) => key === cited || compares(key, path, commits));
}

export function restoreFile(positions: Positions, places: FilePlaces) {
  for (const [key, value] of places) positions.current.set(key, value);
}

/** Remember the passage before changing Wrap. A citation or search hit takes
 * precedence while visible. A visual continuation is still one source row. */
export function wrapAnchor(body: HTMLElement | null) {
  if (!body || !body.scrollTop) return;
  const bounds = body.getBoundingClientRect();
  const top = body.querySelector("[data-inspection-controls]")?.getBoundingClientRect().bottom ?? bounds.top;
  const location = body.querySelector('[aria-current="location"]');
  const rect = location?.getBoundingClientRect();
  const target = rect && rect.top >= top && rect.top < bounds.bottom ? location :
    body.ownerDocument.elementFromPoint(bounds.left + body.clientWidth / 2, top + 1)?.closest("[data-row], [data-source-line], [data-block]");
  if (!target || !body.contains(target)) return;
  const offset = Math.max(top, target.getBoundingClientRect().top) - bounds.top;
  return () => {
    if (body.contains(target)) body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - offset;
  };
}

/** Container units can include the scrollbar track. Keep the sticky strip and markers
 * inside the actual scrollport, and reserve the measured strip height for Tab focus. */
export function useInspectionViewport(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const view = root.current;
    const body = view?.closest<HTMLElement>("[data-viewer-body]");
    const controls = view?.querySelector<HTMLElement>("[data-inspection-controls]");
    if (!view || !body || !controls) return;
    const measure = () => {
      view.style.setProperty("--inspection-width", body.clientWidth + "px");
      body.toggleAttribute("data-code-overflow", body.scrollWidth > body.clientWidth);
      body.style.scrollPaddingTop = controls.offsetHeight + 6 + "px";
    };
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    observer.observe(body);
    observer.observe(controls);
    measure();
    return () => {
      observer.disconnect();
      body.removeAttribute("data-code-overflow");
      body.style.removeProperty("scroll-padding-top");
    };
  }, [root]);
}
