import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemId } from "../../src/core/types";
import { PASSAGE_RESTORED } from "../../src/renderer/chapter/useChapter";
import { createPassageReturn } from "../../src/renderer/navigation/passageReturn";
import type { Page } from "../../src/renderer/ReviewWorkspace";

const reading = { kind: "item", item: "banner" as ItemId } as const;
const checkpoint = { ...reading, checkpoint: true } as const;
const update = { kind: "item", item: "errors" as ItemId } as const;

// The scroll offset belongs to the pane. Earlier neighbours and the
// current article's own sections can change height independently.
function surface(top: number, articleTop?: number) {
  const doc = {
    activeElement: null as unknown, hasFocus: () => true, querySelector: () => null,
    getSelection: vi.fn<() => unknown>(() => null),
    createTreeWalker: vi.fn(),
  };
  const pane = Object.assign(new EventTarget(), {
    scrollTop: top, clientHeight: 400, isConnected: true, ownerDocument: doc,
    getBoundingClientRect: () => ({ top: 30, bottom: 430, height: 400 }),
    closest: () => null, contains: (node: unknown) => !!node, focus: vi.fn(),
  });
  const rect = (y: number, height: number) => {
    const top = y - pane.scrollTop + 30;
    return { top, bottom: top + height, height };
  };
  const field = {
    dataset: {}, matches: () => true, closest: () => null, getAttribute: () => "Your comment",
    value: "An unfinished thought", selectionStart: 3, selectionEnd: 13, selectionDirection: "backward",
    scrollTop: 12, focus: vi.fn(), setSelectionRange: vi.fn(), offsetHeight: 60,
    getBoundingClientRect: () => rect((articleTop ?? 0) + 360, 60),
  };
  const sections: unknown[] = [];
  function section(name: string, y: number, height = 200) {
    const el = { dataset: { section: name }, getBoundingClientRect: () => rect((articleTop ?? 0) + y, height) };
    sections.push(el);
    return el;
  }
  const querySelectorAll = (selector: string) => selector.startsWith("textarea") ? [field] : sections;
  const article = articleTop === undefined ? null : {
    getBoundingClientRect: () => rect(articleTop, 900), querySelectorAll, querySelector: () => null,
    contains: pane.contains, focus: vi.fn(), ownerDocument: doc,
  };
  Object.assign(pane, { querySelectorAll, querySelector: (selector: string) => selector.includes("chapter-active") ? article : null });
  const layout = (page: Page = reading, ready = true, revision = 1) => ({
    page, ready, revision, scroller: { current: pane as unknown as HTMLDivElement },
  });
  return { pane, layout, doc, field, section };
}

afterEach(() => vi.unstubAllGlobals());

