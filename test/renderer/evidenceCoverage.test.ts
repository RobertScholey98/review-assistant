import { describe, expect, it } from "vitest";
import { repeatedExamples } from "../../src/core/decisions/repeated";
import type { Excerpt, FileView, ItemId } from "../../src/core/types";
import { coveragePreview } from "../../src/renderer/document/coverage";
import type { FileRow } from "../../src/renderer/sections";

const item = "settings" as ItemId;
const paths = ["Fuel", "Speed", "Billing", "Alerts"].map(leaf => "src/" + leaf + ".tsx");
const snippets = (path: string) => {
  const name = path.split("/").at(-1)!.slice(0, -4);
  return [
    { file: path, caption: "Import", before: "import Old", after: "import New" },
    { file: path, caption: "Caller", before: 'Old("' + name + '")', after: 'New("' + name + '")' },
  ];
};
const code = paths.flatMap(snippets);
const files = paths.map((path): FileView => ({
  path, status: "modified", items: [item], from: null, binary: false, added: 2, removed: 2,
  coverage: { approved: false, total: 2, covered: 0, gaps: [], selection: [], changed: false, unmapped: false, matches: [{ item, blocks: [0, 1] }] },
}));
const rows = files.map((file): FileRow => ({
  path: file.path, listed: true, change: file, excerpts: snippets(file.path), tests: [], note: null, shownBy: "2 excerpts",
}));

describe("repeated code evidence", () => {
  it("preserves every before and after including the file's own name", () => {
    expect(repeatedExamples(paths, code, 3)).toBe("named");
    expect(repeatedExamples(paths, code.filter(x => x.caption === "Import"), 3)).toBe("identical");
    expect(repeatedExamples(paths, [...code].reverse(), 3)).toBe("named");
  });

  it("does not excuse incomplete examples, duplicates, or an unrelated edit", () => {
    const altered = (last: Partial<Excerpt>) => [...code.slice(0, -1), { ...code.at(-1)!, ...last }];
    for (const given of [
      code.slice(0, -2), code.slice(1), altered({ after: "New('Other')" }), altered({ after: null }),
      altered({ after: 'New("Alerts") ' }), altered({ before: 'New("Alerts")' }), altered({ file: "extra.ts" }),
    ]) expect(repeatedExamples(paths, given, 3)).toBeNull();
    expect(repeatedExamples([...paths, paths[0]!], code, 3)).toBeNull();
    expect(repeatedExamples(paths, code, 1)).toBeNull();
    expect(repeatedExamples(paths, [...code, ...code], 3)).toBeNull();
  });

  it("names the covered changes across files rather than counting snippets", () => {
    const preview = coveragePreview(item, files, rows);
    expect(preview?.description).toBe("This item covers 8 changes across 4 files.");
    expect(preview?.pattern).toContain("file name");
    expect(preview?.rows.get(paths[0]!)).toMatchObject({ matched: 2, total: 2 });
  });

  it("counts a shared block once and distinguishes code approved elsewhere", () => {
    const file = files[0]!;
    const different = { ...file, coverage: { ...file.coverage!, matches: [
      { item, blocks: [1] }, { item: "other" as ItemId, blocks: [0, 1] },
    ], covered: 2, approved: true } };
    const preview = coveragePreview(item, [different, ...files.slice(1)], rows);
    expect(preview?.description).toBe("This item covers 7 of 8 changes across 4 files.");
    expect(preview?.pattern).toBeNull();
    expect(preview?.rows.get(file.path)).toMatchObject({ matched: 1, approved: true });
    expect(coveragePreview(item, [different], rows.slice(0, 1))?.description).toBe("This item covers 1 of 2 changes.");
  });

  it("does not claim a match for unavailable, unverified or metadata changes", () => {
    const first = files[0]!;
    const others = files.slice(1);
    for (const override of [{ total: null }, { matches: [] }, { total: 3, metadata: ["Executable"] }]) {
      const partial = { ...first, coverage: { ...first.coverage!, ...override } };
      expect(coveragePreview(item, [partial, ...others], rows)?.pattern).toBeNull();
    }
    expect(coveragePreview(item, [{ ...first, coverage: undefined }], rows)).toBeNull();
    expect(coveragePreview(item, [], rows)).toBeNull();
    expect(coveragePreview(item, [first], rows.slice(0, 1))).toBeNull();
  });
});
