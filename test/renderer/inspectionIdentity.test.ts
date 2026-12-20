import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FileChange, ReviewId } from "../../src/core/types";
import { FileDetails } from "../../src/renderer/inspection/FileDetails";
import { fileCategory, nameParts, tabPath } from "../../src/renderer/inspection/identity";
import { defaultSubject, draftsOf, resumeSourceDrafts, SUBJECT_LIMIT } from "../../src/renderer/inspection/draft";
import { ReviewMemory } from "../../src/renderer/navigation/storage";

const change: FileChange = { path: "src/icon.bin", from: "assets/icon.bin", added: 0, removed: 0, binary: true, status: "renamed" };

describe("file identity", () => {
  it("distinguishes same-leaf tabs, numeric suffixes, renames, moves and deletions", () => {
    const paths = ["src/api/index.ts", "test/api/index.ts", "app/index.ts"];
    expect(paths.map(path => tabPath(path, paths))).toEqual(paths);
    expect(tabPath("app/index.ts", ["app/index.ts", "app/entry.ts"])).toBe("index.ts");
    expect(nameParts("src/VehicleTelemetryDriver017.ts")).toEqual({ folder: "src/", stem: "VehicleTelemetryDriv", tail: "er017.ts" });
    expect(fileCategory(change)).toBe("Moved");
    expect(fileCategory({ ...change, from: "src/other.bin" })).toBe("Renamed");
    expect(fileCategory({ ...change, status: "deleted", from: null })).toBe("Deleted");
  });

  it("shows both paths, full Git ids, modes and exact sizes including zero", () => {
    const objects = {
      before: { oid: "a".repeat(40), bytes: 0, mode: "100644" },
      after: { oid: "b".repeat(64), bytes: 2035, mode: "100755" },
    };
    const html = renderToStaticMarkup(createElement(FileDetails, { change, path: change.path, objects, metadata: [] }));
    for (const term of [change.path, change.from!, objects.before.oid, objects.after.oid, "100644", "100755", "0 bytes", "2,035 bytes"]) {
      expect(html).toContain(term);
    }
  });

  it("distinguishes absence from unknown byte counts and works with an older response", () => {
    const props = { path: change.path, change: { ...change, status: "deleted" as const, from: null }, metadata: [] };
    const objects = { before: { oid: "a".repeat(40), bytes: null, mode: "160000" }, after: null };
    const html = renderToStaticMarkup(createElement(FileDetails, { ...props, objects }));
    expect(html).toContain("Size unavailable");
    expect(html).toContain("Deleted");
    expect(html).not.toContain("0 bytes");
    expect(renderToStaticMarkup(createElement(FileDetails, props))).toContain("Object details unavailable");
  });
});

describe("local commit subject", () => {
  it("keeps a single line within the limit, preserving the useful filename", () => {
    expect(defaultSubject("src/settings.ts")).toBe("Update settings.ts");
    const subject = defaultSubject("lib/" + "📄".repeat(50) + "\n\u2028settings.ts");
    expect(subject.length).toBeLessThanOrEqual(SUBJECT_LIMIT);
    expect(subject).toMatch(/settings\.ts$/);
    expect(subject).not.toMatch(/[\n\u2028]/);
  });

  it("persists the optional subject alongside the source and original recovery draft", () => {
    const id = "local" as ReviewId;
    const memory = new ReviewMemory({}, id, {}, vi.fn());
    resumeSourceDrafts(memory);
    const prior = { fingerprint: "a".repeat(64), revision: "b".repeat(64), ending: "\n", original: "1", value: "2", subject: "Increase the limit" };
    const draft = { ...prior, fingerprint: "c".repeat(64), prior, value: "3", subject: "Triple the limit" };
    draftsOf(id).set("src/limit.ts", draft);
    memory.close();
    const fresh = new ReviewMemory({}, id, memory.fields, vi.fn());
    resumeSourceDrafts(fresh);
    expect(draftsOf(id).get("src/limit.ts")).toEqual(draft);
    fresh.close();
  });
});
