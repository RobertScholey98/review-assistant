import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { local } from "../src/core/http/local";
import type { Said } from "../src/core/learning/conversation";
import type { CommitResult, ItemId, NewReviewResult, PullResult, Result, ReviewId, ReviewView, WorkspaceMark } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { disposeTemps, git, makeReviewedRepo, tempDir, until, type TestRepo } from "./helpers";
import { buildHost, ended, endHosts, found, named, signed, START_MS, startHost, type Host } from "./hostHarness";
import { CONSTANTS, itemJson, manifest, PR, RENAME } from "./httpHarness";

/**
 * A write that carries an operation ID, sent to a host that is killed while it runs the write. Each test starts a real
 * host on a home of its own, holds git back so the write stays in flight, kills the host, and sends the same request
 * with the same ID to the next host on that home. No agent session is started.
 *
 * Chromium is believed to send a request again by itself when the host dies under it: the same method, path, headers and
 * body arrive at the next host. The first test stands for that. It sends the identical request, with the token of the
 * host that died, and then the one the page sends once it has the next host's token: the same ID and body again.
 * Every other retry below is that second request.
 */

beforeAll(() => {
  buildHost();
}, 120_000);

afterEach(async () => {
  await endHosts();
  // A git the host started outlives the host. None is left waiting once its flags are gone.
  for (const slow of slowed.splice(0)) await slow.letGo();
});
afterAll(disposeTemps);

const ITEM = "app-constants" as ItemId;
const WORDS = "Round the corners and darken the background";
const STOPPED = /revdoc stopped while it was doing this.*may or may not have been done.*Look at the review/;
const unix = process.platform !== "win32";
/** Longer than the host keeps a reading of git, which is 1.5 seconds (`LIVE_TTL_MS` in `src/core/review/readings.ts`). */
const READING_OLD_MS = 1800;

type Sent<T> = { readonly status: number; readonly result: Result<T> };
type Write = { readonly path: string; readonly body: unknown; readonly operation: string };

