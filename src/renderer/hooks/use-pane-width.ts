import { useCallback, useEffect, useRef, useState } from "react";

export type PaneLimits = { readonly fallback: number; readonly min: number; readonly max: number };

export const clampWidth = (v: number, { min, max }: Pick<PaneLimits, "min" | "max">) => Math.round(Math.max(min, Math.min(max, v)));

/** Keep at least 440px of source. Below that, the modal takes the window.
 * A drag belongs to this instance and survives a temporary window resize. */
export function writingTrack(windowWidth: number, learn: boolean, dragged?: number) {
  const min = 440;
  const max = Math.min(windowWidth - 440, 800);
  if (max < min) return { width: windowWidth, limits: null };
  const normal = learn ? { min: 528, max: 720 } : { min: 480, max: 560 };
  const reset = Math.min(max, clampWidth(windowWidth * (learn ? 0.42 : 0.37), normal));
  return { width: clampWidth(dragged ?? reset, { min, max }), limits: { min, max, reset } };
}

/** How long a drag must rest before its width is saved, so one drag is one write. */
const SAVE_MS = 300;

/**
 * A pane width the user drags, starting from the one the server kept. Until they drag it, it follows `limits.fallback`, which
 * changes with the window's width. `save` hears each width once the drag rests, and a pending one on unmount.
 */
export function usePaneWidth(stored: number | null, limits: PaneLimits, save: (width: number) => void): [number, (width: number) => void] {
  const [width, setWidth] = useState(stored === null ? null : clampWidth(stored, limits));
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; width: number } | null>(null);
  const saver = useRef(save);
  saver.current = save;
  useEffect(
    () => () => {
      if (pending.current === null) return;
      clearTimeout(pending.current.timer);
      saver.current(pending.current.width);
    },
    [],
  );
  const set = useCallback(
    (next: number) => {
      const v = clampWidth(next, limits);
      setWidth(v);
      if (pending.current !== null) clearTimeout(pending.current.timer);
      pending.current = {
        width: v,
        timer: setTimeout(() => {
          pending.current = null;
          saver.current(v);
        }, SAVE_MS),
      };
    },
    [limits],
  );
  return [width ?? limits.fallback, set];
}
