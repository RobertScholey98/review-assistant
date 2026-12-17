import { describe, expect, it } from "vitest";
import { clearPlace } from "../../src/renderer/document/selectionPlace";

const bounds = { left: 10, right: 610, top: 10, bottom: 410 };
const anchor = { left: 110, right: 210, top: 100, bottom: 120 };
const above = { left: 10, right: 400, top: 60, bottom: 90 };
const below = { left: 10, right: 200, top: 130, bottom: 170 };
const menu = (words: typeof anchor[], panel = bounds) => clearPlace(panel, anchor, 200, 30, 6, words);

describe("selection actions", () => {
  it("keeps the menu centred under the selection when there is room", () => {
    expect(menu([])).toEqual({ left: 60, top: 126 });
  });
  it("prefers a clear line above and stays inside the frame", () => {
    expect(menu([below], { ...bounds, left: 80 })).toEqual({ left: 80, top: 64 });
  });
  it("uses the space between adjacent labels instead of hiding one", () => {
    const revision = { ...below, left: 450, right: 590 };
    expect(menu([above, below, revision])).toEqual({ left: 206, top: 126 });
  });
  it("does not jump to a remote column or beyond the scroller", () => {
    expect(menu([above, { ...below, right: 380 }])).toBeNull();
    expect(menu([], { ...bounds, bottom: 150, top: 75 })).toBeNull();
  });
  it("keeps a long selection clear when the menu has to open above", () => {
    expect(menu([], { ...bounds, bottom: 150 })).toEqual({ left: 60, top: 64 });
  });
});
