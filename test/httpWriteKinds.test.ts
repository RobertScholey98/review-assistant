import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { AdvisoryAction } from "../src/core/assessment/advisoryTypes";
import type { DisplayedControl } from "../src/core/bridge/session";
import type { CoordinationAction } from "../src/core/coordination/types";
import type { ChangeHistory } from "../src/core/history/types";
import type { ChatAction } from "../src/core/learning/chat";
import type { LearnAction, LearnView } from "../src/core/learning/types";
import { QUIET_POLLS } from "../src/core/machines";
import type { Advice } from "../src/core/reading";
import type { TopicPage, TopicQuery } from "../src/core/requests/topics";
import type { ChainN, ItemId, Result, ReviewId, ReviewView, ThreadId, UserAction } from "../src/core/types";
import type { Completion, VerificationAction } from "../src/core/verification";
import { dbFile } from "../src/server/appData";
import { WRITE_ROUTES, type WriteName } from "../src/server/operations";
import { git, tempDir } from "./helpers";
import { act as acted, good, oldThread, rows, seeded, setup, ui, view, writerReview, type Ctx } from "./httpHarness";

/**
 * Every kind of write the window can make, sent twice over HTTP with one operation ID. `src/server/operations.ts` says
 * of each route how a request to it is kept from being applied twice, and most of that was worked out by reading the
 * code. Here each kind is sent, and what the second request did is looked for everywhere a write can show: in every
 * table of the database, in what the runtime was asked to start and to send, and in the repository's refs.
 *
 * The ledgers below name every route in the table and every kind of action a route's body can carry. Each is sent here,
 * or is sent twice in a test that is named, or is no operation, with the reason the table gives. A kind that is added to the product
 * does not compile until it is in a ledger.
 */

const ITEM = "app-constants" as ItemId;
const ID = "kinds:operation-1";

type Sent = { status: number; result: Result<unknown> };

