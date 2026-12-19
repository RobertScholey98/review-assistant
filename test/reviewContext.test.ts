import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReviewContext, type ReviewsEvent } from "../src/core/review/context";
import { ok, type ReviewId } from "../src/core/types";

const first = "r_first" as ReviewId;
const second = "r_second" as ReviewId;

describe("the shared review context", () => {
  let ctx: ReviewContext;
  beforeEach(() => {
    ctx = new ReviewContext({ dbPath: ":memory:" });
  });
  afterEach(() => {
    ctx.close();
    ctx.store.close();
  });

  it("queues writes per review and lets the next writer through after a rejection", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const order: string[] = [];
    const blocked = ctx.inTurn(first, async () => {
      order.push("start");
      await wait;
      throw new Error("write failed");
    });
    const queued = ctx.inTurn(first, async () => order.push("next"));
    await ctx.inTurn(second, async () => order.push("independent"));
    expect(order).toEqual(["start", "independent"]);
    release();
    await expect(blocked).rejects.toThrow("write failed");
    await queued;
    expect(order).toEqual(["start", "independent", "next"]);
  });

  it("repeats every overlapping read of the changed review only", async () => {
    let reads = 0;
    const read = () => ctx.consistent(first, async () => ok(++reads));
    const a = read();
    const b = read();
    const other = ctx.consistent(second, async () => ok(++reads));
    ctx.changed(first);
    expect(await Promise.all([a, b, other])).toEqual([ok(4), ok(5), ok(3)]);
  });

  it("bounds retries when every read overlaps a publication", async () => {
    let reads = 0;
    const result = await ctx.consistent(first, async () => {
      ctx.changed(first);
      return ok(++reads);
    });
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(reads).toBe(4);
  });

  it("coalesces duplicate review and list events and drops pending notifications on close", async () => {
    const events: ReviewsEvent[] = [];
    const off = ctx.subscribe((event) => events.push(event));
    ctx.changed(first);
    ctx.changed(first);
    ctx.changed(second);
    expect(events).toEqual([]);
    await Promise.resolve();
    expect(events).toEqual([{ kind: "review", review: first }, { kind: "reviews" }, { kind: "review", review: second }]);
    off();
    ctx.changed(first);
    await Promise.resolve();
    expect(events).toHaveLength(3);
    ctx.subscribe((event) => events.push(event));
    ctx.changed(first);
    ctx.close();
    await Promise.resolve();
    expect(events).toHaveLength(3);
  });
});
