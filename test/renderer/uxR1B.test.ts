import { describe, expect, it, vi } from "vitest";
import type { Excerpt, FileView, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import { approvalScope } from "../../src/renderer/document/coverage";
import { excerptRows, excerptSources } from "../../src/renderer/document/excerpt";
import { sourceLink } from "../../src/renderer/sourceLink";

const item = { id: "range" as ItemId, decisionToken: "current" };
const file = (path: string, blocks: number[]): FileView => ({
  path, from: null, items: [item.id], status: "modified", binary: false, added: 3, removed: 2,
  coverage: {
    approved: true, covered: 2, gaps: [], changed: false, unmapped: false, selection: "all", total: 2,
    matches: [{ item: "other" as ItemId, blocks: [0, 1] }, { item: item.id, blocks }],
  },
});
const review = {
  git: { kind: "ok" } as ReviewView["git"],
  items: [{ ...item, freshness: "behind" } as ItemListing],
  files: [file("a.ts", [1]), file("b.ts", [0, 1])],
};

describe("item decision scope", () => {
  it("counts only current matches regardless of file approval or the age of the explanation", () => {
    expect(approvalScope(review, item)).toBe("3 of 4 changes · 2 files");
    expect(approvalScope({ ...review, files: [file("a.ts", [])] }, item)).toBe("No code included");
    expect(approvalScope({ ...review, files: [] }, item)).toBe("No code included");
    expect(approvalScope({ ...review, files: [file("a.ts", [0, 1])] }, item)).toBe("2 changes");
  });

  it("does not borrow a different comparison or invent a missing total", () => {
    expect(approvalScope(review, { ...item, decisionToken: "old" })).toBe("Code scope unavailable");
    const a = file("a.ts", []);
    expect(approvalScope({ ...review, files: [{ ...a, coverage: undefined }] }, item)).toBe("Code scope unavailable");
    const unknown = { ...a, coverage: { ...a.coverage!, total: null } };
    expect(approvalScope({ ...review, files: [unknown, file("b.ts", [1])] }, item)).toBe("1 verified change · 2 files");
  });
});

describe("shared story and evidence targets", () => {
  const excerpt: Excerpt = { file: "a.ts", before: "shared\nold", after: "shared\nnew", caption: "Updated" };
  const from = {} as HTMLElement;
  const locations = { available: [excerpt.file], lines: [18], revision: "tip" };
  it("passes the initiating button, changed line and revision to the viewer", () => {
    const open = vi.fn();
    const links = excerptSources([excerpt], locations, "tip", open);
    links.open(excerpt.file, from, links.line(excerpt, excerptRows(excerpt)) ?? undefined);
    expect(open).toHaveBeenCalledWith("a.ts", from, 19, "tip");
  });

  it("opens the file without a line for missing, stale, ambiguous or deleted quotations", () => {
    for (const [x, where] of [
      [excerpt, undefined], [excerpt, { ...locations, revision: "old" }],
      [excerpt, { ...locations, lines: [null] }], [{ ...excerpt, after: null }, locations],
    ] as const) {
      const open = vi.fn((path, _from, line, revision) => sourceLink(path, item.id, line, revision));
      const links = excerptSources([x], where, "tip", open);
      links.open(x.file, from, links.line(x, excerptRows(x)) ?? undefined);
      const request = open.mock.results[0]!.value;
      expect(request.path).toBe("a.ts");
      expect(request).not.toHaveProperty("focusLine");
      expect(request).not.toHaveProperty("focusRevision");
    }
  });
});
