import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createT3Bridge, resolveT3Cli, safeTitle } from "../src/core/bridge/t3";
import type { AgentBridge, ThreadId } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

const CLI = fileURLToPath(new URL(process.platform === "win32" ? "./fake-t3/t3.cmd" : "./fake-t3/t3", import.meta.url));
/** The id the fake gives the first thread it starts. */
const FIRST = "5a000000-0000-4000-8000-000000000001" as ThreadId;

let statePath: string;
let folder: string;
const state = () => JSON.parse(readFileSync(statePath, "utf8")) as { started: Record<string, unknown>[]; threads: Record<string, Record<string, unknown>>; sent?: { thread: string; message: string }[] };
const setState = (patch: Record<string, unknown>) => writeFileSync(statePath, JSON.stringify({ ...state(), ...patch }));
/** Changes fields of the first thread, as T3 does when its run moves. */
const setFirst = (patch: Record<string, unknown>) => setState({ threads: { ...state().threads, [FIRST]: { ...state().threads[FIRST], ...patch } } });
const FIRST_LINK = "https://app.t3.codes/threads/fake/5a000000-0000-4000-8000-000000000001";
const run = (ordinal: number) => `run:${FIRST}:ordinal:${ordinal}`;
/** The link a `thread show` gives, or null when it gives none or fails. */
const linkOf = async (bridge: AgentBridge, thread: ThreadId) => (await bridge.show(thread))?.link ?? null;

beforeEach(() => {
  folder = tempDir("review-bridge-");
  statePath = join(folder, "t3-state.json");
  writeFileSync(statePath, JSON.stringify({ threads: {}, started: [] }));
  process.env.REVIEW_FAKE_T3_STATE = statePath;
});
afterAll(disposeTemps);

