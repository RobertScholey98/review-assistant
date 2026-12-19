import { describe, expect, it } from "vitest";
import type { ReviewId } from "../../src/core/types";
import { noticeDialog } from "../../src/renderer/components/ui/toast";
import { contrast, mixOklab } from "../../src/core/design";
import { REVIEW_THEMES, windowColours } from "../../src/renderer/appearance/reviewTheme";

describe("selected rows in menus and the review guide", () => {
  for (const theme of [null, ...REVIEW_THEMES]) {
    it.each(["light", "dark"] as const)(`keeps ${theme?.label ?? "Review Assistant"} text, checks and focus readable in %s`, appearance => {
      const colours = windowColours(theme, appearance);
      const row = mixOklab(colours.accent!, 0.12, colours.card!);
      for (const key of ["fg", "fg-muted", "accent", "success", "warning", "danger", "info"]) {
        expect(contrast(row, colours[key]!), key).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(row, colours.ring!)).toBeGreaterThanOrEqual(3);
    });
  }
});

describe("notice placement", () => {
  it("keeps previous feedback out of a new dialog, including across a workspace remount", () => {
    const pending = { title: "Added to pending review", detail: "Send later" };
    const plan = { isConnected: true } as Element;
    expect(noticeDialog(pending, null)).toBeNull();
    expect(noticeDialog(pending, plan)).toBeNull();
    expect(noticeDialog({ ...pending, review: "r" as ReviewId }, plan)).toBeNull();
  });

  it("shows a new failure in the current dialog and retains it in the workspace after close", () => {
    const failure = { title: "Save failed", detail: "Try again" };
    const first = { isConnected: true };
    const second = { isConnected: true } as Element;
    expect(noticeDialog(failure, first as Element)).toBe(first);
    expect(noticeDialog(failure, second)).toBe(first);
    first.isConnected = false;
    expect(noticeDialog(failure, second)).toBeNull();
    expect(noticeDialog({ ...failure }, second)).toBe(second);
  });
});
