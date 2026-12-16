import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CheckoutBusyError, Coordinator, type AssignmentView, type CoordinationAction } from "../src/core/coordination";
import { Git } from "../src/core/git";
import { formatRoundMessage } from "../src/core/machines";
import { Reviews } from "../src/core/reviews";
import { Rounds } from "../src/core/rounds";
import { Store, type ProjectRow } from "../src/core/store";
import { NOT_WRITTEN, type ChainAnchor, type ChainN, type ItemContent, type ItemId, type ProjectId, type ReviewId, type ReviewSummary, type RoundN, type StartInput, type StoredImage, type ThreadId } from "../src/core/types";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeRepo, tempDir, until, type TestRepo } from "./helpers";

/**
 * The store's own coordinator, or one on the store's connection until the store carries it. `exec` is the one way to
 * that connection from outside.
 */
const made = new WeakMap<Store, Coordinator>();
function connectionOf(store: Store): DatabaseSync {
  const { exec } = DatabaseSync.prototype;
  let db: DatabaseSync | null = null;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    db = this;
    return exec.call(this, sql);
  };
  try {
    store.transaction(() => undefined);
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
  if (db === null) throw new Error("the store opened no transaction");
  return db;
}
Object.defineProperty(Store.prototype, "coordination", {
  configurable: true,
  get(this: Store) {
    return made.get(this) ?? made.set(this, new Coordinator(connectionOf(this))).get(this);
  },
});
const coordinatorOf = (store: Store): Coordinator => (store as unknown as { coordination: Coordinator }).coordination;

class PrivateBridge extends FakeBridge {
  readonly registersCheckout = true;
}

const FILES = { a: ["src/a.ts"], b: ["src/b.ts"], c: ["src/c.ts"] } as const;
const item = (id: keyof typeof FILES): ChainAnchor => ({ kind: "item", item: id as string as ItemId });

/** The app's rounds over a real store, real git in a scratch repo and a T3 that only remembers what it was sent. */
class App {
  readonly repo: TestRepo;
  readonly bridge: PrivateBridge;
  readonly dbPath: string;
  readonly logged: string[] = [];
  store!: Store;
  rounds!: Rounds;
  #closed = false;
  #work = new Set<Promise<void>>();

  constructor(from?: App) {
    this.repo = from?.repo ?? makeRepo();
    this.bridge = from?.bridge ?? new PrivateBridge();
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
      tip: async (review, project) => ({ git: await reader.state(project.repoPath, review.base, review.tip), files: [], tipBlobs: null, tipCheckout: await reader.checkoutOf(project.repoPath, review.tip) }),
      sync: () => Promise.reject(new Error("unused")),
      tighten: () => null,
      start: () => Promise.reject(new Error("a private writer starts in the checkout it was given")),
      link: () => Promise.resolve(),
      settled: () => undefined,
    });
    open.push(this);
    this.rounds.reopen();
  }

  get book(): Coordinator {
    return coordinatorOf(this.store);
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
    good(await this.rounds.act(this.summary(review), this.project, { kind: "send_round" }));
    await this.idle();
  }
  async coordinate(review: ReviewId, action: CoordinationAction): Promise<string> {
    const done = await this.rounds.coordinate(this.summary(review), this.project, action);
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

    expect(app.assignments(r).map((a) => [a.state, a.grouping, a.requests.map((q) => q.chain)])).toEqual([["working", "item a", [one, three]], ["queued", "independent request", [two]]]);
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

  it("stores the assignment, its commit, its file versions and its whole message before T3 answers", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.bridge.startMode = "hang";
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }));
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

describe("two reviews in one checkout", () => {
  it("have one writer between them, and the second hears what the first changed and why", async () => {
    const app = new App();
    const [r, q] = [app.review("r1"), app.review("r2")];
    const one = app.ask(r, item("a"), "Rename the constant");
    const two = app.ask(q, item("a"), "Log the value");
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }));
    good(await app.rounds.act(app.summary(q), app.project, { kind: "send_round" }));
    await app.idle();
    expect([app.states(r), app.states(q), app.round(q)]).toEqual([["working"], ["queued"], "sending"]);
    expect(app.rounds.coordination(q)?.leases).toMatchObject([{ holder: { kind: "assignment", id: 1 }, reason: "round 1 of review r1", state: "active" }]);

    const sha = app.commit(r, [one], "src/a.ts", "export const renamed = 2;\n");
    app.reply(r, one, "I've renamed it.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.states(q)).toEqual(["working"]);
    const { message } = app.bridge.started.at(-1)!;
    expect(message).toContain(`- ${sha.slice(0, 12)} by thread 1 of review r1: Change src/a.ts. Files: src/a.ts`);
    expect(message).toContain("Made for chain 1: Rename the constant");
    expect(message).toContain("Changed since: src/a.ts");
    expect(app.assignments(q)[0]?.attempts[0]).toMatchObject({ head: sha, sinceRequest: ["src/a.ts"], sinceAssignment: ["src/a.ts"] });
    app.reply(q, two, "Not changed.");
  });
});