describe("the T3 bridge", () => {
  it("starts a thread in the folder it is given, with the message on stdin", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    const message = '[review] review r_8f2k3a · thread 1 · item a\nMake "it" 100% better & safer\n\nHandle with the use-review skill.';
    const result = await bridge.start({ cwd: folder, title: 'Colours: "named" for their job & more', message, worktree: null });
    expect(result).toEqual({ kind: "started", thread: "5a000000-0000-4000-8000-000000000001" });
    const [started] = state().started;
    expect(started?.message).toBe(message);
    expect(started?.title).toBe("Colours named for their job more");
    expect(String(started?.cwd).toLowerCase()).toBe(folder.toLowerCase());
    expect(started?.worktree).toBeNull();
  });

  it("asks for a worktree by base and branch, and refuses a ref that isn't a name", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    const result = await bridge.start({ cwd: folder, title: "T", message: "m", worktree: { base: "ui/refresh", branch: "review/r_8f2k3a/ds-card-2" } });
    expect(result.kind).toBe("started");
    expect(state().started[0]?.worktree).toEqual({ base: "ui/refresh", branch: "review/r_8f2k3a/ds-card-2" });
    const refused = await bridge.start({ cwd: folder, title: "T", message: "m", worktree: { base: 'main" & calc', branch: "x" } });
    expect(refused).toEqual({ kind: "failed", error: expect.stringContaining("not a ref name") });
    expect(state().started).toHaveLength(1);
  });

  it("reports why a start failed", async () => {
    setState({ projects: [join(folder, "elsewhere")] });
    const result = await createT3Bridge({ cli: CLI }).start({ cwd: folder, title: "T", message: "m", worktree: null });
    expect(result).toEqual({ kind: "failed", error: expect.stringContaining("No T3 Code project matches") });
  });

  it("says where a thread's page is in T3", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    expect(await linkOf(bridge, FIRST)).toBe("https://app.t3.codes/threads/fake/5a000000-0000-4000-8000-000000000001");
  });

  it("starts a thread while show prints something other than JSON, and gives it no link", async () => {
    setState({ garble: ["show"] });
    const bridge = createT3Bridge({ cli: CLI });
    expect(await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null })).toEqual({ kind: "started", thread: FIRST });
    expect(await linkOf(bridge, FIRST)).toBeNull();
  });

  it("gives no link when T3 fails, or names one that is empty or isn't a web address", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    setState({ fail: ["show"] });
    expect(await linkOf(bridge, FIRST)).toBeNull();
    setState({ fail: false, threads: { [FIRST]: { link: "" } } });
    expect(await linkOf(bridge, FIRST)).toBeNull();
    setState({ threads: { [FIRST]: { link: "t3code://threads/1" } } });
    expect(await linkOf(bridge, FIRST)).toBeNull();
    setState({ threads: { [FIRST]: { link: "javascript:alert(1)" } } });
    expect(await linkOf(bridge, FIRST)).toBeNull();
    setState({ threads: { [FIRST]: { link: "http://localhost:3773/threads/1" } } });
    expect(await linkOf(bridge, FIRST)).toBe("http://localhost:3773/threads/1");
    setState({ threads: { [FIRST]: {} } });
    expect(await linkOf(bridge, FIRST)).toBe("https://app.t3.codes/threads/fake/5a000000-0000-4000-8000-000000000001");
  });

  it("reads the worktree a thread runs in from the same show, in both readings, and none from a field T3 reshaped", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    expect(await bridge.show(FIRST)).toEqual({ link: FIRST_LINK, worktreePath: null });
    setFirst({ worktreePath: "C:\\Users\\user\\.t3\\worktrees\\repo\\t3-1" });
    expect(await bridge.show(FIRST)).toEqual({ link: FIRST_LINK, worktreePath: "C:\\Users\\user\\.t3\\worktrees\\repo\\t3-1" });
    expect(await bridge.status(FIRST)).toMatchObject({ kind: "ok", status: { link: FIRST_LINK, worktreePath: "C:\\Users\\user\\.t3\\worktrees\\repo\\t3-1" } });
    setFirst({ worktreePath: 7 });
    expect(await bridge.show(FIRST)).toEqual({ link: FIRST_LINK, worktreePath: null });
    expect(await bridge.status(FIRST)).toMatchObject({ kind: "ok", status: { link: FIRST_LINK, worktreePath: null } });
  });

  it("asks T3 nothing about an id that isn't a thread id", async () => {
    // The fake would answer for this id, so a null shows the bridge never ran the command.
    setState({ threads: { "not-a-thread": {} } });
    expect(await linkOf(createT3Bridge({ cli: CLI }), "not-a-thread" as ThreadId)).toBeNull();
  });

  it("sends a thread one more message on stdin, says why a send failed, and says when T3 no longer has the thread", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    const message = '[review] review r_8f2k3a · thread 1 · settled\nThe user settled this "review" & it is 100% done.\n\nHandle with the use-review skill.';
    expect(await bridge.send(FIRST, message)).toEqual({ kind: "sent" });
    expect(state().sent).toEqual([{ thread: FIRST, message }]);

    setState({ fail: ["send"] });
    expect(await bridge.send(FIRST, "Again.")).toEqual({ kind: "failed", error: "fake t3 failure: the server is not responding" });
    setState({ fail: false });
    const gone = "5a000000-0000-4000-8000-000000000009" as ThreadId;
    expect(await bridge.send(gone, "Anyone?")).toEqual({ kind: "gone", error: "Thread 5a000000-0000-4000-8000-000000000009 was not found." });
    // The fake would take a message for this id, so the failure shows the bridge never ran the command.
    setState({ threads: { ...state().threads, "not-a-thread": {} } });
    expect(await bridge.send("not-a-thread" as ThreadId, "Anyone?")).toEqual({ kind: "failed", error: '"not-a-thread" is not a T3 thread id' });
    expect(state().sent).toEqual([{ thread: FIRST, message }]);
  });

  it("reads a thread's status as its run moves: just started, queued behind it, idle, and started again by a send", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    // A start leaves run 1 preparing, with both ids set.
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "preparing", activeRunId: run(1), latestRunId: run(1), pending: 0, link: FIRST_LINK, worktreePath: null } });
    setFirst({ status: "running" });
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "running", activeRunId: run(1), latestRunId: run(1), pending: 0, link: FIRST_LINK, worktreePath: null } });
    // A send to a busy thread queues a run: the latest id moves and the active one stays.
    expect(await bridge.send(FIRST, "More.")).toEqual({ kind: "sent" });
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "running", activeRunId: run(1), latestRunId: run(2), pending: 0, link: FIRST_LINK, worktreePath: null } });
    // No active run is an idle thread, whatever word T3 has for how the last run ended.
    setFirst({ status: "interrupted", activeRunId: null, pendingRequestCount: 2 });
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "interrupted", activeRunId: null, latestRunId: run(2), pending: 2, link: FIRST_LINK, worktreePath: null } });
    // A send to an idle thread starts the next run at once.
    expect(await bridge.send(FIRST, "Again.")).toEqual({ kind: "sent" });
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "running", activeRunId: run(3), latestRunId: run(3), pending: 2, link: FIRST_LINK, worktreePath: null } });
    // A link the window couldn't follow is no link, and the rest of the reading stands.
    setFirst({ link: "t3code://threads/1" });
    expect(await bridge.status(FIRST)).toEqual({ kind: "ok", status: { status: "running", activeRunId: run(3), latestRunId: run(3), pending: 2, link: null, worktreePath: null } });
    setFirst({ pendingBackgroundTasks: [{ type: "shell" }, { type: "agent" }] });
    expect(await bridge.status(FIRST)).toMatchObject({ kind: "ok", status: { background: 2 } });
    // Reading the status leaves a link to be read as before.
    setFirst({ link: FIRST_LINK });
    expect(await linkOf(bridge, FIRST)).toBe(FIRST_LINK);
  });

  it("says a thread T3 no longer has is gone, and that T3 is unreachable when a show fails, hangs or is garbled", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    await bridge.start({ cwd: folder, title: "T", message: "m", worktree: null });
    expect(await bridge.status("5a000000-0000-4000-8000-000000000009" as ThreadId)).toEqual({ kind: "gone" });
    setState({ fail: ["show"] });
    expect(await bridge.status(FIRST)).toEqual({ kind: "unreachable", error: "fake t3 failure: the server is not responding" });
    setState({ fail: false, garble: ["show"] });
    expect(await bridge.status(FIRST)).toEqual({ kind: "unreachable", error: "t3 thread show printed something other than JSON: A newer t3 is out.\n" });
    // A show that never answers is given up on after the status limit, which is shorter than a send's. Only this call
    // gets a limit of 1 s, so a slow machine fails none of the calls that should answer.
    setState({ garble: [], hold: ["show"] });
    expect(await createT3Bridge({ cli: CLI, statusTimeoutMs: 1000 }).status(FIRST)).toEqual({ kind: "unreachable", error: "t3 did not answer within 1 s" });
    setState({ hold: [] });
    // A show whose active run is neither a run id nor null has changed shape, and says nothing of the run.
    setFirst({ activeRunId: 7 });
    expect(await bridge.status(FIRST)).toEqual({ kind: "unreachable", error: expect.stringMatching(/^t3 thread show changed shape: thread\.activeRunId /) });
    // The fake would answer for this id, so the answer shows the bridge never ran the command.
    setState({ threads: { ...state().threads, "not-a-thread": {} } });
    expect(await bridge.status("not-a-thread" as ThreadId)).toEqual({ kind: "unreachable", error: '"not-a-thread" is not a T3 thread id' });
  });

  it("keeps only plain characters in a title, and finds the CLI from the environment", () => {
    expect(safeTitle('a "quoted" %PATH% & | title')).toBe("a quoted PATH title");
    expect(safeTitle("§±")).toBeNull();
    expect(safeTitle("x".repeat(200))).toHaveLength(80);
    expect(resolveT3Cli({ REVIEW_T3_CLI: "C:\\x\\t3.cmd", T3CODE_CLI_PATH: "C:\\y\\t3.cmd" }, "win32")).toBe("C:\\x\\t3.cmd");
    expect(resolveT3Cli({ T3CODE_CLI_PATH: "C:\\y\\t3.cmd" }, "win32")).toBe("C:\\y\\t3.cmd");
    expect(resolveT3Cli({ USERPROFILE: "C:\\Users\\user" }, "win32")).toBe("C:\\Users\\user\\.t3\\bin\\t3.cmd");
    expect(resolveT3Cli({ HOME: "/home/user" }, "linux")).toBe("/home/user/.t3/bin/t3");
  });
});
