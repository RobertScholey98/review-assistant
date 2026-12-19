import { expect, it } from "vitest";
import { claimOf } from "../src/core/coordination";

const REPLIES: readonly (readonly [string, string])[] = [
  ["change", "I've changed `a ? b : c` so that it reads better."],
  ["change", "I've fixed it.\n```ts\nconst x = a ?? b; // really?\n```"],
  ["change", "Fixed. Want me to add a test?"],
  ["change", "I removed the retry. Should I also drop the flag?"],
  ["change", "The retry is now gone. OK?"],
  ["change", "You asked \"should this retry?\" and it does."],
  ["change", "> Should it retry?\n\nIt does."],
  ["change", "See https://x.dev/a?b=c for the reason."],
  ["change", "It uses x ? y : z"],
  ["change", "```ts\nlet a = b?\n"],
  ["change", "Done.\n\n    is it ok?\n"],
  ["change", "It has been renamed. Is that right?"],
  ["change", "I have made the change, is that fine?"],
  ["change", "- Renamed the flag\n- Which default do you want?"],
  ["change", "Use foo?.bar and baz?: string here."],
  ["question", "Should it be 5 or 10?"],
  ["question", "I can't tell which you want. Should the retry stay?"],
  ["question", "I checked the callers. Which one wins?"],
  ["question", "I haven't changed anything yet. Which do you want?"],
  ["question", "Both can't be done. Should I use `a ? b : c` or `d`?"],
  ["question", "**Which do you prefer?**"],
  ["question", "The two requests conflict. Do you want 90 or 60 (the default)?"],
  ["question", "Do you want `foo`?"],
  ["question", "I've looked at it and found two callers. Which?"],
  ["none", "Not changed. Why would it?"],
  ["none", "**Nothing changed**: it is right."],
];

it.each(REPLIES)("reads a reply that says nothing of its outcome as %s: %s", (claim, reply) => {
  expect(claimOf(reply)).toBe(claim);
});

it("takes the writer's own word over any reading of the reply", () => {
  expect([claimOf("Should I?", "changed"), claimOf("I've fixed it.", "unchanged"), claimOf("Tell me which of the two you want.", "question")]).toEqual(["change", "none", "question"]);
});
