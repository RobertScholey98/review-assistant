import type { AgentRuntime } from "../src/core/agentRuntime";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";
import { CheckoutBusyError, Coordinator, type AssignmentView, type AssignmentAction, type Recovery, type ReplyOutcome } from "../src/core/coordination";
import { Git } from "../src/core/git";
import { Reviews } from "../src/core/reviews";
import { requestBatch, requestState } from "../src/core/review/requests";
import { Rounds } from "../src/core/rounds";
import { Store, type ProjectRow } from "../src/core/store";
import { NOT_WRITTEN, ok, type ChainAnchor, type ChainEntry, type ChainN, type ItemContent, type ItemId, type ProjectId, type ReviewId, type ReviewSummary, type RoundN, type StoredImage, type ThreadId, type ThreadStatus } from "../src/core/types";
import { testRouting } from "./testRouting";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeRepo, tempDir, until, type TestRepo } from "./helpers";

class CoordinationRuntime extends FakeRuntime {
  /** Whether a start and a send name the run they made, as the private runtime does. */
  override namesRuns = false;
  latest(thread: ThreadId): string {
    const read = this.statuses.get(thread);
    return (read?.kind === "ok" ? read.status.latestRunId : null) ?? "";
  }
  set(thread: ThreadId, change: Partial<ThreadStatus>): void {
    const read = this.statuses.get(thread);
    if (read?.kind === "ok") this.statuses.set(thread, { kind: "ok", status: { ...read.status, ...change } });
  }

}

const FILES = { a: ["src/a.ts"], b: ["src/b.ts"], c: ["src/c.ts"] } as const;
const item = (id: keyof typeof FILES): ChainAnchor => ({ kind: "item", item: id as string as ItemId });

/** The app's rounds over a real store, real git in a scratch repo and a T3 that only remembers what it was sent. */
type DisplayedAction<A> = A extends { expected: string } ? Omit<A, "expected"> : A;
class App {
  readonly repo: TestRepo;
  readonly bridge: CoordinationRuntime;
  readonly dbPath: string;
  readonly logged: string[] = [];
  store!: Store;
  rounds!: Rounds;
  #closed = false;
  #work = new Set<Promise<void>>();

  constructor(from?: App) {
    this.repo = from?.repo ?? makeRepo();
    this.bridge = from?.bridge ?? new CoordinationRuntime();
    this.dbPath = from?.dbPath ?? join(tempDir("review-coordination-"), "reviews.db");
    if (from === undefined) {
      for (const file of ["a", "b", "c"]) this.repo.write(`src/${file}.ts`, `export const ${file} = 1;\n`);
      this.repo.commit("base");
      git(this.repo.root, "checkout", "-q", "-b", "feature");
      this.repo.write("src/a.ts", "export const a = 2;\n");
      this.repo.commit("feature work");
    }
    this.store = new Store(this.dbPath);
    const reader = new Git();
    this.rounds = new Rounds({
      store: this.store,
      bridge: this.bridge,
      managed: this.bridge.writers,
      cli: null,
      agentHome: null,
      now: () => new Date(),
      log: (line) => this.logged.push(line),
      closed: () => this.#closed,
      track: (work) => {
        this.#work.add(work);
        void work.finally(() => this.#work.delete(work));
      },
      changed: () => undefined,
      shown: () => undefined,
      tip: async (review, project) => {
        const git = await reader.state(project.repoPath, review.base, review.tip);
        const files = git.kind === "ok" ? await reader.changes(project.repoPath, git.mergeBase, git.tipSha) : [];
        return { git, files, tipBlobs: null, tipCheckout: await reader.checkoutOf(project.repoPath, review.tip) };
      },
      sync: () => Promise.reject(new Error("unused")),
      tighten: () => null,
      start: () => Promise.reject(new Error("a private writer starts in the checkout it was given")),
    });
    open.push(this);
    this.rounds.reopen();
  }

  get book(): Coordinator {
    return this.store.coordination;
  }
  get project(): ProjectRow {
    return { id: "p1" as ProjectId, repoGit: join(this.repo.root, ".git"), repoPath: this.repo.root, name: "scratch" };
  }
  summary(id: ReviewId): ReviewSummary {
    const review = this.store.review(id);
    if (review === null) throw new Error(`no review ${id}`);
    return review;
  }

  review(id: string): ReviewId {
    const at = new Date().toISOString();
    this.store.upsertProject(this.project, at);
    this.store.insertReview({ id: id as ReviewId, projectId: this.project.id, title: `Review ${id}`, base: "main", tip: "feature", createdAt: at, settledAt: null });
    Object.entries(FILES).forEach(([name, files], position) => {
      const content = { ...NOT_WRITTEN, chapter: 1, title: `Item ${name}`, files, sections: [] } as unknown as ItemContent<StoredImage>;
      this.store.writeRevision({ review: id as ReviewId, item: name as ItemId, position, hash: name, content, describedRev: null, threadN: null, note: null, at });
    });
    return id as ReviewId;
  }
  ask(review: ReviewId, about: ChainAnchor, text: string): ChainN {
    return this.store.transaction(() => this.store.insertChain(review, about, { kind: "request", text }, new Date().toISOString()));
  }
  again(review: ReviewId, chain: ChainN, text: string): void {
    this.store.insertChainEntry(review, chain, { kind: "request", text }, new Date().toISOString());
  }

  async send(review: ReviewId): Promise<void> {
    good(await this.rounds.act(this.summary(review), this.project, { kind: "send_round" }, testRouting(this.rounds, review)));
    await this.idle();
  }
  async coordinate(review: ReviewId, action: DisplayedAction<AssignmentAction>): Promise<string> {
    const displayed = "assignment" in action && action.kind !== "check"
      ? { ...action, expected: this.assignments(review).find(a => a.id === action.assignment)?.expected! }
      : action;
    const done = await this.rounds.coordinate(this.summary(review), this.project, displayed);
    await this.idle();
    return done.ok ? "ok" : done.error.message;
  }
  async idle(): Promise<void> {
    while (this.#work.size > 0) await Promise.allSettled([...this.#work]);
  }
  /** The readings after which a run that ended counts as over, and whatever they send next. */
  async poll(times = 2): Promise<void> {
    for (let i = 0; i < times; i += 1) {
      await this.rounds.poll();
      await this.idle();
    }
  }

  assignments(review: ReviewId): readonly AssignmentView[] {
    return this.rounds.coordination(review)?.assignments ?? [];
  }
  recovery(review: ReviewId, assignment = 1): Recovery | undefined {
    return this.rounds.coordination(review)?.recovery?.[assignment];
  }
  entries(review: ReviewId, chain: ChainN): readonly ChainEntry[] {
    return this.store.chain(review, chain)?.facts.entries ?? [];
  }
  states(review: ReviewId): string[] {
    return this.assignments(review).map((a) => a.state);
  }
  outcomes(review: ReviewId): Record<string, string | null> {
    return Object.fromEntries(this.assignments(review).flatMap((a) => a.requests.map((r) => [`${r.chain}#${r.seq}`, r.outcome])));
  }
  round(review: ReviewId, n = 1): string | undefined {
    return this.rounds.statuses(this.summary(review)).get(n as RoundN)?.kind;
  }
  /** The newest session, as the agent in it knows itself. */
  writer(): ThreadId {
    const last = this.bridge.started.at(-1);
    if (last === undefined) throw new Error("no writer was started");
    return last.thread;
  }
  commit(review: ReviewId, chains: readonly ChainN[], path: string, text: string): string {
    this.repo.write(path, text);
    return this.repo.commit(`Change ${path}\n\n${chains.map((n) => `Review-Comment: ${review}/${n}`).join("\n")}`);
  }
  reply(review: ReviewId, chain: ChainN, text: string, thread = this.writer()): readonly ChainN[] {
    return good(this.rounds.reply(review, { thread, chain, text })).owed;
  }

  /** The app goes without a word, as a crash leaves it, and opens again on the same data. */
  restart(): App {
    this.close();
    return new App(this);
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.store.close();
  }
}

const open: App[] = [];
afterEach(() => {
  for (const app of open.splice(0)) app.close();
});
afterAll(disposeTemps);

function good<T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}
function gate(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve: () => resolve() };
}
const log = (app: App): string[] => git(app.repo.root, "log", "--format=%s", "main..feature").split("\n");