/** What the wrapper runs for `holdOnce`: it waits only when the flag's question finds a row in the database by then. */
const WAIT_ONCE = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [flag, file, mark] = process.argv.slice(2);
let found = false;
try {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    found = db.prepare(readFileSync(flag, "utf8")).get() !== undefined;
  } finally {
    db.close();
  }
} catch {
  // The flag went, or the database can't be read just now. Git runs.
}
if (found) {
  writeFileSync(mark, "");
  for (let n = 0; n < 1200 && existsSync(flag); n += 1) await new Promise((done) => setTimeout(done, 50));
}
`;

type SlowGit = {
  /** What the host is started with, so that it finds this git first. */
  readonly env: Record<string, string>;
  /** Holds every git call back from now on. */
  hold(): void;
  /** How many git calls `hold` has held back. */
  held(): number;
  /** Lets the held calls go, and from now on holds back only a call made once `sql` finds a row in the home's database. */
  holdOnce(sql: string): void;
  /** How many git calls `holdOnce` has held back. */
  heldOnce(): number;
  /** Lets git go, and waits for each call that was held to end. */
  letGo(): Promise<void>;
};

const slowed: SlowGit[] = [];

/**
 * A `git` first on the host's PATH that waits while a flag file is there and then is the real git. The host runs git by
 * name, so every reading it makes goes through here. One flag holds every call. The other holds only a call made once
 * the database answers the question written in the flag, so a write runs freely up to the point the question names.
 * Each call that waits leaves a file named by its process ID, which says that git was asked and lets the test see the
 * process out. No call waits longer than a minute.
 */
function slowGit(home: string): SlowGit {
  const dir = tempDir("review-host-git-");
  const [bin, before, after, always, once, helper] = ["path", "held", "held-once", "hold", "hold-once", "wait-once.mjs"].map((name) => join(dir, name)) as [string, string, string, string, string, string];
  for (const folder of [bin, before, after]) mkdirSync(folder);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(helper, WAIT_ONCE);
  writeFileSync(join(bin, "git"), [
    "#!/bin/sh",
    "n=0",
    `while [ -e "${always}" ] && [ "$n" -lt 1200 ]; do : > "${before}/$$"; sleep 0.05; n=$((n+1)); done`,
    `if [ -e "${once}" ]; then "${process.execPath}" --disable-warning=ExperimentalWarning "${helper}" "${once}" "${dbFile(home)}" "${after}/$$" 2>/dev/null; fi`,
    `exec "${real}" "$@"`,
    "",
  ].join("\n"));
  chmodSync(join(bin, "git"), 0o755);
  const running = (pid: string): boolean => {
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch {
      return false;
    }
  };
  const slow: SlowGit = {
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
    hold: () => writeFileSync(always, ""),
    held: () => readdirSync(before).length,
    holdOnce: (sql) => {
      writeFileSync(once, sql);
      rmSync(always, { force: true });
    },
    heldOnce: () => readdirSync(after).length,
    letGo: async () => {
      rmSync(always, { force: true });
      rmSync(once, { force: true });
      await until(() => ![...readdirSync(before), ...readdirSync(after)].some(running), "the held git calls to end", START_MS);
    },
  };
  slowed.push(slow);
  return slow;
}

type World = { readonly home: string; readonly repo: TestRepo; readonly git: SlowGit };
/** One running host, and the two tokens a caller needs for it. Each host makes its own. */
type Up = { readonly host: Host; readonly port: number; readonly agentToken: string; readonly uiToken: string };

function world(): World {
  const home = tempDir("review-host-");
  return { home, repo: makeReviewedRepo(), git: slowGit(home) };
}

async function up(w: World): Promise<Up> {
  const host = startHost(w.home, { env: w.git.env });
  const api = await found(host);
  const attached = await signed(w.home, api.port, local.attach(named(api)));
  if (!attached.ok) throw new Error(`attach: ${attached.error.message}`);
  return { host, port: api.port, agentToken: api.agentToken, uiToken: attached.data.uiToken };
}

/** An agent route, called as the CLI calls it with no thread: a write is signed with the home's key. */
async function asAgent<T>(w: World, at: Up, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${at.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${at.agentToken}`, "content-type": "application/json", ...(body !== undefined && { "x-review-grant": localSignature(w.home, path, body) }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = (await res.json()) as Result<T>;
  if (!result.ok) throw new Error(`${method} ${path}: ${result.error.code}: ${result.error.message}`);
  return result.data;
}

/** A review of `feature` against `main` with two items, written through the agent routes. No session is started for it. */
async function seeded(w: World, at: Up): Promise<ReviewId> {
  const { review } = await asAgent<NewReviewResult>(w, at, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: w.repo.root });
  const { basis } = await asAgent<PullResult>(w, at, "GET", `/v1/agent/reviews/${review.id}/pull`);
  await asAgent<CommitResult>(w, at, "POST", `/v1/agent/reviews/${review.id}/commit`, {
    thread: null,
    basis,
    files: {
      "review.json": manifest(review.id, undefined, ["app-constants", "rename-helper"], { pr: PR }),
      "items/app-constants/item.json": itemJson(CONSTANTS),
      "items/rename-helper/item.json": itemJson(RENAME),
    },
  });
  return review.id;
}

