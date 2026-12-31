import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { fail, ok, type ChainN, type ItemId, type Result, type ReviewId, type ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { beginChain, type ChainHost } from "../../src/renderer/feedback/chainActions";

const review = "r_example1" as ReviewId;
const shown = { review: { id: review } } as ReviewView;
const applied = fail("applied", "The change was made. Read the review again.");
const refused = fail("invalid_action", "A round is at work.");
const MADE = { review, title: "Done, but the review couldn't be read again", detail: applied.error.message, tone: "info" };

/**
 * The hook as it is after its first render, over a host that answers every action with `answer`. Nothing here needs a
 * DOM: its effects, which read the review, don't run. `turns` says how many of the hook's counters were moved on since,
 * each of which has something read again: the review, the open item.
 */
async function reading(answer: Result<ReviewView>) {
  vi.resetModules();
  const setters: ReturnType<typeof vi.fn>[] = [];
  vi.doMock("react", async (load) => {
    const react = await load<typeof import("react")>();
    const useState = (first: unknown) => {
      const [value] = react.useState(first);
      const set = vi.fn();
      setters.push(set);
      return [value, set];
    };
    return { ...react, useState };
  });
  const { useReviewData } = await import("../../src/renderer/workspace/useReviewData");
  const act = vi.fn(async () => answer);
  const present = vi.fn();
  const clear = vi.fn();
  let data!: ReturnType<typeof useReviewData>;
  renderToStaticMarkup(createElement(() => {
    data = useReviewData({ act } as unknown as Api, review, 0, present, clear);
    return null;
  }));
  const turns = () => setters.filter((set) => set.mock.calls.some(([next]) => typeof next === "function" && next(0) === 1)).length;
  return { data, act, present, clear, turns };
}

afterEach(() => {
  vi.doUnmock("react");
});

it("says a change the host made and could not answer with was made, and reads the review and the item again", async () => {
  const { data, present, clear, turns } = await reading(applied);
  expect(await data.submit({ kind: "send_sync" })).toEqual({ made: true, view: null });
  expect(present).toHaveBeenCalledExactlyOnceWith(MADE);
  expect(clear).not.toHaveBeenCalled();
  expect(turns()).toBe(2);
});

it("heads a refusal with the step that failed, and reads nothing again for one that says nothing moved", async () => {
  const { data, present, turns } = await reading(refused);
  expect(await data.submit({ kind: "send_sync" })).toEqual({ made: false, view: null });
  expect(present).toHaveBeenCalledExactlyOnceWith({ review, title: "Couldn't send the sync", detail: refused.error.message });
  expect(turns()).toBe(0);
});

it("gives the view of a change the host answered with", async () => {
  const { data, present, turns } = await reading(ok(shown));
  expect(await data.submit({ kind: "rename", title: "Pencils" })).toEqual({ made: true, view: shown });
  expect(present).not.toHaveBeenCalled();
  // The open item is read again after any change.
  expect(turns()).toBe(1);
});

it("gives an inline reply no refusal to show for a change the host made, and raises the notice in its place", async () => {
  const { data, present, turns } = await reading(applied);
  expect(await data.tell({ kind: "approve_chain", chain: 1 as ChainN, fix: "f" })).toBeNull();
  expect(present).toHaveBeenCalledExactlyOnceWith(MADE);
  expect(turns()).toBe(2);
});

it("gives an inline reply the reason of a refusal, and raises no notice for it", async () => {
  const { data, present, turns } = await reading(refused);
  expect(await data.tell({ kind: "request_chain", chain: 1 as ChainN, text: "Rename it." })).toBe(refused.error.message);
  expect(present).not.toHaveBeenCalled();
  // The item, as after every reply.
  expect(turns()).toBe(1);
});

it("tells an approval the host made and could not answer with the same way", async () => {
  const { data, present } = await reading(applied);
  expect(await data.submit({ kind: "approve", item: "pencil" as ItemId, expected: "a" })).toEqual({ made: true, view: null });
  expect(present).toHaveBeenCalledExactlyOnceWith(MADE);
});

it("counts a comment the host started and could not name as started, with no chain to go to, and reads again for it", async () => {
  const start = (answer: Result<{ chain: never }>) => {
    const refresh = vi.fn();
    const showNotice = vi.fn();
    const host = { api: { startChain: async () => answer }, review: shown, refresh, showNotice } as unknown as ChainHost;
    return { refresh, showNotice, done: beginChain(host, { kind: "review" }, "Rename it.", "request") };
  };
  const made = start(applied);
  // No refusal, so the box lets the words go. Left there, the same words would start a second comment.
  expect(await made.done).toEqual({ chain: null });
  expect(made.showNotice).toHaveBeenCalledExactlyOnceWith(MADE);
  expect(made.refresh).toHaveBeenCalledTimes(1);
  const not = start(refused);
  expect(await not.done).toEqual({ refused: { title: "Couldn't add your comment", why: refused.error.message } });
  expect(not.showNotice).not.toHaveBeenCalled();
  expect(not.refresh).not.toHaveBeenCalled();
});
