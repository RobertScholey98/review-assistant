import { describe, expect, it } from "vitest";
import { chainLayout } from "../../src/renderer/chainPage";

describe("the reading column in private reviews", () => {
  const at = (column: number, chains = false) =>
    chainLayout({ column, page: 720, gap: 0, card: 320, chains, leftInset: 40 });

  it("centres the prose on compact, intermediate and wide screens without margin comments", () => {
    expect(at(796)).toEqual({ layout: "markers", shift: 0 });
    expect(at(1088)).toEqual({ layout: "margin", shift: 0 });
    expect(at(1170)).toEqual({ layout: "margin", shift: 0 });
    expect(at(1568)).toEqual({ layout: "margin", shift: 0 });
  });

  it("moves only as far as an actual card needs and recentres when it fits in the gutter", () => {
    for (let width = 720; width <= 1400; width++) {
      const { layout, shift } = at(width, true);
      expect(at(width).shift).toBe(0);
      const gutter = (width - 720) / 2;
      if (layout === "markers" || gutter >= 320) expect(shift).toBe(0);
      else {
        expect(gutter + shift).toBeGreaterThanOrEqual(320);
        expect(gutter + shift).toBeLessThan(321);
        expect(Math.abs(at(width + 1, true).shift - shift)).toBeLessThanOrEqual(1);
      }
    }
  });
});