/** A request from the window, with an operation ID in its header when one is given. */
async function ui<T>(at: Up, method: "GET" | "POST", path: string, body?: unknown, operation?: string): Promise<Sent<T>> {
  const res = await fetch(`http://127.0.0.1:${at.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${at.uiToken}`, "content-type": "application/json", ...(operation !== undefined && { "x-review-operation": operation }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}

const send = <T>(at: Up, write: Write) => ui<T>(at, "POST", write.path, write.body, write.operation);

function data<T>(sent: Sent<T>): T {
  if (!sent.result.ok) throw new Error(`${sent.status} ${sent.result.error.code}: ${sent.result.error.message}`);
  return sent.result.data;
}

const base = (id: ReviewId) => `/v1/ui/reviews/${id}`;
const actions = (id: ReviewId) => `${base(id)}/actions`;
const view = async (at: Up, id: ReviewId) => data(await ui<ReviewView>(at, "GET", base(id)));

/** Rows read straight from the home's database. It is read whether a host runs or not. */
function table(w: World, sql: string, ...values: string[]): Record<string, unknown>[] {
  const db = new DatabaseSync(dbFile(w.home), { readOnly: true });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const rowOf = (w: World, operation: string) => table(w, "SELECT kind, state, outcome_json, ended_at FROM client_operation WHERE client = 'desktop' AND operation = ?", operation)[0];
const approvals = (w: World, item: ItemId) => table(w, "SELECT json_extract(record_json, '$.approved') AS approved FROM review_decision WHERE scope = 'item' AND subject = ? ORDER BY seq", item);
const fileDecisions = (w: World) => table(w, "SELECT subject FROM review_decision WHERE scope = 'file' ORDER BY seq");
const receipts = (w: World) => table(w, "SELECT operation FROM request_operation ORDER BY created_at, operation").map((row) => row.operation);

/** The approval of an item as the window sends it, for what the item shows now. */
async function approval(at: Up, id: ReviewId, item: ItemId) {
  const row = (await view(at, id)).items.find((one) => one.id === item)!;
  return { kind: "approve", item, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), advance: true };
}

/** The request got no answer, and the host is gone. */
async function cutOff(w: World, at: Up, answer: Promise<string>): Promise<void> {
  at.host.child.kill("SIGKILL");
  expect(await ended(at.host)).toBe("SIGKILL");
  expect(await answer).toBe("cut off");
  await w.git.letGo();
}

/**
 * Sends a write that git holds back, waits until the table has its row and git is being waited on, and kills the host.
 * The write reads git before it writes, so it cannot have taken effect.
 */
async function killedDuring(w: World, at: Up, write: Write): Promise<void> {
  w.git.hold();
  const answer = send(at, write).then((sent) => `answered ${sent.status}`, () => "cut off");
  await until(() => rowOf(w, write.operation) !== undefined && w.git.held() > 0, "the write to wait on git", START_MS);
  await cutOff(w, at, answer);
}

/**
 * Sends a write and kills the host after the write's effect is committed and before its answer is recorded. `committed`
 * is the SQL that finds a row once the effect is there. Git is held back only for a call made after that, which is one
 * the write makes on its way to its answer.
 *
 * `reading` says whether the write asks git anything there. Some do. With "kept", the view that answers the write takes
 * the reading of git the write made, so git is asked nothing after the effect and cannot hold the host. A reading older
 * than a second and a half is made again, though. So git is first held back until the write's reading is that old, as
 * a slow repository would hold it, and the view then asks. The host must have shown no review before, or it would be
 * reading git by itself every few seconds and the view could take that reading.
 */
async function killedAfterEffect(w: World, at: Up, write: Write, committed: string, reading: "kept" | "made again"): Promise<void> {
  if (reading === "kept") w.git.hold();
  else w.git.holdOnce(committed);
  const answer = send(at, write).then((sent) => `answered ${sent.status}`, () => "cut off");
  if (reading === "kept") {
    await until(() => rowOf(w, write.operation) !== undefined && w.git.held() > 0, "the write to wait on git", START_MS);
    await new Promise((done) => setTimeout(done, READING_OLD_MS));
    w.git.holdOnce(committed);
  }
  await until(() => w.git.heldOnce() > 0, "git to be asked after the effect", START_MS);
  await cutOff(w, at, answer);
}

/** Kills a host that is doing nothing and starts the next one on the same home. */
async function replaced(w: World, at: Up): Promise<Up> {
  at.host.child.kill("SIGKILL");
  await ended(at.host);
  return up(w);
}

it.skipIf(!unix)("approves once when the host is killed before the approval took effect", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const write = { path: actions(id), body: await approval(at, id, ITEM), operation: "approve-before-effect" };

  // The approval reads git first, and git is held back, so nothing can be decided before the kill.
  await killedDuring(w, at, write);
  expect(rowOf(w, write.operation)).toEqual({ kind: "approve", state: "running", outcome_json: null, ended_at: null });
  expect(approvals(w, ITEM)).toEqual([]);

  // What Chromium sends again by itself goes to the port the host had, with the token of the host that died. The next
  // host has that port and a token of its own, so it turns the request away before anything runs, and the row stays.
  const died = at;
  at = await up(w);
  expect(at.port).toBe(died.port);
  expect(await send<ReviewView>({ ...at, uiToken: died.uiToken }, write)).toMatchObject({ status: 401, result: { ok: false, error: { code: "unauthorized" } } });
  expect(rowOf(w, write.operation)).toEqual({ kind: "approve", state: "running", outcome_json: null, ended_at: null });
  expect(approvals(w, ITEM)).toEqual([]);

  // The page has the new token once it has attached again, and sends the request with the ID it had. A row left
  // running never took effect, so this host runs it.
  const retried = await send<ReviewView>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried).justApproved?.item).toBe(ITEM);
  expect(data(retried).items.find((row) => row.id === ITEM)?.approval.state).toBe("approved");
  expect(approvals(w, ITEM)).toEqual([{ approved: 1 }]);
  expect(rowOf(w, write.operation)).toMatchObject({ state: "done" });

  // The same ID a third time is answered from the row, without the quick undo, which only the first answer offers.
  const third = await send<ReviewView>(at, write);
  expect(third.status).toBe(200);
  expect(data(third).justApproved).toBeUndefined();
  expect(data(third).items.find((row) => row.id === ITEM)?.approval.state).toBe("approved");
  expect(approvals(w, ITEM)).toEqual([{ approved: 1 }]);
}, 60_000);

