/**
 * What the main process, the server and the page agree on about a window that holds only panes, kept free of Electron
 * and the DOM so the tests share it. The page draws everything in such a window; these are the terms it gets one on.
 */

/** Where a window stands on the screen, in the screen's own points. */
export type Bounds = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
export type Point = { readonly x: number; readonly y: number };

/** What a pane window draws round its panes: a margin on each side, and the strip above them to move it by. */
export const PANE_FRAME = { side: 8, strip: 32 } as const;

/** The empty page a pane window loads from the app's own server. Nothing else may be loaded in one, ever. */
export const PANE_PAGE = "/pane";
/** Asking for a window already open by a name would hand that one back, so each is asked for by a name never used before. */
export const paneFrame = (uuid: string): string => "review-pane-" + uuid;
const FRAME = /^review-pane-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Three panes can stand outside the main window, each in a window of its own. Twice that leaves room for one layout's
 * windows to close while the next one's open, and stops a page that asks without end.
 */
export const PANE_WINDOWS = 6;

export type WindowRequest = { readonly url: string; readonly frameName: string; readonly features: string; readonly postBody?: unknown };

/** Where the page would like the window, as `window.open` takes it, and nothing else. */
export const boundsFeatures = ({ x, y, width, height }: Bounds): string =>
  ["popup", ...Object.entries({ left: x, top: y, width, height }).map(([name, value]) => name + "=" + Math.round(value))].join(",");
/** Electron makes a window option of any feature it is not told otherwise about, so none but these is let through. */
const PLACE = /^popup,left=-?\d{1,6},top=-?\d{1,6},width=\d{1,6},height=\d{1,6}$/;

/** Whether a request for a window is one for panes: that page to the letter, by a name of that shape, asking for a place and no more, with nothing sent. */
export const isPaneRequest = ({ url, frameName, features, postBody }: WindowRequest, origin: string): boolean =>
  url === origin + PANE_PAGE && FRAME.test(frameName) && PLACE.test(features) && !postBody;

/** The narrowest pane still fits with the frame round it, and the strip, a pane's header and some of its content show. */
export const PANE_WINDOW_MIN = { width: 380, height: 400 } as const;
const USUAL = { width: 640, height: 760 } as const;

/** The place and size a page suggested, leaving out whatever is no number. */
export function readBounds(features: string): Partial<Bounds> {
  const said = new Map(features.split(",").map(part => part.split("=", 2).map(word => word.trim()) as [string, string | undefined]));
  const number = (name: string) => /^-?\d{1,6}$/.test(said.get(name) ?? "") ? { value: Number(said.get(name)) } : null;
  const [x, y, width, height] = ["left", "top", "width", "height"].map(number);
  return { ...(x && { x: x.value }), ...(y && { y: y.value }), ...(width && { width: width.value }), ...(height && { height: height.value }) };
}

const within = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
/** How much of two spans lies in common, negative by the gap between two that don't meet. */
const overlap = (from: number, size: number, start: number, room: number) => Math.min(from + size, start + room) - Math.max(from, start);

/** The screen a rectangle is mostly on, or the one it is least far from. The first of two that are as good. */
function nearest({ x, y, width, height }: Bounds, areas: readonly Bounds[]): Bounds | undefined {
  const shared = (area: Bounds) => {
    const [across, down] = [overlap(x, width, area.x, area.width), overlap(y, height, area.y, area.height)];
    return across > 0 && down > 0 ? across * down : Math.min(across, 0) + Math.min(down, 0);
  };
  return areas.reduce<Bounds | undefined>((best, next) => best && shared(next) <= shared(best) ? best : next, undefined);
}

const fitted = ({ width, height }: Pick<Bounds, "width" | "height">, area: Bounds) => ({
  width: within(width, PANE_WINDOW_MIN.width, Math.max(PANE_WINDOW_MIN.width, area.width)),
  height: within(height, PANE_WINDOW_MIN.height, Math.max(PANE_WINDOW_MIN.height, area.height)),
});

/**
 * Puts a window wholly on a screen that is there. `areas` are the displays' free room, the preferred one first, which a
 * window with no place of its own is centred in. A remembered place may belong to a display that has since gone.
 */
