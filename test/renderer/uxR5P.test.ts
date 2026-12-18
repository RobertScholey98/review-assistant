import { describe, expect, it } from "vitest";
import { besideParagraph } from "../../src/renderer/components/ui/selection-position";
import { contrast, mixOklab } from "../../src/core/design";
import { REVIEW_THEMES, windowColours } from "../../src/renderer/appearance/reviewTheme";

describe("selection actions in a narrow reading pane", () => {
  const pane = { left: 32, right: 320, top: 72, bottom: 500 };
  const words = { left: 96, right: 244, top: 142, bottom: 162 };
  const paragraph = { ...pane, top: 136, bottom: 231 };
  const links = [{ ...pane, top: 231, bottom: 263 }, { ...pane, top: 265, bottom: 297 }];

  it("clears the remaining lines and both saved links even with a two-row menu", () => {
    expect(besideParagraph(pane, words, paragraph, 288, 81, 6, 32, links)).toEqual({ left: 32, top: 303 });
  });

  it("flips above the whole paragraph when the bottom is occupied", () => {
    const bounds = { ...pane, top: 0, bottom: 360 };
    expect(besideParagraph(bounds, words, paragraph, 288, 81, 6, 32, links)).toEqual({ left: 32, top: 49 });
  });

  it("falls back to the selection for long paragraphs and short panes", () => {
    expect(besideParagraph(pane, words, { ...paragraph, bottom: 415 }, 288, 81, 6, 32, [])).toBeNull();
    expect(besideParagraph({ ...pane, bottom: 315 }, words, paragraph, 288, 81, 6, 32, links)).toBeNull();
  });
});

describe("reply focus and transient notices", () => {
  it.each(["light", "dark"] as const)("keeps the mark and secondary text readable in %s", mode => {
    for (const theme of [null, ...REVIEW_THEMES]) {
      const c = windowColours(theme, mode);
      const secondary = mixOklab(c["fg-muted"]!, 0.7, c.fg!);
      for (const surface of [c.card!, mixOklab(c.accent!, 0.06, c.card!)]) {
        expect(contrast(secondary, surface), theme?.label).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.ring!, surface), theme?.label).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
