import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store";
import { DESKTOP, type ClientId } from "../src/core/sync/client";
import { OPERATION_KEEP_MS, OUTCOME_MAX_BYTES, Operations, readOperation, requestDigest, runningNames, RUNNING_MAX, type Write } from "../src/core/sync/operations";
import { fail, ok, type ProjectId, type Result, type ReviewId } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);

const START = Date.parse("2026-06-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PHONE = "device-1" as ClientId;

type Answer = { readonly n: number };

/** A store on a new database, a clock, and a switch that says the service is closing. */
function bench() {
  const path = join(tempDir("review-operations-"), "review.db");
  const store = new Store(path);
  opened.push(store);
  const state = { now: START, closed: false };
  const at = () => new Date(state.now).toISOString();
  /** A runner as a host makes one when it starts. A second one stands for the host that comes after a host that died. */
  const host = () => new Operations(store.operations, at, () => state.closed);
  return { path, store, state, at, host };
}

const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) {
    try {
      store.close();
    } catch {
      // A test closed it already.
    }
  }
});

/** A write that counts how often its handler ran. */
function counted(over: Partial<Write<Answer, Answer>> = {}, answer: () => Result<Answer> | Promise<Result<Answer>> = () => ok({ n: 1 })) {
  const calls = { run: 0, rebuilt: [] as unknown[] };
  const write: Write<Answer, Answer> = {
    client: DESKTOP,
    operation: "operation-1",
    method: "POST",
    path: "/v1/ui/reviews/r_example1/actions",
    body: { kind: "rename", title: "New" },
    kind: "plain",
    label: "rename",
    keep: (data) => data,
    rebuild: (kept) => {
      calls.rebuilt.push(kept);
      return ok(kept ?? { n: -1 });
    },
    run: async () => {
      calls.run += 1;
      return answer();
    },
    ...over,
  };
  return { write, calls };
}

/** The row a host leaves when it dies after it took a write and before it answered. */
function leftRunning(b: ReturnType<typeof bench>, write: Write<Answer, Answer>): void {
  b.store.operations.begin({
    client: write.client, operation: write.operation, digest: requestDigest(write.method, write.path, write.body),
    method: write.method, path: write.path, kind: write.label,
  }, b.at());
}

const rowOf = (b: ReturnType<typeof bench>, write: Pick<Write<Answer>, "client" | "operation">) => b.store.operations.find(write.client, write.operation);

