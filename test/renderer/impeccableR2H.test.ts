import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { GapDrafts } from "../../src/renderer/inspection/gapDrafts";
import { Viewer } from "../../src/renderer/Viewer";
import { closeTab, codeHistory, NO_TABS, openTab, type ViewerTabs } from "../../src/renderer/viewerTabs";

function picker(tabs: ViewerTabs) {
  const review = { review: { id: "sample", settledAt: null }, files: [], items: [], git: { kind: "unavailable" } };
  const html = renderToStaticMarkup(createElement(Viewer, {
    api: {} as Api, review: review as unknown as ReviewView, item: null, tabs, onTabs: vi.fn(),
    stacked: true, width: 540, limits: { min: 360, max: 1600, fallback: 640 }, onWidth: vi.fn(),
    positions: { current: new Map() }, gapDrafts: new GapDrafts(), diff: { layout: "file", wrap: false }, onDiffPrefs: vi.fn(),
  }));
  return html.match(/<button[^>]*data-tab-picker[^>]*>.*?<\/button>/)?.[0];
}

it("reports the current slot after traversing code history and closing an earlier tab", () => {
  const tabs = ["src/index.ts", "tests/index.ts", "config.ts"].reduce((open, path) =>
    openTab(open, { kind: "diff", path, thread: null, item: null }), NO_TABS);
  const previous = codeHistory(tabs, -1);
  expect(picker(previous)).toContain('aria-description="Tab 2 of 3"');
  expect(picker(previous)).toContain("2/3");
  const remaining = closeTab(previous, 0);
  expect(picker(remaining)).toContain("1/2");
  expect(picker(codeHistory(remaining, 1))).toContain("2/2");
});
