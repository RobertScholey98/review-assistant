import { describe, expect, it } from "vitest";
import { contrast, mixOklab } from "../../src/core/design";
import { REVIEW_THEMES, windowColours } from "../../src/renderer/appearance/reviewTheme";
import { besideSelection } from "../../src/renderer/components/ui/selection-position";

const pane = { left: 420, right: 724, top: 100, bottom: 646 };
const selection = { left: 640, right: 720, top: 580, bottom: 603 };

describe("selection actions when neither neighbouring line is empty", () => {
  it("fits a wrapped toolbar above a passage near the decision bar", () => {
    expect(besideSelection(pane, selection, 304, 61, 6)).toEqual({ left: 420, top: 513 });
  });

  it("uses the visible bounds of a horizontally scrolled diff", () => {
    const words = { ...selection, left: 370, right: 440, top: 103, bottom: 126 };
    expect(besideSelection(pane, words, 220, 32, 6)).toEqual({ left: 420, top: 132 });
  });

  it("can sit beside a selection that spans the height of a split diff", () => {
    const words = { ...selection, top: 30, bottom: 800 };
    expect(besideSelection(pane, words, 190, 34, 6)).toEqual({ left: 444, top: 100 });
    expect(besideSelection(pane, { ...words, left: 430, right: 490 }, 190, 34, 6)).toEqual({ left: 496, top: 100 });
  });
});

describe("secondary labels", () => {
  it.each(["light", "dark"] as const)("keeps menu and reply text readable in %s", appearance => {
    for (const theme of [null, ...REVIEW_THEMES]) {
      const colours = windowColours(theme, appearance);
      const ink = mixOklab(colours["fg-muted"]!, 0.7, colours.fg!);
      for (const surface of [
        mixOklab(colours.accent!, 0.2, colours.card!),
        mixOklab(colours.accent!, 0.12, colours.card!),
        mixOklab(colours.fg!, 0.08, colours.raised!),
      ]) {
        expect(contrast(ink, surface), theme?.label ?? "Default").toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