function gate() {
  let open = (): void => {};
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

describe("the header", () => {
  it("is optional unless the listener requires it, and is refused in any other form", () => {
    expect(readOperation(undefined, false)).toEqual({ ok: true, data: null });
    expect(readOperation("b0a6d4c2-1f6e-4d51-9d3c-2f1f6f3f9a10", true)).toEqual({ ok: true, data: "b0a6d4c2-1f6e-4d51-9d3c-2f1f6f3f9a10" });
    expect(readOperation(undefined, true)).toMatchObject({ ok: false, error: { code: "usage" } });
    for (const bad of ["", "short", "has a space", "x".repeat(129), "semi;colon", ["operation-1", "operation-2"]])
      expect(readOperation(bad, false)).toMatchObject({ ok: false, error: { code: "usage" } });
  });
});

describe("what makes two requests the same", () => {
  it("is the method, the path and the body's value, in any key order", () => {
    const one = requestDigest("POST", "/a", { kind: "note", notes: [{ text: "x", about: { kind: "item", item: "i" } }], value: "x" });
    expect(requestDigest("POST", "/a", { value: "x", notes: [{ about: { item: "i", kind: "item" }, text: "x" }], kind: "note" })).toBe(one);
    expect(requestDigest("DELETE", "/a", { kind: "note", notes: [{ text: "x", about: { kind: "item", item: "i" } }], value: "x" })).not.toBe(one);
    expect(requestDigest("POST", "/b", { kind: "note", notes: [{ text: "x", about: { kind: "item", item: "i" } }], value: "x" })).not.toBe(one);
    expect(requestDigest("POST", "/a", { kind: "note", notes: [{ text: "y", about: { kind: "item", item: "i" } }], value: "x" })).not.toBe(one);
    // An array's order is part of its value, and no body is not an empty one.
    expect(requestDigest("POST", "/a", [1, 2])).not.toBe(requestDigest("POST", "/a", [2, 1]));
    expect(requestDigest("POST", "/a", undefined)).not.toBe(requestDigest("POST", "/a", null));
  });
});

describe("a write with an ID", () => {
  it("runs once and leaves a row a person can read, without the body", async () => {
    const b = bench();
    const { write, calls } = counted({ body: { kind: "rename", title: "A title nobody should find in the table" } });
    expect(await b.host().run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(calls.run).toBe(1);
    const db = new DatabaseSync(b.path, { readOnly: true });
    try {
      const rows = db.prepare("SELECT * FROM client_operation").all().map((row) => ({ ...row }));
      expect(rows).toEqual([{
        client: "desktop", operation: "operation-1", digest: requestDigest(write.method, write.path, write.body),
        method: "POST", path: "/v1/ui/reviews/r_example1/actions", kind: "rename", state: "done",
        outcome_json: '{"ok":true,"kept":{"n":1}}', started_at: b.at(), ended_at: b.at(),
      }]);
      expect(JSON.stringify(rows)).not.toContain("nobody should find");
    } finally {
      db.close();
    }
  });

  it("answers a success again from what was kept, and runs nothing", async () => {
    const b = bench();
    const { write, calls } = counted();
    const runner = b.host();
    const first = await runner.run(write);
    expect(await runner.run(write)).toEqual(first);
    // The host that comes next answers the same.
    expect(await b.host().run({ ...write, body: { title: "New", kind: "rename" } })).toEqual(first);
    expect(calls).toEqual({ run: 1, rebuilt: [{ n: 1 }, { n: 1 }] });
  });

  it("keeps nothing of an answer that is read again from current state", async () => {
    const b = bench();
    const { write, calls } = counted({ keep: () => undefined, rebuild: () => ok({ n: 7 }) });
    const runner = b.host();
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(rowOf(b, write)?.outcome).toEqual({ ok: true });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 7 } });
    expect(calls.run).toBe(1);
  });

  it("answers a refusal again, and runs nothing", async () => {
    const b = bench();
    const { write, calls } = counted({}, () => fail("invalid_action", "The item changed."));
    const runner = b.host();
    const first = await runner.run(write);
    expect(first).toEqual({ ok: false, error: { code: "invalid_action", message: "The item changed." } });
    expect(await runner.run(write)).toEqual(first);
    expect(await b.host().run(write)).toEqual(first);
    expect(calls).toEqual({ run: 1, rebuilt: [] });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: false, error: { code: "invalid_action", message: "The item changed." } } });
  });

  it("refuses the same ID with another body, method or path, and runs nothing for it", async () => {
    const b = bench();
    const { write, calls } = counted();
    const runner = b.host();
    await runner.run(write);
    for (const other of [{ body: { kind: "rename", title: "Other" } }, { method: "DELETE" }, { path: "/v1/ui/reviews/r_example2/actions" }, { body: undefined }]) {
      const refused = await runner.run({ ...write, ...other });
      expect(refused).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/different request/) } });
    }
    expect(calls.run).toBe(1);
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true, kept: { n: 1 } } });
  });

  it("refuses a body nested too deeply to digest, and leaves no row", async () => {
    const b = bench();
    let body: unknown = [];
    for (let depth = 0; depth < 200_000; depth += 1) body = [body];
    const { write, calls } = counted({ body });
    expect(await b.host().run(write)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect([calls.run, rowOf(b, write)]).toEqual([0, null]);
  });

  it("keeps each client's IDs apart", async () => {
    const b = bench();
    const mine = counted();
    const theirs = counted({ client: PHONE, body: { kind: "settle", settled: true } }, () => ok({ n: 2 }));
    const runner = b.host();
    expect(await runner.run(mine.write)).toEqual({ ok: true, data: { n: 1 } });
    expect(await runner.run(theirs.write)).toEqual({ ok: true, data: { n: 2 } });
    expect([rowOf(b, mine.write)?.client, rowOf(b, theirs.write)?.client]).toEqual(["desktop", "device-1"]);
  });
});

