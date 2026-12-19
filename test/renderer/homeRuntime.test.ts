import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ProjectId, ReviewId, ReviewListing } from "../../src/core/types";
import { HomeOverview } from "../../src/renderer/Home";

vi.mock(import("../../src/renderer/time"), async load => ({ ...await load(), useNow: () => Date.now() }));

const row: ReviewListing = {
  id: "r_aaaaaa" as ReviewId, projectId: "p_0123456789ab" as ProjectId,
  title: "Inventory", projectName: "Shop", base: "main", tip: "feature",
  createdAt: "2026-01-01", activeAt: "2026-01-01", settledAt: null,
  tally: { total: 0, approved: 0, stale: 0, inThread: 0, commented: 0, none: 0 },
  threads: { open: 1, failed: 0 }, generating: true, merged: false,
};

function home(reviews: ReviewListing[]) {
  return renderToStaticMarkup(createElement(HomeOverview, {
    reviews, error: null, query: "", archiveOpen: false,
    onQuery: vi.fn(), onArchiveOpen: vi.fn(), onRetry: vi.fn(), onReview: vi.fn(),
    onNew: vi.fn(), onProjects: vi.fn(), onSettle: vi.fn(), onBringBack: vi.fn(), onDelete: vi.fn(),
  }));
}

it("offers projects and the independent writer on an empty private home", () => {
  const html = home([]);
  expect(html).toContain("data-projects-open");
  expect(html).toContain("/start-review");
  expect(html).not.toContain("/use-review");
});

it("keeps private actions on a review with no activity yet", () => {
  const html = home([row]);
  expect(html).toContain('aria-label="Archive Inventory"');
  expect(html).not.toContain("data-card-threads");
});

it("keeps archive and project controls available during a session", () => {
  const html = home([{ ...row, activity: { active: 1, waiting: 1 } }]);
  expect(html).toContain('aria-label="Archive Inventory"');
  expect(html).toContain("data-projects-open");
  expect(html).toContain("data-card-sessions");
});
