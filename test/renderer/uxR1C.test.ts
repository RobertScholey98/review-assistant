import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemId } from "../../src/core/types";
import { FullFile } from "../../src/renderer/FullFile";
import { ReadingContext } from "../../src/renderer/readingState";
import { revealBlock, savePosition } from "../../src/renderer/inspection/position";
import type { Layout } from "../../src/renderer/inspection/model";

const path = "retry.ts";
const text = "@@ -1,3 +1,3 @@\n-const delay = 60;\n+const delay = 15;\n // context\n-const icon = '😀';\n+const icon = '😃';\n";

function render(layout: Layout, historical = false) {
  const link = { block: 0, caption: "Retry sooner", title: "Delay", summary: "", decisionToken: "v1", approved: true };
  return renderToStaticMarkup(createElement(ReadingContext.Provider, { value: {
    ready: true, read: new Set<ItemId>(), parked: new Set<ItemId>(), reminders: new Map(), notes: new Map(), noteSources: new Map(),
    decisions: new Map([[path, { kind: "file" as const, path, fingerprint: "current", value: [0] }]]), save: vi.fn(), ownSave: () => false,
  } }, createElement(FullFile, {
    path, text, layout, wrap: true, item: null, positionKey: layout, positions: { current: new Map<string, [number, number]>([[layout, [842, 1]]]) },
    fingerprint: historical ? undefined : "current",
    annotations: historical ? undefined : [
      { ...link, item: "first" as ItemId },
      { ...link, item: "second" as ItemId, approved: false },
    ],
  })));
}

describe("reviewing a file", () => {
  it.each(["file", "unified", "split"] as const)("keeps block approval, scope and the return target in %s", layout => {
    const html = render(layout);
    expect(html).toContain("Go to change 2 of 2");
    expect(html).toContain("Block inspected");
    expect(html).toContain("2 items");
    expect(html).toContain("Mark block inspected 2");
    expect(html).toContain("Mark file inspected");
    expect(html).not.toContain("File inspected");
    expect(html).toMatch(/<mark [^>]*>15<\/mark>/);
    expect(html).toContain("😃");
    expect(html.match(/data-approve-block=/g)).toHaveLength(2);
  });

  it("offers navigation but no approval in history", () => {
    const html = render("file", true);
    expect(html).toContain("Go to change 2 of 2");
    expect(html).not.toContain("data-approve-");
  });

  it("keeps the reader's pan until explicitly returning to the active block", () => {
    const positions = { current: new Map<string, [number, number]>() };
    const body = {
      scrollTop: 842, scrollLeft: 215, clientHeight: 300,
      getBoundingClientRect: () => ({ top: 50 }), querySelector: () => ({ offsetHeight: 120 }),
    };
    const focus = vi.fn();
    const marker = { getBoundingClientRect: () => ({ top: 50 + 200 - body.scrollTop }), querySelector: () => ({ focus }) };
    const root = { closest: () => body, querySelector: (selector: string) => selector === '[data-block="1"]' && marker };
    savePosition(positions, path, body as unknown as HTMLElement, 1, 0);
    expect(positions.current.get(path)).toEqual([842, 1]);
    expect(positions.current.get(path + ":window")).toEqual([215, 0]);
    revealBlock(root as unknown as HTMLElement, 1);
    expect(body.scrollTop).toBe(72);
    expect(body.scrollLeft).toBe(0);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