describe("two requests with one ID at once", () => {
  it("run the handler once, and the second waits for the first's answer", async () => {
    const b = bench();
    const held = gate();
    const { write, calls } = counted({}, async () => {
      await held.wait;
      return ok({ n: 1 });
    });
    const runner = b.host();
    const first = runner.run(write);
    const second = runner.run({ ...write, body: { title: "New", kind: "rename" } });
    let answered = false;
    void second.then(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([answered, calls.run, rowOf(b, write)?.state]).toEqual([false, 1, "running"]);
    held.open();
    const [a, c] = await Promise.all([first, second]);
    expect(c).toBe(a);
    expect(calls).toEqual({ run: 1, rebuilt: [] });
    expect(rowOf(b, write)?.state).toBe("done");
  });

  it("refuse the second when it asks for something else, while the first goes on", async () => {
    const b = bench();
    const held = gate();
    const { write, calls } = counted({}, async () => {
      await held.wait;
      return ok({ n: 1 });
    });
    const runner = b.host();
    const first = runner.run(write);
    expect(await runner.run({ ...write, body: { kind: "rename", title: "Other" } })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(rowOf(b, write)?.state).toBe("running");
    held.open();
    expect(await first).toEqual({ ok: true, data: { n: 1 } });
    expect(calls.run).toBe(1);
  });

  it("give both the failure when the handler throws", async () => {
    const b = bench();
    const held = gate();
    const { write, calls } = counted({}, async () => {
      await held.wait;
      throw new Error("the disk is full");
    });
    const runner = b.host();
    const both = [runner.run(write), runner.run(write)];
    held.open();
    expect((await Promise.allSettled(both)).map((r) => r.status === "rejected" && (r.reason as Error).message)).toEqual(["the disk is full", "the disk is full"]);
    expect(calls.run).toBe(1);
    // The listener answers a thrown error as an internal failure, and that is what the row keeps.
    expect(await runner.run(write)).toEqual({ ok: false, error: { code: "internal", message: "the disk is full" } });
    expect(calls.run).toBe(1);
  });
});

describe("a row a dead host left running", () => {
  it("is never run again when it is plain, and answers the same refusal for good", async () => {
    const b = bench();
    const { write, calls } = counted();
    leftRunning(b, write);
    b.state.now += HOUR;
    const refused = await b.host().run(write);
    expect(refused).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/stopped while it was doing this.*may or may not.*Look at the review/) } });
    expect(rowOf(b, write)).toMatchObject({ state: "interrupted", endedAt: b.at(), outcome: refused });
    expect(await b.host().run(write)).toEqual(refused);
    expect(await b.host().run({ ...write, body: { kind: "rename", title: "Other" } })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/different request/) } });
    expect(calls).toEqual({ run: 0, rebuilt: [] });
  });

  it.each(["atomic", "receipt"] as const)("is run again when it is %s, since its effect was never committed or its receipt answers", async (kind) => {
    const b = bench();
    const { write, calls } = counted({ kind });
    leftRunning(b, write);
    const runner = b.host();
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true, kept: { n: 1 } } });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(calls.run).toBe(1);
  });

  it("is answered from current state when its effect was committed and no answer was recorded", async () => {
    const b = bench();
    const { write, calls } = counted({ kind: "atomic", rebuild: (kept) => ok({ n: kept === undefined ? 42 : -1 }) });
    leftRunning(b, write);
    b.store.effect({ client: write.client, operation: write.operation }, () => undefined);
    expect(rowOf(b, write)?.state).toBe("applied");
    const runner = b.host();
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 42 } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true } });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 42 } });
    expect(calls.run).toBe(0);
  });
});