it.skipIf(!unix)("answers an approval from the review as it is when the host is killed after the approval took effect", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const write = { path: actions(id), body: await approval(at, id, ITEM), operation: "approve-after-effect" };

  // The approval goes to a host that has shown no review, so only the approval asks git there.
  at = await replaced(w, at);
  await killedAfterEffect(w, at, write, `SELECT 1 FROM client_operation WHERE operation = '${write.operation}' AND state = 'applied'`, "kept");
  expect(rowOf(w, write.operation)).toEqual({ kind: "approve", state: "applied", outcome_json: null, ended_at: null });
  expect(approvals(w, ITEM)).toEqual([{ approved: 1 }]);

  // Nothing runs. A second run would be refused, since what the request expected is behind by now.
  at = await up(w);
  const retried = await send<ReviewView>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried).items.find((row) => row.id === ITEM)?.approval.state).toBe("approved");
  expect(approvals(w, ITEM)).toEqual([{ approved: 1 }]);
  expect(rowOf(w, write.operation)).toMatchObject({ kind: "approve", state: "done", outcome_json: '{"ok":true}' });
  expect(rowOf(w, write.operation)!.ended_at).not.toBeNull();

  expect((await send<ReviewView>(at, write)).status).toBe(200);
  expect(approvals(w, ITEM)).toEqual([{ approved: 1 }]);
}, 60_000);