describe("a private round", () => {
  it("sends related requests to one writer and an independent one to the next, each in its own session", async () => {
    const app = new App();
    const r = app.review("r1");
    const [one, two, three] = [app.ask(r, item("a"), "Rename the constant"), app.ask(r, item("b"), "Log the value"), app.ask(r, item("a"), "Explain the number")];
    await app.send(r);

    expect(app.assignments(r).map((a) => [a.state, a.grouping, a.requests.map((q) => q.chain)])).toEqual([["working", "grouped by the review orchestrator", [one, three]], ["queued", "independent request", [two]]]);
    expect(app.bridge.started.map((s) => s.cwd)).toEqual([app.repo.root]);
    const { message } = app.bridge.started[0]!;
    expect(message.split("\n")[0]).toBe("[review] review r1 · round 1");
    expect(message).toContain("Start no subagent, delegate or background writer");
    expect(message).toContain(`Trailer: Review-Comment: r1/${three}`);
    expect(message).not.toContain("Log the value");
    const context = app.rounds.forAuthor(app.summary(r), app.store.author(r)!, new Map(), { sync: { behind: [], uncovered: [] } as never, tighten: () => null as never });
    expect(context?.chains.map((c) => [c.n, c.reply])).toEqual([[one, "owed"], [three, "owed"]]);

    const sha = app.commit(r, [one, three], "src/a.ts", "export const renamed = 2;\n");
    expect(app.reply(r, one, "I've renamed it so that it says what it is.")).toEqual([three]);
    expect(app.reply(r, three, "I've explained it so that the next reader knows.")).toEqual([]);
    await app.poll(3);
    expect(app.bridge.started).toHaveLength(1);

    const first = app.writer();
    app.bridge.finish(first);
    await app.poll();
    expect(app.states(r)).toEqual(["done", "working"]);
    expect(app.writer()).not.toBe(first);
    expect(app.round(r)).toBe("working");

    app.reply(r, two, "Not changed. It is logged by the caller.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.outcomes(r)).toEqual({ "1#1": "changed", "2#1": "unchanged", "3#1": "changed" });
    expect(app.round(r)).toBe("answered");
    expect(app.book.leases()).toEqual([]);
    expect(app.book.effects({ review: r })).toMatchObject([{ commit: sha, path: "src/a.ts", change: "modified", attempt: 1, requests: [{ chain: one }, { chain: three }] }]);
    expect(app.book.journal({ assignment: app.assignments(r)[0]!.id }).map((e) => e.kind)).toEqual(["assigned", "preparing", "dispatching", "working", "replied", "replied", "done"]);
  });

  it("batched topic decisions match individual reads before, during and after delivery", async () => {
    const app = new App();
    const id = app.review("r1");
    const other = app.review("r2");
    const one = app.ask(id, item("a"), "Rename the constant");
    app.ask(other, item("a"), "An independent review");
    app.store.insertChain(id, { kind: "review" }, { kind: "comment", text: "Looks good" }, "now");
    const check = () => {
      const rows = app.store.reviewChains(id);
      const batch = requestBatch(app.store, id, rows);
      expect(batch).toBeDefined();
      const together = rows.map(row => requestState(app.store, row, undefined, batch));
      expect(together).toStrictEqual(rows.map(row => requestState(app.store, row)));
      expect(() => requestState(app.store, app.store.chain(other, one)!, undefined, batch)).toThrow(/another review/);
      return together[0]!.expected.version;
    };
    const pending = check();
    await app.send(id);
    const working = check();
    expect(working).not.toBe(pending);
    app.reply(id, one, "Not changed. The current name is clearer.");
    expect(check()).not.toBe(working);
    app.bridge.finish(app.writer());
    await app.poll();
    check();
  });

  it("stores the assignment, its commit, its file versions and its whole message before T3 answers", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.bridge.startMode = "hang";
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }, testRouting(app.rounds, r)));
    await until(() => app.bridge.held === 1, "the start");
    const [a] = app.assignments(r);
    const head = app.repo.sha("feature");
    expect(a).toMatchObject({ state: "dispatching", head, versions: { "src/a.ts": app.repo.sha("feature:src/a.ts") }, requests: [{ chain: 1, seq: 1, anchor: item("a"), basis: { head } }] });
    expect(a?.attempts).toMatchObject([{ n: 1, head, threadId: null, endedAt: null }]);
    expect(a?.attempts[0]?.prompt).toContain("Rename the constant");
    app.bridge.startMode = "deliver";
    app.bridge.release();
    await app.idle();
    expect(app.states(r)).toEqual(["working"]);
  });

  it("keeps the checkout until the run ends, though every reply is in", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed. The name is right.");
    await app.poll(4);
    expect(app.states(r)).toEqual(["working"]);
    await expect(app.book.withCheckout(app.repo.root, "Save src/a.ts", async () => "wrote")).rejects.toBeInstanceOf(CheckoutBusyError);
    app.bridge.finish(app.writer());
    await app.poll();
    expect(await app.book.withCheckout(app.repo.root, "Save src/a.ts", async () => "wrote")).toBe("wrote");
  });

  it("asks for a commit behind a reply that claims a change", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "I've renamed it so that it reads better.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: "The reply on chain 1 says it changed the code, and no commit names that chain." });
    expect(app.round(r)).toBe("stopped");
    expect(app.store.chain(r, one)?.facts.entries.at(-1)).toMatchObject({ kind: "reply", text: "I've renamed it so that it reads better." });
    expect(await app.coordinate(r, { kind: "acknowledge", assignment: 1, note: "Fine as it is" })).toBe("ok");
    expect(app.round(r)).toBe("answered");
  });

  it("drops a request whose chain was approved while it waited", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    const two = app.ask(r, item("b"), "Log the value");
    await app.send(r);
    app.store.parts.resolve(r,two,new Date().toISOString());
    app.store.setChainApproved(r, two, new Date().toISOString());
    app.reply(r, 1 as ChainN, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(r)).toEqual(["done", "done"]);
    expect(app.outcomes(r)["2#1"]).toBe("resolved");
    expect(app.bridge.started).toHaveLength(1);
  });
});

describe("duplicates, conflicts and late requests", () => {
  it("gives a repeat to the same writer, named as one, and still wants both replies", async () => {
    const app = new App();
    const r = app.review("r1");
    const [one, two] = [app.ask(r, item("a"), "Rename the constant"), app.ask(r, item("a"), "rename the constant.")];
    await app.send(r);
    expect(app.assignments(r)[0]?.requests.map((q) => q.duplicateOf?.chain ?? null)).toEqual([null, one]);
    expect(app.bridge.started[0]?.message).toContain(`It repeats chain ${one}.`);
    app.commit(r, [one, two], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.outcomes(r)).toEqual({ "1#1": "changed", "2#1": "committed" });
  });

  it("holds a conflict for the user while an independent request goes on, and follows the choice", async () => {
    const app = new App();
    const r = app.review("r1");
    const [keep, remove, other] = [app.ask(r, item("a"), "Keep the constant exported"), app.ask(r, item("a"), "Remove the constant"), app.ask(r, item("b"), "Log the value")];
    await app.send(r);
    const held = app.assignments(r).find((a) => a.state === "held")!;
    expect(held.requests.map((q) => q.chain)).toEqual([keep, remove]);
    expect(held.hold).toMatchObject({ kind: "conflict", message: `Chains ${remove} and ${keep}: They ask for opposite changes to constant.` });
    expect(app.bridge.started).toHaveLength(1);
    expect(await app.coordinate(r, { kind: "retry", assignment: held.id })).toContain("conflict");

    app.reply(r, other, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.round(r)).toBe("unsent");
    expect(await app.coordinate(r, { kind: "resolve_conflict", hold: held.hold!.id, resolution: { kind: "keep", request: { review: r, chain: remove, seq: 1 } } })).toBe("ok");
    expect(app.bridge.started).toHaveLength(2);
    const { message } = app.bridge.started[1]!;
    expect(message).toContain(`The user chose chain ${remove}`);
    expect(message).not.toContain("Keep the constant exported");
    expect(app.outcomes(r)["1#1"]).toBe("superseded");
    expect(app.store.chain(r, keep)?.facts.entries).toHaveLength(1);
  });

  it("keeps a late request in the same chain for its own turn, and goes back to the same session with it", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.again(r, one, "And export it twice");
    const context = app.rounds.forAuthor(app.summary(r), app.store.author(r)!, new Map(), { sync: null as never, tighten: () => null as never });
    expect(JSON.stringify(context)).not.toContain("And export it twice");
    await app.send(r);
    expect(app.states(r)).toEqual(["working", "queued"]);

    app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.");
    expect(app.outcomes(r)).toEqual({ "1#1": null, "1#2": null });
    const writer = app.writer();
    app.bridge.finish(writer);
    await app.poll();
    // The first reply came after the second request, and answers only the first.
    expect(app.states(r)).toEqual(["done", "working"]);
    expect(app.round(r, 2)).toBe("working");
    expect(app.bridge.started).toHaveLength(1);
    expect(app.bridge.sent).toMatchObject([{ thread: writer, message: expect.stringContaining("And export it twice") }]);
    expect(app.bridge.sent[0]?.message).toContain("Made for chain 1: Rename the constant");
    app.reply(r, one, "Not changed. One export is enough.");
    app.bridge.finish(writer);
    await app.poll();
    expect(app.outcomes(r)).toEqual({ "1#1": "changed", "1#2": "unchanged" });
  });

  it("is settled while another writer has the checkout, and only queues what was chosen", async () => {
    const app = new App();
    const r = app.review("r1");
    const [low, high, other] = [app.ask(r, item("a"), "Change offset to -5"), app.ask(r, item("a"), "Change offset to 5"), app.ask(r, item("b"), "Log the value")];
    await app.send(r);
    const held = app.assignments(r).find((a) => a.state === "held")!;
    expect(held.hold?.detail.requests).toMatchObject([{ chain: high, text: "Change offset to 5", assignment: held.id }, { chain: low, text: "Change offset to -5", assignment: held.id }]);
    const working = app.writer();
    expect(await app.coordinate(r, { kind: "resolve_conflict", hold: held.hold!.id, resolution: { kind: "keep", request: { review: r, chain: low, seq: 1 } } })).toBe("ok");
    await app.poll();
    expect(app.assignments(r).find((a) => a.id === held.id)).toMatchObject({ state: "queued", hold: null });
    expect([app.bridge.started.length, app.bridge.sent.length, app.book.leases().length]).toEqual([1, 0, 1]);
    app.reply(r, other, "Not changed.");
    app.bridge.finish(working);
    await app.poll();
    expect(app.bridge.started).toHaveLength(2);
    expect(app.bridge.started[1]?.message).toContain("> Change offset to -5");
    expect(app.bridge.started[1]?.message).not.toContain("> Change offset to 5\n");
  });

  it("between two reviews drops the side the user passed over, wherever it waits", async () => {
    const app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    app.ask(r, item("b"), "Log the value");
    await app.send(r);
    const theirs = app.ask(r, item("a"), "Change offset to 5");
    await app.send(r);
    const mine = app.ask(q, item("a"), "Change offset to -5");
    await app.send(q);
    expect([app.states(r), app.states(q)]).toEqual([["working", "queued"], ["held"]]);
    const { hold } = app.assignments(q)[0]!;
    expect(hold?.detail.requests).toMatchObject([{ review: q, chain: mine }, { review: r, chain: theirs, text: "Change offset to 5" }]);
    expect(await app.coordinate(q, { kind: "resolve_conflict", hold: hold!.id, resolution: { kind: "keep", request: { review: q, chain: mine, seq: 1 } } })).toBe("ok");
    expect([app.states(r), app.states(q)]).toEqual([["working", "done"], ["queued"]]);
    expect(app.outcomes(r)[`${theirs}#1`]).toBe("superseded");
  });

  it("holds a late request that contradicts what a writer is doing", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Remove the constant");
    await app.send(r);
    app.ask(r, item("a"), "Keep the constant");
    await app.send(r);
    expect(app.states(r)).toEqual(["working", "held"]);
    expect(await app.coordinate(r, { kind: "cancel", assignment: 2 })).toBe("ok");
    expect(app.round(r, 2)).toBe("answered");
    expect(await app.coordinate(r, { kind: "cancel", assignment: 1 })).toContain("has a writer");
  });
});

