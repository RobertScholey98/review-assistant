import { expect, it } from "vitest";
import type { ChainN, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import type { ContentsGroup } from "../../src/renderer/contents";
import { guideReminder, repeatedTitles } from "../../src/renderer/navigation/guideRows";

const group = (titles: string[]): ContentsGroup => ({
  key: "chapter-1", kind: "chapter", n: 1, title: "Screen",
  items: titles.map((title, i) => ({ id: String(i) as ItemId, title } as ItemListing)),
});

it("keeps a full title at the start of each run, every exception and every independent item", () => {
  const titles = Array.from({ length: 30 }, (_, i) => "Screen " + String(i).padStart(2, "0") + " reads the shared value");
  titles[3] = "Screen 03 keeps the earlier value";
  titles[10] += " only when saved";
  const chapter = group(titles);
  const short = repeatedTitles(chapter);
  expect(short.size).toBe(25);
  expect([...short.keys()].map(Number)).toEqual(titles.map((_, i) => i).filter(i => ![0, 3, 4, 10, 11].includes(i)));
  expect(short.get("1" as ItemId)).toBe("Screen 01");
  expect(chapter.items.map(item => item.title)).toEqual(titles);
  expect(repeatedTitles({ ...chapter, kind: "path" }).size).toBe(0);
});

it("never assumes that similar prose or duplicated numbers identify a series", () => {
  const titles = ["Screen 01 saves", "Screen 02 saves", "Screen 02 saves"];
  expect(repeatedTitles(group(titles)).size).toBe(0);
  expect(repeatedTitles(group(["Wait for 1 second", "Wait for 2 seconds", "Wait for 3 seconds"])).size).toBe(0);
});

it("shows only the current task for an exact linked entry and keeps personal notes private", () => {
  const chain = 5 as ChainN;
  const reminder = { reason: "feedback", text: "secret note", chain, seq: 1 } as const;
  const entries = [
    { seq: 1, kind: "request", round: 1, text: "secret request" },
    { seq: 2, kind: "request", round: null, text: "secret follow-up" },
    { seq: 3, kind: "reply", by: { kind: "author" }, text: "secret reply" },
  ];
  const review = {
    review: { id: "example" }, itemChains: [], chains: [{ n: chain, entries, state: "waiting" }],
    coordination: { assignments: [{ state: "done", requests: [{ review: "example", chain, seq: 1, replySeq: 3, outcome: "changed" }] }] },
  } as unknown as ReviewView;
  expect(guideReminder(reminder, review)).toBe("Check the fix");
  expect(guideReminder({ ...reminder, seq: 2 }, review)).toBe("Send the pending request");
  expect(guideReminder({ ...reminder, seq: 99 }, review)).toBe("Linked conversation unavailable");
  expect(guideReminder({ ...reminder, chain: undefined }, review)).toBe("Waiting for a change");
});
