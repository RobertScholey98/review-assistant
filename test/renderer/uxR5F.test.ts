import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemId } from "../../src/core/types";
import { ReviewedFiles, reviewedFiles } from "../../src/renderer/verification/ReviewedFiles";

const older = "older" as ItemId;
const current = "current" as ItemId;
const items = [{ id: older, freshness: "behind" }, { id: current, freshness: "current" }] as const;

describe("files beside the local decision", () => {
  it("offers the current diff even when the summary is older", () => {
    const visit = vi.fn();
    const comparison = { items, files: [{ path: "new/interval.cjs", items: [older] }] };
    const html = renderToStaticMarkup(createElement(ReviewedFiles, { comparison, disabled: false, visit }));
    expect(html).toContain('data-finish-file="new/interval.cjs"');
    expect(html).toContain("earlier code");
    expect(visit).not.toHaveBeenCalled();
  });

  it("lists files linked to older explanations first, keeping all other paths and their order", () => {
    const files = [
      { path: "src/one.ts", items: [current] },
      { path: "other/one.ts", items: [older, current] },
      { path: "unlinked.ts", items: [] },
      { path: "two.ts", items: [older] },
    ];
    expect(reviewedFiles({ items, files })).toEqual({
      paths: ["other/one.ts", "two.ts", "src/one.ts", "unlinked.ts"], behind: 1,
    });
  });

  it("does not infer an older summary or invent a file destination when freshness is unknown", () => {
    const comparison = { items: [{ id: older, freshness: "unknown" as const }], files: [] };
    expect(renderToStaticMarkup(createElement(ReviewedFiles, { comparison, disabled: false, visit: vi.fn() }))).toBe("");
  });
});