describe("two requests of one conversation that can't both be done", () => {
  const keep = (hold: number, review: ReviewId, chain: ChainN, seq: number): AssignmentAction => ({ kind: "resolve_conflict", hold, resolution: { kind: "keep", request: { review, chain, seq } } });
  const contextOf = (app: App, r: ReviewId): string => JSON.stringify(app.rounds.forAuthor(app.summary(r), app.store.author(r)!, new Map(), { sync: null as never, tighten: () => null as never }));

  it("wait for the user, and the one passed over is neither sent, answered nor counted as done", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Set refresh to 90");
    app.again(r, one, "Change refresh to 60");
    app.again(r, one, "And log it");
    const other = app.ask(r, item("b"), "Log the value");
    await app.send(r);
    const held = app.assignments(r).find((a) => a.state === "held")!;
    expect(held.requests.map((q) => [q.chain, q.seq])).toEqual([[one, 1], [one, 2], [one, 3]]);
    expect(held.hold).toMatchObject({ kind: "conflict", message: `Chain ${one}, entries 1 and 2: They ask for different values for refresh.`, detail: { requests: [{ seq: 1, text: "Set refresh to 90" }, { seq: 2, text: "Change refresh to 60" }] } });
    expect(app.bridge.started).toHaveLength(1);
    app.reply(r, other, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();

    expect(await app.coordinate(r, keep(held.hold!.id, r, one, 2))).toBe("ok");
    expect(app.bridge.started).toHaveLength(2);
    const { message } = app.bridge.started[1]!;
    expect(message).toContain("> Change refresh to 60");
    expect(message).toContain("> And log it");
    expect(message).not.toContain("Set refresh to 90");
    expect(message).toContain(`The user chose chain ${one}, entry 2 where these requests conflict.`);
    expect(message).toContain(`It sets aside chain ${one}, entry 1.`);
    expect(contextOf(app, r)).toContain("Change refresh to 60");
    expect(contextOf(app, r)).not.toContain("Set refresh to 90");

    // One chain trailer cannot identify which of the two remaining requests changed.
    app.commit(r, [one], "src/a.ts", "export const refresh = 60;\n");
    app.reply(r, one, "I've set it to 60 and logged it.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.assignments(r).find(a => a.id === held.id)).toMatchObject({ state: "attention", requests: [
      { seq: 1, outcome: "superseded", replySeq: null, commits: [] },
      { seq: 2, outcome: "unanswered", replySeq: null, commits: [] },
      { seq: 3, outcome: "unanswered", replySeq: null, commits: [] },
    ] });
    expect(app.book.effects({ review: r })[0]?.requests).toEqual([]);
    expect(app.store.chain(r, one)?.facts.approvedAt).toBeNull();
    expect(app.entries(r, one).map((e) => e.kind)).toEqual(["request", "request", "request", "reply"]);
  });

  it("are settled one pair at a time, and a choice on one says nothing of the other", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Set refresh to 90");
    for (const text of ["Change refresh to 60", "Set the limit to 5", "Change the limit to 6"]) app.again(r, one, text);
    await app.send(r);
    const first = app.assignments(r)[0]!.hold!.id;
    expect(await app.coordinate(r, keep(first, r, one, 1))).toBe("ok");
    const [a] = app.assignments(r);
    expect(a).toMatchObject({ state: "held", hold: { kind: "conflict", message: `Chain ${one}, entries 3 and 4: They ask for different values for limit.`, detail: { requests: [{ seq: 3 }, { seq: 4 }] } } });
    expect(app.outcomes(r)).toEqual({ "1#1": null, "1#2": "superseded", "1#3": null, "1#4": null });
    expect(app.bridge.started).toEqual([]);
    expect(await app.coordinate(r, keep(first, r, one, 1))).toContain("settled already");
    expect(await app.coordinate(r, keep(a!.hold!.id, r, one, 2))).toContain("isn't part of it");
    expect(await app.coordinate(r, keep(a!.hold!.id, r, one, 4))).toBe("ok");
    const { message } = app.bridge.started[0]!;
    expect(message).toContain("> Set refresh to 90");
    expect(message).toContain("> Change the limit to 6");
    expect(message).not.toMatch(/> (Change refresh to 60|Set the limit to 5)/);
    expect(message).toContain(`The user chose chain ${one}, entry 1`);
    expect(message).toContain(`The user chose chain ${one}, entry 4`);
  });

  it("both go ahead with the user's words on how, and a correction needs none", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Set refresh to 90");
    app.again(r, one, "Change refresh to 60");
    await app.send(r);
    expect(await app.coordinate(r, { kind: "resolve_conflict", hold: app.assignments(r)[0]!.hold!.id, resolution: { kind: "both", guidance: "90 on battery, 60 otherwise" } })).toBe("ok");
    expect(app.bridge.started[0]?.message).toContain("> 90 on battery, 60 otherwise");
    expect(app.bridge.started[0]?.message).toContain("> Set refresh to 90");
    const q = app.review("r2");
    const two = app.ask(q, item("b"), "Set refresh to 90");
    app.again(q, two, "Actually, change refresh to 60");
    await app.send(q);
    expect(app.states(q)).toEqual(["queued"]);
  });

  /** The first of two is with a writer when the second is sent. */
  async function late(): Promise<{ app: App; r: ReviewId; one: ChainN; writer: ThreadId }> {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Set refresh to 90");
    await app.send(r);
    app.again(r, one, "Change refresh to 60");
    await app.send(r);
    expect(app.states(r)).toEqual(["working", "held"]);
    expect(await app.coordinate(r, keep(app.assignments(r)[1]!.hold!.id, r, one, 2))).toBe("ok");
    // The work in hand goes on as it was.
    expect([app.states(r), app.outcomes(r)]).toEqual([["working", "queued"], { "1#1": null, "1#2": null }]);
    return { app, r, one, writer: app.writer() };
  }

  it("leave the one a writer has to that writer, whose work is reported as it was", async () => {
    const { app, r, one, writer } = await late();
    const sha = app.commit(r, [one], "src/a.ts", "export const refresh = 90;\n");
    app.reply(r, one, "I've set it to 90.");
    app.bridge.finish(writer);
    await app.poll();
    expect([app.states(r), app.outcomes(r)]).toEqual([["done", "working"], { "1#1": "changed", "1#2": null }]);
    expect(app.bridge.sent[0]?.message).toContain(sha.slice(0, 12));
    expect(app.bridge.sent[0]?.message).not.toContain("> Set refresh to 90");
  });

  it.each(["nothing", "a claim"])("drop the one a writer had once it stops with %s, and never send it again", async (left) => {
    const { app, r, one, writer } = await late();
    if (left === "a claim") app.reply(r, one, "I've set it to 90.");
    app.bridge.finish(writer);
    await app.poll();
    expect([app.states(r), app.outcomes(r)]).toEqual([["done", "working"], { "1#1": "superseded", "1#2": null }]);
    expect(await app.rounds.act(app.summary(r), app.project, { kind: "retry_round", round: 1 as RoundN })).toMatchObject({ ok: false });
    expect(app.bridge.sent).toHaveLength(1);
    expect(app.bridge.sent[0]?.message).not.toContain("> Set refresh to 90");
  });

  it("drop the one its writer already stopped on, though not a commit it made", async () => {
    for (const committed of [false, true]) {
      const app = new App();
      const r = app.review("r1");
      const one = app.ask(r, item("a"), "Set refresh to 90");
      await app.send(r);
      if (committed) app.commit(r, [one], "src/a.ts", "export const refresh = 90;\n");
      app.bridge.finish(app.writer());
      await app.poll();
      app.again(r, one, "Change refresh to 60");
      await app.send(r);
      expect(app.states(r)).toEqual(["attention", "held"]);
      expect(await app.coordinate(r, keep(app.assignments(r)[1]!.hold!.id, r, one, 2))).toBe("ok");
      expect(app.states(r)).toEqual([committed ? "attention" : "done", "working"]);
      expect(app.outcomes(r)).toEqual({ "1#1": committed ? "committed" : "superseded", "1#2": null });
    }
  });

  it("free a hold elsewhere that was about the one passed over", async () => {
    const app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    app.ask(r, item("c"), "Log the value");
    await app.send(r);
    const first = app.ask(r, item("a"), "Set refresh to 90");
    await app.send(r);
    const second = app.ask(r, item("a"), "Change refresh to 60");
    app.ask(r, item("a"), "Explain the number");
    await app.send(r);
    const third = app.ask(q, item("a"), "Make refresh 30");
    await app.send(q);
    expect([app.states(r), app.states(q)]).toEqual([["working", "queued", "held", "queued"], ["held"]]);
    expect(await app.coordinate(r, keep(app.assignments(r)[2]!.hold!.id, r, second, 1))).toBe("ok");
    // The third still contradicts the one that was kept, and no longer the one that was not.
    expect(app.outcomes(r)[`${first}#1`]).toBe("superseded");
    expect(app.assignments(q)[0]?.hold?.detail.requests?.map((x) => [x.review, x.chain])).toEqual([[q, third], [r, second]]);
    expect(await app.coordinate(q, keep(app.assignments(q)[0]!.hold!.id, r, second, 1))).toBe("ok");
    expect([app.states(r), app.states(q)]).toEqual([["working", "done", "queued", "queued"], ["done"]]);
  });
});

describe("what a writer says of its own work", () => {
  type Said = { readonly text: string; readonly outcome?: ReplyOutcome; readonly commit?: boolean };
  async function after({ text, outcome, commit }: Said): Promise<{ app: App; r: ReviewId; one: ChainN }> {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    if (commit === true) app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    good(app.rounds.reply(r, { thread: app.writer(), chain: one, text, outcome }));
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.store.chain(r, one)?.facts.approvedAt).toBeNull();
    return { app, r, one };
  }

  it.each([
    ["a claim with code that has a question mark in it", { text: "I've fixed it with `a ? b : c`." }],
    ["a claim that ends in a question", { text: "I've fixed it. Should I add a test?" }],
    ["a change it declares", { text: "Should be right now?", outcome: "changed" }],
  ] as const)("needs a commit behind %s", async (_, said) => {
    const { app, r } = await after(said);
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: "The reply on chain 1 says it changed the code, and no commit names that chain.", requests: [{ outcome: "unverified", commits: [] }] });
    expect(app.recovery(r)).toMatchObject({ retry: "send" });
    expect(app.bridge.sent).toEqual([]);
  });

  it.each([
    ["a question", "asked", { text: "Do you want `a ? b : c` or a lookup?" }],
    ["a question it declares", "asked", { text: "Tell me which of the two you want.", outcome: "question" }],
    ["no change it declares", "unchanged", { text: "It was fixed in an earlier commit.", outcome: "unchanged" }],
    ["a commit, whatever it declares", "changed", { text: "Not changed.", outcome: "unchanged", commit: true }],
  ] as const)("is accounted for by %s", async (_, outcome, said) => {
    const { app, r } = await after(said);
    expect([app.states(r), app.outcomes(r)]).toEqual([["done"], { "1#1": outcome }]);
  });
});

