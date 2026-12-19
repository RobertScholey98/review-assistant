import { describe, expect, it } from "vitest";
import { prefRows, readPrefs } from "../../src/core/prefs";
import { chainLayout } from "../../src/renderer/chainPage";
import { passageOffset } from "../../src/renderer/navigation/positions";

const box = (top: number, bottom: number) => ({ top, bottom });
const pane = box(92, 692);

it("wraps code in a new workspace and keeps an explicit preference for horizontal scrolling", () => {
  expect(readPrefs([]).diff.wrap).toBe(true);
  for (const layout of ["file", "unified", "split"] as const) {
    const diff = { layout, wrap: false };
    const rows = prefRows({ diff }).map(([key, value]) => ({ key, json: JSON.stringify(value) }));
    expect(readPrefs(rows).diff).toEqual(diff);
  }
});

describe("reflow beside code or a review sheet", () => {
  it("keeps a visible item title at its original inset, including in a continuous chapter", () => {
    expect(passageOffset(pane, box(530, 558), 23, [], box(104, 200))).toBe(0);
    expect(passageOffset(pane, box(428, 456), 48, [], box(104, 184))).toBe(0);
    expect(passageOffset(pane, box(520, 548), 120, [], box(190, 270), 28)).toBe(70);
  });

  it("can spend the inset to show the entire link, but never sacrifices the link for a title", () => {
    expect(passageOffset(pane, box(670, 698), 30, [], box(104, 210))).toBe(6);
    expect(passageOffset(pane, box(780, 808), 220, [], box(104, 210))).toBe(220);
  });

  it("leaves a deep passage alone unless the top edge would slice a heading", () => {
    const heading = box(265, 292);
    expect(passageOffset(pane, box(640, 668), 240, [heading])).toBe(240);
    const include = passageOffset(pane, box(640, 668), 185, [heading]);
    expect(heading.top - include).toBe(pane.top + 12);
    const skip = passageOffset(pane, box(840, 870), 185, [heading]);
    expect(heading.bottom - skip).toBeLessThan(pane.top);
    expect(870 - skip).toBeLessThanOrEqual(pane.bottom);
  });
});

describe("private review margin", () => {
  const at = (column: number, chains = false) => chainLayout({ column, page: 720, card: 320, gap: 0, chains, leftInset: 40 });

  it("keeps markers centred and a readable left margin at the first full card", () => {
    expect(at(1079, true)).toEqual({ layout: "markers", shift: 0 });
    expect(at(1080, true)).toEqual({ layout: "margin", shift: 140 });
    expect(at(1088)).toEqual({ layout: "margin", shift: 0 });
    expect(at(1088, true)).toEqual({ layout: "margin", shift: 136 });
    expect(at(1360, true)).toEqual({ layout: "margin", shift: 0 });
  });
});