it.skipIf(!unix)("saves a file's approval once when the host is killed in the middle of it", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const file = (await view(at, id)).files.find((one) => one.path === "src/app.ts")!;
  const write = { path: `${base(id)}/workspace`, body: { kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: [] }, operation: "mark-file-killed" };

  await killedDuring(w, at, write);
  expect(rowOf(w, write.operation)).toEqual({ kind: "file", state: "running", outcome_json: null, ended_at: null });
  expect(fileDecisions(w)).toEqual([]);

  at = await up(w);
  const retried = await send<WorkspaceMark>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried)).toMatchObject({ kind: "file", path: file.path, fingerprint: file.fingerprint });
  expect((data(retried).value as number[]).length).toBeGreaterThan(0);
  expect(fileDecisions(w)).toEqual([{ subject: file.path }]);
  expect(rowOf(w, write.operation)).toMatchObject({ state: "done" });

  // A second run would be refused, since the file is no longer as `previous` says.
  expect(await send<WorkspaceMark>(at, write)).toEqual(retried);
  expect(fileDecisions(w)).toEqual([{ subject: file.path }]);
  expect(data(await ui<WorkspaceMark[]>(at, "GET", `${base(id)}/workspace`))).toEqual([data(retried)]);
}, 60_000);

it.skipIf(!unix)("refuses a plain write for good when the host is killed in the middle of it, and makes it under a new ID", async () => {
  const w = world();
  git(w.repo.root, "branch", "trunk", "main");
  let at = await up(w);
  const id = await seeded(w, at);
  const refs = () => table(w, "SELECT base, tip FROM review WHERE id = ?", id);
  const write = { path: actions(id), body: { kind: "set_refs", base: "trunk", tip: "feature" }, operation: "set-refs-killed" };

  // Setting the refs reads git before it writes.
  await killedDuring(w, at, write);
  expect(rowOf(w, write.operation)).toEqual({ kind: "set_refs", state: "running", outcome_json: null, ended_at: null });
  expect(refs()).toEqual([{ base: "main", tip: "feature" }]);

  // Nobody can say whether a plain write was made, so it is never run again.
  at = await up(w);
  const refused = await send<ReviewView>(at, write);
  expect(refused).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(STOPPED) } } });
  expect(rowOf(w, write.operation)).toMatchObject({ kind: "set_refs", state: "interrupted" });
  expect(JSON.parse(String(rowOf(w, write.operation)!.outcome_json))).toEqual(refused.result);
  expect(refs()).toEqual([{ base: "main", tip: "feature" }]);
  expect(await send<ReviewView>(at, write)).toEqual(refused);
  expect(refs()).toEqual([{ base: "main", tip: "feature" }]);

  const made = await send<ReviewView>(at, { ...write, operation: "set-refs-again" });
  expect(made.status, JSON.stringify(made.result)).toBe(200);
  expect(data(made).review.base).toBe("trunk");
  expect(refs()).toEqual([{ base: "trunk", tip: "feature" }]);
  expect(rowOf(w, write.operation)).toMatchObject({ state: "interrupted" });
}, 60_000);

it.skipIf(!unix)("answers a plain action from the review as it is when the host is killed after the action was made", async () => {
  const w = world();
  git(w.repo.root, "branch", "trunk", "main");
  let at = await up(w);
  const id = await seeded(w, at);
  const refs = () => table(w, "SELECT base, tip FROM review WHERE id = ?", id);
  const write = { path: actions(id), body: { kind: "set_refs", base: "trunk", tip: "feature" }, operation: "set-refs-written" };

  // New refs are read from git afresh for the answer, so git is asked after the write.
  await killedAfterEffect(w, at, write, "SELECT 1 FROM review WHERE base = 'trunk'", "made again");
  // An action marks its row as soon as it is made, before the view that answers it is read. So the row says the refs
  // were set. Only a host killed between the write and that mark leaves the row running, as in the test before this one.
  expect(rowOf(w, write.operation)).toEqual({ kind: "set_refs", state: "applied", outcome_json: null, ended_at: null });
  expect(refs()).toEqual([{ base: "trunk", tip: "feature" }]);

  // Nothing runs. The answer is the review as it is.
  at = await up(w);
  const retried = await send<ReviewView>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried).review.base).toBe("trunk");
  expect(rowOf(w, write.operation)).toMatchObject({ kind: "set_refs", state: "done", outcome_json: '{"ok":true}' });
  expect((await send<ReviewView>(at, write)).status).toBe(200);
  expect(refs()).toEqual([{ base: "trunk", tip: "feature" }]);
}, 60_000);