describe("a follow-up in a conversation whose first request is not answered", () => {
  /** The first request got nothing from its writer, and the follow-up went to the same session. */
  async function followed(): Promise<{ app: App; r: ReviewId; one: ChainN; writer: ThreadId }> {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    const writer = app.writer();
    app.bridge.finish(writer);
    await app.poll();
    app.again(r, one, "And export it twice");
    await app.send(r);
    expect([app.states(r), app.bridge.sent.map((s) => s.thread)]).toEqual([["attention", "working"], [writer]]);
    return { app, r, one, writer };
  }

  it("keeps its commit and its reply to itself, so the first still needs a writer", async () => {
    const { app, r, one, writer } = await followed();
    const sha = app.commit(r, [one], "src/a.ts", "export const twice = 2;\n");
    // While the follow-up's writer is at work nobody has counted its commit, and the first doesn't take it either.
    expect(await app.coordinate(r, { kind: "check", assignment: 1 })).toBe("ok");
    expect(app.outcomes(r)).toEqual({ "1#1": "unanswered", "1#2": null });
    app.reply(r, one, "I've exported it twice.", writer);
    app.bridge.finish(writer);
    await app.poll();
    expect(await app.coordinate(r, { kind: "check", assignment: 1 })).toBe("ok");
    expect(app.assignments(r).map((a) => [a.state, a.requests[0]?.outcome, a.requests[0]?.commits])).toEqual([["attention", "unanswered", []], ["done", "changed", [sha]]]);
    expect(app.recovery(r)).toMatchObject({ replies: [], work: [{ seq: 1 }], retry: "send" });
    // A late word from the session can be about either, so it answers neither.
    expect(() => app.reply(r, one, "I've renamed it too.", writer)).toThrow("No round sent to this thread");
    expect(app.entries(r, one).filter((e) => e.kind === "reply")).toHaveLength(1);

    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.bridge.sent.at(-1)?.message).toContain("> Rename the constant");
    const own = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.", writer);
    app.bridge.finish(writer);
    await app.poll();
    expect(app.assignments(r).map((a) => a.requests[0]?.commits)).toEqual([[own], [sha]]);
  });

  it("doesn't take the reply of the first once that is the one being written", async () => {
    const { app, r, one, writer } = await followed();
    app.bridge.finish(writer);
    await app.poll();
    expect(app.states(r)).toEqual(["attention", "attention"]);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["working", "attention"]);
    app.reply(r, one, "Not changed. The name is right.", writer);
    await app.idle();
    expect(app.assignments(r).map((a) => a.requests[0]?.replySeq)).toEqual([3, null]);
    app.bridge.finish(writer);
    await app.poll();
    expect(app.outcomes(r)).toEqual({ "1#1": "unchanged", "1#2": "unanswered" });
  });

  it("leaves a reply that names its assignment to that one, and refuses one nobody waits for", async () => {
    const { app, r, one, writer } = await followed();
    const say = (assignment: number) => app.rounds.reply(r, { thread: writer, chain: one, text: "Not changed. The name is right.", outcome: "unchanged", assignment });
    good(say(1));
    await app.idle();
    expect(app.outcomes(r)).toEqual({ "1#1": "unchanged", "1#2": null });
    expect(app.states(r)).toEqual(["done", "working"]);
    for (const nobody of [1, 9]) expect(say(nobody)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringContaining(`Assignment ${nobody} doesn't wait`) } });
    expect(app.entries(r, one)).toHaveLength(3);
    good(say(2));
    app.bridge.finish(writer);
    await app.poll();
    expect(app.states(r)).toEqual(["done", "done"]);
  });
});

describe("what changes while a message is on its way", () => {
  it("is looked at once more, so an approved chain isn't sent", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    app.again(r, one, "Look again");
    app.bridge.statusHangs = true;
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }, testRouting(app.rounds, r)));
    await until(() => app.bridge.held === 1, "the reading before the send");
    app.store.parts.transition(r,app.store.parts.forChain(r,one).at(-1)!,"resolved",new Date().toISOString(),"resolve");
    app.store.setChainApproved(r, one, new Date().toISOString());
    app.bridge.statusHangs = false;
    app.bridge.release();
    await app.idle();
    expect([app.states(r), app.outcomes(r)]).toEqual([["done", "done"], { "1#1": "unchanged", "1#3": "resolved" }]);
    expect([app.bridge.sent, app.book.leases()]).toEqual([[], []]);
  });

  it("is sent to nobody when T3 takes nothing, and what the last attempt left stays its own to finish", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.repo.write("src/a.ts", "half done");
    app.bridge.finish(app.writer());
    await app.poll();
    const { start } = app.bridge;
    app.bridge.start = async () => ({ kind: "failed", error: "Private runtime is unavailable" });
    expect(await app.coordinate(r, { kind: "restart", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["unsent"]);
    app.bridge.start = start;
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started.at(-1)?.message).toContain("finish them or undo your own part:\n- src/a.ts");
  });
});

describe("a journal from the version before", () => {
  it("opens with its hold, which is settled between chains as it was", async () => {
    let app = new App();
    const r = app.review("r1");
    const [low, high] = [app.ask(r, item("a"), "Change offset to -5"), app.ask(r, item("a"), "Change offset to 5")];
    await app.send(r);
    app.close();
    const db = new DatabaseSync(app.dbPath);
    db.exec("ALTER TABLE coordination_request DROP COLUMN passed_over; UPDATE coordination_version SET version = 3; UPDATE coordination_hold SET detail_json = json_remove(detail_json, '$.pairs')");
    db.close();
    app = app.restart();
    expect(await app.coordinate(r, { kind: "resolve_conflict", hold: app.assignments(r)[0]!.hold!.id, resolution: { kind: "keep", request: { review: r, chain: high, seq: 1 } } })).toBe("ok");
    expect([app.states(r), app.outcomes(r)]).toEqual([["working"], { [`${low}#1`]: "superseded", [`${high}#1`]: null }]);
  });
});

describe("two reviews in one checkout", () => {
  it("share Git context without passing another review's request to the next writer", async () => {
    const app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    const one = app.ask(r, item("a"), "Rename the constant");
    const two = app.ask(q, item("a"), "Log the value");
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }, testRouting(app.rounds, r)));
    good(await app.rounds.act(app.summary(q), app.project, { kind: "send_round" }, testRouting(app.rounds, q)));
    await app.idle();
    expect([app.states(r), app.states(q), app.round(q)]).toEqual([["working"], ["queued"], "sending"]);
    expect(app.rounds.coordination(q)?.leases).toMatchObject([{ holder: { kind: "assignment", id: 1 }, reason: "round 1 of review r1", state: "active" }]);

    const sha = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(q)).toEqual(["working"]);
    const { message } = app.bridge.started.at(-1)!;
    expect(message).toContain(sha.slice(0, 12));
    expect(message).toContain("Change src/a.ts. Files: src/a.ts");
    expect(message).not.toContain("Rename the constant");
    expect(message).toContain("Changed since: src/a.ts");
    expect(app.assignments(q)[0]?.attempts[0]).toMatchObject({ head: sha, sinceRequest: ["src/a.ts"], sinceAssignment: ["src/a.ts"] });
    app.reply(q, two, "Not changed.");
  });
});

describe("many comments", () => {
  it("in one review, beside another review in the same checkout, are each done once by one writer at a time", async () => {
    const app = new App();
    app.bridge.namesRuns = true;
    const [r, q] = [app.review("r1"), app.review("r2")];
    const names = ["a", "b", "c"] as const;
    const wanted = new Map<string, string>();
    for (let i = 1; i <= 12; i += 1) {
      const name = names[i % 3]!;
      wanted.set(`r1/${app.ask(r, item(name), `Cover case${"x".repeat(i)}`)}`, FILES[name][0]);
    }
    for (const name of ["a", "b"] as const) wanted.set(`r2/${app.ask(q, item(name), "Log the value")}`, FILES[name][0]);
    await Promise.all([app.send(r), app.send(q)]);
    const seen: string[] = [];
    for (let turn = 0; turn < 12; turn += 1) {
      const busy = [r, q].flatMap((id) => app.assignments(id)).filter((a) => a.state === "working");
      expect(app.book.leases().length).toBe(busy.length);
      if (busy.length === 0) break;
      expect(busy).toHaveLength(1);
      const [a] = busy;
      const { threadId } = a!.attempts.at(-1)!;
      for (const request of a!.requests) {
        const key = `${a!.review}/${request.chain}`;
        seen.push(key);
        app.commit(a!.review, [request.chain], wanted.get(key)!, `${key}\n`);
        app.reply(a!.review, request.chain, "I've done it.", threadId!);
      }
      app.bridge.finish(threadId!);
      await app.poll(1);
    }
    expect(seen.sort()).toEqual([...wanted.keys()].sort());
    expect([...app.states(r), ...app.states(q)].every((state) => state === "done")).toBe(true);
    expect(log(app)).toHaveLength(wanted.size + 1);
    expect([app.round(r), app.round(q), app.book.leases()]).toEqual(["answered", "answered", []]);
  });
});

