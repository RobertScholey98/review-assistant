import { expect, it } from "vitest";
import type { ChainEntry, ChainN, ChainView, ItemId, ReviewView, ThreadN } from "../../src/core/types";
import { outcome, privateProblem, replyText, targetName } from "../../src/renderer/feedback/conversation";
import { comparisonLabel, entryDetails, replyImpact, replyPatches, replyRequests } from "../../src/renderer/feedback/evidence";
import { noteAt, noteMark, savedNotes, type Note } from "../../src/renderer/feedback/notes";

const item = "poll" as ItemId;
const seen = { tip: "previous", base: "original" };
const first: Note = { about: { kind: "section", item, section: "summary", quote: " five minutes " }, seen, text: "Question for fleet" };
const second: Note = {
  about: { kind: "diff", item, diff: { file: "limits.ts", lines: { side: "after", from: 3, to: 3 } }, quote: "limit = 300;" },
  seen: { ...seen, tip: "new" }, text: "Ask about the boundary",
};

it("keeps the exact origin, comparison and text of each note across edits and removal", () => {
  const saved = noteMark(item, first.text, [first], 1, second);
  expect(saved.previous).toBe(first.text);
  expect(saved.value).toBe(first.text + "\n\n" + second.text);
  expect(savedNotes(item, saved.value, saved.notes)).toEqual([first, second]);
  const updated = noteMark(item, saved.value, saved.notes, 0, { ...first, text: "Only this note" });
  expect(updated.notes).toEqual([{ ...first, text: "Only this note" }, second]);
  expect(updated.previous).toBe(saved.value);
  const removed = noteMark(item, updated.value, updated.notes, 0, { ...first, text: "" });
  expect(removed.notes).toEqual([second]);
  expect(noteMark(item, removed.value, removed.notes, 0, { ...second, text: "" })).toMatchObject({ notes: [], value: "" });
});

it("never derives a source from formatted text in an older note", () => {
  const merged = "> Old selection\nPrivate words\n\n> Other selection\nA second note";
  expect(savedNotes(item, merged)).toEqual([{ about: { kind: "item", item }, text: merged }]);
  expect(savedNotes(item, "")).toEqual([]);
  expect(savedNotes("other" as ItemId, "", [second])).toEqual([]);
  expect(savedNotes(item, merged, [second])).toEqual([{ about: { kind: "item", item }, text: merged }]);
});