describe("an explicit return to reading", () => {
  it("waits for the loaded checkpoint even if the update has the very same item id, then applies only once", () => {
    const { controls, layout } = createPassageReturn();
    const original = surface(218);
    layout(original.layout(checkpoint));
    controls.capture();
    const next = surface(53);
    layout(next.layout());
    controls.restore();
    layout(next.layout());
    layout(next.layout(checkpoint, false));
    expect(next.pane.scrollTop).toBe(53);
    layout(next.layout(checkpoint));
    expect(next.pane.scrollTop).toBe(218);
    next.pane.scrollTop = 87;
    layout(next.layout(checkpoint, true, 2));
    expect(next.pane.scrollTop).toBe(87);
  });

  it("follows the same section in the active chapter article after both a neighbour and the article changed", () => {
    const { controls, layout } = createPassageReturn();
    const original = surface(864, 700);
    original.section("why", 120);
    layout(original.layout());
    controls.capture();
    layout(surface(0).layout(update));
    controls.restore();
    const back = surface(111, 340);
    back.section("why", 190);
    const offsets: number[] = [];
    back.pane.addEventListener(PASSAGE_RESTORED, () => offsets.push(back.pane.scrollTop - 340));
    layout(back.layout(reading, true, 2));
    expect(back.pane.scrollTop).toBe(340 + 190 + 44);
    expect(offsets).toEqual([234]);
  });

  it("uses the article offset when an anchor disappears and starts a shortened replacement at its heading", () => {
    const { controls, layout } = createPassageReturn();
    const original = surface(680, 500);
    original.section("summary", 60);
    layout(original.layout());
    controls.capture();
    controls.restore();
    const back = surface(0, 130);
    layout(back.layout(reading, true, 2));
    expect(back.pane.scrollTop).toBe(310);
    layout(original.layout());
    controls.capture();
    controls.restore();
    back.section("summary", 40, 80);
    layout(back.layout(reading, true, 2));
    expect(back.pane.scrollTop).toBe(170);
  });

  it("leaves ordinary visits, cancelled returns and abandoned loads alone", () => {
    const { controls, layout } = createPassageReturn();
    const original = surface(511);
    const next = surface(37);
    layout(original.layout());
    controls.capture();
    layout(next.layout());
    expect(next.pane.scrollTop).toBe(37);
    controls.restore();
    controls.clear();
    layout(next.layout());
    expect(next.pane.scrollTop).toBe(37);
    layout(original.layout());
    controls.capture();
    controls.restore();
    layout(next.layout(reading, false));
    layout(next.layout(update));
    layout(next.layout());
    expect(next.pane.scrollTop).toBe(37);
    expect(next.pane.focus).not.toHaveBeenCalled();
  });

  it("recovers the blurred editor, its backward selection and internal scroll from a remounted draft", () => {
    const { controls, layout, leaving } = createPassageReturn();
    const original = surface(213);
    layout(original.layout());
    original.doc.activeElement = original.field;
    leaving({ type: "pointerdown", target: null } as PointerEvent);
    original.doc.activeElement = null;
    controls.capture();
    layout(surface(0).layout(update));
    controls.restore();
    const back = surface(0);
    back.field.scrollTop = 0;
    layout(back.layout());
    expect(back.field.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(back.field.setSelectionRange).toHaveBeenCalledWith(3, 13, "backward");
    expect(back.field.scrollTop).toBe(12);
    expect(back.pane.scrollTop).toBe(213);
  });

  it("retries a clamped end of page when the controls mount, unless the reader already moved", async () => {
    for (const moved of [false, true]) {
      const { controls, layout } = createPassageReturn();
      const original = surface(172);
      original.doc.activeElement = original.field;
      layout(original.layout());
      controls.capture();
      controls.restore();
      const back = surface(0);
      let top = 0, maximum = 139;
      Object.defineProperty(back.pane, "scrollTop", {
        get: () => top, set: (value: number) => { top = Math.min(maximum, value); },
      });
      layout(back.layout());
      expect(top).toBe(139);
      maximum = 172;
      if (moved) back.pane.scrollTop = 80;
      await Promise.resolve();
      expect(top).toBe(moved ? 80 : 172);
      expect(back.field.focus).toHaveBeenCalledTimes(1);
    }
  });

  it("never overwrites a changed draft or steals focus acquired while the article was loading", () => {
    const { controls, layout } = createPassageReturn();
    const original = surface(213);
    original.doc.activeElement = original.field;
    layout(original.layout());
    controls.capture();
    controls.restore();
    const changed = surface(0);
    changed.field.value = "A newer note";
    layout(changed.layout());
    expect(changed.field.value).toBe("A newer note");
    expect(changed.field.focus).not.toHaveBeenCalled();
    layout(original.layout());
    controls.capture();
    controls.restore();
    const back = surface(0);
    layout(back.layout(reading, false));
    back.doc.activeElement = { matches: () => false };
    layout(back.layout());
    expect(back.field.focus).not.toHaveBeenCalled();
    expect(back.pane.focus).not.toHaveBeenCalled();
  });

  it("restores selected prose in the original direction across text nodes, and drops stale selections", () => {
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 });
    const { controls, layout, leaving } = createPassageReturn();
    const original = surface(120);
    const block = original.section("summary", 100);
    const end = { parentElement: { closest: () => block } };
    const range = {
      commonAncestorContainer: end, endContainer: end, endOffset: 10, toString: () => "the text",
      cloneRange: () => ({ selectNodeContents() {}, setEnd() {}, toString: () => "A " }),
    };
    const back = surface(0);
    const scope = Object.assign(back.section("summary", 100), { textContent: "A the text." });
    const first = { length: 6 }, last = { length: 5 };
    const setBaseAndExtent = vi.fn();
    back.doc.getSelection.mockReturnValue({ setBaseAndExtent });
    back.doc.createTreeWalker.mockImplementation(() => {
      const nodes = [first, last];
      return { nextNode: () => nodes.shift() };
    });
    function visit(revision: number) {
      layout(original.layout());
      original.doc.getSelection.mockReturnValue({ rangeCount: 1, getRangeAt: () => range, anchorNode: end, anchorOffset: 10, focusNode: end });
      leaving({ type: "pointerdown", target: null } as PointerEvent);
      original.doc.getSelection.mockReturnValue(null);
      controls.capture();
      layout(surface(0).layout(update));
      controls.restore();
      layout(back.layout(reading, true, revision));
    }
    visit(1);
    expect(setBaseAndExtent).toHaveBeenCalledWith(last, 4, first, 2);
    visit(2);
    scope.textContent = "A new text.";
    visit(1);
    expect(setBaseAndExtent).toHaveBeenCalledTimes(1);
  });
});