describe("a crash", () => {
  it("after the commit and before the reply records only Git evidence, and sends a writer only what is left", async () => {
    let app = new App();
    const r = app.review("r1");
    const [one, two] = [app.ask(r, item("a"), "Rename the constant"), app.ask(r, item("a"), "Explain the number")];
    await app.send(r);
    const sha = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    const writer = app.writer();
    app = app.restart();
    expect(app.states(r)).toEqual(["working"]);
    expect(app.book.leases()).toHaveLength(1);
    app.bridge.finish(writer, true);
    await app.poll();
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: `No commit or reply for chain ${two}. Committed with no reply for chain ${one}.` });
    expect(app.recovery(r)).toEqual({ writer: "stopped", attempt: 1, replies: [{ review: r, chain: one, seq: 1 }], work: [{ review: r, chain: two, seq: 1 }], retry: "reply_and_send" });
    expect(app.round(r)).toBe("failed");
    expect(app.bridge.sent).toEqual([]);

    good(await app.rounds.act(app.summary(r), app.project, { kind: "retry_round", round: 1 as RoundN }));
    await app.idle();
    expect(app.entries(r,one)).toHaveLength(1);
    expect(app.book.journal({assignment:1}).filter(e=>e.kind==="commit_observed")).toMatchObject([{detail:{chain:one,commits:[sha],report:"missing"}}]);
    expect(app.store.chain(r, one)?.facts.approvedAt).toBeNull();
    expect(app.assignments(r)[0]?.requests).toMatchObject([{ chain: one, outcome: "committed", recovered: false, replySeq: null, commits: [sha] }, { chain: two, outcome: null, recovered: false, replySeq: null }]);

    expect(app.bridge.started).toHaveLength(1);
    expect(app.bridge.sent).toHaveLength(1);
    const message = app.bridge.sent[0]!.message;
    expect(message).toContain("Assignment 1, attempt 2.");
    expect(message).toContain(`Work on chain ${two} alone.`);
    expect(message).not.toContain(`Trailer: Review-Comment: r1/${one}`);
    // What the first attempt did is still told, as work to keep.
    expect(message).toContain(`- ${sha.slice(0, 12)} by thread 1 of review r1`);
    expect(message).toContain("Made for chain 1: Rename the constant");
    app.reply(r, two, "Not changed. It is plain.", writer);
    app.bridge.finish(writer);
    await app.poll();
    expect(app.states(r)).toEqual(["attention"]);
    expect(app.outcomes(r)).toEqual({ "1#1": "committed", "2#1": "unchanged" });
    expect(log(app)).toEqual(["Change src/a.ts", "feature work"]);
    expect(app.entries(r, one).map((e) => e.kind)).toEqual(["request"]);
  });

  it("while a run ends shows its end once the app is back", async () => {
    let app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    const writer = app.writer();
    app.close();
    app.bridge.finish(writer);
    app = app.restart();
    await app.poll();
    expect(app.states(r)).toEqual(["done"]);
  });

  it("mid-start leaves the outcome unknown and the checkout taken, until the user says nothing is running", async () => {
    let app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    const one = app.ask(r, item("a"), "Rename the constant");
    app.ask(q, item("b"), "Log the value");
    app.bridge.startMode = "hang";
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }, testRouting(app.rounds, r)));
    await until(() => app.bridge.held === 1, "the start");
    app = app.restart();
    app.bridge.startMode = "deliver";
    app.bridge.release();
    await app.send(q);
    await app.poll(30);
    expect([app.states(r), app.states(q)]).toEqual([["unknown"], ["queued"]]);
    expect(app.book.lease(app.repo.root)?.state).toBe("unknown");
    expect(app.round(r)).toBe("unsent");
    await expect(app.book.withCheckout(app.repo.root, "Save", async () => undefined)).rejects.toThrow("may still have a writer");

    // The session the app never heard of did the work.
    const sha = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    const before = app.bridge.started.length;
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toContain("confirm it stopped");
    expect(app.states(r)).toEqual(["unknown"]);
    expect(app.bridge.started).toHaveLength(before);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toBe("ok");
    expect(app.states(r)).toEqual(["attention"]);
    expect(app.entries(r, one)).toHaveLength(1);
    expect(app.assignments(r)[0]?.requests[0]?.commits).toEqual([sha]);
    // The freed checkout goes to the review that waited, and nothing is sent for the commit that was there.
    expect(app.states(q)).toEqual(["working"]);
    expect(app.bridge.started).toHaveLength(before + 1);
    expect(app.bridge.started.at(-1)?.message).toContain("review r2");
  });

  it("before anything was sent queues the assignment again", async () => {
    let app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    const release = gate();
    const writing = app.book.withCheckout(app.repo.root, "Save", () => release.promise);
    await until(() => app.book.leases().length === 1, "the write");
    await app.send(r);
    release.resolve();
    await writing;
    expect(app.book.take(app.repo.root)?.state).toBe("preparing");
    app = app.restart();
    expect(app.states(r)).toEqual(["queued"]);
    await app.poll(1);
    expect(app.states(r)).toEqual(["working"]);
  });
});

describe("a send T3 gives no clear answer for", () => {
  it("is unknown when a start timed out, and unsent when nothing was launched", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.bridge.start = async () => ({ kind: "failed", error: "Private runtime missing. Run pnpm --dir runtime install." });
    await app.send(r);
    expect(app.assignments(r)[0]).toMatchObject({ state: "unsent", problem: expect.stringContaining("Private runtime missing") });
    expect(app.book.leases()).toEqual([]);
    app.bridge.start = async () => ({ kind: "failed", error: "t3 did not answer within 30 s" });
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["unknown"]);
    expect(app.book.leases()).toHaveLength(1);
  });

  it("counts as sent when the session shows a new run", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    app.again(r, one, "Look again");
    const { send } = FakeRuntime.prototype;
    app.bridge.send = async (thread, message) => {
      await send.call(app.bridge, thread, message);
      return { kind: "failed", error: "t3 did not answer within 30 s" };
    };
    await app.send(r);
    expect(app.states(r)).toEqual(["done", "working"]);
  });

  it.each([false, true])("pins the observed run when the send reply is lost (already restarted: %s)", async restarted => {
    const app = new App();
    const review = app.review("r1");
    const one = app.ask(review, item("a"), "Rename the constant");
    await app.send(review);
    const writer = app.writer();
    app.reply(review, one, "Not changed.");
    app.bridge.finish(writer);
    await app.poll();
    app.again(review, one, "Try once more");
    let original = "";
    const restart = () => {
      app.bridge.end(writer, "cancelled", null, true);
      app.bridge.begin(writer, "resumed", original);
      app.bridge.end(writer, "failed", null, true);
    };
    const send = app.bridge.send.bind(app.bridge);
    app.bridge.send = async (thread, message) => {
      await send(thread, message);
      original = app.bridge.latest(thread);
      if (restarted) restart();
      return { kind: "failed", error: "t3 did not answer within 30 s" };
    };
    await app.send(review);
    expect(app.assignments(review)[1]?.attempts.at(-1)?.run).toBe(restarted ? "resumed" : original);
    app.reply(review, one, "Not changed.", writer);
    if (!restarted) restart();
    await app.poll(12);
    expect(app.states(review)).toEqual(["done", "unknown"]);
    expect(app.book.leases()).toHaveLength(1);
    app.bridge.begin(writer, "retry", "resumed");
    app.bridge.finish(writer);
    await app.poll();
    expect(app.states(review)).toEqual(["done", "done"]);
    expect(app.book.leases()).toHaveLength(0);
  });

  it("starts a new session when T3 no longer has the last one", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    app.bridge.gone(app.writer());
    app.again(r, one, "Look again");
    await app.send(r);
    expect(app.bridge.started).toHaveLength(2);
    expect(app.states(r)).toEqual(["done", "working"]);
  });

  it("keeps the checkout when T3 loses a writer mid-run", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.bridge.gone(app.writer());
    await app.poll(5);
    expect(app.assignments(r)[0]).toMatchObject({ state: "unknown", problem: expect.stringContaining("no longer has the writer's session") });
    expect(app.book.leases()).toHaveLength(1);
  });

  it("refuses to retry over a writer T3 shows at work, even when told it stopped", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.book.uncertain(1, "Lost sight of it.");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toContain("still at work");
    expect(app.states(r)).toEqual(["working"]);
  });
});

describe("a checkout whose writer isn't known to have stopped", () => {
  /** A writer that did all it was asked and then vanished, with another review waiting behind it. */
  async function vanished(): Promise<{ app: App; r: ReviewId; q: ReviewId; one: ChainN; two: ChainN; writer: ThreadId }> {
    const app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    const [one, two] = [app.ask(r, item("a"), "Rename the constant"), app.ask(r, item("a"), "Explain the number")];
    app.ask(q, item("b"), "Log the value");
    await app.send(r);
    await app.send(q);
    const writer = app.writer();
    app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.");
    app.reply(r, two, "Not changed. It is plain.");
    app.bridge.gone(writer);
    await app.poll(3);
    return { app, r, q, one, two, writer };
  }

  it("stays taken after clean commits and replies, across restarts and late replies, until the user says so", async () => {
    const lost = await vanished();
    const { r, q, two, writer } = lost;
    let { app } = lost;
    const held = (): void => {
      expect([app.states(r), app.states(q)]).toEqual([["unknown"], ["queued"]]);
      expect(app.book.leases()).toMatchObject([{ holder: { kind: "assignment", id: 1 }, state: "unknown" }]);
      expect(app.bridge.started).toHaveLength(1);
    };
    held();
    expect(app.outcomes(r)).toEqual({ "1#1": "changed", "2#1": "unchanged" });
    expect(app.assignments(r)[0]?.problem).toContain("doesn't show that the writer stopped");
    expect(app.round(r)).toBe("unsent");
    expect(app.recovery(r)).toMatchObject({ writer: "unconfirmed", attempt: 1, replies: [], work: [], retry: "confirm_first" });

    app = app.restart();
    await app.poll(45);
    held();
    app.reply(r, two, "Not changed. I looked again.", writer);
    await app.idle();
    await app.poll();
    held();
    expect(await app.coordinate(r, { kind: "check", assignment: 1 })).toBe("ok");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toContain("confirm it stopped");
    expect(await app.coordinate(r, { kind: "restart", assignment: 1 })).toContain("confirm it stopped");
    expect(await app.coordinate(r, { kind: "cancel", assignment: 1 })).toContain("may have one");
    expect(await app.coordinate(r, { kind: "acknowledge", assignment: 1, note: "Fine" })).toContain("writer stopped");
    held();

    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true, attempt: 1 })).toBe("ok");
    expect([app.states(r), app.states(q)]).toEqual([["done"], ["working"]]);
    expect(app.assignments(r)[0]?.attempts).toMatchObject([{ n: 1, result: "confirmed stopped" }]);
    expect(app.bridge.sent).toEqual([]);
  });

  it("goes on when the lost session comes back, and is freed by the end of its run", async () => {
    const { app, r, q, writer } = await vanished();
    app.bridge.begin(writer, "run:back");
    await app.poll(1);
    expect(app.states(r)).toEqual(["working"]);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toContain("still at work");
    app.bridge.finish(writer);
    await app.poll();
    expect([app.states(r), app.states(q)]).toEqual([["done"], ["working"]]);
  });

  it("is kept through a T3 that stops answering, which the user hears of and can settle", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    const reading = app.bridge.statuses.get(app.writer())!;
    app.reply(r, one, "Not changed.");
    app.bridge.unreachable(app.writer());
    await app.poll(5);
    expect(app.states(r)).toEqual(["working"]);
    await app.poll(5);
    expect(app.assignments(r)[0]).toMatchObject({ state: "unknown", problem: expect.stringContaining("T3 doesn't answer") });
    expect(app.book.leases()).toHaveLength(1);
    app.bridge.statuses.set(app.writer(), reading);
    await app.poll(1);
    expect(app.states(r)).toEqual(["working"]);
    app.bridge.unreachable(app.writer());
    await app.poll(10);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toBe("ok");
    expect([app.states(r), app.book.leases()]).toEqual([["done"], []]);
  });

  it.each([
    ["waits on the user", { pending: 1, status: "completed", activeRunId: null }],
    ["works in the background", { background: 1, status: "completed", activeRunId: null }],
    ["has a word the app doesn't know", { status: "compacting", activeRunId: null }],
  ] as const)("isn't freed, even on the user's word, while the session %s", async (_, change) => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.set(app.writer(), change);
    await app.poll(25);
    expect(app.states(r)).toEqual(["working"]);
    app.book.uncertain(1, "Lost sight of it.");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toContain("at work");
    expect(app.book.leases()).toHaveLength(1);
  });

  it("isn't freed on the user's word while the session waits on them, though the message's own run never showed", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll();
    app.again(r, one, "Look again");
    app.bridge.sendStartsRun = false;
    app.bridge.sendMode = "fail";
    await app.send(r);
    expect(app.states(r)).toEqual(["done", "unknown"]);
    app.bridge.request(app.writer(), 1);
    const confirmed = { kind: "retry", assignment: 2, confirmedStopped: true } as const;
    expect(await app.coordinate(r, confirmed)).toContain("still at work");
    expect(app.states(r)).toEqual(["done", "unknown"]);
    app.bridge.request(app.writer(), 0);
    app.bridge.sendMode = "deliver";
    expect(await app.coordinate(r, confirmed)).toBe("ok");
    expect(app.states(r)).toEqual(["done", "working"]);
  });

  it("takes a word that it stopped for the attempt the user saw and no later one", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.bridge.finish(app.writer());
    await app.poll();
    expect(await app.coordinate(r, { kind: "restart", assignment: 1 })).toBe("ok");
    app.bridge.gone(app.writer());
    await app.poll();
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true, attempt: 1 })).toContain("sent again since you looked");
    expect(app.states(r)).toEqual(["unknown"]);
    expect(app.bridge.started).toHaveLength(2);
  });
});

