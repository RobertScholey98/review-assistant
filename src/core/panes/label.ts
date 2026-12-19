import { UI_FONT } from "../design";
import { PANE_LABELS, type Carried, type Point } from "./window";

/**
 * The label that follows a pane dragged outside every window, as the page of a window of its own. It looks as the chip
 * inside the windows does (PaneDrag.tsx, over the kit's TooltipLabel), and is written here whole: no script, nothing
 * loaded, and no word but a pane's name.
 */

/** Lucide's shapes for the icons in PaneControls.tsx, which the main process can't draw as components. */
const SHAPES: Readonly<Record<Carried["pane"] | "ban", string>> = {
  review: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  diff: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M9 10h6"/><path d="M12 13V7"/><path d="M9 17h6"/>',
  chat: '<path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/><path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1"/>',
  browser: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  ban: '<path d="M4.929 4.929 19.07 19.071"/><circle cx="12" cy="12" r="10"/>',
};
const icon = (name: keyof typeof SHAPES) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SHAPES[name]}</svg>`;

/** Room round the label for its shadow, inside a window nobody sees the edge of. */
export const LABEL_ROOM = 32;
/** How far the label stands from the pointer, as the chip does, and the least it stays off the screen's edge. */
const [BESIDE, EDGE] = [14, 8];

export type LabelColours = Readonly<Record<string, string>>;
/** The root text size of each setting, as styles.css has it. */
const TEXT = { standard: 100, medium: 110, large: 125 } as const;

export function labelPage({ pane, refused }: Pick<Carried, "pane" | "refused">, colours: { light: LabelColours; dark: LabelColours }, textSize: keyof typeof TEXT = "standard"): string {
  const { light, dark } = colours;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${PANE_LABELS[pane]}</title><style>
:root { color-scheme: light dark; width: max-content; height: max-content; font-size: ${TEXT[textSize]}%; }
body { margin: 0; padding: ${LABEL_ROOM}px; cursor: default; }
div { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 8px; font: 400 .8125rem/1.125rem ${UI_FONT}; -webkit-font-smoothing: antialiased; white-space: nowrap;
  color: ${light["inverse-fg"]}; background: ${light["inverse"]}; box-shadow: ${light["elevation-md"]}; }
span { display: flex; align-items: center; gap: 6px; }
[data-refused] span { opacity: .6; }
svg { width: 14px; height: 14px; flex: none; }
@media (prefers-color-scheme: dark) {
  div { color: ${dark["fg"]}; background: ${dark["raised"]}; box-shadow: 0 0 0 1px color-mix(in oklab, ${dark["fg"]} 10%, transparent), ${dark["elevation-md"]}; }
}
</style><div${refused ? " data-refused" : ""}><span>${icon(pane)}${PANE_LABELS[pane]}</span>${refused ? icon("ban") : ""}</div></html>`;
}

/** Where a label's window of this size goes: the label beside the pointer, and wholly on the pointer's screen. */
export function labelPlace(pointer: Point, size: { readonly width: number; readonly height: number }, screen: Point & { readonly width: number; readonly height: number }): Point {
  const along = (at: number, long: number, from: number, room: number) => {
    const label = long - 2 * LABEL_ROOM;
    return Math.round(Math.max(from + EDGE, Math.min(at + BESIDE, from + room - label - EDGE)) - LABEL_ROOM);
  };
  return { x: along(pointer.x, size.width, screen.x, screen.width), y: along(pointer.y, size.height, screen.y, screen.height) };
}
