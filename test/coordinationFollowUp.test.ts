/** Send now for one follow-up while other requests wait, the plan a batch carries, and what a writer is told of related work. */
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SEND_ALONE } from "../src/core/coordination/delivery";
import { Git } from "../src/core/git";
import { Rounds } from "../src/core/rounds";
import { Store, type ProjectRow } from "../src/core/store";
import { NOT_WRITTEN, type ChainAnchor, type ChainN, type ItemContent, type ItemId, type ProjectId, type ReviewId, type ReviewSummary, type StoredImage, type ThreadId, type UserAction } from "../src/core/types";
import { testRouting } from "./testRouting";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeRepo, tempDir, type TestRepo } from "./helpers";

const FILES = { a: ["src/a.ts"], b: ["src/b.ts"], c: ["src/c.ts"] } as const;
const item = (id: keyof typeof FILES): ChainAnchor => ({ kind: "item", item: id as string as ItemId });
type Send = Extract<UserAction, { readonly kind: "send_round" }> & { readonly plan?: string };

class App {
  readonly repo: TestRepo = makeRepo();
  readonly bridge = new FakeRuntime();
  readonly store: Store;
  readonly rounds: Rounds;
  #closed = false;
  #work = new Set<Promise<void>>();

  constructor() {
    for (const file of ["a", "b", "c"]) this.repo.write(`src/${file}.ts`, `export const ${file} = 1;\n`);
    this.repo.commit("base");
    git(this.repo.root, "checkout", "-q", "-b", "feature");
    this.repo.write("src/a.ts", "export const a = 2;\n");
    this.repo.commit("feature work");
    this.store = new Store(join(tempDir("review-follow-up-"), "reviews.db"));
    const reader = new Git();
    this.rounds = new Rounds({
      store: this.store,
      bridge: this.bridge,
      managed: this.bridge.writers,
      cli: null,
      agentHome: null,
      now: () => new Date(),
      log: () => undefined,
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
    });
    open.push(this);
    this.rounds.reopen();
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
  again(review: ReviewId, chain: ChainN, text: string): number {
    this.store.insertChainEntry(review, chain, { kind: "request", text }, new Date().toISOString());
    return this.store.chain(review, chain)?.facts.entries.at(-1)?.seq ?? 0;
  }
  async send(review: ReviewId, action: Omit<Send, "kind"> = {}, routing = testRouting(this.rounds, review, action.only)): Promise<string> {
    const done = await this.rounds.act(this.summary(review), this.project, { kind: "send_round", ...action } as Send, routing);
    await this.idle();
    return done.ok ? "ok" : done.error.message;
  }
  async idle(): Promise<void> {
    while (this.#work.size > 0) await Promise.allSettled([...this.#work]);
  }
  async poll(times = 2): Promise<void> {
    for (let i = 0; i < times; i += 1) {
      await this.rounds.poll();
      await this.idle();
    }
  }
  writer(): ThreadId {
    const last = this.bridge.started.at(-1);
    if (last === undefined) throw new Error("no writer was started");
    return last.thread;
  }
  reply(review: ReviewId, chain: ChainN, text: string): void {
    const done = this.rounds.reply(review, { thread: this.writer(), chain, text });
    if (!done.ok) throw new Error(done.error.message);
  }
  /** The requests still waiting to be sent, as chain#seq. */
  waiting(review: ReviewId): string[] {
    return this.store.reviewChains(review).flatMap((c) => c.facts.entries.flatMap((e) => (e.kind === "request" && e.round === null ? [`${c.n}#${e.seq}`] : [])));
  }
  /** Every message a writer was given, first starts then sends. */
  messages(): string[] {
    return [...this.bridge.started.map((s) => s.message), ...this.bridge.sent.map((s) => s.message)];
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

/** A review whose chain 1 was sent, changed and answered, with its writer's run over. */
async function answered(app: App): Promise<{ readonly r: ReviewId; readonly one: ChainN; readonly original: ReturnType<typeof testRouting> }> {
  const r = app.review("r1");
  const one = app.ask(r, item("a"), "Rename the constant");
  const original = testRouting(app.rounds, r);
  expect(await app.send(r, {}, original)).toBe("ok");
  app.repo.write("src/a.ts", "export const renamed = 2;\n");
  app.repo.commit(`Rename\n\nReview-Comment: ${r}/${one}`);
  app.reply(r, one, "I've renamed it.");
  app.bridge.finish(app.writer());
  await app.poll();
  return { r, one, original };
}

describe("Send now on one follow-up", () => {
  it("sends that follow-up alone in a conversation the author answered, and leaves the other waiting requests open", async () => {
    const app = new App();
    const { r, one } = await answered(app);
    const two = app.ask(r, item("b"), "Log the value");
    const followUp = app.again(r, one, "Export it as well");
    expect(app.waiting(r).sort()).toEqual([`${one}#${followUp}`, `${two}#1`].sort());

    expect(await app.send(r, { only: { chain: one, seq: followUp } })).toBe("ok");
    expect(app.waiting(r)).toEqual([`${two}#1`]);
    const round = app.store.rounds(r).at(-1);
    expect(round?.kind).toBe("changes");
    expect(app.store.roundChains(r, round!.n)).toBe(1);
    const latest = app.messages().at(-1) ?? "";
    expect(latest).toContain("Export it as well");
    expect(latest).not.toContain("Log the value");

    // What waited is still sent with the next batch.
    expect(await app.send(r)).toBe("ok");
    expect(app.waiting(r)).toEqual([]);
  });

  it("still sends the one request alone when it is the only one waiting, as a new conversation", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    expect(await app.send(r, { only: { chain: one, seq: 1 } })).toBe("ok");
    expect(app.waiting(r)).toEqual([]);
  });

  it("refuses a new conversation, or a follow-up nobody answered, while other requests wait, and writes nothing", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    expect(await app.send(r)).toBe("ok");
    const followUp = app.again(r, one, "Export it as well");
    const two = app.ask(r, item("b"), "Log the value");
    const rounds = app.store.rounds(r).length;

    expect(await app.send(r, { only: { chain: two, seq: 1 } })).toBe(SEND_ALONE.notAnswered);
    // The writer of the first request hasn't replied, so the follow-up waits for the batch.
    expect(await app.send(r, { only: { chain: one, seq: followUp } })).toBe(SEND_ALONE.notAnswered);
    expect(app.store.rounds(r)).toHaveLength(rounds);
    expect(app.waiting(r).sort()).toEqual([`${one}#${followUp}`, `${two}#1`].sort());
  });

  it("refuses one of two follow-ups waiting on the same conversation, so neither is skipped", async () => {
    const app = new App();
    const { r, one } = await answered(app);
    const first = app.again(r, one, "Export it as well");
    app.again(r, one, "And document it");
    app.ask(r, item("b"), "Log the value");
    expect(await app.send(r, { only: { chain: one, seq: first } })).toBe(SEND_ALONE.sameChain);
    expect(app.waiting(r)).toHaveLength(3);
  });

  it("refuses a request that was already sent, and a batch that changed since it was shown", async () => {
    const app = new App();
    const { r, one, original } = await answered(app);
    app.ask(r, item("b"), "Log the value");
    expect(await app.send(r, { only: { chain: one, seq: 1 } }, original)).toBe(SEND_ALONE.gone);
    expect(await app.send(r, { batchToken: "stale" })).toBe("The pending requests changed. Review the batch before sending.");
    expect(app.waiting(r)).toHaveLength(1);
  });
});

describe("a plan sent with a batch", () => {
  it("reaches each writer of that batch as guidance, and no writer of a later batch", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, item("a"), "Rename the constant");
    const two = app.ask(r, item("b"), "Log the value");
    expect(await app.send(r, { plan: "  Rename first, then log the new name.  " })).toBe("ok");
    const book = app.store.coordination;
    expect(book.assignments(r).map((a) => a.plan)).toEqual(["Rename first, then log the new name.", "Rename first, then log the new name."]);
    expect(app.messages()[0]).toContain("The user reviewed this plan for the batch");
    expect(app.messages()[0]).toContain("Rename first, then log the new name.");

    app.repo.write("src/a.ts", "export const renamed = 2;\n");
    app.repo.commit(`Rename\n\nReview-Comment: ${r}/${one}`);
    app.reply(r, one, "I've renamed it.");
    app.bridge.finish(app.writer());
    await app.poll();
    expect(app.messages().at(-1)).toContain("Rename first, then log the new name.");
    app.reply(r, two, "Not changed. It is logged by the caller.");
    app.bridge.finish(app.writer());
    await app.poll();

    app.ask(r, item("c"), "Trim the name");
    expect(await app.send(r)).toBe("ok");
    expect(book.assignments(r).at(-1)?.plan).toBeNull();
    expect(app.messages().at(-1)).toContain("Trim the name");
    expect(app.messages().at(-1)).toContain(`Earlier fix for chain ${one}:`);
    expect(app.messages().at(-1)).not.toContain("I've renamed it.");
    expect(app.messages().at(-1)).not.toContain("Rename first, then log the new name.");
  });

  it("is refused when too long, and nothing is sent", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    expect(await app.send(r, { plan: "x".repeat(8001) })).toMatch(/plan is longer than 8000/);
    expect(app.waiting(r)).toHaveLength(1);
    expect(app.bridge.started).toHaveLength(0);
  });