describe("the end of a writer's run", () => {
  it("shows at the first reading when T3 named the run, and the next writer starts", async () => {
    const app = new App();
    app.bridge.namesRuns = true;
    const r = app.review("r1");
    const [one] = [app.ask(r, item("a"), "Rename the constant"), app.ask(r, item("b"), "Log the value")];
    await app.send(r);
    expect(app.assignments(r)[0]?.attempts[0]?.run).toBe(app.bridge.latest(app.writer()));
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll(1);
    expect(app.states(r)).toEqual(["done", "working"]);
  });

  it.each([true, false])("isn't that of an earlier run the session was still on (run named: %s)", async (named) => {
    let app = new App();
    app.bridge.namesRuns = named;
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    const writer = app.writer();
    app.reply(r, one, "Not changed.");
    app.bridge.finish(writer);
    await app.poll();
    const earlier = app.bridge.latest(writer);
    app.again(r, one, "Look again");
    app.bridge.sendStartsRun = named;
    await app.send(r);
    expect(app.states(r)).toEqual(["done", "working"]);
    app.reply(r, one, "Not changed. I looked.", writer);
    // T3 shows the run before this message at work, and then over. The message's own run has not shown.
    app.bridge.set(writer, { status: "running", activeRunId: earlier, latestRunId: earlier });
    await app.poll();
    app = app.restart();
    app.bridge.set(writer, { status: "completed", activeRunId: null, latestRunId: earlier });
    await app.poll(12);
    expect(app.states(r)).toEqual(["done", "unknown"]);
    expect(app.book.leases()).toHaveLength(1);
    const own = "run:own";
    app.bridge.set(writer, { status: "running", activeRunId: own, latestRunId: own });
    await app.poll(1);
    expect(app.states(r)).toEqual(["done", "working"]);
  });

  it("holds the checkout while a failed continuation may resume", async () => {
    const app = new App();
    app.bridge.namesRuns = true;
    const review = app.review("r1");
    const first = app.ask(review, item("a"), "Rename the constant");
    app.ask(review, item("b"), "Fix the second file");
    await app.send(review);
    const writer = app.writer();
    app.reply(review, first, "Not changed.");
    const original = app.bridge.latest(writer);
    app.bridge.end(writer, "cancelled", null, true);
    app.bridge.begin(writer, "continuation", original);
    app.bridge.end(writer, "failed", null, true);
    await app.poll(12);
    expect(app.states(review)).toEqual(["unknown", "queued"]);
    expect(app.book.leases()).toHaveLength(1);
    expect(app.bridge.started).toHaveLength(1);
    app.bridge.begin(writer, "retry", "continuation");
    await app.poll(1);
    expect(app.states(review)).toEqual(["working", "queued"]);
    app.bridge.finish(writer, false, "Done");
    await app.poll(1);
    expect(app.states(review)).toEqual(["done", "working"]);
  });

  it("is T3's word on that very run where T3 gives one", async () => {
    const app = new App();
    app.bridge.namesRuns = true;
    const said: string[] = [];
    let answer: Awaited<ReturnType<AgentRuntime["answer"]>> = ok(null);
    app.bridge.answer = async (_, run) => {
      said.push(run);
      return answer;
    };
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll(9);
    expect(app.states(r)).toEqual(["working"]);
    await app.poll(1);
    expect(app.assignments(r)[0]).toMatchObject({ state: "unknown", problem: expect.stringContaining("doesn't show that this assignment's run ended") });
    expect(new Set(said)).toEqual(new Set([app.bridge.latest(app.writer())]));
    answer = ok({ kind: "text", text: "Done" });
    await app.poll(1);
    expect([app.states(r), app.book.leases()]).toEqual([["done"], []]);
  });

  it("of one review is read while another's session is slow to answer", async () => {
    const app = new App();
    app.bridge.namesRuns = true;
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    await app.send(r);
    app.bridge.statusHangs = true;
    const slow = app.rounds.poll();
    await until(() => app.bridge.held === 1, "the slow reading");
    await app.rounds.poll();
    expect(app.bridge.held).toBe(1);
    app.bridge.statusHangs = false;
    app.bridge.release();
    await slow;
    app.reply(r, one, "Not changed.");
    app.bridge.finish(app.writer());
    await app.poll(1);
    expect(app.states(r)).toEqual(["done"]);
  });
});

describe("a commit with no reply", () => {
  /** One chain committed and not replied to, and its writer's run over. */
  async function unreplied(more?: (app: App, r: ReviewId) => void): Promise<{ app: App; r: ReviewId; one: ChainN; sha: string }> {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    more?.(app, r);
    await app.send(r);
    const sha = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    return { app, r, one, sha };
  }
  const end = async (app: App): Promise<void> => {
    app.bridge.finish(app.writer());
    await app.poll();
  };

  it.each(["retry", "restart"] as const)("records one system event on %s, with no fabricated author message or new session", async (kind) => {
    const made = await unreplied();
    const { r, one, sha } = made;
    let { app } = made;
    await end(app);
    expect(app.recovery(r)).toMatchObject({ writer: "stopped", work: [], replies: [{ chain: one }], retry: "none" });
    expect(app.entries(r, one)).toHaveLength(1);
    expect(await app.coordinate(r, { kind, assignment: 1 })).toBe("ok");
    expect(await app.coordinate(r, { kind, assignment: 1 })).toBe("ok");
    app = app.restart();
    expect(await app.coordinate(r, { kind, assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["attention"]);
    expect([app.bridge.started.length, app.bridge.sent.length, app.assignments(r)[0]?.attempts.length]).toEqual([1,0,1]);
    expect(app.entries(r,one)).toHaveLength(1);
    expect(app.assignments(r)[0]?.requests).toMatchObject([{ outcome:"committed", recovered:false, commits:[sha], replySeq:null }]);
    expect(app.book.journal({ assignment:1 }).filter(e=>e.kind==="commit_observed")).toMatchObject([{detail:{chain:one,commits:[sha]}}]);
    expect(app.store.chain(r,one)?.facts.approvedAt).toBeNull();
    expect(app.round(r)).toBe("stopped");
    expect(app.repo.sha("feature")).toBe(sha);
    expect(await app.coordinate(r,{kind:"acknowledge",assignment:1,note:"Inspected the commit"})).toBe("ok");
    expect(app.states(r)).toEqual(["done"]);
  });

  it("gets none while its writer may be running, or once the writer's own reply is in", async () => {
    const { app, r, one } = await unreplied();
    app.bridge.gone(app.writer());
    await app.poll();
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toContain("confirm it stopped");
    expect(app.entries(r, one)).toHaveLength(1);
    app.reply(r, one, "I've renamed it.");
    await app.idle();
    expect(await app.coordinate(r, { kind: "retry", assignment: 1, confirmedStopped: true })).toBe("ok");
    expect(app.entries(r, one).map((e) => (e.kind === "reply" ? e.text : e.kind))).toEqual(["request", "I've renamed it."]);
    expect(app.assignments(r)[0]?.requests).toMatchObject([{ outcome: "changed", recovered: false }]);
  });

  it("gets it while another review's writer has the checkout, and the rest of its group waits its turn", async () => {
    const { app, r, one } = await unreplied((a, r) => void a.ask(r, item("a"), "Explain the number"));
    const q = app.review("r2");
    app.ask(q, item("b"), "Log the value");
    await app.send(q);
    await end(app);
    const other = app.writer();
    expect([app.states(r), app.states(q)]).toEqual([["attention"], ["working"]]);
    app.repo.write("src/b.ts", "half done by the other writer\n");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.entries(r,one)).toHaveLength(1);
    expect([app.states(r), app.states(q), app.outcomes(r)]).toEqual([["queued"], ["working"], { "1#1": "committed", "2#1": null }]);
    expect([app.bridge.started.length, app.bridge.sent.length]).toEqual([2, 0]);
    app.repo.commit(`Log it\n\nReview-Comment: r2/1`);
    app.reply(q, 1 as ChainN, "I've logged it.", other);
    app.bridge.finish(other);
    await app.poll();
    expect([app.states(r), app.states(q)]).toEqual([["working"], ["done"]]);
    expect(app.bridge.sent.at(-1)?.message).toContain("Work on chain 2 alone.");
  });

  it("gets it when the folder it was written in can't be read", async () => {
    const { app, r, one, sha } = await unreplied();
    await end(app);
    // The branch lives in the project's own folder now, and the assignment still names a worktree since removed.
    const gone = join(app.repo.root, "..", "removed-worktree");
    const q = app.review("r2");
    app.ask(q, item("b"), "Log the value");
    await app.send(q);
    const db = new DatabaseSync(app.dbPath);
    onTestFinished(() => db.close());
    db.prepare("UPDATE coordination_assignment SET checkout = ?").run(gone);
    db.prepare("UPDATE coordination_lease SET checkout = ?").run(gone);
    expect(await app.coordinate(r, { kind: "check", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["attention"]);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.entries(r,one)).toHaveLength(1);
    expect(app.assignments(r)[0]?.requests[0]?.commits).toEqual([sha]);
    expect(app.states(r)).toEqual(["attention"]);
    expect(app.bridge.sent).toEqual([]);
  });

  it("is written again when the commit has left the branch", async () => {
    const { app, r, one } = await unreplied();
    await end(app);
    git(app.repo.root, "reset", "-q", "--hard", "HEAD~1");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["working"]);
    expect(app.entries(r, one)).toHaveLength(1);
    expect(app.bridge.sent[0]?.message).toContain(`Trailer: Review-Comment: r1/${one}`);
  });

  it("gets it though files were left uncommitted, which stay the user's to settle", async () => {
    const { app, r, one } = await unreplied();
    app.repo.write("src/c.ts", "left behind\n");
    await end(app);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.entries(r,one)).toHaveLength(1);
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: expect.stringContaining("Left uncommitted: src/c.ts.") });
    expect(app.recovery(r)?.retry).toBe("none");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.bridge.sent).toEqual([]);
    // The user's own edits since are not taken for what the writer left.
    app.repo.write("src/c.ts", "mine now\n");
    expect(await app.coordinate(r, { kind: "check", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["attention"]);
    expect(app.assignments(r)[0]?.problem).not.toContain("Left uncommitted");
  });

  it("keeps its commit on record when the rest is cancelled, or the writer was refused a permission", async () => {
    const { app, r, sha } = await unreplied((a, r) => void a.ask(r, item("a"), "Explain the number"));
    app.bridge.request(app.writer(), 1);
    await app.poll(3);
    expect(app.rounds.coordination(r)?.writers[1]).toBe("blocked");
    expect(app.recovery(r)).toMatchObject({ writer: "active", retry: "none" });
    // The user says no, and the writer stops with the second request not done.
    app.bridge.request(app.writer(), 0);
    await end(app);
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: expect.stringContaining("No commit or reply for chain 2.") });
    expect(app.book.leases()).toEqual([]);
    expect(await app.coordinate(r, { kind: "cancel", assignment: 1 })).toBe("ok");
    expect(app.assignments(r)[0]?.requests[0]).toMatchObject({ commits: [sha] });
    expect(app.bridge.sent).toEqual([]);
  });
});

