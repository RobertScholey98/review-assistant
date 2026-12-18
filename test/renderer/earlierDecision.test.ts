import { expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { decisionDraft, draftBuffer, draftPatch } from "../../src/renderer/verification/drafts";

const review = "r_history" as ReviewId;
const commit = "a".repeat(40);
const other = commit.slice(0, -1) + "b";
const draft = { title: "Tracking", body: "Saved text" };

it("reads only the private draft belonging to the earlier owner and full commit", async () => {
  const navigation = vi.fn().mockResolvedValue({ ok: true, data: draftPatch(draft, commit, "mine") });
  const api = { navigation } as unknown as Api;
  expect(await decisionDraft(api, review, other, "mine")).toEqual({ text: undefined });
  expect(await decisionDraft(api, review, commit, "peer")).toEqual({ text: undefined });
  expect(await decisionDraft(api, review, commit, "mine")).toMatchObject({ text: draft });
  expect(navigation).toHaveBeenCalledWith(review);
});

it("keeps an edit awaiting retry private and leaves its save to the editor", async () => {
  const navigation = vi.fn().mockResolvedValue({ ok: true, data: draftPatch(draft, commit, "mine") });
  const saveNavigation = vi.fn().mockResolvedValue({ ok: false });
  const api = { navigation, saveNavigation } as unknown as Api;
  const editor = draftBuffer(api, review, vi.fn());
  editor.memory.patch(draftPatch({ ...draft, body: "Local edit" }, commit, "mine"));
  expect(await editor.release()).toBe(false);
  saveNavigation.mockClear();
  expect(await decisionDraft(api, review, commit, "mine")).toMatchObject({ text: { body: "Local edit" } });
  expect(await decisionDraft(api, review, commit, "peer")).toEqual({ text: undefined });
  expect(saveNavigation).not.toHaveBeenCalled();
  saveNavigation.mockResolvedValue({ ok: true });
  expect(await draftBuffer(api, review, vi.fn()).release()).toBe(true);
});