it("uses readable titles, file lines and private diagnostics", () => {
  expect(targetName(first.about, { items: [{ id: item, title: "Polling intervals" }] } as unknown as ReviewView)).toBe("Polling intervals · What it does");
  expect(targetName(second.about)).toBe("limits.ts · line 3 after the change");
  expect(replyText("Recovered by Review Assistant. Commit carries Review-Comment: review/429", true)).not.toContain("429");
  expect(replyText("Explain Review-Comment: in the code", false)).toBe("Explain Review-Comment: in the code");
  expect(privateProblem("COMM - Thread 92 failed on chain #9")).not.toMatch(/COMM|thread|chain|92|#9/i);
});

it("distinguishes a historical answer and a changed comparison base from the latest revision", () => {
  const git = { kind: "ok", baseSha: "origin", mergeBase: seen.base, tipSha: "current" } as const;
  expect(comparisonLabel(seen, git)).toContain("Latest current");
  expect(comparisonLabel({ ...seen, tip: "current", base: "older" }, git)).toContain("Earlier comparison");
  expect(comparisonLabel({ ...seen, tip: "current" }, git)).toBe("Latest revision");
  expect(comparisonLabel(seen, { kind: "unavailable", reason: "" })).toContain("unavailable");
});

it("attaches every recorded commit and all its files to the matching reply alone", () => {
  const chain = 1 as ChainN;
  const reply: ChainEntry = { kind: "reply", by: { kind: "author", thread: 2 as ThreadN }, seq: 7, text: "Changed", at: "" };
  const ref = { review: "example", chain, replySeq: 7, files: ["planned"], commits: ["first", "second"],
    commitFiles: { first: ["one.ts", "two.ts"], second: ["one.ts"] } };
  const review = { review: { id: ref.review }, coordination: { assignments: [{ requests: [
    ref, { ...ref, commits: ["second"] }, { ...ref, review: "other", commits: ["unrelated"] },
    { ...ref, replySeq: 9, commits: ["later"] }, { ...ref, chain: 3, commits: ["another"] },
  ] }] } } as unknown as ReviewView;
  expect(replyPatches(review, chain, reply)).toEqual(new Map([["first", new Set(["one.ts", "two.ts"])], ["second", new Set(["one.ts"])]]));
  expect([...replyPatches(review, chain, { ...reply, seq: 9 }).keys()]).toEqual(["later"]);
  expect(replyPatches(review, chain, { ...reply, by: { kind: "ask" } }).size).toBe(0);
  expect(outcome({ state: "waiting", entries: [{ kind: "request", seq: 5, text: "", round: null, at: "" }, reply] })).toBe("Pending review");
});

it("opens only the recorded reader for an answer, even after a model switch", () => {
  const entry: ChainEntry = { kind: "reply", by: { kind: "ask" }, seq: 2, text: "Earlier answer", at: "" };
  const chain = { n: 1, ask: { sources: { 2: { session: "original" }, 4: { session: "latest" } } } } as unknown as ChainView;
  const review = { sessions: [
    { role: "question", chain: 1, key: "latest" },
    { role: "question", chain: 1, key: "original" },
  ] } as unknown as ReviewView;
  expect(entryDetails(review, chain, entry).session?.key).toBe("original");
  expect(entryDetails(review, chain, { ...entry, seq: 4 }).session?.key).toBe("latest");
  expect(entryDetails(review, chain, { ...entry, seq: 6 }).session).toBeUndefined();
  expect(entryDetails(review, { ...chain, n: 2 as ChainN }, entry).session).toBeUndefined();
  expect(entryDetails({ ...review, sessions: [] }, chain, entry).session).toBeUndefined();
});

it("credits a recovery to the app only for the exact recorded reply, even if the writer quotes it", () => {
  const text = "Recovered by Review Assistant. Commit carries Review-Comment: review/429";
  const entry: ChainEntry = { kind: "reply", by: { kind: "author", thread: 2 as ThreadN }, seq: 7, text, at: "" };
  const ref = { review: "example", chain: 1, replySeq: 7, recovered: true };
  const review = { review: { id: ref.review }, sessions: [{ role: "fix", thread: 2, key: "fixer" }], coordination: { assignments: [{ requests: [
    ref, { ...ref, replySeq: 9, review: "other" }, { ...ref, replySeq: 9, chain: 3 },
  ] }] } } as unknown as ReviewView;
  const chain = { n: 1 } as ChainView;
  expect(entryDetails(review, chain, entry)).toMatchObject({ label: "Recovered by Review Assistant", text: expect.stringContaining("Check the patch") });
  expect(entryDetails(review, chain, entry).session).toBeUndefined();
  expect(entryDetails(review, chain, { ...entry, seq: 9 })).toMatchObject({ label: "Writer’s reply", text, session: { key: "fixer" } });
  expect(entryDetails(review, chain, { ...entry, by: { kind: "ask" } })).toMatchObject({ label: "Read-only answer", text });
});

it("reopens only an exact note on the same comparison and selection", () => {
  const notes = [first, second];
  expect(noteAt(notes, second.about, second.seen)).toBe(1);
  expect(noteAt(notes, first.about, { ...seen, base: "changed" })).toBe(notes.length);
  expect(noteAt(notes, first.about, undefined)).toBe(notes.length);
  if (second.about.kind !== "diff") throw Error("expected code note");
  const before = { ...second.about, diff: { ...second.about.diff, lines: { side: "before" as const, from: 3, to: 3 } } };
  expect(noteAt(notes, before, second.seen)).toBe(notes.length);
});

it("uses the original requests and recorded outcomes, never a later draft or an unrelated commit", () => {
  const chain = 2 as ChainN;
  const reply: ChainEntry = { kind: "reply", by: { kind: "author", thread: 2 as ThreadN }, seq: 6, text: "Updated", at: "" };
  const original = { chain, seq: 2, text: "Change the bound", review: "mine", replySeq: 6, outcome: "unverified", commits: [] };
  const review = { review: { id: "mine" }, coordination: { assignments: [{ requests: [
    original, { ...original, seq: 3, outcome: "asked" },
    { ...original, seq: 4, replySeq: null, commits: ["other"] }, { ...original, review: "other" },
  ] }] } } as unknown as ReviewView;
  const requests = replyRequests(review, chain, reply);
  expect(requests.map(r => r.seq)).toEqual([2, 3]);
  expect(replyImpact(requests)).toBe("Change unverified · Writer asked a question");
  const active = { ...requests[0]!, claim: "change" as const, outcome: null };
  expect(replyImpact([active])).toBe("Checking for the writer’s commit…");
  expect(replyImpact([{ ...active, claim: "none" }])).toBe("No change reported");
  expect(replyImpact([{ ...active, outcome: "unverified" }])).toBe("Change unverified");
  expect(replyImpact([{ ...active, commits: ["abc"] }])).toBe("Committed locally");
  expect(replyImpact([{ ...requests[0]!, outcome: "unchanged" }])).toBe("No change reported");
  expect(replyImpact([{ ...requests[0]!, outcome: "changed", commits: ["abc"] }])).toBe("Committed locally");
});
