import { expect, it, vi } from "vitest";
import { revealGuideItem } from "../../src/renderer/navigation/guideRows";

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
