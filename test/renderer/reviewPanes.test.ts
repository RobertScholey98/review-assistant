import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { labelPage } from "../../src/core/panes/label";
import { PANE_LABELS } from "../../src/core/panes/window";
import { paneIcons, paneLabels } from "../../src/renderer/chat/PaneControls";
import { adjacentQuote, lengthOf, spliceQuote } from "../../src/renderer/chat/editor";
import { paneLayout, paneNames, resized, widthField, type Pane } from "../../src/renderer/chat/panes";
import { closeWindow, hasToItself, keepMain, landing, listed, MAIN, mayMove, movePane, movePaneOut, placeAt, readArrangement, step, USUAL, windowOf, type Arrangement } from "../../src/renderer/panes/arrangement";

const least = { review: 352, diff: 340, chat: 304, browser: 320 };
const orders = (panes: readonly Pane[]): Pane[][] => panes.length < 2 ? [[...panes]]
  : panes.flatMap(first => orders(panes.filter(p => p !== first)).map(rest => [first, ...rest]));
const all = { review: true, diff: true, chat: true, browser: true };

describe("review panes", () => {
  it("lays out every non-empty combination in every order and never squeezes a pane on a narrow screen", () => {
    for (const room of [540, 800, 1084, 1440, 1900]) {
      for (const open of Array.from({ length: 15 }, (_, flags) => paneNames.filter((_, at) => flags + 1 & 1 << at)).flatMap(orders)) {
        for (const saved of [undefined, { chat: 900, diff: 840, browser: 2000 }, { chat: 10, diff: 10, browser: 10 }, { review: 1900, diff: 1900, chat: 1900, browser: 1900 }]) {
          const layout = paneLayout(room, open, saved);
          expect(layout.chat + layout.review + layout.diff + layout.browser + layout.gaps).toBe(room * (layout.wrap ? layout.panes.length : 1));
          for (const pane of layout.panes) expect(layout[pane]).toBeGreaterThanOrEqual(layout.wrap || open.length === 1 ? room : least[pane]);
          for (const pane of paneNames) if (!open.includes(pane)) expect(layout[pane]).toBe(0);
        }
      }
    }
  });

  it("keeps the three-pane layout as it was when the browser is closed", () => {
    const layout = paneLayout(1404, ["review", "diff", "chat"]);
    expect([layout.review, layout.diff, layout.chat, layout.browser]).toEqual([1380 - 469 - 442, 469, 442, 0]);
    expect(layout.minimum).toBe(352 + 340 + 304 + 24);
  });

  it("wraps four panes at the window's minimum width and fits them side by side on a wide one", () => {
    // 1100 px of window leaves less than this once the frame is drawn, sidebar or not.
    expect(paneLayout(1084, paneNames).minimum).toBe(352 + 340 + 304 + 320 + 36);
    expect(paneLayout(1084, paneNames).wrap).toBe(true);
    const wide = paneLayout(1500, paneNames);
    expect(wide.wrap).toBe(false);
    expect(wide.review).toBeGreaterThanOrEqual(352);
    expect(wide.browser).toBeGreaterThanOrEqual(320);
  });

  it("lets the browser's divider take room from its neighbour only, down to that pane's minimum", () => {
    const layout = paneLayout(1800, paneNames);
    const limits = layout.limits.browser!;
    expect(limits.min).toBe(320);
    expect(limits.max).toBe(layout.browser + layout.chat - 304);
    const widened = paneLayout(1800, paneNames, { diff: layout.diff, chat: 304, browser: limits.max });
    expect(widened.review).toBe(layout.review);
    expect(widened.diff).toBe(layout.diff);
    expect(widened.chat).toBe(304);
    // With the chat closed the diff is the neighbour.
    const pair = paneLayout(1800, ["review", "diff", "browser"]);
    expect(pair.limits.browser!.max).toBe(pair.browser + pair.diff - 340);
    // Alone with the reading column, the browser takes what the page can spare.
    const two = paneLayout(1200, ["review", "browser"]);
    expect(two.limits.browser!.max).toBe(1200 - 12 - 352);
  });

  it("gives the leftmost pane the spare room and every other one a handle that trades with the pane before it", () => {
    for (const order of orders(paneNames)) {
      const layout = paneLayout(1800, order);
      expect(Object.keys(layout.limits).sort()).toEqual(order.slice(1).sort());
      for (const [at, pane] of order.entries()) {
        const before = order[at - 1];
        if (!before) continue;
        const { min, max } = layout.limits[pane]!;
        expect([min, max]).toEqual([least[pane], layout[pane] + layout[before] - least[before]]);
        for (const width of [min, max]) {
          const after = paneLayout(1800, order, resized(layout, pane, width));
          expect(after[pane]).toBe(width);
          expect(after[before]).toBe(layout[pane] + layout[before] - width);
          for (const other of order) if (other !== pane && other !== before) expect(after[other]).toBe(layout[other]);
        }
      }
    }
  });

  it("gives the spare room of a wider window to whichever pane is leftmost", () => {
    const saved = { review: 500, diff: 450, chat: 400 };
    const order: Pane[] = ["browser", "review", "diff", "chat"];
    const [narrow, wide] = [paneLayout(1800, order, saved), paneLayout(2000, order, saved)];
    expect([wide.review, wide.diff, wide.chat]).toEqual([500, 450, 400]);
    expect(wide.browser - narrow.browser).toBe(200);
  });

  it("keeps the widths of the usual order where earlier versions saved them, and apart from another flexible pane's", () => {
    expect(widthField(paneNames)).toBe("panels/review-diff-chat-browser");
    expect(widthField(["diff", "chat"])).toBe("panels/diff-chat");
    // The others may stand in any order: a pane is as wide wherever it is.
    expect(widthField(["review", "browser", "chat", "diff"])).toBe(widthField(paneNames));
    const fields = paneNames.map(first => widthField([first, ...paneNames.filter(p => p !== first)]));
    expect(new Set(fields).size).toBe(4);
    expect(widthField(["chat", "diff"])).not.toBe(widthField(["diff", "chat"]));
  });

});

