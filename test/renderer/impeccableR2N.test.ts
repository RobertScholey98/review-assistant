import { expect, it } from "vitest";
import type { FileCoverage, FileView, ItemId, ItemListing } from "../../src/core/types";
import { fileProgress } from "../../src/renderer/navigation/fileProgress";

const item = "delay" as ItemId;
const items = [{ id: item, status: "approved" }] as ItemListing[];
const coverage: FileCoverage = {
  total: 2, covered: 1, gaps: [1], approved: false, changed: false, unmapped: false, selection: [0],
};
const change = { added: 2, removed: 0, status: "modified", binary: false, from: null } as const;
const files: FileView[] = [
  { ...change, path: "unlinked.ts", fingerprint: "now", items: [], coverage: { ...coverage, unmapped: true, selection: [], covered: 0 } },
  { ...change, path: "linked.ts", fingerprint: "new", items: [item], coverage },
  { ...change, path: "done.ts", items: [item], coverage: { ...coverage, approved: true, covered: 2, gaps: [] } },
];

it("counts missing evidence even for approved files and keeps stale decisions open", () => {
  const decisions = new Map([
    ["unlinked.ts", { kind: "file", path: "unlinked.ts", fingerprint: "now", value: "all" }],
    ["linked.ts", { kind: "file", path: "linked.ts", fingerprint: "old", value: "all" }],
  ] as const);
  for (const filter of ["all", "open", "uncovered"] as const) {
    const { counts, tree } = fileProgress({ items, files }, decisions, filter);
    expect(counts).toEqual({ all: 3, open: 1, uncovered: 2 });
    expect(tree.total).toBe(counts[filter]);
    if (filter === "open") expect(tree.files.map(f => f.state)).toEqual(["stale"]);
    if (filter === "uncovered") expect(tree.files).toMatchObject([
      { name: "linked.ts", state: "stale" }, { name: "unlinked.ts", state: "approved" },
    ]);
  }
});

it("keeps partially approved files in the open count even with all linked items approved", () => {
  const { counts, tree } = fileProgress({ items, files }, new Map(), "open");
  expect(counts).toEqual({ all: 3, open: 2, uncovered: 2 });
  expect(tree.files).toMatchObject([
    { name: "linked.ts", state: "partial" }, { name: "unlinked.ts", state: "uncovered" },
  ]);
});