describe("edits in the checkout", () => {
  it("keeps legacy inventories and oversized prompts out of review responses without rewriting history", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.bridge.start = async () => ({ kind: "failed", error: "The server refused the arguments: message too long" });
    await app.send(r);
    app.repo.write("src/a.ts", "mine");
    await app.coordinate(r, { kind: "retry", assignment: 1 });
    const hold = app.assignments(r)[0]!.hold!;
    const db = new DatabaseSync(app.dbPath);
    onTestFinished(() => db.close());
    const files = Array.from({ length: 2000 }, (_, i) => ({ path: `reports/${i}.txt`, version: "hash", reason: null, touches: false }));
    const detail = JSON.stringify({ files: [...files, ...hold.detail.files!] });
    db.prepare("UPDATE coordination_attempt SET prompt = ?").run("a".repeat(2_900_000));
    db.prepare("UPDATE coordination_hold SET detail_json = ? WHERE id = ?").run(detail, hold.id);
    db.prepare("UPDATE coordination_event SET detail_json = ? WHERE kind = 'hold_opened'").run(detail);
    expect(JSON.stringify(app.assignments(r)).length).toBeLessThan(40_000);
    expect(JSON.stringify(app.book.journal({ review: r })).length).toBeLessThan(10_000);
    const shown = app.assignments(r)[0]!.hold!.detail;
    expect(shown.fileCount).toBe(2001);
    expect(shown.files?.some(f => f.path === "src/a.ts" && f.touches)).toBe(true);
    expect(await app.coordinate(r, { kind: "account_for_edits", hold: hold.id, note: "Mine" })).toContain("src/a.ts");
    expect(db.prepare("SELECT length(prompt) AS n FROM coordination_attempt").get()?.n).toBe(2_900_000);
  });

  it("protects unrelated untracked paths without asking for ownership, sending them or claiming them on restart", async () => {
    let app = new App();
    const r = app.review("r1");
    const chain = app.ask(r, item("a"), "Keep the original chapter headings");
    for (let i = 0; i < 800; i++) app.repo.write(`captures/private/screen ${i}.txt`, "mine");
    app.repo.write("personal.txt", "private");
    await app.send(r);
    expect(app.states(r)).toEqual(["working"]);
    const message = app.bridge.started[0]!.message;
    expect(message.length).toBeLessThan(8_000);
    expect(message).toContain("Keep the original chapter headings");
    expect(message).toContain("Review-Comment: r1/1");
    expect(message).toContain("untracked");
    expect(message).not.toMatch(/personal.txt|captures|screen 799/);
    expect(JSON.stringify(app.assignments(r))).not.toContain("personal.txt");
    expect(JSON.stringify(app.book.journal({ review: r }))).not.toContain("captures");
    app = app.restart();
    expect(app.book.protectedWork(1).paths).toEqual(new Set(["captures/", "personal.txt"]));
    app.repo.write("captures/private/new.txt", "another process");
    app.repo.write("personal.txt", "changed by me");
    app.reply(r, chain, "Not changed. Already matches.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(r)).toEqual(["done"]);
    expect(app.book.effects({ assignment: 1 })).toHaveLength(0);
    expect(app.book.protectedWork(1).paths.size).toBe(0);
    expect(app.book.leases()).toEqual([]);
  });

  it("stops for staged work, even outside the request, until it is unstaged", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.repo.write("other.txt", "mine");
    git(app.repo.root, "add", "other.txt");
    await app.send(r);
    expect(app.assignments(r)[0]?.hold?.message).toContain("staged");
    expect(app.bridge.started).toHaveLength(0);
    git(app.repo.root, "restore", "--staged", "other.txt");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["working"]);
  });

  it("protects a requested file restored as untracked, even inside a collapsed directory", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    git(app.repo.root, "rm", "-qr", "src");
    app.repo.commit("Remove sources");
    app.repo.write("src/a.ts", "my copy");
    await app.send(r);
    const hold = app.assignments(r)[0]!.hold!;
    expect(hold.detail.files).toMatchObject([{ path: "src/a.ts", touches: true }]);
    expect(await app.coordinate(r, { kind: "account_for_edits", hold: hold.id, note: "Mine" })).toContain("src/a.ts");
    expect(app.bridge.started).toHaveLength(0);
  });

  it("checks the comparison for a request about the whole review", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, { kind: "review" }, "Use a consistent name");
    app.repo.write("src/a.ts", "my edits");
    app.repo.write("report.html", "unrelated");
    await app.send(r);
    expect(app.assignments(r)[0]?.hold?.detail.files).toMatchObject([{ path: "src/a.ts", touches: true }]);
    expect(app.bridge.started).toHaveLength(0);
  });

  it.each([true, false])("flags a commit that swept in a protected path, even after reply recovery (replied: %s)", async replied => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    app.repo.write("personal/notes.txt", "mine");
    await app.send(r);
    app.commit(r, [one], "src/a.ts", "changed");
    if (replied) app.reply(r, one, "Changed");
    app.bridge.finish(app.writer());
    await app.poll();
    if (!replied) expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: expect.stringContaining("personal/notes.txt") });
    expect(app.book.leases()).toEqual([]);
  });

  it("keeps a new untracked file left by a writer distinct from pre-existing work", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.ask(r, item("b"), "Log the value");
    app.repo.write("personal/archive/notes.txt", "mine");
    await app.send(r);
    app.repo.write("new/helper.ts", "half done");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(r)).toEqual(["attention", "held"]);
    expect(app.assignments(r)[1]?.hold?.message).toContain("new/helper.ts");
    expect(await app.coordinate(r, { kind: "restart", assignment: 1 })).toBe("ok");
    expect(app.bridge.started[1]?.message).toContain("finish them or undo your own part:\n- new/helper.ts");
    expect(app.book.protectedWork(1).paths).toEqual(new Set(["personal/"]));
  });

  it("recovers an unsent request from its commit without requiring unrelated edits to be acknowledged", async () => {
    const app = new App();
    const r = app.review("r1");
    const chain = app.ask(r, item("a"), "Keep the original chapter headings");
    app.bridge.start = async () => ({ kind: "failed", error: "The server refused the arguments: message too long" });
    await app.send(r);
    expect(app.states(r)).toEqual(["unsent"]);
    const sha = app.commit(r, [chain], "src/a.ts", "fixed");
    app.repo.write("src/b.ts", "unrelated work");
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["attention"]);
    expect(app.entries(r,chain)).toHaveLength(1);
    expect(app.assignments(r)[0]?.requests[0]?.commits).toEqual([sha]);
    expect(app.book.attempts(1)).toHaveLength(1);
    expect(app.book.leases()).toEqual([]);
  });

  it("keeps an oversized request intact and on hold instead of launching a partial request", async () => {
    const app = new App();
    const r = app.review("r1");
    const text = "a".repeat(120_000);
    app.ask(r, item("a"), text);
    await app.send(r);
    expect(app.bridge.started).toHaveLength(0);
    expect(app.states(r)).toEqual(["held"]);
    expect(app.assignments(r)[0]?.hold?.message).toContain("too long");
    expect(app.book.requestsIn(1)[0]?.text.length).toBe(text.length);
    expect(app.book.leases()).toEqual([]);
  });

  it("leaves unrelated tracked edits and deletions alone across restarts and later requests", async () => {
    let app = new App();
    const r = app.review("r1");
    app.repo.write("src/b.ts", "mine\n");
    git(app.repo.root, "rm", "-q", "src/c.ts");
    git(app.repo.root, "restore", "--staged", "src/c.ts");
    for (const text of ["Rename the constant", "Use a shorter name"]) {
      const chain = app.ask(r, item("a"), text);
      await app.send(r);
      expect(app.states(r).at(-1)).toBe("working");
      expect(app.bridge.started.at(-1)?.message).not.toContain("src/b.ts");
      app = app.restart();
      app.reply(r, chain, "Not changed. Already matches.");
      app.bridge.finish(app.writer());
      await app.poll();
      expect(app.states(r).at(-1)).toBe("done");
      expect(app.book.leases()).toEqual([]);
      expect(existsSync(join(app.repo.root, "src/c.ts"))).toBe(false);
      app.repo.write("src/b.ts", "changed between requests\n");
    }
    expect(app.book.journal({ review: r }).some(e => e.kind === "edits_accounted")).toBe(false);
    expect(app.book.effects({ path: "src/b.ts" })).toHaveLength(0);
  });

  it.each(["commit", "stage", "edit", "restore"])("flags a %s of existing tracked work without claiming it on retry", async action => {
    const app = new App();
    const r = app.review("r1");
    const chain = app.ask(r, item("a"), "Rename the constant");
    app.repo.write("src/b.ts", "mine");
    await app.send(r);
    expect(app.states(r)).toEqual(["working"]);
    if (action === "commit") app.commit(r, [chain], "src/a.ts", "changed");
    if (action === "stage") git(app.repo.root, "add", "src/b.ts");
    if (action === "edit") app.repo.write("src/b.ts", "overwritten");
    if (action === "restore") git(app.repo.root, "restore", "src/b.ts");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.assignments(r)[0]).toMatchObject({ state: "attention", problem: expect.stringContaining("src/b.ts") });
    expect(app.book.attempts(1).at(-1)?.leftovers).toEqual({});
  });

  it("in a file the request covers must be put away first", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.repo.write("src/a.ts", "export const mine = 3;\n");
    await app.send(r);
    expect(await app.coordinate(r, { kind: "account_for_edits", hold: app.assignments(r)[0]!.hold!.id, note: "Mine" })).toContain("src/a.ts");
    expect(readFileSync(join(app.repo.root, "src/a.ts"), "utf8")).toBe("export const mine = 3;\n");
    app.repo.commit("My own change");
    good(await app.rounds.act(app.summary(r), app.project, { kind: "retry_round", round: 1 as RoundN }));
    await app.idle();
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started[0]?.message).toContain("by Test: My own change");
  });

  it("a writer left are its own to finish, and stop any other", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.ask(r, item("b"), "Log the value");
    await app.send(r);
    app.repo.write("src/a.ts", "half done");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(r)).toEqual(["attention", "held"]);
    expect(app.assignments(r)[1]?.hold?.message).toContain("src/a.ts (found uncommitted when assignment 1 stopped)");
    expect(await app.coordinate(r, { kind: "restart", assignment: 1 })).toBe("ok");
    expect(app.states(r)[0]).toBe("working");
    expect(app.bridge.started).toHaveLength(2);
    expect(app.bridge.started[1]?.message).toContain("finish them or undo your own part:\n- src/a.ts");
  });

  it("wait while git is in the middle of a merge", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("b"), "Log the value");
    git(app.repo.root, "checkout", "-q", "-b", "other", "main");
    app.repo.write("src/a.ts", "theirs\n");
    app.repo.commit("theirs");
    git(app.repo.root, "checkout", "-q", "feature");
    expect(() => git(app.repo.root, "merge", "other")).toThrow();
    await app.send(r);
    expect(app.assignments(r)[0]?.hold).toMatchObject({ kind: "checkout", message: expect.stringContaining("a merge") });
  });
});