describe("an effect that is committed before the answer fails", () => {
  it("gives the first caller the failure, and a replay the answer from current state", async () => {
    const b = bench();
    const { write, calls } = counted({ kind: "atomic", rebuild: (kept) => ok({ n: kept === undefined ? 42 : -1 }) }, () => {
      b.store.effect({ client: DESKTOP, operation: "operation-1" }, () => ok(null));
      return fail("unavailable", "This review is still changing. Refresh to see the latest version.");
    });
    const runner = b.host();
    expect(await runner.run(write)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true } });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 42 } });
    expect(calls.run).toBe(1);
  });

  it("does the same when the handler throws after the effect", async () => {
    const b = bench();
    const { write, calls } = counted({ kind: "atomic", rebuild: () => ok({ n: 42 }) }, () => {
      b.store.effect({ client: DESKTOP, operation: "operation-1" }, () => true);
      throw new Error("the view could not be read");
    });
    const runner = b.host();
    await expect(runner.run(write)).rejects.toThrow("the view could not be read");
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true } });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 42 } });
    expect(calls.run).toBe(1);
  });

  it("keeps what the effect's transaction kept, whatever the answer was", async () => {
    for (const answer of [() => fail("unavailable", "This review is still changing."), () => ok({ n: 7 })]) {
      const b = bench();
      const { write, calls } = counted({ kind: "atomic" }, () => {
        b.store.effect({ client: DESKTOP, operation: "operation-1" }, () => true, () => ({ n: 5 }));
        return answer();
      });
      const runner = b.host();
      await runner.run(write);
      expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true, kept: { n: 5 } } });
      expect(await runner.run(write)).toEqual({ ok: true, data: { n: 5 } });
      expect(calls).toEqual({ run: 1, rebuilt: [{ n: 5 }] });
    }
  });

  it("leaves a write with a receipt running, so a retry runs the handler and the receipt answers", async () => {
    const b = bench();
    const review = "r_example1" as ReviewId;
    b.store.upsertProject({ id: "p" as ProjectId, repoGit: ".git", repoPath: ".", name: "p" }, b.at());
    b.store.insertReview({ id: review, projectId: "p" as ProjectId, title: "Review", base: "main", tip: "topic", createdAt: b.at(), settledAt: null });
    let failing = true;
    const { write, calls } = counted({ kind: "receipt", review }, () => {
      // The service's own receipt makes the second run of the handler change nothing.
      if (!b.store.operations.receipted(review, "operation-1")) b.store.parts.remember(review, { operation: "operation-1", entries: [] }, {}, b.at());
      return failing ? fail("unavailable", "This review is still changing. Refresh to see the latest version.") : ok({ n: 1 });
    });
    const runner = b.host();
    expect(await runner.run(write)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(rowOf(b, write)).toMatchObject({ state: "running", outcome: null });
    failing = false;
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true, kept: { n: 1 } } });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(calls.run).toBe(2);
  });

  it("keeps the refusal of a write with a receipt when no receipt was made", async () => {
    const b = bench();
    const { write, calls } = counted({ kind: "receipt", review: "r_example1" as ReviewId }, () => fail("invalid_action", "The pending requests changed."));
    const runner = b.host();
    const first = await runner.run(write);
    expect(await runner.run(write)).toEqual(first);
    expect(calls.run).toBe(1);
    expect(rowOf(b, write)?.state).toBe("done");
  });
});

describe("once the service is closing", () => {
  it("records no answer, and the row stays running for the next host to judge", async () => {
    const b = bench();
    const { write, calls } = counted({}, () => {
      b.state.closed = true;
      return ok({ n: 1 });
    });
    expect(await b.host().run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(rowOf(b, write)).toMatchObject({ state: "running", outcome: null, endedAt: null });
    b.state.closed = false;
    expect(await b.host().run(write)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/stopped while/) } });
    expect(calls.run).toBe(1);
  });

  it("records no thrown failure either", async () => {
    const b = bench();
    const { write } = counted({ kind: "atomic" }, () => {
      b.state.closed = true;
      throw new Error("database is not open");
    });
    await expect(b.host().run(write)).rejects.toThrow("database is not open");
    expect(rowOf(b, write)).toMatchObject({ state: "running", outcome: null });
  });

  it("takes no new write and leaves no row, so the same ID can go to the next host", async () => {
    const b = bench();
    const { write, calls } = counted();
    const runner = b.host();
    b.state.closed = true;
    expect(await runner.run(write)).toEqual({ ok: false, error: { code: "unavailable", message: "revdoc is closing." } });
    expect([calls.run, rowOf(b, write)]).toEqual([0, null]);
    b.state.closed = false;
    expect(await b.host().run(write)).toEqual({ ok: true, data: { n: 1 } });
  });
});

describe("retention", () => {
  const old = (b: ReturnType<typeof bench>, operation: string, startedAt: number) =>
    b.store.operations.begin({ client: DESKTOP, operation, digest: "d", method: "POST", path: "/p", kind: null }, new Date(startedAt).toISOString());
  const kept = (b: ReturnType<typeof bench>) => ["expired-1", "expired-2", "recent-1"].filter((operation) => b.store.operations.find(DESKTOP, operation) !== null);

  it("deletes a row 30 days after it started, when a host starts and then at most once a day", async () => {
    const b = bench();
    old(b, "expired-1", START - OPERATION_KEEP_MS - 1000);
    old(b, "recent-1", START - OPERATION_KEEP_MS + HOUR);
    const runner = b.host();
    expect(kept(b)).toEqual(["recent-1"]);

    // Nothing is deleted again within the day, however many writes begin.
    old(b, "expired-2", START - OPERATION_KEEP_MS - 1000);
    b.state.now = START + 23 * HOUR;
    await runner.run(counted({ operation: "operation-a" }).write);
    expect(kept(b)).toEqual(["expired-2", "recent-1"]);

    // A day after the last time, the next write that begins deletes what has aged out since.
    b.state.now = START + DAY;
    await runner.run(counted({ operation: "operation-b" }).write);
    expect(kept(b)).toEqual([]);
    expect(rowOf(b, { client: DESKTOP, operation: "operation-a" })?.state).toBe("done");
  });

  it("runs an ID again once its row is gone, which is why a client must not send it again", async () => {
    const b = bench();
    const { write, calls } = counted();
    await b.host().run(write);
    b.state.now += OPERATION_KEEP_MS + DAY;
    expect(await b.host().run(write)).toEqual({ ok: true, data: { n: 1 } });
    expect(calls.run).toBe(2);
  });
});

