import { expect, it } from "vitest";
import type { ChainEntry, ChainN, ItemId, ReviewView, ThreadN } from "../../src/core/types";
import { outcome, privateProblem, replyText, targetName } from "../../src/renderer/feedback/conversation";
import { comparisonLabel, replyPatches } from "../../src/renderer/feedback/evidence";
import { noteMark, savedNotes, type Note } from "../../src/renderer/feedback/notes";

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
});

it("uses readable titles, file lines and private diagnostics", () => {
  expect(targetName(first.about, { items: [{ id: item, title: "Polling intervals" }] } as unknown as ReviewView)).toBe("Polling intervals · What it does");
  expect(targetName(second.about)).toBe("limits.ts · line 3 after the change");
  expect(replyText("Recovered by Review Assistant. Commit carries Review-Comment: review/429")).not.toContain("429");
  expect(replyText("Explain Review-Comment: in the code")).toBe("Explain Review-Comment: in the code");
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
