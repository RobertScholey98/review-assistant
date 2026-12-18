import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemChanges } from "../../src/core/history/types";
import type { ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { RevisitFiles } from "../../src/renderer/history/Revisions";
import { Viewer } from "../../src/renderer/Viewer";
import { codeHistory, NO_TABS, openTab, type ViewerTabs } from "../../src/renderer/viewerTabs";

const paths = ["src/forms/index.ts", "test/forms/index.ts"];
const files = paths.map(path => ({
  path, change: { path, from: null, status: "modified" as const, added: 1, removed: 1, binary: false },
}));
const tabs = paths.reduce((tabs, path) => openTab(tabs, {
  kind: "diff", path, item: null, thread: null, pinned: true,
}), NO_TABS);

function toolbar(tabs: ViewerTabs, layout: "file" | "split") {
  // Render the initial toolbar before a bridge responds. No private capabilities are advertised.
  const review = { review: { id: "sample", settledAt: null }, files: [], items: [], git: { kind: "unavailable" } };
  return renderToStaticMarkup(createElement(Viewer, {
    api: {} as Api, review: review as unknown as ReviewView, item: null, tabs, onTabs: vi.fn(),
    stacked: true, width: 680, limits: { min: 360, max: 1600, fallback: 640 }, onWidth: vi.fn(),
    positions: { current: new Map() }, diff: { layout, wrap: false }, onDiffPrefs: vi.fn(),
  }));
}

describe("code destinations", () => {
  it("names the distinguishing path in the correct direction without offering private imports", () => {
    const html = toolbar(tabs, "file");
    expect(html).toMatch(/data-code-destination[^>]*>to .*?src\/forms\/index.ts/);
    expect(html).toContain("inline changes");
    expect(html).toContain("data-viewer-pin");
    expect(html).toContain("data-file-history");
    expect(html).not.toContain("data-viewer-imports");
    expect(html).toMatch(/aria-pressed="false"[^>]*data-viewer-wrap/);
    const split = toolbar(codeHistory(tabs, -1), "split");
    expect(split).toMatch(/data-code-destination[^>]*>to .*?test\/forms\/index.ts/);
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