  it("is dropped from the journal when the review is forgotten mid-run", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    expect(await app.send(r, { plan: "Keep it short." })).toBe("ok");
    const book = app.store.coordination;
    book.forgetReview(r);
    expect(book.assignments(r).map((a) => a.plan)).toEqual([null]);
    expect(JSON.stringify(book.journal({ review: r }))).not.toContain("Keep it short.");
  });
});

describe("a writer's brief", () => {
  it("names related requests other assignments have as context, and the rules for judgement", async () => {
    const app = new App();
    const r = app.review("r1");
    app.ask(r, item("a"), "Rename the constant");
    app.ask(r, item("b"), "Log the value");
    app.ask(r, { kind: "review" }, "Use one word for retries everywhere");
    expect(await app.send(r)).toBe("ok");
    const book = app.store.coordination;
    const [first] = book.assignments(r);
    const message = app.messages()[0] ?? "";
    const related = book.related(first!.id);
    expect(related.length).toBeGreaterThan(0);
    expect(related.every((x) => x.assignment !== first!.id)).toBe(true);
    expect(message).toContain("Related requests of this review that other assignments have. They are context, not work:");
    for (const rel of related.slice(0, 8)) expect(message).toContain(`- Chain ${rel.chain}, `);
    for (const rule of ["even one that says exactly what to do", "report a question explaining the choice", "The mechanical fallout of a change you make is part of it", "go on with the others that don't depend on it", "Submit one structured report on this attempt","Never repeat an edit to correct reporting."]) {
      expect(message).toContain(rule);
    }
    // The checkout rules are kept as they were.
    expect(message).toContain("Start no subagent, delegate or background writer");
    expect(message).toContain("Don't push, amend, rebase, stash, reset, switch branches or add a worktree.");
  });

  it("leaves out requests nobody sent yet, and private comments", async () => {
    const app = new App();
    const r = app.review("r1");
    const one = app.ask(r, { kind: "review" }, "Rename the constant");
    app.store.insertChainEntry(r, one, { kind: "comment", text: "private: ask Sam later" }, new Date().toISOString());
    expect(await app.send(r)).toBe("ok");
    app.ask(r, item("b"), "Not sent yet");
    const [first] = app.store.coordination.assignments(r);
    expect(app.store.coordination.related(first!.id)).toEqual([]);
    expect(app.messages()[0]).not.toContain("private: ask Sam later");
    expect(app.messages()[0]).not.toContain("Not sent yet");
  });
});
