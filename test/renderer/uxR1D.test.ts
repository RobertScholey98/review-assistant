import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { FixPreview } from "../../src/core/decisions/fixTypes";
import type { ChainN, ItemId, ListedChain, ReviewView } from "../../src/core/types";
import { CommentActions } from "../../src/renderer/feedback/Composer";
import { blockingComment } from "../../src/renderer/feedback/conversation";

const item = "polling" as ItemId;
const comment: ListedChain = {
  n: 3 as ChainN, anchor: { kind: "item", item }, state: "waiting", gone: false, sectionHeading: null,
  entries: [{ kind: "request", seq: 1, text: "Report every minute", at: "", round: null }],
};
const review = {
  ownership: "mine", agent: { provider: "codex", access: "ask" }, rounds: { open: [{ chain: comment.n }] }, itemChains: [comment],
} as unknown as ReviewView;

it("links a manual restore warning to the exact open comment on the same item", () => {
  const preview: FixPreview = {
    token: "token", item, tip: "tip", seq: 2, commits: [],
    restore: { kind: "manual", reason: "Comment 3 on this item is still open: its change request is unresolved." },
  };
  expect(blockingComment(preview, review)).toBe(comment);
  expect(blockingComment({ ...preview, item: "other" as ItemId }, review)).toBeUndefined();
  expect(blockingComment(preview, { ...review, itemChains: [{ ...comment, state: "approved" }] })).toBeUndefined();
  expect(blockingComment(preview, { ...review, itemChains: [{ ...comment, gone: true }] })).toBeUndefined();
  expect(blockingComment({ ...preview, restore: { kind: "manual", reason: "Check Comment 3" } }, review)).toBeUndefined();
  expect(blockingComment({ ...preview, restore: { kind: "restore" } }, review)).toBeUndefined();
});

function controls(current: ReviewView) {
  return renderToStaticMarkup(createElement(CommentActions, {
    id: "audience", review: current, conversation: comment, text: "Change the interval to 45 seconds.",
    access: "change", sending: false, send: vi.fn(), select: vi.fn(), shortcuts: true,
  }));
}

it("shows the writer and history before a change and protects the existing batch", () => {
  const html = controls(review);
  expect(html).toContain("Codex writer · Ask first");
  expect(html.indexOf("earlier messages and private answers")).toBeGreaterThan(0);
  expect(html.indexOf("earlier messages and private answers")).toBeLessThan(html.indexOf("Add to pending"));
  expect(html).not.toMatch(/<button(?=[^>]*disabled="")(?=[^>]*data-send-now)[^>]*>/);
  expect(html).toMatch(/<button(?=[^>]*aria-keyshortcuts="Control\+Enter Meta\+Enter")(?=[^>]*data-add-pending)[^>]*>/);
});

it("keeps a peer's explicit edit request private and read-only", () => {
  const html = controls({ ...review, ownership: "peer" });
  expect(html).toContain("Codex · Private · Read-only");
  expect(html).toContain('data-route="investigate"');
  expect(html).not.toContain("data-add-pending");
  expect(html).not.toContain("data-comment-access");
});