async function send(ctx: Ctx, path: string, body: unknown, operation: string): Promise<Sent> {
  const res = await fetch(`${ctx.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", "x-review-operation": operation },
    body: JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<unknown> };
}

const base = (id: ReviewId) => `/v1/ui/reviews/${id}`;

/** The row of the runner's table for the one ID these tests use, which is left out of what is compared. */
const row = (ctx: Ctx) => rows(ctx, `SELECT client, kind, state FROM client_operation WHERE operation = '${ID}'`);

/**
 * Everything a write can leave behind: each table of the home's database but the runner's own, every session the
 * runtime was asked to start and every message it was given, and where the repository's refs point.
 */
function everything(ctx: Ctx) {
  const db = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'client_operation' ORDER BY name").all().map((table) => String(table.name));
    return {
      tables: Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all().map((one) => JSON.stringify(one)).sort()])),
      started: ctx.bridge.started.length,
      sent: ctx.bridge.sent.length,
      // An interrupt ends the run it names, and nothing of ours is stored for it.
      sessions: JSON.stringify([...ctx.bridge.statuses]),
      refs: git(ctx.repo.root, "for-each-ref", "--format=%(refname) %(objectname)"),
    };
  } finally {
    db.close();
  }
}

/** One write as it is sent, and anything it runs outside the home, which `ran` counts. */
type Write = {
  readonly path: string;
  readonly body?: unknown;
  readonly ran?: () => unknown;
  /** Waits until what the write started has come to rest, where that goes on after the answer. */
  readonly rested?: () => Promise<unknown>;
};
/** Sets the home up so that the write succeeds, and answers the write. */
type Arrange = (ctx: Ctx) => Promise<Write>;

type Where =
  /** Sent twice in this file. */
  | { readonly here: Arrange }
  /** Sent twice with one ID in the test that is named, by its file and its title as the file writes it. */
  | { readonly elsewhere: readonly [file: string, title: string] }
  /** No operation: the table says it runs every time and keeps no row. */
  | { readonly none: string };

/** A write on the usual review of two items. */
const on = (write: (ctx: Ctx, id: ReviewId) => Promise<Write> | Write): Arrange => async (ctx) => write(ctx, await seeded(ctx));
const act = (action: (ctx: Ctx, id: ReviewId) => Promise<Record<string, unknown>> | Record<string, unknown>): Arrange => on(async (ctx, id) => ({ path: `${base(id)}/actions`, body: await action(ctx, id) }));

/** Changes the home's database as an earlier build or a runtime that failed would have left it. */
function edit(ctx: Ctx, sql: string): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

/** The usual review with its author attached and idle, and a commit since it was written, so a sync has work to ask for. */
async function authored(ctx: Ctx): Promise<ReviewId> {
  const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  ctx.bridge.statuses.set(author, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
  const id = await seeded(ctx, author);
  ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
  ctx.repo.commit("b is 21 now");
  return id;
}

/** An item's request that waits to be sent. */
async function requested(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await good(ui(ctx, "POST", `${base(id)}/chains`, { about: { kind: "item", item: ITEM }, text: "Round the corners" }));
  return view(ctx, id);
}

/** A private question that has its answer. */
async function answered(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await good(ui<{ chain: ChainN }>(ctx, "POST", `${base(id)}/conversation`, { access: "read-only", about: { kind: "item", item: ITEM }, text: "What does b do?" }));
  await ctx.server.service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, "b is 20.");
  for (let n = 0; n <= QUIET_POLLS; n += 1) {
    await ctx.server.service.pollAsks();
    await ctx.server.service.idle();
  }
  return view(ctx, id);
}

const ACTIONS: { readonly [K in UserAction["kind"]]: Where } = {
  check: { none: "A check reads git again and writes nothing." },
  approve: { elsewhere: ["httpOperations.test.ts", "approves once, and answers again with the view and without the quick undo"] },
  unapprove: { elsewhere: ["httpOperations.test.ts", "approves and reopens an item once each"] },
  rename: { elsewhere: ["httpOperations.test.ts", "renames, settles and deletes a review once each, and never applies an older write over a newer one"] },
  settle: { elsewhere: ["httpOperations.test.ts", "renames, settles and deletes a review once each, and never applies an older write over a newer one"] },
  part: { elsewhere: ["httpOperations.test.ts", "gives its ID to the receipts the service keeps for a conversation, a send and a request's part"] },
  send_round: { elsewhere: ["operationWriters.test.ts", "is made once when the identical request is sent again"] },
  request_chain: { elsewhere: ["operationFaults.test.ts", "adds one request to a conversation and answers with the review when the commit cannot be noted"] },
  retry_ask: { elsewhere: ["operationFaults.test.ts", "sends the question once when the user retries it, however often the Retry is made again with its ID"] },
  // The body names no round its user saw, so a second run of it would be refused or would send a second round.
  send_sync: { here: async (ctx) => ({ path: `${base(await authored(ctx))}/actions`, body: { kind: "send_sync" } }) },
  send_tighten: { here: async (ctx) => ({ path: `${base(await authored(ctx))}/actions`, body: { kind: "send_tighten" } }) },
  set_refs: {
    here: act((ctx) => {
      git(ctx.repo.root, "branch", "trunk", "main");
      return { kind: "set_refs", base: "trunk", tip: "feature" };
    }),
  },
  close_thread: {
    here: act(async (ctx, id) => {
      await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Fix the constant.", mode: "tip" });
      return { kind: "close_thread", thread: 1 };
    }),
  },
  reopen_thread: {
    here: act(async (ctx, id) => {
      await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Fix the constant.", mode: "tip" });
      await good(ui(ctx, "POST", `${base(id)}/actions`, { kind: "close_thread", thread: 1 }));
      return { kind: "reopen_thread", thread: 1 };
    }),
  },
  retry_start: {
    here: act((ctx, id) => {
      // The writer of a review with no items yet, as an earlier build left it when its session did not start.
      edit(ctx, `DELETE FROM item WHERE review_id = '${id}';
        INSERT INTO thread(review_id,n,purpose,title,mode,start_sha,state,created_at,active_at) VALUES ('${id}',1,'generate','Legacy','tip','${ctx.repo.sha("feature")}','start_failed','a','a')`);
      return { kind: "retry_start", thread: 1 };
    }),
  },
  treatment: {
    here: act(async (ctx, id) => {
      for (const file of (await view(ctx, id)).files)
        await good(ui(ctx, "POST", `${base(id)}/workspace`, { kind: "file", path: file.path, fingerprint: file.fingerprint, previous: file.coverage?.selection ?? [], value: "all" }));
      const gap = (await view(ctx, id)).files.find((file) => file.gap)!;
      // The body names its operation, and the header must name the same one.
      return { kind: "treatment", operation: ID, expected: gap.gap!.expected, path: gap.path, decision: "direct", reason: "Read the whole change." };
    }),
  },
  approve_chain: {
    here: act(async (ctx, id) => {
      const chain = (await answered(ctx, id)).itemChains[0]!;
      return { kind: "approve_chain", chain: chain.n, expected: chain.expected };
    }),
  },
  withdraw_chain: {
    here: act(async (ctx, id) => {
      const chain = (await requested(ctx, id)).itemChains[0]!;
      return { kind: "withdraw_chain", chain: chain.n, expected: chain.expected };
    }),
  },
  ask_chain: {
    here: act(async (ctx, id) => {
      const chain = (await answered(ctx, id)).itemChains[0]!;
      return { kind: "ask_chain", chain: chain.n, text: "And what does c do?" };
    }),
  },
  retry_round: {
    here: async (ctx) => {
      const id = await authored(ctx);
      // A sync that T3 did not take, which is what a Retry is for.
      ctx.bridge.sendMode = "fail";
      await good(ui(ctx, "POST", `${base(id)}/actions`, { kind: "send_sync", previous: null }));
      await ctx.server.service.idle();
      ctx.bridge.sendMode = "deliver";
      return { path: `${base(id)}/actions`, body: { kind: "retry_round", round: 1 } };
    },
  },
};


/** Lets the sessions that ended be read, and what follows from them start. */
async function read(ctx: Ctx, times = QUIET_POLLS + 1): Promise<void> {
  for (let n = 0; n < times; n += 1) {
    await ctx.server.service.pollRounds();
    await ctx.server.service.pollAsks();
    await ctx.server.service.idle();
  }
}

/** Ends the newest session with an answer. */
async function says(ctx: Ctx, answer: string): Promise<void> {
  await ctx.server.service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, answer);
  await read(ctx);
}

const at = (path: string, body: unknown): Write => ({ path, body });

// ---- coordination ----

/** Sends each request and has the planner answer with `plan`. */
async function planned(ctx: Ctx, id: ReviewId, requests: readonly string[], plan: object): Promise<void> {
  for (const text of requests) await good(ui(ctx, "POST", `${base(id)}/conversation`, { text, access: "change", about: { kind: "review" } }));
  await acted(ctx, id, { kind: "send_round", operation: randomUUID(), batchToken: (await view(ctx, id)).batchToken } as UserAction);
  await ctx.server.service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, JSON.stringify(plan));
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
}
const firstAssignment = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).coordination!.assignments[0]!;

/** An action on an assignment whose writer stopped and left its request open. */
const onStopped = (kind: string, more: object = {}): Arrange => on(async (ctx, id) => {
  await planned(ctx, id, ["Round the corners"], { groups: [["1.1"]], conflicts: [] });
  ctx.bridge.finish((await firstAssignment(ctx, id)).attempts.at(-1)!.threadId!, true);
  await read(ctx);
  const assignment = await firstAssignment(ctx, id);
  expect(assignment.state).toBe("attention");
  return at(`${base(id)}/assignments`, { kind, assignment: assignment.id, expected: assignment.expected, ...more });
});

const COORDINATION: { readonly [K in CoordinationAction["kind"]]: Where } = {
  check: { none: "A check reads the writer of an assignment again and records what it finds, as often as it is asked." },
  retry: { here: onStopped("retry") },
  restart: { here: onStopped("restart") },
  acknowledge: { here: onStopped("acknowledge", { note: "Looked at the branch" }) },
  cancel: { here: onStopped("cancel") },
  resolve_conflict: {
    here: on(async (ctx, id) => {
      await planned(ctx, id, ["Add the map", "Remove the map"], { groups: [["1.1", "2.1"]], conflicts: [{ a: "1.1", b: "2.1", why: "Opposite" }] });
      const { hold } = await firstAssignment(ctx, id);
      return at(`${base(id)}/assignments`, { kind: "resolve_conflict", hold: hold!.id, resolution: { kind: "keep", request: { review: id, chain: 1, seq: 1 } } });
    }),
  },
  account_for_edits: {
    here: on(async (ctx, id) => {
      // Edits hold a request only when it covers their file, and such a hold is never accounted for. An earlier build
      // held a request for any edit, and that is the hold this action still settles.
      ctx.repo.write("src/app.ts", "mine\n");
      await good(ui(ctx, "POST", `${base(id)}/chains`, { about: { kind: "item", item: ITEM }, text: "Round the corners" }));
      await planned(ctx, id, [], { groups: [["1.1"]], conflicts: [] });
      const { hold } = await firstAssignment(ctx, id);
      edit(ctx, `UPDATE coordination_hold SET detail_json = replace(detail_json, '"touches":true', '"touches":false')`);
      git(ctx.repo.root, "restore", "src/app.ts");
      return at(`${base(id)}/assignments`, { kind: "account_for_edits", hold: hold!.id, note: "Mine" });
    }),
  },
  release_session: {
    here: async (ctx) => {
      const { id, thread } = await writerReview(ctx, true);
      ctx.bridge.gone(thread);
      await ctx.server.service.pollAsks();
      await ctx.server.service.idle();
      const [held] = (await view(ctx, id)).coordination!.leases;
      return at(`${base(id)}/assignments`, { kind: "release_session", operation: held!.holder.id, confirmedStopped: true });
    },
  },
};

// ---- Learn and chat ----

/** A Learn document on an item, and where its actions go. */
async function document(ctx: Ctx, id: ReviewId): Promise<string> {
  const { learn } = await good(ui<{ learn: number }>(ctx, "POST", `${base(id)}/learn`, { about: { kind: "item", item: ITEM } }));
  await ctx.server.service.idle();
  return `${base(id)}/learn/${learn}`;
}
/** The same once it has been written and then added to, so that it has two versions. */
async function written(ctx: Ctx, id: ReviewId): Promise<string> {
  const path = await document(ctx, id);
  await good(ui(ctx, "POST", path, { kind: "ask", text: "" }));
  await says(ctx, JSON.stringify({ title: "The b constant", passages: [{ heading: "What it is", text: "b is a number." }, { text: "Nobody reads it yet." }] }));
  await good(ui(ctx, "POST", path, { kind: "ask", text: "More?" }));
  await says(ctx, JSON.stringify({ edits: [{ op: "append", with: { text: "More." } }] }));
  expect((await good(ui<LearnView>(ctx, "GET", path))).current?.n).toBe(2);
  return path;
}

const LEARN: { readonly [K in LearnAction["kind"]]: Where } = {
  ask: { elsewhere: ["operationFaults.test.ts", "answers a Learn action as done when the document cannot be read afterwards, records it as done, and asks its question once"] },
  rebuild: { here: on(async (ctx, id) => at(await written(ctx, id), { kind: "rebuild" })) },
  undo: { here: on(async (ctx, id) => at(await written(ctx, id), { kind: "undo" })) },
  restore: { here: on(async (ctx, id) => at(await written(ctx, id), { kind: "restore", revision: 1 })) },
  suggest: {
    here: on(async (ctx, id) => {
      // A new document asks for suggestions by itself. Once those are there, the user can ask for others.
      const path = await document(ctx, id);
      await says(ctx, "What is b for?\nWho reads it?");
      return at(path, { kind: "suggest" });
    }),
  },
  stop: {
    here: on(async (ctx, id) => {
      const path = await document(ctx, id);
      await good(ui(ctx, "POST", path, { kind: "ask", text: "Why?" }));
      return at(path, { kind: "stop", question: 1 });
    }),
  },
  retry: {
    here: on(async (ctx, id) => {
      const path = await document(ctx, id);
      await good(ui(ctx, "POST", path, { kind: "ask", text: "Why?" }));
      await ctx.server.service.idle();
      await good(ui(ctx, "POST", path, { kind: "stop", question: 1 }));
      return at(path, { kind: "retry", question: 1 });
    }),
  },
};

/** A message in an item's chat that its session is answering. */
async function chatting(ctx: Ctx, id: ReviewId): Promise<string> {
  const path = `${base(id)}/chat`;
  await good(ui(ctx, "POST", path, { kind: "send", item: ITEM, key: randomUUID(), parts: [{ text: "Why?" }] }));
  await ctx.server.service.idle();
  return path;
}
const OWN_KEY = "The service applies it once by a name in the body: the file's own ID, the key of the click, or the answer a comment is made from.";
const CHAT: { readonly [K in ChatAction["kind"]]: Where } = {
  attach: { none: OWN_KEY },
  detach: { none: OWN_KEY },
  send: { none: OWN_KEY },
  comment: { none: OWN_KEY },
  stop: { here: on(async (ctx, id) => at(await chatting(ctx, id), { kind: "stop", item: ITEM, turn: 1 })) },
  retry: {
    here: on(async (ctx, id) => {
      const path = await chatting(ctx, id);
      await good(ui(ctx, "POST", path, { kind: "stop", item: ITEM, turn: 1 }));
      return at(path, { kind: "retry", item: ITEM, turn: 1 });
    }),
  },
};

const ADVICE: { readonly [K in Advice["kind"]]: Where } = {
  feedback: { here: on((_ctx, id) => at(`${base(id)}/advice`, { kind: "feedback", item: ITEM, text: "The constants grow.", vote: "up" })) },
  opinion: { here: on((_ctx, id) => at(`${base(id)}/advice`, { kind: "opinion", text: "Is a constant needed?" })) },
  plan: { here: on(async (ctx, id) => at(`${base(id)}/advice`, { kind: "plan", batch: (await requested(ctx, id)).batchToken })) },
};

const ADVISORY: { readonly [K in AdvisoryAction["kind"]]: Where } = {
  status: { none: "A read." },
  preview: { none: "It shows what a run would send and sends nothing." },
  start: { elsewhere: ["advisory.test.ts", "starts one run and keeps one disagreement when each is sent twice with one ID"] },
  disagree: { elsewhere: ["advisory.test.ts", "starts one run and keeps one disagreement when each is sent twice with one ID"] },
  stop: { elsewhere: ["advisory.test.ts", "answers a stop as done when the run cannot be read afterwards, records it as done, and stops once"] },
};

// ---- the checks ----

/** A test that runs until `go` is there, and an application. Each writes a line to `ran` for everything it is asked to do. */
async function runnable(ctx: Ctx) {
  const folder = tempDir("write-kinds-");
  const [ran, go] = [join(folder, "ran"), join(folder, "go")];
  const noted = `require("node:fs").appendFileSync(${JSON.stringify(ran)}, "ran\\n");`;
  ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs", "test:unit": "node --test", dev: "node serve.cjs" } }));
  ctx.repo.write("check.cjs", `${noted}\nsetInterval(() => require("node:fs").existsSync(${JSON.stringify(go)}) && process.exit(0), 20);\n`);
  ctx.repo.write("serve.cjs", `${noted}\nrequire("node:http").createServer((_, res) => { ${noted} res.end("ok"); }).listen(process.env.PORT, "127.0.0.1", () => console.log("http://127.0.0.1:" + process.env.PORT));\n`);
  ctx.repo.commit("Add a test and an application");
  const id = await seeded(ctx);
  const path = `${base(id)}/verify`;
  const verify = async (action: object = { kind: "check" }) => (await good(ui<Completion>(ctx, "POST", path, action))).verification!;
  const plan = (await verify()).plans;
  const of = (purpose: "test" | "service") => {
    const found = plan.find((one) => one.purpose === purpose)!;
    return { plan: found.id, token: found.token! };
  };
  const ready = () => vi.waitFor(async () => expect((await verify()).service?.state.kind).toBe("ready"), { timeout: 20_000, interval: 50 });
  /** Starts the application and answers its run. */
  const started = async () => {
    await verify({ kind: "start_service", ...of("service") });
    await ready();
    return (await verify()).service!.run;
  };
  return { id, path, verify, test: of("test"), service: of("service"), ready, started, ran: () => (existsSync(ran) ? readFileSync(ran, "utf8").split("\n").length - 1 : 0), letEnd: () => writeFileSync(go, "") };
}

const VERIFY: { readonly [K in VerificationAction["kind"]]: Where } = {
  run_tests: { elsewhere: ["operationFaults.test.ts", "answers that it was done, records it as done, and gives the checks to the same ID sent again without running it again"] },
  require_tests: {
    here: async (ctx) => {
      // The project's main test command is always required. Any other is the user's choice.
      const { path } = await runnable(ctx);
      return at(path, { kind: "require_tests", plan: "test:unit", required: true });
    },
  },
  stop_tests: {
    here: async (ctx) => {
      const r = await runnable(ctx);
      const run = (await r.verify({ kind: "run_tests", ...r.test })).tests[0]!.run!.id;
      await vi.waitFor(() => expect(r.ran()).toBe(1), { timeout: 15_000 });
      return { ...at(r.path, { kind: "stop_tests", run }), ran: r.ran, rested: () => vi.waitFor(async () => expect((await r.verify()).tests[0]!.run!.outcome).not.toBe("running"), { timeout: 15_000 }) };
    },
  },
  start_service: {
    here: async (ctx) => {
      const r = await runnable(ctx);
      return { ...at(r.path, { kind: "start_service", ...r.service }), ran: r.ran, rested: r.ready };
    },
  },
  stop_service: {
    here: async (ctx) => {
      const r = await runnable(ctx);
      const run = await r.started();
      const standing = async () => (await r.verify()).service?.state.kind ?? null;
      let state = await standing();
      return { ...at(r.path, { kind: "stop_service", run }), ran: () => state, rested: async () => void (state = await standing()) };
    },
  },
  restart_service: {
    here: async (ctx) => {
      const r = await runnable(ctx);
      const run = await r.started();
      return { ...at(r.path, { kind: "restart_service", run, ...r.service }), ran: r.ran, rested: r.ready };
    },
  },
  check_route: {
    here: async (ctx) => {
      const r = await runnable(ctx);
      const run = await r.started();
      return { ...at(r.path, { kind: "check_route", run, route: "/" }), ran: r.ran };
    },
  },
};

/** A review with nothing left to do. Its Finish and its draft each name the token. */
async function finishable(ctx: Ctx) {
  const { id, verify, test, letEnd } = await runnable(ctx);
  letEnd();
  await verify({ kind: "run_tests", ...test });
  await vi.waitFor(async () => expect((await verify()).tests[0]!.run!.outcome).toBe("passed"), { timeout: 15_000 });
  const shown = await view(ctx, id);
  for (const item of shown.items) await acted(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken } as UserAction);
  for (const file of (await view(ctx, id)).files)
    await good(ui(ctx, "POST", `${base(id)}/workspace`, { kind: "file", path: file.path, fingerprint: file.fingerprint, previous: file.coverage?.selection ?? [], value: "all" }));
  for (const { path } of shown.files) {
    const { gap } = (await view(ctx, id)).files.find((file) => file.path === path)!;
    if (gap) await acted(ctx, id, { kind: "treatment", operation: randomUUID(), expected: gap.expected, path, decision: "direct", reason: "Read the whole change." } as UserAction);
  }
  const { readiness, token } = await good(ui<Completion>(ctx, "POST", `${base(id)}/verify`, { kind: "check" }));
  expect(readiness.blockers).toEqual([]);
  return { id, token };
}

/** A file's text as the editor opens it, with one change made. */
async function edited(ctx: Ctx, id: ReviewId) {
  const path = "src/app.ts";
  const { fingerprint } = (await view(ctx, id)).files.find((file) => file.path === path)!;
  const { text, revision } = await good(ui<{ text: string; revision: string }>(ctx, "POST", `${base(id)}/source`, { path, fingerprint }));
  return { path, revision, text: text.replace("b = 20", "b = 21") };
}

const CONTROL: { readonly [K in DisplayedControl["action"]]: Where } = {
  interrupt: {
    here: async (ctx) => {
      const { id, thread } = await writerReview(ctx, true);
      const reading = ctx.bridge.statuses.get(thread)!;
      const session = (await view(ctx, id)).sessions![0]!;
      return at(`${base(id)}/session/${session.key}/control`, { action: "interrupt", run: reading.kind === "ok" ? reading.status.activeRunId : null });
    },
  },
  approve_once: { here: on(async (ctx, id) => deciding(ctx, id, "approve_once")) },
  deny: { here: on(async (ctx, id) => deciding(ctx, id, "deny")) },
  answer: { here: on(async (ctx, id) => deciding(ctx, id, "answer")) },
};

/** A question's session that waits for the user to decide something. What the runtime is told is counted. */
async function deciding(ctx: Ctx, id: ReviewId, action: "approve_once" | "deny" | "answer"): Promise<Write> {
  await good(ui(ctx, "POST", `${base(id)}/conversation`, { access: "read-only", about: { kind: "item", item: ITEM }, text: "What does b do?" }));
  await ctx.server.service.idle();
  const told: string[] = [];
  const activity = ctx.bridge.activity.bind(ctx.bridge);
  ctx.bridge.activity = async (thread) => {
    const result = await activity(thread);
    if (!result.ok || !result.data.session) return result;
    const { session } = result.data;
    const asks = action === "answer"
      ? { kind: "question" as const, questions: [{ id: "q1", header: "Which", question: "Which one?", options: [{ label: "This", description: "" }], multiSelect: false }] }
      : { kind: "command" as const, questions: [] };
    const request = { id: "owned", run: session.activeRun!, at: "then", answerable: true, summary: "Run checks?", reason: null, ...asks };
    return { ok: true, data: { ...result.data, session: { ...session, requests: [request] as unknown as typeof session.requests } } };
  };
  ctx.bridge.control = async (_thread, input) => {
    told.push(input.action);
    return { ok: true, data: { action, request: "owned", status: "recorded" } };
  };
  const endpoint = `${base(id)}/session/${(await view(ctx, id)).sessions![0]!.key}`;
  const shown = await good(ui<import("../src/core/types").SessionActivity>(ctx, "GET", endpoint));
  const expected = shown.session!.requests[0]!.expected;
  return { ...at(`${endpoint}/control`, { action, request: "owned", expected, ...(action === "answer" && { answers: { q1: "This" } }) }), ran: () => told.length };
}

const TOPICS: { readonly [K in TopicQuery["kind"]]: Where } = {
  list: { none: "A read." },
  history: { none: "A read." },
  revision: { none: "A read." },
  rename: {
    here: on(async (ctx, id) => {
      await requested(ctx, id);
      const page = await good(ui<TopicPage>(ctx, "POST", `${base(id)}/topics`, { kind: "list" }));
      if (page.kind !== "list") throw new Error("The topics were not listed.");
      return at(`${base(id)}/topics`, { kind: "rename", chain: 1, expected: page.topics[0]!.title, title: "Corners" });
    }),
  },
};

const AGENT = { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" } as const;
/** A planned review, as the page that makes one sends it. */
async function plan(ctx: Ctx): Promise<Write> {
  const input = { path: ctx.repo.root, base: "main", tip: "feature" };
  const { token } = await good(ui<{ token: string }>(ctx, "POST", "/v1/ui/plans", input));
  return at("/v1/ui/plans/create", { input, token, title: "Quantities", choice: { kind: "skip", instructions: "Check stock." }, ownership: "mine", agent: AGENT });
}

/** The routes whose body can carry more than one kind of write, each with its own ledger, and all the others. */
const ROUTES: { readonly [K in WriteName]: Where | { readonly kinds: Readonly<Record<string, Where>> } } = {
  act: { kinds: ACTIONS },
  coordinate: { kinds: COORDINATION },
  learnAction: { kinds: LEARN },
  chat: { kinds: CHAT },
  advice: { kinds: ADVICE },
  advisory: { kinds: ADVISORY },
  verify: { kinds: VERIFY },
  topics: { kinds: TOPICS },
  control: { kinds: CONTROL },
  mark: { elsewhere: ["httpOperations.test.ts", "saves a mark of each kind once and answers the mark as the workspace holds it"] },
  converse: { elsewhere: ["httpOperations.test.ts", "gives its ID to the receipts the service keeps for a conversation, a send and a request's part"] },
  startChain: { elsewhere: ["httpOperations.test.ts", "starts one comment, and saves the preferences once"] },
  setPrefs: { elsewhere: ["httpOperations.test.ts", "starts one comment, and saves the preferences once"] },
  deleteReview: { elsewhere: ["httpOperations.test.ts", "renames, settles and deletes a review once each, and never applies an older write over a newer one"] },
  reassess: { elsewhere: ["operationFaults.test.ts", "answers a reassessment as made, and reopens its consumer once"] },
  startAsk: { here: on((_ctx, id) => at(`${base(id)}/asks`, { about: { kind: "item", item: ITEM }, text: "What does b do?" })) },
  createPlan: { here: plan },
  newReview: { here: async (ctx) => at("/v1/ui/reviews", { path: ctx.repo.root, title: "Feature work", base: "main", tip: "feature" }) },
  changeAgent: {
    here: async (ctx) => {
      const { id } = await writerReview(ctx);
      const { agentSetup } = await view(ctx, id);
      return at(`${base(id)}/agent`, { token: agentSetup!.token, agent: AGENT, retry: false });
    },
  },
  writerApprovals: {
    here: async (ctx) => {
      const create = await plan(ctx);
      const { review: id } = await good(ui<{ review: ReviewId }>(ctx, "POST", create.path, create.body));
      await ctx.server.service.idle();
      ctx.bridge.run(ctx.bridge.started[0]!.thread);
      const { key, token } = (await view(ctx, id)).sessions![0]!.approvals!;
      return at(`${base(id)}/writer-approvals`, { key, token, enabled: true });
    },
  },
  openLearn: { here: on((_ctx, id) => at(`${base(id)}/learn`, { about: { kind: "item", item: ITEM } })) },
  adaptWriting: {
    here: on(async (ctx, id) => {
      const insights = [{ scope: "writing", source: "An item", text: "Shorter sentences.", at: 7 }];
      await good(ui(ctx, "POST", "/v1/ui/prefs", { settings: { insights }, previousInsights: [] }));
      return at(`${base(id)}/adapt`, { insight: 7, open: null });
    }),
  },
  suggestDraft: {
    here: async (ctx) => {
      const { id, token } = await finishable(ctx);
      return at(`${base(id)}/draft`, { token });
    },
  },
  finish: {
    here: async (ctx) => {
      const { id, token } = await finishable(ctx);
      return at(`${base(id)}/finish`, { token });
    },
  },
  saveSource: { here: on(async (ctx, id) => at(`${base(id)}/source/commit`, await edited(ctx, id))) },
  revert: {
    here: on(async (ctx, id) => {
      const change = await edited(ctx, id);
      const { sha } = await good(ui<{ sha: string }>(ctx, "POST", `${base(id)}/source/commit`, change));
      const { revert } = await good(ui<ChangeHistory>(ctx, "POST", `${base(id)}/history`, { path: change.path, commit: sha, reverse: true }));
      return at(`${base(id)}/history/revert`, { path: change.path, commit: sha, ...revert });
    }),
  },
  saveProject: { here: async (ctx) => at("/v1/ui/projects", { path: ctx.repo.root, environment: { command: "npm start", previewUrl: "/" } }) },
  suggestSetup: { here: async (ctx) => at("/v1/ui/projects/setup", { path: ctx.repo.root }) },
  settleV1: { none: "Settling a v1 review that is settled already changes nothing." },
  inspectPlan: { none: "A read of the repository." },
  openEditor: { none: "It opens files in the editor and writes nothing." },
  startModels: { none: "The page asks for it by itself, to have the providers listed." },
  dismissAdaptation: { none: "Kept in memory only, and a second one finds nothing to remove." },
  fixPreview: { none: "A read." },
  history: { none: "A read." },
  imports: { none: "A read." },
  source: { none: "A read." },
  saveNavigation: { none: "The store keeps the newer of two values by the page's own stamp." },
  savePosition: { none: "The host keeps the last one sent." },
  pickFolder: { none: "It opens a dialog and writes nothing." },
  cancelSetup: { none: "A second cancel finds nothing to stop." },
  checkUpdate: { none: "The updater keeps its own state." },
  downloadUpdate: { none: "The updater keeps its own state." },
  installUpdate: { none: "The updater keeps its own state." },
  deviceCommand: { none: "A second pairing replaces the first, an answer names its code, and the others find nothing to do." },
};

/** Every kind, with what its row in the runner's table is called: the kind for a route that has several, and nothing for the others. */
const ALL = Object.entries(ROUTES).flatMap(([route, entry]): { readonly name: string; readonly label: string | null; readonly where: Where }[] =>
  "kinds" in entry
    ? Object.entries(entry.kinds).map(([kind, where]) => ({ name: `${route} ${kind}`, label: kind, where }))
    : [{ name: route, label: null, where: entry }]);

describe("each kind of write, sent twice with one ID", () => {
  it.each(ALL.flatMap(({ where, ...one }) => ("here" in where ? [{ ...one, arrange: where.here }] : [])))("$name is made once, and the second request succeeds and does nothing", async ({ arrange, label }) => {
    const ctx = await setup();
    const { path, body, ran, rested } = await arrange(ctx);
    await ctx.server.service.idle();
    const before = { ...everything(ctx), ran: ran?.() };

    const made = await send(ctx, path, body, ID);
    expect(made.status, JSON.stringify(made.result)).toBe(200);
    await ctx.server.service.idle();
    await rested?.();
    const after = { ...everything(ctx), ran: ran?.() };
    // The write did something, or sending it twice would show nothing.
    expect(after).not.toEqual(before);
    expect(row(ctx)).toEqual([{ client: "desktop", kind: label, state: "done" }]);

    const again = await send(ctx, path, body, ID);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    await ctx.server.service.idle();
    await rested?.();
    expect({ ...everything(ctx), ran: ran?.() }).toEqual(after);
    expect(row(ctx)).toEqual([{ client: "desktop", kind: label, state: "done" }]);
  }, 60_000);
});

describe("the ledgers", () => {
  it("name every route in the table of writes", () => {
    expect(Object.keys(ROUTES).sort()).toEqual([...WRITE_ROUTES].sort());
  });

  it("name tests that are there", () => {
    for (const { name, where } of ALL) {
      if (!("elsewhere" in where)) continue;
      const [file, title] = where.elsewhere;
      expect(readFileSync(join(import.meta.dirname, file), "utf8").includes(title), `${name}: ${file} has no test "${title}"`).toBe(true);
    }
  });
});
