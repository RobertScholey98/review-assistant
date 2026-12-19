import { describe, expect, it } from "vitest";
import type { FileEffect, JournalEntry } from "../../src/core/coordination/types";
import type { ReviewView } from "../../src/core/types";
import { earlierEvents, eventTitle, refreshEvents, requestHistory } from "../../src/renderer/progress/journal";

const events = (...ids: number[]) => ids.map(seq => ({ seq } as JournalEntry));

describe("a changing journal", () => {
  it("retains earlier pages when the latest page overlaps, even across gaps in global sequence numbers", () => {
    const saved = { events: events(9, 7, 6, 1), older: 1 };
    const latest = { events: events(18, 16, 9), older: 9 };
    const all = refreshEvents(saved, latest);
    expect(all).toEqual({ events: events(18, 16, 9, 7, 6, 1), older: 1 });
    expect(earlierEvents(all, 6, { events: events(1) })).toBe(all);
    expect(earlierEvents(all, 1, { events: [] })).toEqual({ events: all.events });
  });

  it("drops a stale tail when the new window no longer overlaps and ignores a late page", () => {
    const latest = { events: events(803, 801), older: 801 };
    const result = refreshEvents({ events: events(90, 85), older: 85 }, latest);
    expect(result).toEqual(latest);
    expect(earlierEvents(result, 85, { events: events(84) })).toEqual(latest);
    expect(refreshEvents(result, { events: [] })).toEqual({ events: [] });
  });

  it("labels attempts conservatively and preserves unknown events", () => {
    expect(eventTitle({ kind: "dispatching" } as JournalEntry)).toBe("Contacting the writer");
    expect(eventTitle({ kind: "other_signal" } as JournalEntry)).toBe("other signal");
  });
});

describe("following an individual request", () => {
  const ref = { review: "example", chain: 7, seq: 1 };
  const asked = { ...ref, requestedAt: "2026-12-12T13:00:00Z", commits: ["abc"], replySeq: 2, files: ["planned.ts"] };
  const next = { ...asked, seq: 3, commits: ["def"], replySeq: 4, recovered: true };
  const original = { key: "first", thread: 9 };
  const replacement = { key: "latest", thread: 15 };
  const review = {
    review: { id: "example" }, sessions: [replacement, original], chains: [],
    itemChains: [{ n: 7, entries: [
      { kind: "reply", seq: 2, by: { kind: "author", thread: 9 }, text: "Done" },
      { kind: "reply", seq: 4, by: { kind: "author", thread: 15 }, text: "Recovered" },
    ] }],
    coordination: { assignments: [{ id: 1, requests: [asked, next, { ...asked, review: "another" }],
      attempts: [{ n: 1, thread: 9 }, { n: 2, thread: 15 }] }] },
  } as unknown as ReviewView;
  const effect = { review: "example", source: { kind: "assignment", id: 1 }, requests: [ref], path: "source.ts", commit: "abc", attempt: 1 };

  it("uses the recorded attempt and the exact request, never the last agent or planned scope", () => {
    const [later, first] = requestHistory(review, [
      effect, { ...effect, path: "extra.ts" },
      { ...effect, requests: [next], path: "other-request.ts" },
      { ...effect, source: { kind: "assignment", id: 77 }, path: "other-round.ts" },
      { ...effect, review: "another", path: "other-review.ts" },
      { ...effect, requests: [next], attempt: 2, path: "follow.ts", commit: "def" },
    ] as unknown as FileEffect[]);
    expect(first?.commits).toMatchObject([{ sha: "abc", paths: ["source.ts", "extra.ts"], writer: original }]);
    expect(first?.reply?.text).toBe("Done");
    expect(first?.responder).toBe(original);
    expect(later?.commits).toMatchObject([{ sha: "def", writer: replacement, paths: ["follow.ts"] }]);
    expect(later?.reply?.text).toBe("Recovered");
    expect(later?.responder).toBeUndefined();
  });

  it("does not infer the writer from the reply or an unlinked file change", () => {
    const rows = requestHistory(review, [{ ...effect, requests: [] }] as unknown as FileEffect[]);
    expect(rows).toHaveLength(2);
    for (const { commits } of rows) {
      expect(commits[0]?.paths).toEqual([]);
      expect(commits[0]?.writer).toBeUndefined();
    }
  });
});
