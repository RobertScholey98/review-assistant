import { describe, expect, it } from "vitest";
import { conversationOffset } from "../../src/renderer/navigation/positions";

const box = (top: number, bottom: number) => ({ top, bottom });
const desktop = box(92, 854);
const largeText = box(92, 646);

describe("landing on a specific reply", () => {
  it("includes the original and the entire heading when the exchange fits", () => {
    const by = conversationOffset(desktop, box(406, 540), [box(142, 247)], box(78, 100));
    expect(78 - by).toBeGreaterThan(desktop.top);
    expect((142 + 540) / 2 - by).toBe((desktop.top + desktop.bottom) / 2);
  });

  it("keeps the addressed request above an interleaved conversation at large text", () => {
    const by = conversationOffset(largeText, box(293, 443), [box(-36, 86)], box(-109, -82));
    expect(-36 - by).toBeGreaterThan(largeText.top);
    expect(443 - by).toBeLessThan(largeText.bottom);
    expect(-82 - by).toBeLessThan(largeText.top);
  });

  it("includes a heading clipped by centring, or leaves it completely above the page", () => {
    const frame = box(0, 500);
    const reply = box(650, 700);
    const heading = box(270, 300);
    expect(conversationOffset(frame, reply, [box(370, 440)], heading)).toBeLessThan(270);
    expect(conversationOffset(frame, box(760, 780), [box(310, 370)], heading)).toBeGreaterThan(300);
  });

  it("shows as many linked requests as fit, regardless of their order", () => {
    const by = conversationOffset(largeText, box(530, 680), [box(320, 470), box(100, 200), box(224, 310)]);
    expect(224 - by).toBeGreaterThan(largeText.top);
    expect(680 - by).toBeLessThan(largeText.bottom);
  });

  it("checks the actual landing when too little follows the reply to centre it", () => {
    const by = conversationOffset(box(0, 500), box(670, 740), [box(460, 500)], box(257, 281), 269);
    expect(257 - by).toBeGreaterThan(0);
    expect(740 - by).toBeLessThan(500);
  });

  it("prioritises the reply and the route to the original for an oversized exchange", () => {
    expect(conversationOffset(largeText, box(550, 1150), [box(30, 120)])).toBe(446);
    expect(conversationOffset(largeText, box(760, 850), [box(30, 120)])).toBe(436);
  });
});