describe("a write that was made, whose answer cannot be read again", () => {
  it.each([
    ["answers a failure", () => fail("unavailable", "This review is still changing. Refresh to see the latest version.")],
    ["throws", () => { throw new Error("the store is busy"); }],
  ] as const)("is answered as done when the reading %s, and read again the next time", async (_, broken) => {
    const b = bench();
    let reading: () => Result<Answer> = broken;
    const { write, calls } = counted({ keep: () => undefined, rebuild: () => reading() });
    const runner = b.host();
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 1 } });
    const done = { ok: false, error: { code: "applied", message: expect.stringMatching(/^This was done, but what it changed couldn't be read afterwards/) } };
    expect(await runner.run(write)).toMatchObject(done);
    expect(await b.host().run(write)).toMatchObject(done);
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true } });
    reading = () => ok({ n: 42 });
    expect(await runner.run(write)).toEqual({ ok: true, data: { n: 42 } });
    expect(calls.run).toBe(1);
  });

  it("is answered the same by the host that finds its row applied", async () => {
    const b = bench();
    const { write, calls } = counted({ kind: "atomic", rebuild: () => fail("not_found", "there is no review r_example1") });
    leftRunning(b, write);
    b.store.effect({ client: write.client, operation: write.operation }, () => true);
    expect(await b.host().run(write)).toMatchObject({ ok: false, error: { code: "applied" } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true } });
    expect(calls.run).toBe(0);
  });

  it("gives a refusal that was recorded as it was, whatever a reading would say", async () => {
    const b = bench();
    const { write, calls } = counted({ rebuild: () => fail("unavailable", "never read") }, () => fail("invalid_action", "The title is too long."));
    const runner = b.host();
    const first = await runner.run(write);
    expect(first).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(await runner.run(write)).toEqual(first);
    expect(calls).toEqual({ run: 1, rebuilt: [] });
  });
});

describe("the writes a process is running", () => {
  it("are named by client while they run, and no longer once they have ended", async () => {
    const b = bench();
    const runner = b.host();
    const held = gate();
    const slow = (operation: string, client: ClientId = DESKTOP) => runner.run(counted({ operation, client }, async () => {
      await held.wait;
      return ok({ n: 1 });
    }).write);
    expect(runner.running(DESKTOP)).toEqual([]);
    const answers = [slow("operation-1"), slow("operation-2"), slow("operation-3", PHONE)];
    expect(runner.running(DESKTOP)).toEqual(["operation-1", "operation-2"]);
    expect(runner.running(PHONE)).toEqual(["operation-3"]);
    // Another host's runner runs none of them.
    expect(b.host().running(DESKTOP)).toEqual([]);
    held.open();
    await Promise.all(answers);
    expect([runner.running(DESKTOP), runner.running(PHONE)]).toEqual([[], []]);
  });

  it("are written as a list of IDs, as a star when they are too many, and not at all when there are none", () => {
    const ids = Array.from({ length: RUNNING_MAX + 1 }, (_, n) => `operation-${n}`);
    expect(runningNames([])).toBeNull();
    expect(runningNames(ids.slice(0, 2))).toBe("operation-0,operation-1");
    expect(runningNames(ids.slice(0, RUNNING_MAX))).toBe(ids.slice(0, RUNNING_MAX).join(","));
    expect(runningNames(ids)).toBe("*");
  });
});

