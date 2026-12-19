import { describe, expect, it } from "vitest";
import { LABEL_ROOM, labelPage, labelPlace } from "../src/core/panes/label";
import { boundsFeatures, dropBounds, isPaneRequest, PANE_LABELS, PANE_PAGE, PANE_WINDOW_MIN, paneFrame, placeDropped, placeWindow, readBounds, readCarried, readPlace, windowAt } from "../src/core/panes/window";

const origin = "http://127.0.0.1:4321";
const frameName = paneFrame("0f0e0d0c-0b0a-4908-8706-050403020100");
const features = "popup,left=-1200,top=40,width=640,height=760";
const laptop = { x: 0, y: 38, width: 1512, height: 900 };
const beside = { x: 1512, y: 0, width: 2560, height: 1400 };

describe("a window for panes", () => {
  it("is granted for the one empty page, by a name made for it", () => {
    expect(isPaneRequest({ url: origin + PANE_PAGE, frameName, features }, origin)).toBe(true);
  });

  it("is refused for any other address, name or a page sent something", () => {
    for (const url of [origin, origin + "/", origin + "/pane/", origin + "/pane?x", origin + "/pane#x", origin + "/pane/../", origin.replace("127.0.0.1", "localhost") + "/pane", origin.replace("4321", "4322") + "/pane",
      origin.replace("http", "https") + "/pane", "http://user@127.0.0.1:4321/pane", "https://example.com/pane", "about:blank", "file:///pane", ""]) expect(isPaneRequest({ url, frameName, features }, origin), url).toBe(false);
    for (const name of ["", "_blank", "review-pane-", "review-pane-1", frameName + "x", "x" + frameName, frameName.toUpperCase(), frameName + "\n", frameName.slice(12)]) {
      expect(isPaneRequest({ url: origin + PANE_PAGE, frameName: name, features }, origin), JSON.stringify(name)).toBe(false);
    }
    expect(isPaneRequest({ url: origin + PANE_PAGE, frameName, features, postBody: { data: [] } }, origin)).toBe(false);
  });

  it("is refused when it asks for anything besides a place, since Electron would give the window whatever it named", () => {
    for (const more of ["alwaysOnTop=yes", "opacity=0", "closable=no", "focusable=no", "movable=no", "hasShadow=no", "maxWidth=700", "javascript=no", "noopener", "width=700", ""]) {
      expect(isPaneRequest({ url: origin + PANE_PAGE, frameName, features: features + "," + more }, origin), more).toBe(false);
    }
    for (const other of ["", "popup", "popup=yes", features.slice(6), " " + features, features + "\n", features.replaceAll(",", ", "), features.toUpperCase(), features.replace("640", "6.4e2"), features.replace("640", "NaN"), "opacity=0," + features]) {
      expect(isPaneRequest({ url: origin + PANE_PAGE, frameName, features: other }, origin), JSON.stringify(other)).toBe(false);
    }
  });

  it("is granted whatever place the app itself asks for, on any screen and between two pixels", () => {
    for (const bounds of [{ x: -1200, y: 40, width: 640, height: 760 }, { x: -0.4, y: 0.5, width: 500.5, height: 600 }, { x: -99_999, y: 99_999, width: 380, height: 400 }]) {
      expect(isPaneRequest({ url: origin + PANE_PAGE, frameName, features: boundsFeatures(bounds) }, origin), boundsFeatures(bounds)).toBe(true);
    }
  });

  it("is asked for at a place that reads back as it was", () => {
    const bounds = { x: -1200, y: 40, width: 640, height: 760 };
    expect(readBounds(boundsFeatures(bounds))).toEqual(bounds);
    expect(readBounds(boundsFeatures({ x: 0.4, y: 1.6, width: 500.5, height: 600 }))).toEqual({ x: 0, y: 2, width: 501, height: 600 });
  });

  it("takes nothing but whole numbers from what a page asks", () => {
    expect(readBounds("popup,left=NaN,top=1e9,width=99999999,height=-,nodeIntegration=yes,preload=/tmp/x.js,kiosk")).toEqual({});
    expect(readBounds("")).toEqual({});
    expect(readBounds("left=10, width = 500")).toEqual({ x: 10, width: 500 });
  });

  it("stands where it was asked to when that is on a screen", () => {
    const wanted = { x: 1700, y: 100, width: 700, height: 800 };
    expect(placeWindow(wanted, [laptop, beside])).toEqual(wanted);
  });

  it("is brought wholly on to the screen it is mostly over, or the nearest when its own has gone", () => {
    expect(placeWindow({ x: 1300, y: 500, width: 600, height: 600 }, [laptop, beside])).toEqual({ x: 1512, y: 500, width: 600, height: 600 });
    expect(placeWindow({ x: 1300, y: 500, width: 600, height: 600 }, [laptop])).toEqual({ x: 912, y: 338, width: 600, height: 600 });
    expect(placeWindow({ x: 5000, y: -3000, width: 600, height: 600 }, [laptop, beside])).toEqual({ x: 3472, y: 0, width: 600, height: 600 });
  });

  it("is never larger than its screen nor too small to use", () => {
    expect(placeWindow({ x: 0, y: 0, width: 99999, height: 99999 }, [laptop])).toEqual(laptop);
    expect(placeWindow({ x: 100, y: 100, width: 1, height: 1 }, [laptop])).toEqual({ x: 100, y: 100, ...PANE_WINDOW_MIN });
  });

  it("is centred on the preferred screen when it has no place of its own", () => {
    const { x, y, width, height } = placeWindow({}, [laptop, beside]);
    expect([x + width / 2, y + height / 2]).toEqual([756, 488]);
  });
});