export function placeWindow(wanted: Partial<Bounds>, areas: readonly Bounds[]): Bounds {
  const first = areas[0] ?? { x: 0, y: 0, width: USUAL.width, height: USUAL.height };
  const width = wanted.width ?? USUAL.width;
  const height = wanted.height ?? USUAL.height;
  const x = wanted.x ?? first.x + (first.width - width) / 2;
  const y = wanted.y ?? first.y + (first.height - height) / 2;
  const area = nearest({ x, y, width, height }, areas) ?? first;
  const size = fitted({ width, height }, area);
  return {
    x: Math.round(within(x, area.x, Math.max(area.x, area.x + area.width - size.width))),
    y: Math.round(within(y, area.y, Math.max(area.y, area.y + area.height - size.height))),
    width: Math.round(size.width), height: Math.round(size.height),
  };
}

/** A pane let go outside every window: where the pointer is on the screen, and where in the pane it took hold. */
export type Release = { readonly point: Point; readonly grab: Point };

/** The window a released pane gets: the pane's width, its old window's height, and what was held still under the pointer. */
export function dropBounds({ point, grab }: Release, pane: Pick<Bounds, "width">, from: Pick<Bounds, "height">): Bounds {
  return {
    x: Math.round(point.x - PANE_FRAME.side - grab.x),
    y: Math.round(point.y - PANE_FRAME.strip - grab.y),
    width: Math.max(PANE_WINDOW_MIN.width, Math.round(pane.width) + 2 * PANE_FRAME.side),
    height: Math.max(PANE_WINDOW_MIN.height, Math.round(from.height)),
  };
}

/** How much of a dropped window's strip always stays on the screen, so it can be taken hold of again. */
const REACH = 120;

/**
 * Puts a dropped window where it was let go, which can leave part of it past a screen's sides or foot, as a window moved
 * there by hand would be. It is only ever brought back as far as its strip needs to stay in reach.
 */
export function placeDropped(wanted: Bounds, areas: readonly Bounds[]): Bounds {
  const area = nearest({ ...wanted, height: PANE_FRAME.strip }, areas);
  if (!area) return wanted;
  const { width, height } = fitted(wanted, area);
  return {
    x: Math.round(within(wanted.x, area.x + REACH - width, area.x + area.width - REACH)),
    y: Math.round(within(wanted.y, area.y, area.y + area.height - 2 * PANE_FRAME.strip)),
    width: Math.round(width), height: Math.round(height),
  };
}

/** The window a point of the screen is in. `windows` is the order to try them in, since nothing says which of two that overlap is on top. */
export const windowAt = <W extends { readonly bounds: Bounds }>(windows: readonly W[], { x, y }: Point): W | null =>
  windows.find(({ bounds }) => x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height) ?? null;

/** Further than any screen reaches. A page that has gone wrong can't send a window out to where sums stop working. */
const FAR = 100_000;
const coordinate = (value: unknown): value is number => typeof value === "number" && Math.abs(value) <= FAR;

/** A place on the screen as the page sends it, or null for anything else. */
export function readPlace(value: unknown): Bounds | null {
  const { x, y, width, height } = (value ?? {}) as Record<string, unknown>;
  return coordinate(x) && coordinate(y) && coordinate(width) && coordinate(height) && width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** The panes by the names the main process knows them by, for the label that follows a drag outside the windows. */
export const PANE_LABELS = { review: "Review", diff: "Diff", chat: "Chat", browser: "Browser" } as const;
export type Carried = Point & { readonly pane: keyof typeof PANE_LABELS; readonly refused: boolean };

/** What the page says is being dragged, and where. The pane's name only chooses one of four labels. */
export function readCarried(value: unknown): Carried | null {
  const { pane, refused, x, y } = (value ?? {}) as Record<string, unknown>;
  return typeof pane === "string" && Object.hasOwn(PANE_LABELS, pane) && typeof refused === "boolean" && coordinate(x) && coordinate(y)
    ? { pane: pane as Carried["pane"], refused, x, y } : null;
}
