import { expect, it } from "vitest";
import { chainLayout } from "../../src/renderer/chainPage";
import { defaultViewerWidth } from "../../src/renderer/chapter/reading";

it("gives code the extra space without shrinking either pane as the window grows", () => {
  const split = (room: number) => {
    const code = Math.round(defaultViewerWidth(room));
    return { code, reading: room - code };
  };
  expect(split(1000)).toEqual({ code: 500, reading: 500 });
  expect(split(1400)).toEqual({ code: 760, reading: 640 });
  expect(split(1800)).toEqual({ code: 990, reading: 810 });
  let previous = split(800);
  for (let room = 801; room <= 2100; room++) {
    const next = split(room);
    expect(next.reading).toBeGreaterThanOrEqual(previous.reading);
    expect(next.code).toBeGreaterThanOrEqual(previous.code);
    previous = next;
  }
});

it("keeps the sheet inside both insets and leaves a full reply beside the guide whenever cards appear", () => {
  for (let room = 400; room <= 1800; room++) {
    const column = room - 48;
    const page = Math.min(720, column);
    const gutter = (column - page) / 2;
    const { layout, shift } = chainLayout({ column, page, card: 320, gap: 0, chains: true, leftInset: 40 });
    expect(shift).toBeLessThanOrEqual(gutter);
    if (layout === "margin") {
      expect(gutter - shift).toBeGreaterThanOrEqual(40);
      expect(gutter + shift).toBeGreaterThanOrEqual(320);
    }
  }
});
