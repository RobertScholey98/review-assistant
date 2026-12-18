import { describe, expect, it } from "vitest";
import type { ItemId } from "../../src/core/types";
import { recheckingDiff, type InspectionDiff } from "../../src/renderer/inspection/model";

const item = "queue" as ItemId;
const diff: InspectionDiff = {
  path: "queue.ts", text: "unchanged diff", from: "main", to: "feature", revision: "tip", fingerprint: "file",
  annotations: [{
    block: 0, item, title: "Queue", summary: "Delay", caption: "Retry", approved: true, decisionToken: "old",
  }],
};

describe("open code while approval decisions refresh", () => {
  it("retains the explanation without displaying a withdrawn approval or authorising a new one", () => {
    const interim = recheckingDiff(diff, "tip", "file", [{ id: item, approval: { state: "stale", at: "now" } }]);
    expect(interim?.annotations).toEqual([{ ...diff.annotations![0], approved: false, decisionToken: "" }]);
    expect(diff.annotations![0]).toMatchObject({ approved: true, decisionToken: "old" });
  });

  it("shows the confirmed decision on an item that still has it", () => {
    const interim = recheckingDiff(diff, "tip", "file", [{ id: item, approval: { state: "approved", at: "now" } }]);
    expect(interim?.annotations![0]).toMatchObject({ approved: true, decisionToken: "" });
  });

  it.each([["new", "file"], ["tip", "other"], [undefined, "file"], ["tip", undefined]])(
    "drops the comparison if a revision or fingerprint is different or unavailable (%s, %s)", (tip, file) => {
      expect(recheckingDiff(diff, tip, file, [])).toBeNull();
    },
  );
});