/** A request on an item that waits to be sent, and the withdrawal of its one part. Neither starts a session. */
async function withdrawal(at: Up, id: ReviewId, operation: string) {
  expect(data(await ui(at, "POST", `${base(id)}/chains`, { about: { kind: "item", item: ITEM }, text: WORDS }))).toEqual({ chain: 1 });
  const shown = await view(at, id);
  const part = shown.itemChains[0]!.parts!.find((one) => one.state !== "superseded")!;
  // The body names no operation, so the receipt is kept under the header's.
  return { part, write: { path: actions(id), body: { kind: "part", action: "withdraw", key: part.key, expected: part.expected, comparison: shown.requestBasis }, operation } };
}

type Part = { readonly key: string; readonly version: number };
/** The receipts, the part as it stands, and each time it was withdrawn. */
const standing = (w: World, part: Part) => [
  receipts(w),
  table(w, "SELECT state, version FROM request_part WHERE key = ?", part.key),
  table(w, "SELECT version FROM part_event WHERE key = ? AND action = 'withdraw'", part.key),
];
const withdrawnOnce = (write: Write, part: Part) => [[write.operation], [{ state: "withdrawn", version: part.version + 1 }], [{ version: part.version + 1 }]];

it.skipIf(!unix)("withdraws a request's part once when the host is killed before the withdrawal was written", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const { part, write } = await withdrawal(at, id, "part-before-receipt");

  // A part's action reads git before it writes.
  await killedDuring(w, at, write);
  expect(rowOf(w, write.operation)).toEqual({ kind: "part", state: "running", outcome_json: null, ended_at: null });
  expect(standing(w, part)).toEqual([[], [{ state: "open", version: part.version }], []]);

  at = await up(w);
  const retried = await send<ReviewView>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried).itemChains[0]!.parts!.map((one) => one.state)).toEqual(["withdrawn"]);
  expect(standing(w, part)).toEqual(withdrawnOnce(write, part));
  expect(rowOf(w, write.operation)).toMatchObject({ state: "done" });

  expect((await send<ReviewView>(at, write)).status).toBe(200);
  expect(standing(w, part)).toEqual(withdrawnOnce(write, part));
}, 60_000);

it.skipIf(!unix)("withdraws a request's part once when the host is killed after the withdrawal and its receipt were written", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const { part, write } = await withdrawal(at, id, "part-after-receipt");

  at = await replaced(w, at);
  await killedAfterEffect(w, at, write, `SELECT 1 FROM request_operation WHERE operation = '${write.operation}'`, "kept");
  // The receipt and the withdrawal landed together, and the action then marked its row, before the view was read.
  expect(rowOf(w, write.operation)).toEqual({ kind: "part", state: "applied", outcome_json: null, ended_at: null });
  expect(standing(w, part)).toEqual(withdrawnOnce(write, part));

  // The next host runs nothing and answers the review as it is. Had the host died before the mark, the row would say
  // running, the action would run again, and the receipt would answer.
  at = await up(w);
  const retried = await send<ReviewView>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried).itemChains[0]!.parts!.map((one) => one.state)).toEqual(["withdrawn"]);
  expect(standing(w, part)).toEqual(withdrawnOnce(write, part));
  expect(rowOf(w, write.operation)).toMatchObject({ state: "done" });
}, 60_000);

