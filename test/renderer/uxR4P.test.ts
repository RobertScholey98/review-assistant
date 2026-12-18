import { describe, expect, it } from "vitest";
import { contrast, mixOklab } from "../../src/core/design";
import { REVIEW_THEMES, windowColours } from "../../src/renderer/appearance/reviewTheme";
import { clearOfControls } from "../../src/renderer/components/ui/selection-position";
import { clearPlace } from "../../src/renderer/document/selectionPlace";

describe("selection toolbar beside a saved explanation", () => {
  const pane = { left: 0, right: 688, top: 0, bottom: 400 };
  const selection = { left: 64, right: 185, top: 40, bottom: 60 };
  const rows = [{ ...pane, top: 62, bottom: 90 }, { ...pane, top: 92, bottom: 120 }];
  const heading = { ...pane, right: 480, bottom: 30 };
  const labels = [heading, ...rows.flatMap(row => [{ ...row, right: 144 }, { ...row, left: 616 }])];
  const find = (gap: number) => clearPlace(pane, selection, 309, 32, gap, labels);

  it("clears both entire links even when a menu fits between their titles and revisions", () => {
    expect(find(6)?.top).toBe(66);
    expect(clearOfControls(selection, 309, 32, 6, 26, rows, find)?.top).toBe(126);
  });

  it("keeps the text clear if the only gap is inside the row", () => {
    const short = { ...pane, bottom: 121 };
    expect(clearOfControls(selection, 309, 32, 6, 26, rows,
      gap => clearPlace(short, selection, 309, 32, gap, labels))).toEqual(find(6));
  });

  it("fits a wrapped toolbar above a nearby control without crossing the top edge", () => {
    const words = { ...selection, top: 350, bottom: 370 };
    const control = { ...pane, top: 312, bottom: 342 };
    expect(clearOfControls(words, 304, 61, 6, 30, [control],
      gap => clearPlace(pane, words, 304, 61, gap, []))?.top).toBe(245);
  });
});

describe("dialog and toolbar contrast", () => {
  it.each(["light", "dark"] as const)("keeps secondary labels and active tabs legible in %s", appearance => {
    for (const theme of [null, ...REVIEW_THEMES]) {
      const c = windowColours(theme, appearance);
      const header = mixOklab(c.canvas!, 0.6, c.card!);
      const label = mixOklab(c["fg-muted"]!, 0.84, c.fg!);
      for (const surface of [c.app!, c.canvas!, c.card!, c.muted!, c.raised!]) {
        expect(contrast(label, surface), theme?.label).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(c.accent!, header), theme?.label).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.ring!, header), theme?.label).toBeGreaterThanOrEqual(3);
    }
  });
});