describe("an answer too large to keep", () => {
  it("is recorded as answered without it, and a replay says to read the current state", async () => {
    const b = bench();
    const big = "x".repeat(OUTCOME_MAX_BYTES);
    const calls = { run: 0 };
    const write: Write<{ text: string }, { text: string }> = {
      ...counted().write, keep: (data) => data, rebuild: (kept) => ok(kept ?? { text: "" }),
      run: async () => {
        calls.run += 1;
        return ok({ text: big });
      },
    };
    const runner = b.host();
    expect(await runner.run(write)).toEqual({ ok: true, data: { text: big } });
    expect(rowOf(b, write)).toMatchObject({ state: "done", outcome: { ok: true, dropped: true } });
    expect(await runner.run(write)).toMatchObject({ ok: false, error: { code: "applied", message: expect.stringMatching(/done before.*too large to keep.*current state/) } });
    expect(calls.run).toBe(1);
  });

  it("keeps an answer just under the limit", async () => {
    const b = bench();
    const text = "x".repeat(OUTCOME_MAX_BYTES - 100);
    const write: Write<{ text: string }, { text: string }> = { ...counted().write, keep: (data) => data, rebuild: (kept) => ok(kept ?? { text: "" }), run: async () => ok({ text }) };
    const runner = b.host();
    await runner.run(write);
    expect(await runner.run(write)).toEqual({ ok: true, data: { text } });
  });
});

describe("Store.effect", () => {
  const origin = { client: DESKTOP, operation: "operation-1" };
  const taken = () => {
    const b = bench();
    leftRunning(b, counted().write);
    return b;
  };

  it.each([
    ["nothing", undefined],
    ["a value", 3],
    ["an accepted result", ok(null)],
    ["true", true],
  ])("marks the operation applied when the write answers %s", (_, out) => {
    const b = taken();
    expect(b.store.effect(origin, () => out)).toEqual(out);
    expect(rowOf(b, origin)?.state).toBe("applied");
  });

  it.each([
    ["null", null],
    ["false", false],
    ["a refusal", fail("invalid_action", "Your notes changed in another window.")],
  ])("leaves it running when the write answers %s, which says nothing was written", (_, out) => {
    const b = taken();
    expect(b.store.effect(origin, () => out)).toEqual(out);
    expect(rowOf(b, origin)?.state).toBe("running");
  });

  it("stores what it is told to keep with the mark, and nothing when the write was not made", () => {
    const b = taken();
    expect(b.store.effect(origin, () => false as boolean, () => ({ n: 1 }))).toBe(false);
    expect(rowOf(b, origin)).toMatchObject({ state: "running", outcome: null });
    expect(b.store.effect(origin, () => true as boolean, (made) => ({ made }))).toBe(true);
    expect(rowOf(b, origin)).toMatchObject({ state: "applied", outcome: { ok: true, kept: { made: true } } });
    // A row that is applied already keeps what it holds.
    b.store.operations.applied(origin);
    b.store.effect(origin, () => true, () => ({ made: "again" }));
    expect(rowOf(b, origin)).toMatchObject({ state: "applied", outcome: { ok: true, kept: { made: true } } });
  });

  it("is a plain transaction when no operation is named or the ID has no row", () => {
    const b = taken();
    b.store.effect(undefined, () => b.store.setPref("one", 1));
    b.store.effect({ client: DESKTOP, operation: null }, () => b.store.setPref("two", 2));
    b.store.effect({ client: PHONE, operation: "operation-1" }, () => b.store.setPref("three", 3));
    b.store.effect({ client: DESKTOP, operation: "operation-9" }, () => b.store.setPref("four", 4));
    expect(b.store.prefRows().map((row) => row.key).sort()).toEqual(["four", "one", "three", "two"]);
    expect(rowOf(b, origin)?.state).toBe("running");
  });

  it("writes nothing and marks nothing when the write throws", () => {
    const b = taken();
    expect(() => b.store.effect(origin, () => {
      b.store.setPref("half", 1);
      throw new Error("undo");
    })).toThrow("undo");
    expect([b.store.prefRows(), rowOf(b, origin)?.state]).toEqual([[], "running"]);
  });

  it("commits the mark and the write together or not at all", () => {
    const b = taken();
    const db = new DatabaseSync(b.path);
    try {
      db.exec("CREATE TRIGGER refuse_mark BEFORE UPDATE ON client_operation BEGIN SELECT RAISE(ABORT, 'the mark was refused'); END");
    } finally {
      db.close();
    }
    expect(() => b.store.effect(origin, () => b.store.setPref("written", 1))).toThrow("the mark was refused");
    expect([b.store.prefRows(), rowOf(b, origin)?.state]).toEqual([[], "running"]);
  });

  it("never moves an answered row back", async () => {
    const b = bench();
    const { write } = counted();
    await b.host().run(write);
    b.store.effect(origin, () => undefined);
    expect(rowOf(b, origin)?.state).toBe("done");
  });
});
