import type { RefObject } from "react";

export type Positions = RefObject<Map<string, [number, number]>>;

/** Move only the code viewport. Sticky controls can wrap to several lines in a narrow pane. */
export function reveal(body: HTMLElement, target: HTMLElement) {
  const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  const controls = body.querySelector<HTMLElement>("[data-inspection-controls]");
  body.scrollTop = Math.max(0, top - Math.max((controls?.offsetHeight ?? 0) + 8, body.clientHeight / 3));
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
