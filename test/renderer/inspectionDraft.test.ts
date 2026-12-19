import { describe, expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import { readSource, sameBase, type SourceApi } from "../../src/renderer/inspection/draft";

const id = "review" as ReviewId;
const path = "test.ts";
const base = { revision: "token", original: "a\n", value: "my draft\n", fingerprint: "old", ending: "\r\n" };
const failure = { ok: false, error: { message: "Local changes", code: "invalid_action" } } as const;

describe("source draft recovery", () => {
  it("matches a draft to its exact committed base, including the line endings and checkout", () => {
    expect(sameBase(base, { ...base, value: base.original })).toBe(true);
    for (const patch of [{ original: "b\n" }, { revision: "newer" }, { ending: "\n" }, { fingerprint: "changed" }]) {
      expect(sameBase(base, { ...base, ...patch })).toBe(false);
    }
  });

  it("reads a new fingerprint only for explicit comparison and never changes the draft revision", async () => {
    const api: SourceApi = {
      source: vi.fn<SourceApi["source"]>().mockResolvedValueOnce(failure).mockResolvedValueOnce(failure)
        .mockResolvedValueOnce({ ok: true, data: { text: "fresh\r\n", revision: "new token", tip: "sha" } }),
      diff: vi.fn<SourceApi["diff"]>().mockResolvedValue({ ok: true, data: { path, text: "partial", fingerprint: "new", from: "", to: "" } }),
      saveSource: vi.fn(),
    };
    await expect(readSource(api, id, path, base.fingerprint, false)).rejects.toThrow("Local changes");
    expect(api.diff).not.toHaveBeenCalled();
    const latest = await readSource(api, id, path, base.fingerprint, true);
    expect(api.source).toHaveBeenLastCalledWith(id, path, "new");
    expect(latest).toMatchObject({ original: "fresh\n", ending: "\r\n", revision: "new token", tip: "sha" });
    expect(sameBase(base, latest)).toBe(false);
    expect(api.saveSource).not.toHaveBeenCalled();
  });

  it("does not use diff text as a replacement for an unavailable or dirty checkout", async () => {
    const api: SourceApi = {
      source: vi.fn<SourceApi["source"]>().mockResolvedValue(failure),
      diff: vi.fn<SourceApi["diff"]>().mockResolvedValue({ ok: true, data: { path, text: "partial", fingerprint: "old", from: "", to: "" } }),
      saveSource: vi.fn(),
    };
    await expect(readSource(api, id, path, base.fingerprint, true)).rejects.toThrow("Local changes");
    expect(api.source).toHaveBeenCalledTimes(1);
    expect(api.saveSource).not.toHaveBeenCalled();
  });
});