describe("a crash", () => {
  it("after the commit and before the reply asks for the reply alone, and writes nothing twice", async () => {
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
    expect(app.round(r)).toBe("failed");
    expect(app.bridge.sent).toEqual([]);

    good(await app.rounds.act(app.summary(r), app.project, { kind: "retry_round", round: 1 as RoundN }));
    await app.idle();
    const message = app.bridge.sent[0]!.message;
    expect(message).toContain(`Already committed in ${sha}. Make no change for it.`);
    expect(message).toContain("Assignment 1, attempt 2.");
    app.reply(r, one, "I've renamed it.", writer);
    app.reply(r, two, "Not changed. It is plain.", writer);
    app.bridge.finish(writer);
    await app.poll();
    expect(app.states(r)).toEqual(["done"]);
    expect(app.outcomes(r)).toEqual({ "1#1": "changed", "2#1": "unchanged" });
    expect(log(app)).toEqual(["Change src/a.ts", "feature work"]);
    expect(app.store.chain(r, one)?.facts.entries.map((e) => e.kind)).toEqual(["request", "reply"]);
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
    good(await app.rounds.act(app.summary(r), app.project, { kind: "send_round" }));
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
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started.at(-1)?.message).toContain(`Already committed in ${sha}`);
    expect(app.states(q)).toEqual(["queued"]);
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
    const { send } = FakeBridge.prototype;
    app.bridge.send = async (thread, message) => {
      await send.call(app.bridge, thread, message);
      return { kind: "failed", error: "t3 did not answer within 30 s" };
    };
    await app.send(r);
    expect(app.states(r)).toEqual(["done", "working"]);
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

describe("edits in the checkout", () => {
  it("hold a request until the user accounts for them, and only as they were", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.repo.write("notes.txt", "mine\n");
    await app.send(r);
    const [held] = app.assignments(r);
    expect(held).toMatchObject({ state: "held", hold: { kind: "edits", detail: { files: [{ path: "notes.txt", reason: null, touches: false }] } } });
    expect(app.book.leases()).toEqual([]);
    expect(app.bridge.started).toEqual([]);
    expect(await app.coordinate(r, { kind: "retry", assignment: 1 })).toBe("ok");
    expect(app.states(r)).toEqual(["held"]);

    app.repo.write("notes.txt", "changed since\n");
    const hold = app.assignments(r)[0]!.hold!.id;
    expect(await app.coordinate(r, { kind: "account_for_edits", hold, note: "My notes" })).toBe("ok");
    expect(app.states(r)).toEqual(["held"]);
    expect(await app.coordinate(r, { kind: "account_for_edits", hold: app.assignments(r)[0]!.hold!.id, note: "My notes" })).toBe("ok");
    expect(app.states(r)).toEqual(["working"]);
    expect(app.bridge.started[0]?.message).toContain("- notes.txt (My notes)");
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
    });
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
    expect(app.states(r)).toEqual(["held"]);
  });

  it("that were cut off free the checkout only when they changed nothing", async () => {
    const app = new App();
    const db = connectionOf(app.store);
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

describe("external T3", () => {
  it("still gets a round whole, and the coordinator keeps out of it", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.ask(r, item("b"), "Log the value");
    const bridge = new FakeBridge();
    const started: string[] = [];
    const work: Promise<void>[] = [];
    const host = {
      store: app.store, bridge, cli: null, agentHome: null, now: () => new Date(), log: () => undefined, closed: () => false, track: (w: Promise<void>) => void work.push(w),
      changed: () => undefined, shown: () => undefined, sync: () => Promise.reject(new Error("unused")), tighten: () => null, link: () => Promise.resolve(), settled: () => undefined,
      tip: async () => ({ git: { kind: "ok" as const, baseSha: "a", tipSha: "b", mergeBase: "a" }, files: [], tipBlobs: null, tipCheckout: app.repo.root }),
      start: (_: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => {
        started.push(input.message);
        return bridge.start({ ...input, cwd: project.repoPath });
      },
    };
    const rounds = new Rounds(host);
    good(await rounds.act(app.summary(r), app.project, { kind: "send_round" }));
    await Promise.all(work);
    expect(started).toEqual([formatRoundMessage({ review: r, round: 1 as RoundN, cli: null, home: null, kind: "changes", chains: 2 })]);
    expect(rounds.coordination(r)).toBeNull();
    expect(app.book.assignments(r)).toEqual([]);
  });
});

describe("the whole service", () => {
  it("sends, answers and finishes a private round through the routes the app already has", async () => {
    const repo = new App().repo;
    const home = tempDir("review-service-");
    const bridge = new PrivateBridge();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    try {
      const { review } = good(await service.createReview({ path: repo.root, title: "Scratch", base: "main", tip: "feature", instructions: "" }));
      const generator = await until(() => bridge.started.length === 1, "the review's writer").then(() => bridge.started[0]!.thread);
      const { chain } = good(await service.startChain(review, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
      good(await service.act(review, { kind: "send_round" }));
      await service.idle();
      expect(bridge.started).toHaveLength(2);
      const writer = bridge.started[1]!;
      expect(writer.thread).not.toBe(generator);
      const context = good(await service.context(review, { thread: writer.thread, item: null }));
      expect(context.thread).toMatchObject({ author: true, roundsSent: true });
      expect(context.rounds?.chains.map((c) => c.n)).toEqual([chain]);
      repo.write("src/a.ts", "export const renamed = 2;\n");
      repo.commit(`Rename it\n\nReview-Comment: ${review}/${chain}`);
      expect(good(await service.reply(review, { thread: writer.thread, chain, text: "I've renamed it." })).left.kind).toBe("finished");
      bridge.finish(writer.thread);
      await service.pollRounds();
      await service.pollRounds();
      expect(good(await service.view(review)).rounds.underway).toEqual([]);
    } finally {
      service.close();
    }
  });
});

