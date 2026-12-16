import { describe, expect, it } from "vitest";
import type { ChangeHistory, HistoryQuery } from "../../src/core/history/types";
import type { ItemId } from "../../src/core/types";
import { comparison, fileChoices, revisions, switchDirection } from "../../src/renderer/history/comparison";

const path = "src/interval.ts";
const common: ChangeHistory = {
  path, base: "base", head: "current", from: "approved", to: "current", reverse: false,
  points: [
    { sha: "current", kind: "block", at: "today" },
    { sha: "approved", kind: "item", item: "refresh" as ItemId, at: "yesterday" },
    { sha: "older", kind: "file", at: "last week" },
  ],
  commits: [{ sha: "fix", author: "Demo", origin: "fix", paths: [path], chains: [], subject: "Update interval" }],
  files: [{ path, from: null, status: "modified", added: 1, removed: 1, binary: false }],
  diff: { path, text: "@@ -1 +1 @@\n-120\n+45", from: "approved", to: "current" },
};
const fix = { ...common, selected: "fix", to: "fix" };
const query: HistoryQuery = { path, commit: "fix", reverse: true };
const reverse: ChangeHistory = {
  ...fix, reverse: true, from: "fix", to: "approved", revert: { token: "checked" },
  diff: { path, from: "fix", to: "approved", text: "@@ -1 +1 @@\n-60\n+120" },
};

describe("file history", () => {
  it("names the actual starting approval even with a newer decision at the tip", () => {
    expect(revisions(common)).toMatchObject({ from: "Item approval", to: "Current", points: common.points.slice(0, 2) });
    expect(revisions({ ...common, from: "older" }).from).toBe("File approval");
    expect(revisions({ ...common, from: "current", diff: null }).from).toBe("Block approval");
    expect(revisions({ ...common, from: "base" }).from).toBe("Comparison base");
    expect(comparison(common, { path }).mode).toBe("total");
  });

  it("distinguishes a forward commit, a historical inverse and an applicable change", () => {
    expect(revisions(fix)).toMatchObject({ from: "Parent", to: "Selected" });
    expect(comparison(fix, { path, commit: "fix" })).toMatchObject({ mode: "commit", confirmation: undefined });
    expect(revisions(reverse)).toMatchObject({ from: "Selected", to: "Parent" });
    expect(comparison(reverse, query)).toMatchObject({ mode: "preview", confirmation: { path, commit: "fix", token: "checked" } });
    for (const overlap of [[], [path]]) {
      const refused = { ...reverse, revert: { reason: "Possible dependency" }, subsequent: [{ sha: "current", subject: "Change", overlap }] };
      expect(comparison(refused, query)).toMatchObject({ mode: "blocked", reason: "Possible dependency", confirmation: undefined });
    }
  });

  it("never offers confirmation for an absent token, missing patch or mismatched comparison", () => {
    for (const input of [{ ...query, path: "other" }, { ...query, commit: "other" }, { ...query, reverse: false }]) {
      expect(comparison(reverse, input).confirmation).toBeUndefined();
    }
    for (const patch of [{ revert: undefined }, { revert: { token: "" } }, { from: "other" }, { diff: null }, { files: [] }]) {
      expect(comparison({ ...reverse, ...patch }, query)).toMatchObject({ mode: "blocked", confirmation: undefined });
    }
  });

  it("follows a selected binary rename in both directions without retargeting the review", () => {
    const rename = { path: "new/logo.png", from: "old/logo.png", status: "renamed", added: 0, removed: 0, binary: true } as const;
    const binary = { ...fix, files: [...fix.files, rename], diff: { path: rename.path, text: null, from: "approved", to: "fix" } };
    expect(fileChoices(binary)[1]).toEqual({ value: rename.path, label: "Moved · binary · old/logo.png → new/logo.png" });
    expect(switchDirection(binary)).toEqual({ ...query, file: rename.path });
    const flipped = { ...reverse, files: [...reverse.files, { ...rename, path: rename.from, from: rename.path }],
      diff: { ...binary.diff, path: rename.from, from: "fix", to: "approved" } };
    expect(switchDirection(flipped)).toEqual({ ...query, reverse: false, file: rename.from });
    expect(comparison(flipped, switchDirection(binary)).confirmation?.path).toBe(path);
  });
});
