import { useLayoutEffect, type RefObject } from "react";

export type Positions = RefObject<Map<string, [number, number]>>;

/** Move only the code viewport. Sticky controls can wrap to several lines in a narrow pane. */
export function reveal(body: HTMLElement, target: HTMLElement) {
  const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  const controls = body.querySelector<HTMLElement>("[data-inspection-controls]");
  body.scrollTop = Math.max(0, top - Math.max((controls?.offsetHeight ?? 0) + 8, body.clientHeight / 3));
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

/** Start plain reading at the visible passage, even if the reader scrolled away from the active change. */
export function visibleLine(body: HTMLElement | null) {
  if (!body) return;
  const top = body.getBoundingClientRect().top + body.clientHeight / 3;
  for (const row of body.querySelectorAll<HTMLElement>("[data-new]")) {
    if (row.getBoundingClientRect().bottom >= top) return Number(row.dataset.new);
  }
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
