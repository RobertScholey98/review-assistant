import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { LearnView } from "../../src/core/learning/types";
import type { ReviewView } from "../../src/core/types";
import { LearnContext, LearnTools } from "../../src/renderer/learning/Learning";
import { FollowUp } from "../../src/renderer/learning/FollowUp";
import { askAction, type Draft } from "../../src/renderer/learning/model";

it("keeps earlier explanations accessible without offering automatic Learn sessions alongside Chat", () => {
  const open = vi.fn();
  const render = (settledAt: string | null, saved: boolean) => {
    // An explanation on a different item still makes the review-wide library useful.
    const learning = saved ? [{ source: { about: { kind: "item", item: "xls" } } }] : [];
    const review = { privateRuntime: true, review: { id: "one", settledAt }, learning } as unknown as ReviewView;
    return renderToStaticMarkup(createElement(LearnContext.Provider, { value: { review, open } },
      createElement(LearnTools, { about: { kind: "review" } })));
  };
  for (const settledAt of [null, "2026-12-18"]) {
    const fresh = render(settledAt, false);
    const previous = render(settledAt, true);
    expect(fresh).not.toContain("data-learn-library");
    expect(previous).toContain("data-learn-library");
    for (const html of [fresh, previous]) {
      expect(html).not.toContain("data-learn-new");
      expect(html).not.toContain("Suggest questions");
    }
  }
  expect(open).not.toHaveBeenCalled();
});

it("keeps the question and quote comment in distinct fields through history and a pending restore", () => {
  const doc = { current: { n: 1 }, revisions: [{ n: 1 }, { n: 2 }], questions: [] } as unknown as LearnView;
  const draft: Draft = { text: "What is the limit?", on: 2, quotes: [{ passage: "p1", quote: "  300  ", comment: "What unit?" }] };
  const ask = vi.fn();
  const render = (hidden: boolean) => renderToStaticMarkup(createElement(FollowUp, {
    hidden, doc, draft, busy: true, selection: [], box: { current: null }, focusQuote: { current: null },
    edit: vi.fn(), add: vi.fn(), restore: vi.fn(), ask,
  }));
  for (const html of [render(false), render(true)]) {
    expect(html).toMatch(/<textarea[^>]*readOnly=""[^>]*>What unit\?<\/textarea>/);
    expect(html).toMatch(/<textarea[^>]*data-learn-words[^>]*>What is the limit\?<\/textarea>/);
    expect(html).toMatch(/<blockquote[^>]*>  300  <\/blockquote>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Restore revision 2<\/button>/);
  }
  expect(ask).not.toHaveBeenCalled();
  expect(askAction(doc, draft)).toEqual({ kind: "ask", ...draft });
});
