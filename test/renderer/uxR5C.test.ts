import { describe, expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import { defaultSubject, draftsOf, reconciledDraft, resumeSourceDrafts, sameBase } from "../../src/renderer/inspection/draft";
import { ReviewMemory } from "../../src/renderer/navigation/storage";

const path = "src/validation.ts";
const draft = {
  fingerprint: "a".repeat(64), revision: "b".repeat(64), ending: "\n",
  original: "limit = 300", value: "limit = 120", subject: "Limit polling to 120 seconds",
};
const latest = {
  fingerprint: "c".repeat(64), revision: "d".repeat(64), ending: "\r\n",
  original: "limit = 360", value: "limit = 360",
};

describe("commit subject after resolving an overlap", () => {
  it("keeps a custom subject if the reviewer keeps their exact draft", () => {
    const result = reconciledDraft(draft, latest, draft.value);
    expect(result.subject).toBe(draft.subject);
    expect(sameBase(result, latest)).toBe(true);
    expect(result.prior).toEqual(draft);
  });

  it("starts a differing resolution with a neutral subject and restores the old draft on Undo", () => {
    const result = reconciledDraft(draft, latest, "limit = 180");
    expect(result.subject ?? defaultSubject(path)).toBe("Update validation.ts");
    expect(result.prior).toEqual(draft);
    expect(sameBase(result.prior!, latest)).toBe(false);
    expect(reconciledDraft(result.prior!, latest, result.value)).toEqual(result);
  });

  it.each(["limit = 180\n", latest.original])("keeps Undo and a new subject after editing to %j and reloading", (value) => {
    const id = "resolved-draft" as ReviewId;
    const memory = new ReviewMemory({}, id, {}, vi.fn());
    resumeSourceDrafts(memory);
    const result = reconciledDraft(draft, latest, "limit = 180");
    draftsOf(id).set(path, result);
    const edited = { ...result, subject: "Poll every three minutes", value };
    draftsOf(id).set(path, edited);
    memory.close();
    const fresh = new ReviewMemory({}, id, memory.fields, vi.fn());
    resumeSourceDrafts(fresh);
    expect(draftsOf(id).get(path)).toEqual(edited);
    expect(draftsOf(id).get(path)?.prior?.subject).toBe(draft.subject);
    fresh.close();
  });
});