describe("pane windows", () => {
  const bounds = { x: 40, y: 60, width: 600, height: 800 };
  const split: Arrangement = [{ id: MAIN, panes: ["review", "diff", "chat"] }, { id: "a", panes: ["browser"], bounds }];
  const names = (windows: Arrangement) => windows.map(w => w.panes.join(" "));

  it("starts with the usual order in one window", () => expect(names(USUAL)).toEqual(["review diff chat browser"]));

  it("moves a pane within a window, counting among the panes it moves past", () => {
    expect(names(movePane(USUAL, "browser", MAIN, 0))).toEqual(["browser review diff chat"]);
    expect(names(movePane(USUAL, "review", MAIN, 3))).toEqual(["diff chat browser review"]);
    expect(names(movePane(USUAL, "chat", MAIN, 2))).toEqual(["review diff chat browser"]);
    expect(movePane(USUAL, "chat", "gone", 0)).toBe(USUAL);
  });

  it("moves a pane between windows and closes one that is left empty", () => {
    expect(names(movePane(split, "chat", "a", 0))).toEqual(["review diff", "chat browser"]);
    expect(names(movePane(split, "browser", MAIN, 1))).toEqual(["review browser diff chat"]);
    expect(names(movePane(split, "browser", "a", 0))).toEqual(names(split));
  });

  it("moves a pane into a window of its own, or takes along the one it has to itself", () => {
    const elsewhere = { ...bounds, x: 900 };
    expect(movePaneOut(split, "diff", { id: "b", bounds: elsewhere })).toEqual([{ id: MAIN, panes: ["review", "chat"] }, split[1], { id: "b", panes: ["diff"], bounds: elsewhere }]);
    expect(movePaneOut(split, "browser", { id: "b", bounds: elsewhere })).toEqual([split[0], { id: "a", panes: ["browser"], bounds: elsewhere }]);
  });

  it("brings a closed window's panes back to the end of the main window, which never closes", () => {
    expect(closeWindow(movePane(split, "review", "a", 1), "a")).toEqual([{ id: MAIN, panes: ["diff", "chat", "browser", "review"] }]);
    expect(closeWindow(split, MAIN)).toBe(split);
    expect(closeWindow(split, "gone")).toBe(split);
  });

  it("keeps one open pane in the main window", () => {
    const only = { ...all, diff: false, chat: false };
    expect(mayMove(split, only, "review", null)).toBe(false);
    expect(mayMove(split, only, "review", "a")).toBe(false);
    expect(mayMove(split, only, "review", MAIN)).toBe(true);
    expect(mayMove(split, only, "browser", null)).toBe(true);
    expect(mayMove(split, all, "review", "a")).toBe(true);
  });

  it("brings a pane home when the main window has none open, Review before any other", () => {
    const away = movePane(split, "review", "a", 1);
    expect(keepMain(away, all)).toBe(away);
    const open = { ...all, diff: false, chat: false };
    expect(names(keepMain(away, open))).toEqual(["diff chat review", "browser"]);
    expect(names(keepMain(away, { ...open, review: false }))).toEqual(["diff chat browser", "review"]);
    expect(keepMain(away, { review: false, diff: false, chat: false, browser: false })).toBe(away);
  });

  it("remembers where a window was put, and that nothing changed when it was not moved", () => {
    const moved = { x: 5, y: 6, width: 700, height: 800 };
    expect(windowOf(placeAt(split, "a", moved), "browser").bounds).toEqual(moved);
    const once = placeAt(split, "a", moved);
    expect(placeAt(once, "a", { ...moved })).toBe(once);
    expect(placeAt(split, MAIN, moved)).toBe(split);
    expect(placeAt(split, "gone", moved)).toBe(split);
  });

  it("names a window by what it holds", () => {
    expect([["Chat"], ["Diff", "Chat"], ["Diff", "Chat", "Browser"]].map(listed)).toEqual(["Chat", "Diff and Chat", "Diff, Chat and Browser"]);
  });

  it("lands a dropped pane beside the one under it, and nowhere when that changes nothing on screen", () => {
    const at = (pane: Pane, beside: Pane, side: "before" | "after") => landing(paneNames, paneNames, pane, beside, side);
    expect(names(movePane(USUAL, "browser", MAIN, at("browser", "diff", "before")!))).toEqual(["review browser diff chat"]);
    expect(names(movePane(USUAL, "review", MAIN, at("review", "chat", "after")!))).toEqual(["diff chat review browser"]);
    for (const [beside, side] of [["chat", "before"], ["chat", "after"], ["diff", "after"], ["browser", "before"]] as const) expect(at("chat", beside, side)).toBe(null);
  });

  it("lands a pane from another window on either side of the one under it", () => {
    const { panes } = split[0]!;
    const at = (beside: Pane, side: "before" | "after", shown = panes) => names(movePane(split, "browser", MAIN, landing(panes, shown, "browser", beside, side)!))[0];
    expect(at("review", "before")).toBe("browser review diff chat");
    expect(at("review", "after")).toBe("review browser diff chat");
    expect(at("chat", "after")).toBe("review diff chat browser");
    // Beside Chat with the Diff closed between them, it stands where the line was drawn.
    expect(at("chat", "before", ["review", "chat"])).toBe("review diff browser chat");
  });

  it("takes the window along when the pane let go outside is the only one to be seen in it", () => {
    const shared = movePane(split, "chat", "a", 0);
    expect(hasToItself(split, all, "browser")).toBe(true);
    expect(hasToItself(shared, all, "browser")).toBe(false);
    expect(hasToItself(shared, { ...all, chat: false }, "browser")).toBe(true);
    expect(hasToItself(USUAL, { ...all, diff: false, chat: false, browser: false }, "review")).toBe(false);
  });

  it("looks the same in the label outside the windows as in the chip inside them", () => {
    expect(PANE_LABELS).toEqual(paneLabels);
    const shapes = (markup: string) => [...markup.matchAll(/<(path|circle|rect|line) [^>]*>/g)].map(([shape]) => shape.replace("/>", ">"));
    for (const pane of paneNames) expect(shapes(labelPage({ pane, refused: false }, { light: {}, dark: {} }))).toEqual(shapes(renderToStaticMarkup(createElement(paneIcons[pane]))));
  });

  it("steps over a closed pane, which keeps its place", () => {
    const shown: Pane[] = ["review", "chat"];
    expect(names(movePane(USUAL, "chat", MAIN, step(paneNames, shown, "chat", -1)!))).toEqual(["chat review diff browser"]);
    expect(step(paneNames, shown, "review", -1)).toBe(null);
    expect(step(paneNames, shown, "chat", 1)).toBe(null);
    expect(step(paneNames, shown, "diff", 1)).toBe(null);
    // The closed Diff stands between the two, so this would look like no move at all.
    expect(landing(paneNames, shown, "chat", "review", "after")).toBe(null);
  });

  it("reads back what it saved and falls back to the usual order for anything else", () => {
    const moved = movePaneOut(movePane(USUAL, "browser", MAIN, 0), "chat", { id: "a", bounds });
    expect(readArrangement(JSON.parse(JSON.stringify(moved)))).toEqual(moved);
    const main = (panes: unknown) => ({ id: MAIN, panes });
    for (const bad of [
      undefined, null, "review", {}, [], [null], [main(null)], [main(["review", "diff", "chat"])], [main([...paneNames, "review"])],
      [main(["review", "diff", "chat", "notes"])], [{ id: "a", panes: paneNames, bounds }], [main([]), main(paneNames)],
      [main(["review", "diff", "chat"]), { id: "a", panes: ["browser"] }], [main(["review", "diff", "chat"]), { id: "a", panes: ["browser"], bounds: { ...bounds, width: 0 } }],
      [main(paneNames), { id: "a", panes: [], bounds }], [main(["review", "diff"]), { id: "a", panes: ["chat"], bounds }, { id: "a", panes: ["browser"], bounds }],
    ]) expect(readArrangement(bad)).toBe(USUAL);
  });
});

describe("chat drafts", () => {
  it("edits a quote at the caret as one unit between two runs of typed text", () => {
    const cite = { source: "review", quote: "The original paragraph", note: "why?" } as const;
    const saved = spliceQuote([{ text: "one two" }], 4, cite);
    expect(saved.parts).toEqual([{ text: "one " }, cite, { text: " " }, { text: "two" }]);
    expect(lengthOf(saved.parts)).toBe(9);
    expect(adjacentQuote(saved.parts, saved.caret, true)).toBe(4);
    expect(adjacentQuote(saved.parts, 4, false)).toBe(4);
    const edit = spliceQuote(saved.parts, 4, { ...cite, note: "when?" }, true);
    expect(edit.parts[1]).toEqual({ ...cite, note: "when?" });
    const removed = spliceQuote(edit.parts, 4, undefined, true);
    expect(removed.parts.map(p => "text" in p && p.text).join("")).toBe("one two");
  });
});
