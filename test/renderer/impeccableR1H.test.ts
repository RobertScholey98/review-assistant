import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ReviewView } from "../../src/core/types";
import { Unified } from "../../src/renderer/DiffView";
import { diffRows } from "../../src/renderer/diff";
import { patchReply } from "../../src/renderer/history/reply";

const sent = { review: "here", chain: 4, seq: 3, text: "Change the limit", replySeq: 5, commits: ["fix"] };
const reply = { kind: "reply", by: { kind: "author", thread: 1 }, seq: 5, text: "Limit changed" };
const review = {
  review: { id: "here" },
  itemChains: [{ n: 4, entries: [reply] }],
  coordination: { assignments: [{ requests: [
    sent, { ...sent, seq: 4, replySeq: null }, { ...sent, seq: 2, commits: ["other"] },
    { ...sent, chain: 9 }, { ...sent, review: "elsewhere" },
  ] }] },
} as unknown as ReviewView;

it("keeps the delayed reply beside only the requests attributed to that patch", () => {
  expect(patchReply(review, "4-5", "fix")).toMatchObject({ requests: [sent], text: reply.text });
  expect(patchReply(review, "4-5", "other")?.requests.map(r => r.seq)).toEqual([2]);
  expect(patchReply(review, "4-5", "missing")).toBeUndefined();
  expect(patchReply(review, "4-4", "fix")).toBeUndefined();
  expect(patchReply(review, "9-5", "fix")).toBeUndefined();
});

it("marks only the cited new line even when a removal has the same number", () => {
  const rows = diffRows("@@ -1,2 +1,2 @@\n-old\n+new\n next\n");
  const html = renderToStaticMarkup(createElement(Unified, { rows, full: true, wrap: true, currentLine: 1 }));
  expect(html.match(/aria-current="location"/g)).toHaveLength(1);
  expect(html).toMatch(/data-new="1"[^>]*aria-current="location"/);
});
