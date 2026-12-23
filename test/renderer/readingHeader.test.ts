import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ReviewId, ReviewListing, ReviewView } from "../../src/core/types";
import { GlobalActions, WindowControls } from "../../src/renderer/navigation/Controls";
import { ReviewBar, TopBar } from "../../src/renderer/TopBar";
import { RoundsControls } from "../../src/renderer/Rounds";
import { SidebarProvider } from "../../src/renderer/components/ui/sidebar";
import { TooltipProvider } from "../../src/renderer/components/ui/tooltip";

vi.mock(import("../../src/renderer/time"), async load => ({ ...await load(), useNow: () => Date.now() }));

const request = { kind: "request", by: { kind: "user" }, seq: 1, round: null, text: "Skip errors while offline", at: "2026-12-22T10:00:00Z" };
const chain = { n: 4, state: "open", anchor: { kind: "item", item: "offline" }, entries: [request], parts: [] };
const row = { chain: 4, state: "open", words: request.text, item: { id: "offline", title: "Saved errors" } };
const quiet = {
  review: { id: "demo", title: "Error reporting", base: "main", tip: "errors", settledAt: null }, ownership: "mine", tipCheckout: "/demo",
  batchToken: "batch", git: { kind: "ok", tipSha: "a", mergeBase: "b" }, chains: [], itemChains: [], items: [], sessions: [], threads: [],
  rounds: { open: [], underway: [] }, sync: { round: null }, tighten: null, coordination: { assignments: [], leases: [], writers: {} },
} as unknown as ReviewView;
const drafted = { ...quiet, itemChains: [chain], rounds: { open: [row], underway: [] } } as unknown as ReviewView;

const act = vi.fn();
const rounds = (review: ReviewView) => createElement(RoundsControls, { review, act, onChain: vi.fn(), onActivity: vi.fn() });
const render = (review: ReviewView) => renderToStaticMarkup(createElement(TooltipProvider, null, rounds(review)));
const button = (html: string, hook: string) => html.match(new RegExp("<button[^>]*" + hook + "[^>]*>.*?</button>"))?.[0] ?? "";
const words = (html: string) => html.replace(/<[^>]+>/g, "");

function header(unread: number) {
  const inbox = Array.from({ length: unread }, (_, i) => ({ unread: true, fact: { key: String(i) } }));
  const listed = { id: "demo" as ReviewId, title: "Error **reporting**", settledAt: null } as ReviewListing;
  const value = {
    current: listed.id, reviews: [{ ...listed, id: "other", title: "Another review" }, listed], onHome: vi.fn(), onSettings: vi.fn(), onReview: vi.fn(),
    news: { inbox, open: false, show: vi.fn(), read: vi.fn() }, updates: { state: null },
  } as unknown as ComponentProps<typeof WindowControls.Provider>["value"];
  return (children: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null,
    createElement(WindowControls.Provider, { value }, createElement(SidebarProvider, null, children))));
}

it("leaves one quiet, named route to the session details when there is nothing to send", () => {
  const html = render(quiet);
  expect(html.match(/<button/g)).toHaveLength(1);
  const details = button(html, "data-activity-open");
  expect(details).toContain('aria-label="Writer details"');
  expect(details).toContain('aria-haspopup="dialog"');
  expect(details).toContain('data-variant="ghost"');
  expect(words(details)).toBe("");
});

it("keeps drafted requests, their count and Send beside Writer details, and sends nothing by itself", () => {
  const html = render(drafted);
  expect(button(html, "data-send-changes")).toContain('aria-label="Send changes 1"');
  expect(words(button(html, "data-send-changes"))).toBe("Send1");
  expect(html).toContain('aria-label="Requests · 1 pending"');
  expect(button(html, "data-rounds-menu")).not.toBe("");
  expect(button(html, "data-activity-open")).not.toBe("");
  expect(act).not.toHaveBeenCalled();
});

it("keeps recovery visible for a failed plan and for a round that never reached its writer", () => {
  const failed = { ...drafted, batchPlanning: { state: "failed", problem: "The planner stopped", batch: { batchToken: "batch" } } } as unknown as ReviewView;
  expect(button(render(failed), "data-send-changes")).toContain('aria-label="Retry planning"');
  expect(button(render(failed), "data-rounds-menu")).toContain("planning failed");
  const lost = { ...quiet, rounds: { open: [], underway: [{ n: 2, chains: [], status: { kind: "unsent", error: "Offline" } }] } } as unknown as ReviewView;
  expect(button(render(lost), "data-rounds-menu")).toContain("one needs Retry");
  expect(button(render(lost), "data-activity-open")).not.toBe("");
});

it("names the document first and never frames the unread count as a badge", () => {
  const html = header(3)(createElement(TopBar, null, createElement(ReviewBar, { tally: null, onStatus: vi.fn(), rounds: rounds(quiet) })));
  expect(html).toMatch(/data-review-name[^>]*>Error reporting</);
  expect(html.indexOf("data-review-name")).toBeLessThan(html.indexOf("data-activity-open"));
  expect(html).not.toContain("Another review");
  const bell = button(html, "data-notifications");
  expect(bell).toContain('aria-label="Activity, 3 unread"');
  expect(words(bell)).toBe("Activity3");
  expect(bell).not.toMatch(/bg-accent|rounded-full/);
  expect(header(0)(createElement(GlobalActions))).not.toContain("data-activity-unread");
});
