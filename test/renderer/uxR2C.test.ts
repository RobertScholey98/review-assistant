import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemChanges } from "../../src/core/history/types";
import type { ItemId, ItemView, ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { RevisitFiles } from "../../src/renderer/history/Revisions";
import { GapDrafts } from "../../src/renderer/inspection/gapDrafts";
import { Viewer } from "../../src/renderer/Viewer";
import { codeHistory, NO_TABS, openTab, type ViewerTabs } from "../../src/renderer/viewerTabs";

const paths = ["src/forms/index.ts", "test/forms/index.ts"];
const files = paths.map(path => ({
  path, change: { path, from: null, status: "modified" as const, added: 1, removed: 1, binary: false },
}));
const item = { id: "forms" as ItemId, files } as unknown as ItemView;
const tabs = paths.reduce((tabs, path) => openTab(tabs, {
  kind: "diff", path, item: item.id, thread: null, pinned: true,
}), NO_TABS);

function toolbar(tabs: ViewerTabs, layout: "file" | "split") {
  // Render the initial toolbar before a bridge responds. No private capabilities are advertised.
  const review = { review: { id: "sample", settledAt: null }, files, items: [], git: { kind: "unavailable" } };
  return renderToStaticMarkup(createElement(Viewer, {
    api: {} as Api, review: review as unknown as ReviewView, item, tabs, zones: true, onTabs: vi.fn(),
    stacked: true, width: 680, limits: { min: 360, max: 1600, fallback: 640 }, onWidth: vi.fn(),
    positions: { current: new Map() }, gapDrafts: new GapDrafts(), diff: { layout, wrap: false }, onDiffPrefs: vi.fn(),
  }));
}

describe("code destinations", () => {
  it("keeps the layout above named tabs and shows a single position when traversing history", () => {
    const html = toolbar(tabs, "file");
    expect(html).toMatch(/data-pane-heading.*data-viewer-layout="file".*data-file-navigation.*data-viewer-tabs/);
    expect(html).not.toMatch(/data-file-position|data-viewer-(back|forward|prev|next)/);
    for (const path of paths) expect(html).toContain(`aria-label="${path}, pinned"`);
    expect(html).toContain("inline changes");
    expect(html).toContain("data-viewer-pin");
    expect(html).not.toMatch(/data-file-category|data-lines|data-tool-caption/);
    expect(html).toMatch(/<button[^>]*aria-label="File history"[^>]*data-file-history[^>]*><svg/);
    expect(html).not.toContain("data-viewer-imports");
    expect(html).toMatch(/aria-pressed="false"[^>]*data-viewer-wrap/);
    const split = toolbar(codeHistory(tabs, -1), "split");
    expect(split).toContain('aria-description="Tab 1 of 2"');
    expect(html).toContain('aria-description="Tab 2 of 2"');
    expect(split).toMatch(/aria-pressed="true"[^>]*data-viewer-wrap/);
    expect(split).toMatch(/<button[^>]*disabled[^>]*data-viewer-wrap|data-viewer-wrap[^>]*disabled/);
  });

  it("reserves the decision return for the final file at the approved baseline with a valid callback", () => {
    const scope: ItemChanges = { files, since: "base", head: "tip", baseChanged: false, introduced: [], excluded: [] };
    const render = (index: number, original: boolean, onReview?: () => void) =>
      renderToStaticMarkup(createElement(RevisitFiles, { scope, path: paths[index]!, original, onReview, disabled: false, onChange: vi.fn() }));
    expect(render(0, true, vi.fn())).not.toContain("data-history-decision");
    expect(render(1, false, vi.fn())).not.toContain("data-history-decision");
    expect(render(1, true)).not.toContain("data-history-decision");
    expect(render(1, true, vi.fn())).toContain("Review decision for this item");
  });
});
