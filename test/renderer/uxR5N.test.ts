import { expect, it, vi } from "vitest";
import type { ItemId, ItemListing } from "../../src/core/types";
import { backDestination } from "../../src/renderer/navigation/copy";
import { revealGuideItem } from "../../src/renderer/navigation/guideRows";

it("names the previous page, distinguishing an item from its checkpoint", () => {
  const item = "limit" as ItemId;
  const items = [{ id: item, title: "A burst at the limit" } as ItemListing];
  expect(backDestination({ kind: "item", item }, items)).toBe(items[0]!.title);
  expect(backDestination({ kind: "item", item, checkpoint: true }, items)).toBe("Checkpoint");
  expect(backDestination({ kind: "comments", filter: "waiting" }, items, true)).toBe("Messages");
  expect(backDestination({ kind: "comments", filter: "waiting" }, items, false)).toBe("Comments");
  expect(backDestination({ kind: "overview" })).toBe("Overview");
  expect(backDestination({ kind: "item", item }, [])).toBeUndefined();
});

it("shows a whole neighbour under the sticky heading and keeps the last item above Messages", () => {
  const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, height, bottom: top + height }) });
  const land = (bottom: number) => {
    // The first row is clipped by 20px. The next intact row begins at 132.
    const panel = { ...box(50, 300), clientHeight: 300, scrollHeight: 450, scrollTop: 150 };
    const list = { style: { marginBottom: "" } };
    const neighbour = { ...box(132, 48), previousElementSibling: box(80, 50) };
    const row = { ...box(182, bottom - 182), parentElement: { previousElementSibling: neighbour, parentElement: list } };
    revealGuideItem(panel as unknown as HTMLElement, box(50, 50) as Element, row as unknown as HTMLElement);
    return [panel.scrollTop, list.style.marginBottom];
  };
  vi.stubGlobal("getComputedStyle", () => ({ scrollPaddingBottom: "50px" }));
  try {
    expect(land(268)).toEqual([130, ""]);
    expect(land(299)).toEqual([182, "32px"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
