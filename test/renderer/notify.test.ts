import { describe, expect, it } from "vitest";
import type { ProjectId, ReviewId, ReviewListing } from "../../src/core/types";
import { alertsBetween } from "../../src/renderer/notify";

const listing = (id: string, failed: number, fields: Partial<ReviewListing> = {}): ReviewListing => ({
  id: id as ReviewId,
  projectId: "p_0123456789ab" as ProjectId,
  title: `Review ${id}`,
  base: "main",
  tip: "feature",
  createdAt: "2026-01-01T00:00:00.000Z",
  settledAt: null,
  projectName: "shop",
  tally: { total: 2, approved: 0, stale: 0, inThread: 1, commented: 0, none: 1 },
  threads: { open: 1, failed },
  generating: false,
  merged: false,
  activeAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});

describe("alertsBetween", () => {
  it("raises one alert for a review whose count of failed starts rose", () => {
    const alerts = alertsBetween([listing("r_aaaaaa", 0), listing("r_bbbbbb", 1)], [listing("r_aaaaaa", 2), listing("r_bbbbbb", 1)]);
    expect(alerts).toEqual([{ review: "r_aaaaaa", title: "A thread couldn't start", body: "Review r_aaaaaa · Open it to retry" }]);
  });

  it("says nothing of a count that held or fell, a settled review, a review it hadn't seen, or threads that started", () => {
    expect(alertsBetween([listing("r_aaaaaa", 1)], [listing("r_aaaaaa", 1)])).toEqual([]);
    expect(alertsBetween([listing("r_aaaaaa", 2)], [listing("r_aaaaaa", 1)])).toEqual([]);
    expect(alertsBetween([listing("r_aaaaaa", 0)], [listing("r_aaaaaa", 1, { settledAt: "2026-01-02T00:00:00.000Z" })])).toEqual([]);
    expect(alertsBetween([], [listing("r_aaaaaa", 1)])).toEqual([]);
    expect(alertsBetween([listing("r_aaaaaa", 0)], [listing("r_aaaaaa", 0, { threads: { open: 3, failed: 0 }, generating: true })])).toEqual([]);
  });
});
