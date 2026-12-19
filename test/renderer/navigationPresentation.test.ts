import { describe, expect, it, vi } from "vitest";
import type { ItemId, ItemListing, ReviewListing, ReviewView } from "../../src/core/types";
import { privateNotice } from "../../src/renderer/notice";
import { alertsBetween } from "../../src/renderer/notify";
import { privateLabel } from "../../src/renderer/navigation/copy";
import { groupedFacts, statusFacts } from "../../src/renderer/navigation/notifications";
import { guideProgress } from "../../src/renderer/navigation/progress";

describe("guide progress", () => {
  const items = Array.from({ length: 303 }, (_, i) => ({
    id: "route-" + i,
    approval: { state: i === 0 ? "approved" : "none" },
  })) as ItemListing[];
  const first = items[0]!.id;
  const last = items.at(-1)!.id;
  const gone = "removed" as ItemId;

  it("counts only opens, independent of verdicts and removed marks", () => {
    expect(guideProgress(items, new Set([last, gone]), new Set([first, last, gone]), last)).toMatchObject({
      total: 303, seen: 1, parked: 2, position: 303,
    });
    expect(guideProgress(items.toReversed(), new Set(), new Set(), last).position).toBe(1);
  });

  it("keeps each mark visible in a 220px guide and small reviews in a single row", () => {
    expect(guideProgress(items.slice(0, 44), new Set(), new Set(), null)).toMatchObject({ position: 0, columns: null });
    const { columns } = guideProgress(items, new Set(), new Set(), first);
    expect(columns).toBe(51);
    expect((172 - columns! + 1) / columns!).toBeGreaterThanOrEqual(2);
  });
});

describe("private notification copy", () => {
  const id = "r_12345678";
  const source = "**Thread 4** changed [the route](https://example.invalid/page) in `dispatch.ts`.";
  const clean = "The agent changed the route in dispatch.ts.";

  it("preserves retry, expiry, severity and the reason for a failed action", () => {
    const action = { label: "Try again", run: vi.fn() };
    const notice = { title: "Couldn’t reconnect", detail: source, action, tone: "warning", ms: 8000 } as const;
    expect(privateNotice(notice)).toEqual({ ...notice, detail: clean });
    expect(notice.detail).toBe(source);
    expect(privateLabel("Reconnect to " + id + " · mcp:12345678-1234-abcd-0000-fedcba987654")).toBe("Reconnect to this review · this session");
    expect(privateLabel("Check src/session/cache.ts on line 13")).toBe("Check src/session/cache.ts on line 13");
  });

  it("keeps private keys and destinations intact when grouping and dismissing", () => {
    const review = {
      privateRuntime: true, review: { settledAt: null }, chains: [], itemChains: [], threads: [],
      items: [{ id: "trip", title: "Load trips", approval: { state: "none" } }],
      attention: [{ kind: "fix", id, item: "trip", at: "today", title: "### Pending fix", detail: source }],
    } as unknown as ReviewView;
    const facts = statusFacts(review);
    expect(facts[0]).toMatchObject({ title: "Pending fix", detail: clean, target: { page: { kind: "item", item: "trip" } } });
    expect(facts[0]?.key).toContain(id);
    expect(groupedFacts(facts, [facts[0]!.key])).toEqual([]);
  });

  it("describes a failed private session without leaking its thread or markdown in the system banner", () => {
    const row = { id, activity: { active: 1, waiting: 0 }, title: source, settledAt: null, threads: { failed: 0 } } as unknown as ReviewListing;
    const [alert] = alertsBetween([row], [{ ...row, threads: { open: 0, failed: 1 } }]);
    expect(alert).toEqual({ review: id, title: "A session couldn’t start", body: clean + " · Open to review" });
  });
});