it.skipIf(!unix)("adds a request to a conversation once when the host is killed after the request and its receipt were written", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  // A request that is not sent now waits for the user's Send, so it starts no session.
  const write = { path: `${base(id)}/conversation`, body: { text: WORDS, access: "change", about: { kind: "item", item: ITEM } }, operation: "converse-after-receipt" };
  const requests = () => table(w, "SELECT chain_n, seq, kind, text FROM chain_entry ORDER BY chain_n, seq");

  // The commit a request was written against is read from git once the request is stored.
  await killedAfterEffect(w, at, write, `SELECT 1 FROM request_operation WHERE operation = '${write.operation}'`, "made again");
  expect(rowOf(w, write.operation)).toEqual({ kind: null, state: "running", outcome_json: null, ended_at: null });
  expect([receipts(w), requests()]).toEqual([[write.operation], [{ chain_n: 1, seq: 1, kind: "request", text: WORDS }]]);

  // The next host runs the handler again, and the receipt answers with what the first would have said.
  at = await up(w);
  const retried = await send<Said>(at, write);
  expect(retried.status, JSON.stringify(retried.result)).toBe(200);
  expect(data(retried)).toMatchObject({ chain: 1, route: { kind: "change" }, receipt: { operation: write.operation, entries: [{ chain: 1, seq: 1 }] } });
  expect([receipts(w), requests()]).toEqual([[write.operation], [{ chain_n: 1, seq: 1, kind: "request", text: WORDS }]]);
  expect(rowOf(w, write.operation)).toMatchObject({ state: "done" });
  expect(await send<Said>(at, write)).toEqual(retried);
  expect((await view(at, id)).itemChains.map((chain) => chain.entries.map((entry) => entry.text))).toEqual([[WORDS]]);
}, 60_000);

it.skipIf(!unix)("keeps a question, and starts no session for it by itself, when the host is killed after the question was answered and before its session started", async () => {
  const w = world();
  let at = await up(w);
  const id = await seeded(w, at);
  const question = "Why is this a constant?";
  const write = { path: `${base(id)}/conversation`, body: { text: question, access: "read-only", about: { kind: "item", item: ITEM } }, operation: "question-before-session" };
  const asked = () => table(w, "SELECT e.kind, e.text, e.sent_at, e.send_error, c.ask_thread_id, c.ask_start_error FROM chain_entry e JOIN chain c ON c.review_id = e.review_id AND c.n = e.chain_n ORDER BY e.chain_n, e.seq");
  const waiting = { kind: "ask", text: question, sent_at: null, send_error: null, ask_thread_id: null };

  // The question is answered from its receipt as soon as it is stored. Its delivery then reads git afresh before it
  // starts a session, and every git call made once the receipt is there is held back. So the host has answered and
  // cannot have started a session when it is killed.
  w.git.holdOnce(`SELECT 1 FROM request_operation WHERE operation = '${write.operation}'`);
  const first = await send<Said>(at, write);
  expect(first.status, JSON.stringify(first.result)).toBe(200);
  expect(data(first)).toMatchObject({ chain: 1, receipt: { operation: write.operation, entries: [{ chain: 1, seq: 1 }] } });
  await until(() => w.git.heldOnce() > 0, "the question's delivery to ask git", START_MS);
  at.host.child.kill("SIGKILL");
  expect(await ended(at.host)).toBe("SIGKILL");
  await w.git.letGo();
  expect(rowOf(w, write.operation)).toMatchObject({ kind: null, state: "done" });
  expect(asked()).toEqual([{ ...waiting, ask_start_error: null }]);

  // The next host cannot tell a start that was never asked for from one it never heard back from, and it sends nothing
  // twice by itself. It starts no session, and the question reads as not sent, with a note that says where to look.
  at = await up(w);
  const note = "revdoc closed before it could confirm the session started. Check Work before retrying.";
  expect(asked()).toEqual([{ ...waiting, ask_start_error: note }]);
  expect((await view(at, id)).itemChains.map((chain) => [chain.entries.map((entry) => entry.text), chain.ask?.status])).toEqual([[[question], { kind: "unsent", error: note }]]);

  // The request made again with its ID is answered as the first was, and asks nothing more.
  expect(await send<Said>(at, write)).toEqual(first);
  expect(asked()).toEqual([{ ...waiting, ask_start_error: note }]);
  expect(receipts(w)).toEqual([write.operation]);
}, 60_000);
