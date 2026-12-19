import { expect, it } from "vitest";
import { blockCaptions, changeBlocks, diffRows } from "../../src/renderer/diff";
import { buildTree } from "../../src/renderer/tree";

it("treats replacements and adjacent no-newline notices as a single reviewable change", () => {
  const rows = diffRows("@@ -1,4 +1,5 @@\n before\n-one\n+two\n+three\n gap\n-end\n\\ No newline at end of file\n+last\n");
  expect(changeBlocks(rows)).toEqual([
    { start: 2, end: 5, added: 2, removed: 1 },
    { start: 6, end: 9, added: 1, removed: 1 },
  ]);
});


it("keeps files with no linked item discoverable after independent approval", () => {
  const files = [{ path: "example.ts", added: 1, removed: 1, binary: false, from: null, status: "modified" as const, items: [] }];
  const uncovered = buildTree(files, () => undefined, "uncovered", () => "approved");
  expect(uncovered).toMatchObject({ approved: 1, uncovered: 1, total: 1 });
  expect(buildTree(files, () => undefined, "open", () => "approved").total).toBe(0);
});

it("only places a caption when the supplied sides match one block on whole lines", () => {
  const rows = diffRows("@@ -1,3 +1,3 @@\n-one\n+  two\n gap\n-three\n+  two\n");
  const excerpt = { file: "f", before: "one", after: "two", caption: "First replacement" };
  expect(blockCaptions(rows, changeBlocks(rows), [
    excerpt,
    { ...excerpt, before: null, caption: "Ambiguous" },
    { ...excerpt, before: "ree", caption: "Partial line" },
    { ...excerpt, after: "old", caption: "Outdated" },
  ])).toEqual(new Map([[1, ["First replacement"]]]));
});
