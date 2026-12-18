import { describe, expect, it } from "vitest";
import { chainLayout } from "../../src/renderer/chainPage";

describe("the reading column in private reviews", () => {
  const at = (column: number, chains = false) =>
    chainLayout({ column, page: 720, gap: 16, card: 320, chains, reserve: true });

  it("keeps the prose centred on compact and wide screens", () => {
    expect(at(796)).toEqual({ layout: "markers", shift: 0 });
    expect(at(1568)).toEqual({ layout: "margin", shift: 0 });
  });

  it("moves smoothly between markers and cards without shifting on the first reply", () => {
    for (let width = 720; width <= 1400; width++) {
      const { layout, shift } = at(width);
      expect(at(width, true)).toEqual(at(width));
      expect(Math.abs(at(width + 1).shift - shift)).toBeLessThanOrEqual(1);
      const gutter = (width - 720) / 2;
      expect(shift).toBeLessThanOrEqual(gutter);
      if (layout === "margin") expect(gutter + shift).toBeGreaterThanOrEqual(336);
    }
  });
});