describe("a request's commit", () => {
  it("is the one it was written against when the app noted it, and the writer hears what came after", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    const then = app.repo.sha("feature");
    await app.rounds.noteRequests(app.summary(r), app.project);
    app.repo.write("src/b.ts", "unrelated\n");
    app.repo.commit("Touch another file");
    await app.book.withCheckout(app.repo.root, "Revert of the last change", async () => {
      app.repo.write("src/a.ts", "export const a = 1;\n");
      app.repo.commit("Revert it");
    }, r);
    await app.send(r);
    expect(app.assignments(r)[0]?.requests[0]).toMatchObject({ chain: one, basis: { head: then, exact: true } });
    const { message } = app.bridge.started[0]!;
    expect(message).toContain("by the app: Revert it. Files: src/a.ts");
    expect(message).toContain("Made for Revert of the last change");
    expect(message).not.toContain("Touch another file");
  });
});

describe("settling and deleting", () => {
  it("sends nothing more for a settled review, and keeps its writer's checkout", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.ask(r, item("b"), "Log the value");
    await app.send(r);
    app.store.updateReview(r, { settledAt: new Date().toISOString() });
    expect(app.states(r)).toEqual(["working", "queued"]);
    app.book.forgetReview(r);
    expect(app.book.leases()).toHaveLength(1);
    expect(app.assignments(r).map((a) => [a.state, a.requests[0]?.text])).toEqual([["working", ""]]);
    app.bridge.finish(app.writer());
    await app.poll();
    expect([app.book.leases(), app.assignments(r), app.bridge.started.length]).toEqual([[], [], 1]);
  });
});

describe("the app's own writes", () => {
  it("take turns, refuse a second, and release after a throw", async () => {
    const app = new App();
    const first = gate();
    const running = app.book.withCheckout(join(app.repo.root, "src"), "Save src/b.ts", async () => {
      app.repo.write("src/b.ts", "saved\n");
      await first.promise;
    });
    await until(() => existsSync(join(app.repo.root, "src/b.ts")) && app.book.leases().length === 1, "the first write");
    let ran = false;
    await expect(app.book.withCheckout(app.repo.root, "Save again", async () => void (ran = true))).rejects.toThrow("Save src/b.ts");
    expect(ran).toBe(false);
    first.resolve();
    await running;
    await expect(app.book.withCheckout(app.repo.root, "A failing revert", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(app.book.leases()).toEqual([]);
    expect(app.book.operations(app.repo.root).map((o) => [o.reason, o.state])).toEqual([["Save src/b.ts", "done"], ["A failing revert", "failed"]]);
    expect(app.book.effects({ path: "src/b.ts" })).toMatchObject([{ source: { kind: "operation" }, commit: null, change: "modified" }]);
  });

  it("hold the queue while they run, and name themselves in what they leave", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    const held = gate();
    const writing = app.book.withCheckout(app.repo.root, "Editing src/b.ts", async () => {
      await held.promise;
      app.repo.write("src/b.ts", "saved\n");
    });
    await until(() => app.book.leases().length === 1, "the write");
    await app.send(r);
    expect(app.states(r)).toEqual(["queued"]);
    held.resolve();
    await writing;
    await app.poll(1);
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started[0]?.message).toContain("- src/b.ts (Editing src/b.ts)");
  });

  it("don't make edits nobody accounted for the app's own", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.repo.write("src/b.ts", "someone's\n");
    await app.book.withCheckout(app.repo.root, "Editing src/b.ts", async () => app.repo.write("src/b.ts", "someone's and mine\n"));
    await app.send(r);
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started[0]?.message).not.toContain("Editing src/b.ts");
  });

  it("that were cut off free the checkout only when they changed nothing", async () => {
    const app = new App();
    const db = new DatabaseSync(app.dbPath);
    onTestFinished(() => db.close());
    const cutOff = async (write: () => void): Promise<void> => {
      void app.book.withCheckout(app.repo.root, "Revert", async () => {
        write();
        await new Promise(() => undefined);
      });
      await until(() => db.prepare("SELECT 1 FROM coordination_operation WHERE state = 'running' AND head_before IS NOT NULL").get() !== undefined, "the write");
      // No process has the highest pid, as none has that of one that died.
      db.prepare("UPDATE coordination_operation SET pid = 2147483646 WHERE state = 'running'").run();
    };
    await cutOff(() => undefined);
    expect(app.book.leases()).toMatchObject([{ state: "interrupted" }]);
    await app.book.recoverOperations();
    expect(app.book.leases()).toEqual([]);

    await cutOff(() => app.repo.write("src/b.ts", "half\n"));
    await app.book.recoverOperations();
    await expect(app.book.withCheckout(app.repo.root, "Save", async () => undefined)).rejects.toBeInstanceOf(CheckoutBusyError);
    expect(app.book.releaseInterrupted(2)).toBe(true);
    expect(app.book.leases()).toEqual([]);
  });
});

describe("the whole service", () => {
  it("sends, answers and finishes a private round through the routes the app already has", async () => {
    const repo = new App().repo;
    const home = tempDir("review-service-");
    const bridge = new CoordinationRuntime();
    bridge.namesRuns = true;
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    try {
      const { review } = good(await service.createReview({ path: repo.root, title: "Scratch", base: "main", tip: "feature", instructions: "" }));
      const generator = await until(() => bridge.started.length === 1, "the review's writer").then(() => bridge.started[0]!.thread);
      const { chain } = good(await service.startChain(review, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
      good(await service.act(review, { kind: "send_round", operation:crypto.randomUUID(),batchToken:good(await service.view(review)).batchToken }));
      await service.idle();
      expect(bridge.started).toHaveLength(2);
      expect(bridge.started[1]?.agent?.access).toBe("read-only");
      bridge.finish(bridge.started[1]!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
      bridge.finish(generator);
      await service.pollAsks();
      await service.pollRounds();
      await service.idle();
      expect(bridge.started).toHaveLength(3);
      const writer = bridge.started[2]!;
      expect(writer.thread).not.toBe(generator);
      const context = good(await service.context(review, { thread: writer.thread, item: null }));
      expect(context.thread).toMatchObject({ author: true, roundsSent: true });
      expect(context.rounds?.chains.map((c) => c.n)).toEqual([chain]);
      repo.write("src/a.ts", "export const renamed = 2;\n");
      repo.commit(`Rename it\n\nReview-Comment: ${review}/${chain}`);
      expect(good(await service.reply(review, { thread: writer.thread, chain, text: "I've renamed it." }, bridge.grant(writer.thread))).left.kind).toBe("finished");
      bridge.finish(writer.thread);
      await service.pollRounds();
      await service.pollRounds();
      expect(good(await service.view(review)).rounds.underway).toEqual([]);
    } finally {
      service.close();
    }
  });
});

it("leaves a single chain-only answer and trailer uncredited for two requests", async () => {
  const app = new App();
  const review = app.review("r1");
  const chain = app.ask(review, item("a"), "Make input borders lighter");
  app.again(review, chain, "Round the corners");
  await app.send(review);
  app.commit(review, [chain], "src/a.ts", 'export const inputBorder = "#ccc";\n');
  app.reply(review, chain, "I made the input border lighter.");
  const thread = app.store.threadByT3(review, app.writer())!;
  expect(app.book.requestsOf(review, thread.n)).toEqual([]);
  expect(app.rounds.reply(review, { thread: app.writer(), chain, text: "Repeated report" }).ok).toBe(false);
  app.bridge.finish(app.writer());
  await app.poll();
  expect(app.states(review)).toEqual(["attention"]);
  for (const request of app.book.requestsIn(1)) expect(request).toMatchObject({ replySeq: null, commits: [] });
  expect(await app.coordinate(review, { kind: "acknowledge", assignment: 1, note: "Inspected both requests." })).toBe("ok");
  expect(app.states(review)).toEqual(["done"]);
  expect(app.bridge.started).toHaveLength(1);
});

it("preserves a declared question alongside a commit", async () => {
  const app = new App();
  const review = app.review("r1");
  const chain = app.ask(review, item("a"), "Make input borders lighter");
  await app.send(review);
  app.commit(review, [chain], "src/a.ts", 'export const inputBorder = "#ccc";\n');
  good(app.rounds.reply(review, { chain, thread: app.writer(), text: "Which controls?", outcome: "question" }));
  app.bridge.finish(app.writer());
  await app.poll();
  expect(app.outcomes(review)).toEqual({ "1#1": "asked" });
});
