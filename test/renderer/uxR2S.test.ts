import { describe, expect, it } from "vitest";
import { alignCitation } from "../../src/renderer/navigation/positions";

describe("reading beside a citation", () => {
  function settle(y: number, { bottom = 623, connected = true, height = 28 } = {}) {
    const button = { getBoundingClientRect: () => ({ top: 476, height }) } as HTMLElement;
    const pane = {
      scrollTop: 303,
      getBoundingClientRect: () => ({ top: 92, bottom }),
      contains: (node: Node) => connected && node === button,
    } as HTMLElement;
    alignCitation(pane, button, y);
    return pane.scrollTop;
  }

  it("compensates for rewrapped prose in either direction", () => {
    expect(settle(359)).toBe(420);
    expect(settle(510)).toBe(269);
    expect(settle(476)).toBe(303);
  });

  it("keeps the entire control above the stacked panel and below the header", () => {
    expect(settle(359, { bottom: 332 })).toBe(475);
    expect(settle(50)).toBe(687);
  });

  it("leaves the new page alone if the reference was removed or hidden", () => {
    expect(settle(359, { connected: false })).toBe(303);
    expect(settle(359, { height: 0 })).toBe(303);
  });
});
