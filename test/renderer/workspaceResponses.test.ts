import { describe, expect, it, vi } from "vitest";
import { ok, fail, type ItemId, type ReviewId, type ReviewView, type Stale, type UserAction } from "../../src/core/types";
import { outdates, ReviewResponses } from "../../src/renderer/workspace/responses";

const first = "first" as ReviewId;
const second = "second" as ReviewId;
const view = (id: ReviewId) => ({ review: { id } } as ReviewView);

const handlers = () => ({ apply: vi.fn(), refuse: vi.fn(), clearNotice: vi.fn() });
const refused = fail("invalid_action", "Round could not be sent");

describe("workspace response order", () => {
  it("ignores a late load or check once a newer response has landed", () => {
    const order = new ReviewResponses(first);
    const load = order.issue();
    const check = order.issue();
    const action = order.issue();
    expect(order.loaded).toBe(false);
    expect(order.accept(action, view(first))).toBe(true);
    expect(order.loaded).toBe(true);
    expect(order.current(load)).toBe(false);
    expect(order.accept(check, view(first))).toBe(false);
  });

  it("reports a late refusal even after a newer action succeeded", () => {
    const order = new ReviewResponses(first);
    const host = handlers();
    const send = order.issue();
    order.complete(order.issue(), ok(view(first)), host);
    expect(order.complete(send, refused, host)).toBeNull();
    expect(host.refuse).toHaveBeenCalledExactlyOnceWith(refused.error);
  });

  it("applies an earlier write without clearing a newer refusal", () => {
    const order = new ReviewResponses(first);
    const host = handlers();
    const write = order.issue();
    order.complete(order.issue(), refused, host);
    const receipt = view(first);
    expect(order.complete(write, ok(receipt), host)).toBe(receipt);
    expect(host.apply).toHaveBeenCalledWith(receipt);
    expect(host.clearNotice).not.toHaveBeenCalled();
  });

  it("clears the retry error even if a newer focus check supplied the view", () => {
    const order = new ReviewResponses(first);
    const host = handlers();
    order.complete(order.issue(), refused, host);
    const retry = order.issue();
    expect(order.accept(order.issue(), view(first))).toBe(true);
    const receipt = view(first);
    expect(order.complete(retry, ok(receipt), host)).toBe(receipt);
    expect(host.apply).not.toHaveBeenCalled();
    expect(host.clearNotice).toHaveBeenCalledOnce();
  });

  it("keeps the approval receipt when a later reload failed or another action landed", () => {
    const order = new ReviewResponses(first);
    const host = handlers();
    const approval = order.issue();
    order.complete(order.issue(), ok(view(first)), host);
    order.presented();
    host.clearNotice.mockClear();
    const receipt = view(first);
    expect(order.complete(approval, ok(receipt), host)).toBe(receipt);
    expect(host.clearNotice).not.toHaveBeenCalled();
    expect(host.apply).toHaveBeenCalledOnce();
  });

  it("routes refusals but retires pending views and clears on a review switch", () => {
    const previous = new ReviewResponses(first);
    const pending = previous.issue();
    previous.active = false;
    const next = new ReviewResponses(second);
    expect(previous.accept(pending, view(first))).toBe(false);
    const host = handlers();
    previous.complete(pending, refused, host);
    previous.complete(pending, ok(view(first)), host);
    expect(host.refuse).toHaveBeenCalledExactlyOnceWith(refused.error);
    expect(host.clearNotice).not.toHaveBeenCalled();
    expect(host.apply).not.toHaveBeenCalled();
    expect(previous.current(pending)).toBe(false);
    expect(next.accept(next.issue(), view(first))).toBe(false);
    expect(next.loaded).toBe(false);
    expect(next.accept(next.issue(), view(second))).toBe(true);
  });

  it("reads the review again after any stale refusal, and after any refused approval or reopening", () => {
    const item = "one" as ItemId;
    const moved: Stale = { code: "stale", message: "The code changed.", reason: "code_changed", revision: null, token: null };
    const actions: UserAction[] = [
      { kind: "approve", item }, { kind: "unapprove", item }, { kind: "send_sync" }, { kind: "approve_chain", chain: 1 as never, fix: "f" },
    ];
    expect(actions.map((action) => outdates(moved, action))).toEqual([true, true, true, true]);
    expect(actions.map((action) => outdates(refused.error, action))).toEqual([true, true, false, false]);
    expect(actions.map((action) => outdates(fail("git_unavailable", "No git").error, action))).toEqual([false, false, false, false]);
  });
});
