import { expect, it } from "vitest";
import type { ItemId, ItemListing } from "../../src/core/types";
import type { ContentsGroup } from "../../src/renderer/contents";
import { guideProgress, guideSelection } from "../../src/renderer/navigation/progress";

const last = "last" as ItemId;
const items = [{ id: last, approval: { state: "none" } }] as ItemListing[];
const group: ContentsGroup = { kind: "chapter", key: "chapter-2", n: 2, title: "Changes", items };

it("selects the checkpoint without losing the last item's reading or parking marks", () => {
  const stop = guideSelection([group], last, true);
  expect(stop).toEqual({ currentGroup: "chapter-2", activeItem: null, checkpointLabel: "Chapter 2 checkpoint" });
  expect(guideProgress(items, new Set([last]), new Set([last]), stop.activeItem)).toMatchObject({
    position: 0, seen: 1, parked: 1, steps: [{ id: last, state: "held" }],
  });
  expect(guideSelection([group], last, false)).toEqual({ currentGroup: "chapter-2", activeItem: last, checkpointLabel: null });
});

it("uses reading order groups when enabled and never invents a chapter number", () => {
  const path: ContentsGroup = { ...group, kind: "path", key: "path-last", n: 1 };
  expect(guideSelection([path], last, true).checkpointLabel).toBe("Group 1 checkpoint");
  expect(guideSelection([{ ...path, kind: "unplaced", n: null }], last, true).checkpointLabel).toBe("Checkpoint");
  expect(guideSelection([], last, true).checkpointLabel).toBeNull();
});
