import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createT3Bridge, resolveT3Cli, safeTitle } from "../src/core/bridge/t3";
import type { ThreadId } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

const CLI = fileURLToPath(new URL(process.platform === "win32" ? "./fake-t3/t3.cmd" : "./fake-t3/t3", import.meta.url));

let statePath: string;
let folder: string;
const state = () => JSON.parse(readFileSync(statePath, "utf8")) as { threads: Record<string, Record<string, unknown>>; started: Record<string, unknown>[]; sent: unknown[] };
const setState = (patch: Record<string, unknown>) => writeFileSync(statePath, JSON.stringify({ ...state(), ...patch }));

beforeEach(() => {
  folder = tempDir("review-bridge-");
  statePath = join(folder, "t3-state.json");
  writeFileSync(statePath, JSON.stringify({ threads: {}, started: [], sent: [] }));
  process.env.REVIEW_FAKE_T3_STATE = statePath;
});
afterAll(disposeTemps);

describe("the T3 bridge", () => {
  it("starts a thread in the folder it is given, with the message on stdin", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    const message = '[review] review r_8f2k3a · thread 1 · item a\nMake "it" 100% better & safer\n\nHandle with the use-review skill.';
    const result = await bridge.start({ cwd: folder, title: 'Colours: "named" for their job & more', message, worktree: null });
    expect(result.kind).toBe("started");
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

  it("reads a thread's state and messages, and tells a missing thread from a failure", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    const started = await bridge.start({ cwd: folder, title: "T", message: "first", worktree: { base: "main", branch: "review/x-1" } });
    if (started.kind !== "started") throw new Error("the fake didn't start");
    const sent = await bridge.send(started.thread, "a follow-up\nover two lines");
    expect(sent).toEqual({ kind: "sent" });
    const found = await bridge.snapshot(started.thread, { messages: 5 });
    expect(found.kind).toBe("found");
    if (found.kind !== "found") return;
    expect(found.snapshot.thread).toMatchObject({ threadId: started.thread, status: "completed", activeRunId: null, latestRunId: null, pendingRequestCount: 0, branch: "review/x-1" });
    expect(found.snapshot.thread.worktreePath).not.toBeNull();
    expect(found.snapshot.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "first"],
      ["user", "a follow-up\nover two lines"],
    ]);

    const s = state();
    s.threads[started.thread]!.missing = true;
    writeFileSync(statePath, JSON.stringify(s));
    expect(await bridge.snapshot(started.thread, { messages: 1 })).toEqual({ kind: "missing" });
    setState({ fail: true });
    expect(await bridge.snapshot(started.thread, { messages: 1 })).toEqual({ kind: "failed", error: "fake t3 failure: the server is not responding" });
    expect(await bridge.send(started.thread, "x")).toEqual({ kind: "failed", error: "fake t3 failure: the server is not responding" });
  });

  it("refuses an id that isn't a thread's before any command runs", async () => {
    const bridge = createT3Bridge({ cli: CLI });
    expect(await bridge.send('x" & calc' as ThreadId, "m")).toEqual({ kind: "failed", error: expect.stringContaining("is not a T3 thread id") });
    expect(state().sent).toEqual([]);
  });

  it("keeps only plain characters in a title, and finds the CLI from the environment", () => {
    expect(safeTitle('a "quoted" %PATH% & | title')).toBe("a quoted PATH title");
    expect(safeTitle("§±")).toBeNull();
    expect(safeTitle("x".repeat(200))).toHaveLength(80);
    expect(resolveT3Cli({ REVIEW_T3_CLI: "C:\\x\\t3.cmd", T3CODE_CLI_PATH: "C:\\y\\t3.cmd" }, "win32")).toBe("C:\\x\\t3.cmd");
    expect(resolveT3Cli({ T3CODE_CLI_PATH: "C:\\y\\t3.cmd" }, "win32")).toBe("C:\\y\\t3.cmd");
    expect(resolveT3Cli({ USERPROFILE: "C:\\Users\\rob" }, "win32")).toBe("C:\\Users\\rob\\.t3\\bin\\t3.cmd");
    expect(resolveT3Cli({ HOME: "/home/rob" }, "linux")).toBe("/home/rob/.t3/bin/t3");
  });
});
