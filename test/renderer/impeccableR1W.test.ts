import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { FileView, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import { approvalLabel, evidenceFiles } from "../../src/renderer/document/coverage";
import { ReadingContext } from "../../src/renderer/readingState";
import { VerdictBar } from "../../src/renderer/VerdictBar";
import { linkedDecision } from "../../src/renderer/inspection/model";

const id = "retry" as ItemId;
const open = { id, decisionToken: "reopened", approval: { state: "none" } } as const;
const approved = { id, decisionToken: "before", approval: { state: "approved", at: "then" } } as const;
const shared: FileView = {
  path: "worker.ts", from: null, status: "modified", added: 2, removed: 2, binary: false,
  items: [id, "other" as ItemId], fingerprint: "file",
  coverage: { total: 2, approved: true, covered: 2, selection: "all", changed: false, gaps: [], unmapped: false,
    matches: [{ item: id, blocks: [0] }, { item: "other" as ItemId, blocks: [0, 1] }] },
};

function footer(listing: typeof open | typeof approved, item: typeof open | typeof approved, files = [shared]) {
  const props = {
    review: { privateRuntime: true, review: { settledAt: null }, git: { kind: "ok" }, items: [listing], files },
    item: { ...item, content: { title: "Retry" } }, position: 0, column: {},
  } as unknown as ComponentProps<typeof VerdictBar>;
  const html = renderToStaticMarkup(createElement(ReadingContext, {
    value: { notes: new Map(), reminders: new Map(), noteSources: new Map(), decisions: new Map(),
      read: new Set<ItemId>(), parked: new Set<ItemId>(), ready: true, save: vi.fn() },
  }, createElement(VerdictBar, props)));
  return html.match(/<button [^>]*data-approve(?:d)?="".*?<\/button>/)?.[0];
}

it("withholds the verdict and decision in both orders of a concurrent reopen", () => {
  for (const button of [footer(open, approved), footer(approved, open), footer(open, open, [{ ...shared, coverage: undefined }])]) {
    expect(button).toContain("disabled");
    expect(button).toContain("Code scope unavailable");
    expect(button).not.toContain("Approved · Item");
    expect(button).not.toContain("Approve item 1");
  }
  expect(footer(open, open)).toContain("Approve item 1");
  expect(footer(approved, approved)).toContain("Approved · Item 1");
});

it("keeps a block write distinct from the item and the whole file", () => {
  const mark = { kind: "file" as const, path: shared.path, fingerprint: "file", value: [0] };
  const files = evidenceFiles([shared], new Map([[shared.path, mark]]));
  expect(files[0]?.coverage?.approved).toBe(false);
  expect(shared.coverage?.approved).toBe(true);
  const view = { git: { kind: "ok" } as ReviewView["git"], items: [open as ItemListing], files };
  expect(approvalLabel(view, open).detail).toBe("1 of 2 code changes");
  expect(approvalLabel(view, { ...approved, decisionToken: open.decisionToken }).kind).toBe("unknown");
  expect(approvalLabel(view, { ...open, decisionToken: undefined }).kind).toBe("unknown");
  const stale = { ...mark, fingerprint: "old", value: "all" as const };
  expect(evidenceFiles(files, new Map([[shared.path, stale]]))[0]?.coverage?.approved).toBe(false);
});

it("withholds an outdated annotation's approval while retaining the current link on the same block", () => {
  const other = { id: "other" as ItemId, decisionToken: "independent" };
  const view = { git: { kind: "ok" } as ReviewView["git"], items: [open as ItemListing, other as ItemListing], files: [shared] };
  const target = (item: ItemId, decisionToken: string) => linkedDecision(view, view.items, { item, decisionToken });
  expect(target(id, approved.decisionToken)).toMatchObject({ number: 1, unavailable: true });
  expect(target(other.id, other.decisionToken).unavailable).toBeFalsy();
  expect(target(id, open.decisionToken).unavailable).toBeFalsy();
});