describe("a pane dragged off its window", () => {
  const at = (id: string, x: number, y: number) => ({ id, bounds: { x, y, width: 400, height: 300 } });

  it("is over the first window, in the order given, that holds the pointer", () => {
    const [back, front] = [at("back", 0, 0), at("front", 200, 100)];
    expect(windowAt([front, back], { x: 300, y: 200 })?.id).toBe("front");
    expect(windowAt([back, front], { x: 300, y: 200 })?.id).toBe("back");
    expect(windowAt([front, back], { x: 100, y: 50 })?.id).toBe("back");
    expect(windowAt([front, back], { x: 700, y: 50 })).toBeNull();
    expect(windowAt([], { x: 0, y: 0 })).toBeNull();
  });

  it("is in a window up to its edges and no further, on a screen left of the first as on any", () => {
    const left = [at("left", -900, -40)];
    expect(windowAt(left, { x: -900, y: -40 })?.id).toBe("left");
    expect(windowAt(left, { x: -501, y: 259 })?.id).toBe("left");
    for (const point of [{ x: -901, y: 0 }, { x: -500, y: 0 }, { x: -700, y: -41 }, { x: -700, y: 260 }]) expect(windowAt(left, point)).toBeNull();
  });

  it("gets a window as wide as the pane and as tall as the one it left, with what was held still under the pointer", () => {
    const bounds = dropBounds({ point: { x: 1000, y: 500 }, grab: { x: 120, y: 18 } }, { width: 480 }, { height: 720 });
    expect(bounds).toEqual({ x: 1000 - 120 - 8, y: 500 - 18 - 32, width: 496, height: 720 });
  });

  it("never gets one too small to use", () => {
    expect(dropBounds({ point: { x: 0, y: 0 }, grab: { x: 0, y: 0 } }, { width: 200 }, { height: 100 })).toMatchObject(PANE_WINDOW_MIN);
  });

  it("leaves its window where it was let go, part of it past the side or the foot of the screen", () => {
    const wanted = { x: 1200, y: 600, width: 600, height: 700 };
    expect(placeDropped(wanted, [laptop])).toEqual(wanted);
    expect(placeDropped({ ...wanted, x: -300 }, [laptop])).toEqual({ ...wanted, x: -300 });
  });

  it("brings it back only as far as its strip needs to be taken hold of again", () => {
    const size = { width: 600, height: 700 };
    for (const [x, y] of [[-5000, -5000], [5000, 5000], [1500, 20], [-590, 930]] as const) {
      const put = placeDropped({ x, y, ...size }, [laptop]);
      expect(put).toMatchObject(size);
      expect(Math.min(put.x + put.width, laptop.x + laptop.width) - Math.max(put.x, laptop.x)).toBeGreaterThanOrEqual(120);
      expect(put.y).toBeGreaterThanOrEqual(laptop.y);
      expect(put.y + 32).toBeLessThanOrEqual(laptop.y + laptop.height);
    }
  });

  it("belongs to the screen its strip is on, and is no larger than it", () => {
    expect(placeDropped({ x: 1600, y: 1300, width: 600, height: 1400 }, [laptop, beside])).toEqual({ x: 1600, y: 1300, width: 600, height: 1400 });
    expect(placeDropped({ x: 100, y: 100, width: 9999, height: 9999 }, [laptop])).toEqual({ x: 100, y: 100, width: 1512, height: 900 });
  });

  it("is believed about a place only when it is four numbers within reach", () => {
    const place = { x: -20.5, y: 40, width: 500, height: 600 };
    expect(readPlace({ ...place, kiosk: true })).toEqual(place);
    for (const bad of [null, undefined, "0,0,500,600", [0, 0, 500, 600], { x: 0, y: 0 }, { ...place, x: "0" }, { ...place, y: NaN }, { ...place, x: Infinity }, { ...place, width: 0 }, { ...place, height: -600 }, { ...place, x: 1e6 }]) {
      expect(readPlace(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("is believed about what is dragged only when it names one of the four panes", () => {
    const said = { pane: "diff", refused: false, x: 10, y: -20 };
    expect(readCarried({ ...said, label: "<b>Anything</b>" })).toEqual(said);
    for (const bad of [null, "diff", { ...said, pane: "Diff" }, { ...said, pane: "toString" }, { ...said, pane: ["diff"] }, { ...said, refused: 1 }, { ...said, x: "10" }, { ...said, y: NaN }, { ...said, x: 1e9 }]) {
      expect(readCarried(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the label that follows a pane outside the windows", () => {
  const colours = { light: {}, dark: {} };

  it("names the pane and nothing else, and says when it has to stay", () => {
    const words = (page: string) => page.replace(/<(title|style)>.*?<\/\1>/gs, "").replace(/<[^>]*>/g, "").trim();
    for (const [pane, name] of Object.entries(PANE_LABELS) as [keyof typeof PANE_LABELS, string][]) {
      const [free, held] = [false, true].map(refused => labelPage({ pane, refused }, colours));
      expect([words(free!), words(held!)]).toEqual([name, name]);
      expect([free!.match(/<svg/g)!.length, held!.match(/<svg/g)!.length]).toEqual([1, 2]);
    }
  });

  it("has nothing to run and may load nothing", () => {
    const page = labelPage({ pane: "browser", refused: true }, colours);
    expect(page).toContain("default-src 'none'");
    expect(page).not.toMatch(/<script|<link|<img|url\(|https?:(?!\/\/www\.w3\.org\/2000\/svg)/);
  });

  it("stands beside the pointer, and wholly on the pointer's screen at its edges", () => {
    const size = { width: 70 + 2 * LABEL_ROOM, height: 26 + 2 * LABEL_ROOM };
    const label = (x: number, y: number) => { const at = labelPlace({ x, y }, size, beside); return { x: at.x + LABEL_ROOM, y: at.y + LABEL_ROOM }; };
    expect(label(2000, 500)).toEqual({ x: 2014, y: 514 });
    expect(label(4071, 1399)).toEqual({ x: 1512 + 2560 - 70 - 8, y: 1400 - 26 - 8 });
    expect(label(1512, 0)).toEqual({ x: 1526, y: 14 });
  });
});
