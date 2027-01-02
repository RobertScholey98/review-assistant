import { describe, expect, it, vi } from "vitest";
import type { DiveN, ItemId, Result, ReviewId } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { commentDraftsOf } from "../../src/renderer/chainDrafts";
import { draftsOf, setOpenDiveDraft } from "../../src/renderer/diveDrafts";
import { draftsOf as sourceDrafts } from "../../src/renderer/inspection/draft";
import { resumeDrafts } from "../../src/renderer/navigation/drafts";
import { holdsWords, navigationStore, ReviewMemory, type Fields } from "../../src/renderer/navigation/storage";

const id = "r_abcdef" as ReviewId;
const other = "r_ghijkl" as ReviewId;
const item = "pencil" as ItemId;
const dive = 2 as DiveN;
const ok = { ok: true, data: null } as const;
const fail = { ok: false, error: { code: "unavailable", message: "offline" } } as const;
function deferred<T>() {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { complete = resolve; });
  return { promise, complete };
}

describe("navigation writes", () => {
  it("holds desktop shutdown for writes from every review and the final edit, even mid-save", async () => {
    const first = deferred<Result<null>>();
    const last = deferred<Result<null>>();
    const saveNavigation = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise).mockResolvedValue(ok);
    const store = navigationStore({ saveNavigation } as unknown as Api, vi.fn());
    const a = await store.load(id);
    const b = await store.load(other);
    a.patch({ body: "pending" });
    a.flush();
    a.patch({ body: "final" });
    b.patch({ body: "other" });
    const settled = vi.fn();
    const saving = store.drain().then(settled);
    expect(saveNavigation).toHaveBeenCalledWith(id, expect.objectContaining({ body: "final" }));
    expect(saveNavigation).toHaveBeenCalledWith(other, expect.objectContaining({ body: "other" }));
    last.complete(ok);
    await last.promise;
    expect(settled).not.toHaveBeenCalled();
    first.complete(fail);
    await saving;
    expect(settled).toHaveBeenCalledWith(true);
    expect(saveNavigation).toHaveBeenCalledTimes(3);
    store.close();
  });

  it("retries a failed close save once, reports persistent loss, and can still save later", async () => {
    const saveNavigation = vi.fn().mockResolvedValue(fail);
    const memory = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
    memory.patch({ body: "save me" });
    expect(await memory.drain()).toBe(false);
    expect(saveNavigation).toHaveBeenCalledTimes(2);
    saveNavigation.mockResolvedValue(ok);
    expect(await memory.drain()).toBe(true);
    expect(saveNavigation.mock.calls[2]).toEqual(saveNavigation.mock.calls[0]);
    memory.close();
  });

  it("asks at a close only over a field that can hold the user's words, and still tries to save every field", async () => {
    const saveNavigation = vi.fn().mockResolvedValue(fail);
    const memory = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
    const places: Fields = {
      page: { kind: "overview" }, back: [], tabs: { open: [] }, tab: "files", guide: { open: true, width: 280 }, passages: [["overview:reading", { top: 40 }]],
      files: [["src/a.ts", [0, 120]]], chapter: "c1", chapterItem: item, chapterPlaces: [], chapterLayouts: {}, treeFilter: "open", parkedViewer: { open: [] },
      viewerWidth: 520, sourceOnly: true, chatOpen: true, browserOpen: false, browserTabs: { urls: ["http://localhost:3000"], active: 0 }, paneWindows: [],
      notificationReads: ["n1"], commentAccess: { ask: true }, explainer: null, explainerOffsets: { intro: 12 }, indexFiles: true, indexOpen: false,
      panes: { viewer: 500 }, diff: { layout: "split", wrap: false }, folds: [], inOrder: true, offerDismissed: "phone 2026-01-01T00:00:00.000Z",
      ['chatScroll/"pencil"']: 300, ['chatModel/"pencil"']: { provider: "codex", model: "m", effort: "low" }, ['chatSeen/"pencil"']: 4,
      "panels/review-diff": [600, 400], "evidence:pencil": ["src/a.ts"], "fileIndex:pencil": true, "references:overview": { query: "lock", group: "", filter: "", top: 0 },
      "story:pencil:2:intro": true, "learn-3-position": { top: 80 },
    };
    expect(Object.keys(places).filter(holdsWords)).toEqual([]);
    memory.patch(places);
    expect(await memory.drain()).toBe(true);
    // Both attempts carried every field: a place is still worth saving, only not worth a question.
    expect(saveNavigation).toHaveBeenCalledTimes(2);
    expect(saveNavigation.mock.calls[1]![1]).toMatchObject(places);

    const words: Fields = {
      comments: [["pencil", "Why a lock?"]], dives: [[2, { item, text: "What holds it?" }]], startingDive: "Where is it taken?", submissions: [],
      ['chat/"pencil"']: [{ text: "And on Windows?" }], ['chatComment/"pencil"']: { turn: 1, text: "Use a mutex." }, ['chatFiles/"pencil"']: [{ id: "f1" }],
      ["sourceDraft/" + "a".repeat(64)]: ["src/a.ts", { value: "let a;" }], "finishDraft/mine/abc": { title: "Locks", body: "Adds one." }, finishDraft: "finishDraft/mine/abc",
      "finishDraft/mine/abc/undo": { title: "", body: "" }, "learn-3-draft": { text: "Explain the retry." }, settings: { modelGuidance: "Small models." },
      // A field nobody has listed can hold words until someone says it can't.
      somethingNew: 1, "learn-3-positions": 1, chatScroll: 1,
    };
    for (const [name, value] of Object.entries(words)) {
      expect(holdsWords(name), name).toBe(true);
      const one = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
      one.patch({ tab: "files", [name]: value });
      expect(await one.drain(), name).toBe(false);
      one.close();
    }

    memory.close();

    // A word field that was saved stops counting, whatever becomes of the places sent after it.
    const later = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
    saveNavigation.mockResolvedValueOnce(ok);
    later.patch({ comments: [["pencil", "Why a lock?"]] });
    later.flush();
    await Promise.resolve();
    later.patch({ tab: "items" });
    expect(await later.drain()).toBe(true);
    later.close();
  });

  it("asks over words whose save is still on its way when the close has tried twice, and not over a place", async () => {
    vi.useFakeTimers();
    try {
      for (const [typed, saved] of [[{ comments: [["pencil", "Why a lock?"]] }, false], [{ treeFilter: "open" }, true]] as const) {
        const second = deferred<Result<null>>();
        const saveNavigation = vi.fn().mockResolvedValueOnce(fail).mockReturnValueOnce(second.promise).mockReturnValue(new Promise(() => {}));
        const memory = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
        memory.patch({ tab: "files" });
        const draining = memory.drain();
        await vi.advanceTimersByTimeAsync(0);
        expect(saveNavigation).toHaveBeenCalledTimes(2);
        // Typed while the second attempt is out. Its own save starts when that attempt is answered, and has no answer yet.
        memory.patch(typed);
        await vi.advanceTimersByTimeAsync(200);
        second.complete(fail);
        expect(await draining).toBe(saved);
        expect(saveNavigation.mock.calls.at(-1)![1]).toMatchObject(typed);
        memory.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits a moment for a hanging save that carries only places, and all the way for one that carries words", async () => {
    vi.useFakeTimers();
    try {
      const saveNavigation = vi.fn().mockReturnValue(new Promise(() => {}));
      const places = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
      places.patch({ tab: "files" });
      const answered = vi.fn();
      void places.drain().then(answered);
      await vi.advanceTimersByTimeAsync(400);
      expect(answered).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(answered).toHaveBeenCalledWith(true);
      places.close();

      const words = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
      words.patch({ tab: "files", comments: [["pencil", "Why a lock?"]] });
      const saved = vi.fn();
      void words.drain().then(saved);
      await vi.advanceTimersByTimeAsync(5000);
      expect(saved).not.toHaveBeenCalled();
      words.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hydrates once before editing, reads other reviews independently, retries failed reads", async () => {
    const slow = deferred<Result<Fields>>();
    const navigation = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(fail).mockResolvedValueOnce({ ok: true, data: { tab: "files" } });
    const store = navigationStore({ navigation } as unknown as Api, vi.fn());
    const first = store.load(id);
    const again = store.load(id);
    expect(navigation).toHaveBeenCalledTimes(1);
    await expect(store.load(other)).rejects.toThrow("offline");
    const second = await store.load(other);
    expect(second.fields.tab).toBe("files");
    slow.complete({ ok: true, data: { tab: "items" } });
    const memory = await first;
    memory.patch({ tab: "files" });
    expect(await again).toBe(memory);
    expect(await store.load(id)).toBe(memory);
    expect(navigation).toHaveBeenCalledTimes(3);
    store.close();
  });

  it("serializes and coalesces bursts while letting a shutdown send the latest edits immediately", async () => {
    const slow = deferred<Result<null>>();
    const saveNavigation = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(ok);
    const memory = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
    memory.patch({ page: 1, tab: "items" });
    memory.flush();
    memory.patch({ page: 2 });
    memory.patch({ page: 3 });
    memory.flush();
    expect(saveNavigation).toHaveBeenCalledTimes(1);
    memory.flush(true);
    expect(saveNavigation).toHaveBeenCalledTimes(2);
    const last = saveNavigation.mock.calls[1]![1];
    expect(last._writtenAt).toBeGreaterThan(saveNavigation.mock.calls[0]![1]._writtenAt);
    expect(last.page).toBe(3);
    expect(last.tab).toBeUndefined();
    slow.complete(fail);
    await slow.promise;
    memory.flush();
    expect(saveNavigation.mock.calls.at(-1)![1].page).toBeUndefined();
    expect(saveNavigation.mock.calls.at(-1)![1].tab).toBe("items");
    expect(saveNavigation.mock.calls.at(-1)![1]._writtenAt).toBe(saveNavigation.mock.calls[0]![1]._writtenAt);
    memory.close();
  });

  it("never gives two different saves the same stamp, though the clock stands still, and sends a failed one again as it was", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    try {
      const saveNavigation = vi.fn().mockResolvedValueOnce(fail).mockResolvedValue(ok);
      const failed = vi.fn();
      const memory = new ReviewMemory({ saveNavigation }, id, {}, failed);
      memory.patch({ body: "one" });
      memory.flush();
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
      for (const body of ["two", "three", "four"]) {
        memory.patch({ body });
        memory.flush(true);
      }
      await memory.drain();
      const sent = saveNavigation.mock.calls.map(([, patch]) => [patch._writtenAt, patch.body]);
      // Four different saves, four stamps that rise. The first was never sent again, since its field was edited since.
      expect(sent.map(([, body]) => body)).toEqual(["one", "two", "three", "four"]);
      expect(new Set(sent.map(([stamp]) => stamp)).size).toBe(4);
      expect(sent.map(([stamp]) => stamp)).toEqual([...sent.map(([stamp]) => stamp)].sort((a, b) => a - b));
      memory.close();
    } finally {
      clock.mockRestore();
    }
  });

  it("stamps above the highest stamp the host holds, so its saves are the newer ones after the clock went back", async () => {
    const saveNavigation = vi.fn().mockResolvedValue(ok);
    // The page before saved at a stamp an hour ahead of this page's clock.
    const ahead = performance.timeOrigin + performance.now() + 3_600_000;
    const navigation = vi.fn().mockResolvedValue({ ok: true, data: { body: "before", _writtenAt: ahead } });
    const store = navigationStore({ navigation, saveNavigation } as unknown as Api, vi.fn());
    const memory = await store.load(id);
    // The host's stamp is no field of the review.
    expect(memory.fields).toEqual({ body: "before" });
    memory.patch({ body: "after" });
    memory.patch({ tab: "files" });
    await memory.drain();
    expect(saveNavigation).toHaveBeenCalledTimes(1);
    const [, patch] = saveNavigation.mock.calls[0]!;
    expect(patch).toMatchObject({ body: "after", tab: "files" });
    expect(patch._writtenAt).toBeGreaterThan(ahead);
    expect(patch._writtenAt).toBeLessThan(ahead + 1);
    store.close();
  });

  it("does not reinsert a review whose read completes after deletion", async () => {
    const read = deferred<Result<Fields>>();
    const api = { navigation: () => read.promise };
    const store = navigationStore(api as unknown as Api, vi.fn());
    const pending = store.load(id);
    store.forget(id);
    read.complete({ ok: true, data: { tab: "files" } });
    await expect(pending).rejects.toThrow("removed");
    store.close();
  });

  it("ignores a superseded failure after the newer shutdown write succeeded", async () => {
    const slow = deferred<Result<null>>();
    const saveNavigation = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(ok);
    const failed = vi.fn();
    const memory = new ReviewMemory({ saveNavigation }, id, {}, failed);
    memory.patch({ page: "one" });
    memory.flush();
    memory.patch({ page: "two" });
    memory.flush(true);
    slow.complete(fail);
    await slow.promise;
    memory.flush();
    expect(failed).not.toHaveBeenCalled();
    expect(saveNavigation).toHaveBeenCalledTimes(2);
    memory.close();
  });

  it("never sends deleted reviews' buffered writes and never shares a buffer between reviews", async () => {
    const saveNavigation = vi.fn().mockResolvedValue(ok);
    const a = new ReviewMemory({ saveNavigation }, id, {}, vi.fn());
    const b = new ReviewMemory({ saveNavigation }, other, {}, vi.fn());
    a.patch({ tab: "items" });
    b.patch({ tab: "files" });
    a.close();
    a.flush(true);
    b.flush(true);
    expect(saveNavigation).toHaveBeenCalledTimes(1);
    expect(saveNavigation).toHaveBeenCalledWith(other, expect.objectContaining({ tab: "files" }));
    b.close();
  });
});

describe("private draft recovery", () => {
  it("hydrates valid entries once, tracks late mutations and clears sent words", () => {
    const memory = new ReviewMemory({}, id, { comments: [["review", "one"], null], dives: [[dive, { item, text: "two" }], [0, {}]] }, vi.fn());
    resumeDrafts(memory);
    expect([...commentDraftsOf(id)]).toEqual([["review", "one"]]);
    expect([...draftsOf(id)]).toEqual([[dive, { item, text: "two" }]]);
    commentDraftsOf(id).set("review", "new");
    resumeDrafts(memory);
    expect(commentDraftsOf(id).get("review")).toBe("new");
    commentDraftsOf(id).delete("review");
    expect(memory.fields.comments).toEqual([]);
    draftsOf(id).delete(dive);
    setOpenDiveDraft(id, item, dive, "open");
    expect(draftsOf(id).size).toBe(0);
    expect(memory.fields.dives).toEqual([[dive, { item, text: "open" }]]);
    draftsOf(id).set(dive, { item, text: "open" });
    setOpenDiveDraft(id, item, dive, "");
    expect(memory.fields.dives).toEqual([[dive, { item, text: "open" }]]);
    memory.close();
  });

  it("recovers a starting composer's words without guessing a dive number", () => {
    const memory = new ReviewMemory({}, other, {}, vi.fn());
    resumeDrafts(memory);
    setOpenDiveDraft(other, item, null, "still starting");
    const next = new ReviewMemory({}, other, structuredClone(memory.fields), vi.fn());
    setOpenDiveDraft(other, item, null, "");
    memory.close();
    expect(resumeDrafts(next)).toBe("still starting");
    expect(draftsOf(other).size).toBe(0);
    next.close();
  });
});

it("restores unsent edits privately by path and never revives discarded or invalid drafts", () => {
  const one = { original: "original", value: "replacement", revision: "a".repeat(64), fingerprint: "b".repeat(64), ending: "\r\n" };
  const two = { ...one, fingerprint: "c".repeat(64), ending: "\n", value: "" };
  const initial = new ReviewMemory({}, id, {}, vi.fn());
  resumeDrafts(initial);
  sourceDrafts(id).set("a.ts", one);
  sourceDrafts(id).set("b.ts", two);
  const written = structuredClone(initial.fields);
  initial.close();
  expect(sourceDrafts(id).size).toBe(0);
  const memory = new ReviewMemory({}, id, { ...written, "sourceDraft/junk": ["other", one] }, vi.fn());
  resumeDrafts(memory);
  expect([...sourceDrafts(id)]).toEqual([["a.ts", one], ["b.ts", two]]);
  expect(sourceDrafts(other).size).toBe(0);
  sourceDrafts(id).delete("a.ts");
  expect(memory.fields["sourceDraft/" + one.fingerprint]).toBeNull();
  expect(memory.fields["sourceDraft/" + two.fingerprint]).toEqual(["b.ts", two]);
  memory.close();
});
