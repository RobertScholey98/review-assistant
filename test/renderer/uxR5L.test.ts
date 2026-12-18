import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { LearnView } from "../../src/core/learning/types";
import type { ReviewView } from "../../src/core/types";
import { LearnContext, LearnTools } from "../../src/renderer/learning/Learning";
import { FollowUp } from "../../src/renderer/learning/FollowUp";
import { askAction, type Draft } from "../../src/renderer/learning/model";

it("discloses automatic suggestions before opening Learn and leaves settled reviews in library mode", () => {
  const open = vi.fn();
  const render = (settledAt: string | null) => {
    const review = { privateRuntime: true, review: { id: "one", settledAt } } as unknown as ReviewView;
    return renderToStaticMarkup(createElement(LearnContext.Provider, { value: { review, open } },
      createElement(LearnTools, { about: { kind: "review" } })));
  };
  const available = render(null);
  expect(available).toMatch(/aria-description="[^"]*private, read-only session to suggest questions[^"]*Explain starts another/);
  expect(available).toContain("Suggest questions");
  const settled = render("2026-12-18");
  expect(settled).not.toContain("data-learn-new");
  expect(settled).toContain("data-learn-library");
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
