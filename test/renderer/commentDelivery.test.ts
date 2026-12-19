import { describe, expect, it, vi } from "vitest";
import type { ChainN, ReviewId, RoundN } from "../../src/core/types";
import { commentDraftsOf, takeCommentDrafts } from "../../src/renderer/chainDrafts";
import { draftKey } from "../../src/renderer/chainPage";
import { deliveryFor } from "../../src/renderer/feedback/commentDelivery";

const key = draftKey({ kind: "chain", n: 3 as ChainN });
const text = "  Check this  ";

describe("comment delivery across placements", () => {
  it("submits once even before redraw, through a remount and after acceptance", async () => {
    const id = "one" as ReviewId;
    const margin = deliveryFor(id);
    const stop = margin.draw(key);
    margin.write(key, text);
    const confirm = vi.fn(async () => null);
    const first = margin.submit(key, text, confirm);
    const comments = deliveryFor(id);
    const close = comments.draw(key);
    stop();
    expect(comments.drawn(key)).toBe(true);
    expect(comments.snapshot().get(key)?.kind).toBe("sending");
    const duplicate = comments.submit(key, text, confirm);
    expect(await first).toBe(true);
    expect(await duplicate).toBe(false);
    expect(await comments.submit(key, text, confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Check this");
    expect(commentDraftsOf(id).has(key)).toBe(false);
    close();
    expect(comments.drawn(key)).toBe(false);
  });

  it("retains words and a refusal after closing the box, then clears the reason on edit", async () => {
    const id = "two" as ReviewId;
    const box = deliveryFor(id);
    const close = box.draw(key);
    box.write(key, text);
    const redraw = vi.fn();
    const unsubscribe = box.subscribe(redraw);
    const refusal = { title: "Could not send", why: "Review changed" };
    const pending = box.submit(key, text, async () => refusal);
    close();
    expect(await pending).toBe(false);
    expect(redraw).toHaveBeenCalledTimes(2);
    unsubscribe();
    const reopened = deliveryFor(id);
    expect(reopened.drafts.get(key)).toBe(text);
    expect(reopened.snapshot().get(key)).toEqual({ kind: "refused", refusal });
    reopened.write(key, "new");
    expect(reopened.snapshot().has(key)).toBe(false);
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(takeCommentDrafts(id)).toEqual(["new"]);
  });

  it("leaves a replacement draft alone when an earlier submission finishes", async () => {
    const box = deliveryFor("three" as ReviewId);
    box.write(key, text);
    const pending = box.submit(key, text, async () => null);
    box.write(key, "replacement");
    expect(await pending).toBe(false);
    expect(box.drafts.get(key)).toBe("replacement");
    expect(box.snapshot().has(key)).toBe(false);
  });

  it("unlocks the draft after an unexpected error", async () => {
    const box = deliveryFor("four" as ReviewId);
    box.write(key, text);
    await expect(box.submit(key, text, async () => { throw Error("offline"); })).rejects.toThrow("offline");
    expect(await box.submit(key, text, async () => null)).toBe(true);
  });

  it("shares a pending round retry between cards and the toolbar, independently of Asks and other reviews", async () => {
    const id = "five" as ReviewId;
    const act = vi.fn(async () => false);
    const retry = { kind: "retry_round", round: 3 as RoundN } as const;
    const pending = deliveryFor(id).retry(retry, act);
    const duplicate = deliveryFor(id).retry(retry, act);
    const ask = deliveryFor(id).retry({ kind: "retry_ask", chain: 3 as ChainN }, act);
    const other = deliveryFor("six" as ReviewId).retry(retry, act);
    await Promise.all([pending, duplicate, ask, other]);
    expect(act).toHaveBeenCalledTimes(3);
    await deliveryFor(id).retry(retry, act);
    expect(act).toHaveBeenCalledTimes(4);
  });
});
