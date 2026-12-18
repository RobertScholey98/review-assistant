import { describe, expect, it } from "vitest";
import { writingTrack } from "../../src/renderer/hooks/use-pane-width";

describe("writing beside the review", () => {
  it("leaves room for the guide and source at desktop sizes", () => {
    for (const learn of [false, true]) {
      const { width, limits } = writingTrack(1440, learn);
      expect(1440 - width - 296).toBeGreaterThanOrEqual(520);
      expect(limits?.reset).toBe(width);
      expect(writingTrack(1920, learn).width).toBeGreaterThan(width);
    }
  });

  it("keeps both panes readable at either end of a drag", () => {
    for (const viewport of [880, 960, 1100, 1440, 1920]) {
      const { limits } = writingTrack(viewport, true);
      expect(writingTrack(viewport, true, -100).width).toBe(limits?.min);
      const widest = writingTrack(viewport, true, 2000).width;
      expect(widest).toBe(limits?.max);
      expect(viewport - widest).toBeGreaterThanOrEqual(440);
    }
  });

  it("temporarily fills compact windows without losing a drag", () => {
    const resize = (width: number) => writingTrack(width, false, 650);
    expect(resize(1440).width).toBe(650);
    expect(resize(980).width).toBe(540);
    expect(resize(800)).toEqual({ width: 800, limits: null });
    expect(resize(1440).width).toBe(650);
  });
});
