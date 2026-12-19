import { expect, it } from "vitest";
import type { ReviewView } from "../../src/core/types";
import type { CoordinatedRequest } from "../../src/core/coordination/types";
import { sharedRequests } from "../../src/renderer/feedback/evidence";
import { composerOffset } from "../../src/renderer/feedback/position";

const frame = { top: 92, bottom: 841 };
const title = { top: 104, bottom: 144 };
const draft = { top: 701, bottom: 843 };
const actions = { top: 809, bottom: 837 };

it("keeps the whole active field in view and stops moving once it fits", () => {
  const offset = composerOffset(frame, draft, true);
  expect(offset).toBe(10);
  expect(composerOffset(frame, { top: draft.top - offset, bottom: draft.bottom - offset }, true)).toBe(0);
  expect(composerOffset(frame, { top: 701, bottom: 880 }, true)).toBe(47);
  expect(composerOffset(frame, { top: 44, bottom: 224 }, true)).toBe(-56);
});

it("recovers a partial title after an active pane grows without moving an inactive reader", () => {
  const clamped = { top: 72, bottom: 112 };
  const field = { top: 678, bottom: 808 };
  expect(composerOffset(frame, field, true, clamped)).toBe(-25);
  expect(composerOffset(frame, field, false, clamped, actions)).toBe(0);
});

it("fits the saved draft near the title without dragging a reader to a distant draft", () => {
  expect(composerOffset(frame, draft, false, title, actions)).toBe(10);
  expect(composerOffset(frame, draft, false)).toBe(0);
  expect(composerOffset(frame, draft, false, { top: 95, bottom: 135 }, actions)).toBe(3);
  expect(composerOffset(frame, draft, false, { top: 93, bottom: 133 }, actions)).toBe(0);
  expect(composerOffset(frame, draft, true, { top: 93, bottom: 133 })).toBe(49);
  expect(composerOffset(frame, { top: 820, bottom: 962 }, false, title, { top: 928, bottom: 956 })).toBe(0);
});

it("relates only other requests for the exact commit and review, including distinct follow-ups", () => {
  const first = { review: "sample", chain: 2, seq: 1, commits: ["one", "two"] } as unknown as CoordinatedRequest;
  const follow = { ...first, seq: 3, commits: ["one"] };
  const other = { ...first, chain: 4 };
  const review = {
    review: { id: first.review },
    coordination: { assignments: [
      { requests: [first, follow, other] },
      { requests: [{ ...other, review: "elsewhere", chain: 5 }, { ...other, commits: ["three"], chain: 6 }, other] },
    ] },
  } as unknown as ReviewView;
  expect(sharedRequests(review, "one", [first])).toEqual(["Comment 2 · entry 3", "Comment 4"]);
  expect(sharedRequests(review, "one", [first, follow])).toEqual(["Comment 4"]);
  expect(sharedRequests(review, "two", [first])).toEqual(["Comment 4"]);
});
