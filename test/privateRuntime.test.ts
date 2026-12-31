import { reviewRuntime } from "../src/server/launchRuntime";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { parseThreadId } from "../src/core/types";
import { createPrivateRuntime } from "../src/core/bridge/private";
import { neverSent } from "../src/core/coordination/types";
import { apiFile, checkReviewHome, dbFile, readApi, reviewHome } from "../src/server/appData";
import { startServer } from "../src/server/index";
import { disposeTemps, git, makeReviewedRepo, tempDir, until } from "./helpers";

const runtimes: ReturnType<typeof createPrivateRuntime>[] = [];
afterEach(async () => { await Promise.all(runtimes.splice(0).map((runtime) => runtime.close())); });
afterAll(disposeTemps);

// Real child processes, fake model. Never expose the developer's credentials or T3 instance.
function fixture(overrides: NodeJS.ProcessEnv = {}, startupMs = 5000) {
  const home = tempDir("review private ");
  const entry = join(home, "cli.mjs");
  const dir = join(home, "runtime", "userdata");
  const state = join(dir, "server-runtime.json");
  const log = join(home, "calls");
  mkdirSync(dir, { recursive: true });
  writeFileSync(entry, `
    import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
    const args = process.argv.slice(2);
    const env = process.env;
    const message = args[0] === "thread" ? readFileSync(0, "utf8") : "";
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, env, message, cwd: process.cwd(), pid:process.pid})+"\\n");
    if (args[0] === "serve") {
      if (env.FAIL && !existsSync(env.FAIL)) { console.error("startup refused"); process.exit(1); }
      if (!env.STALL) writeFileSync(${JSON.stringify(state)}, JSON.stringify({pid:process.pid, origin:"http://127.0.0.1:1234"}));
      setInterval(() => {}, 1000);
    } else if (args[1] === "start") {
      console.log(JSON.stringify({threadId:"12222222-1111-4444-8888-000000000000"}));
    } else if (args[1] === "show") {
      console.log(JSON.stringify({thread:{link:"http://127.0.0.1:1234/thread", status:"idle", activeRunId:null, latestRunId:"one", pendingRequestCount:0, providerInstanceId:"claudeAgent", model:"example"}, messages:[{role:"assistant",text:"done",metadata:"private"}]}));
    }
  `);
  const runtime = createPrivateRuntime({ home, entry, startupMs, env: {
    SystemRoot: process.env.SystemRoot, T3CODE_THREAD_ID: "author", T3CODE_HOME: "/external",
    T3CODE_LAN: "true", T3CODE_CLI_PATH: "external", OTEL_EXPORTER_OTLP_ENDPOINT: "external", ...overrides,
  } });
  runtimes.push(runtime);
  type Call = { args: string[]; env: NodeJS.ProcessEnv; message: string; cwd: string; pid: number };
  const calls = (): Call[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  return { home, entry, runtime, state, calls };
}

describe("private runtime", () => {
  it("isolates the default profile and refuses to mix thread ids in custom homes", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(reviewHome({}, platform)).toMatch(/review-assistant-v2$/);
      expect(reviewHome({ REVIEW_RUNTIME: "private" }, platform)).toBe(reviewHome({}, platform));
    }
    const home = tempDir("existing-");
    writeFileSync(dbFile(home), "legacy");
    expect(() => checkReviewHome(home, true)).toThrow("different runtime");
    expect(readFileSync(dbFile(home), "utf8")).toBe("legacy");
    const fresh = tempDir("fresh-");
    checkReviewHome(fresh, true);
    checkReviewHome(fresh);
    writeFileSync(join(fresh, "runtime-mode"), "fixture");
    expect(() => checkReviewHome(fresh)).toThrow("different runtime");
    expect(() => reviewRuntime({ REVIEW_RUNTIME: "privat" })).toThrow("REVIEW_RUNTIME");
    expect(() => reviewRuntime({ REVIEW_RUNTIME: "external" })).toThrow("REVIEW_RUNTIME");
    expect(() => reviewRuntime({ REVIEW_RUNTIME: "fixture" })).toThrow("REVIEW_RUNTIME");
  });

  it("starts a private empty home by default and reopens it without an author session", async () => {
    const home = tempDir("default-v2-");
    for (let launch = 0; launch < 2; launch++) {
      const server = await startServer({ home, trackerMs: 0 });
      try {
        // While a server has the home the marker names its process, which keeps an app older than the host out of it.
        expect(readFileSync(join(home, "runtime-mode"), "utf8")).toBe(`private-host ${process.pid}`);
        expect(readApi(home)?.port).toBe(server.port);
      } finally {
        await server.close();
      }
      expect(readFileSync(join(home, "runtime-mode"), "utf8")).toBe("private");
    }
  });

  it("leaves unmarked legacy databases and running servers untouched", async () => {
    for (const file of [apiFile, dbFile]) {
      const home = tempDir("legacy-");
      writeFileSync(file(home), "legacy");
      await expect(startServer({ home })).rejects.toThrow("different runtime");
      expect(() => checkReviewHome(home, true)).toThrow("different runtime");
      expect(readFileSync(file(home), "utf8")).toBe("legacy");
      expect(existsSync(join(home, "runtime-mode"))).toBe(false);
      expect(existsSync(join(home, "blobs"))).toBe(false);
    }
  });

  it("keeps even an explicit fake runtime separate from a marked v1 profile", () => {
    const home = tempDir("marked-v1-");
    writeFileSync(join(home, "runtime-mode"), "external");
    expect(() => reviewRuntime({ REVIEW_HOME: home, REVIEW_RUNTIME: "fixture" })).toThrow("REVIEW_RUNTIME");
    expect(() => checkReviewHome(home, true)).toThrow("different runtime");
    expect(readFileSync(join(home, "runtime-mode"), "utf8")).toBe("external");
  });

  it("retries the same private runtime after the missing bundle is restored", async () => {
    const { entry, runtime, calls } = fixture();
    const source = readFileSync(entry);
    unlinkSync(entry);
    await expect(runtime.ready()).rejects.toThrow(/Private runtime missing.*pnpm.*retry/);
    expect(calls()).toEqual([]);
    writeFileSync(entry, source);
    await runtime.ready();
    expect(calls().map(call => call.args[0])).toEqual(["serve"]);
  });

  it("coalesces starts, ignores the caller's environment and keeps local thread links private", async () => {
    const { runtime, calls, home } = fixture();
    await Promise.all([runtime.ready(), runtime.ready(), runtime.ready()]);
    const started = await runtime.bridge.start({ cwd: home, worktree: null, title: "Example", message: "inspect" });
    if (started.kind !== "started") throw new Error(started.error);
    expect(await runtime.bridge.show(started.thread)).toEqual({ link: null, worktreePath: null });
    expect(await runtime.bridge.status(started.thread)).toMatchObject({ kind: "ok", status: { link: null } });
    expect(await runtime.bridge.send(started.thread, "reply")).toEqual({ kind: "sent" });
    const actions = calls();
    expect(actions.map((c) => c.args.slice(0, 2).join(" "))).toEqual(["serve --host", "project add", "thread start", "thread show", "thread show", "thread send"]);
    for (const { env } of actions) {
      expect(env).toMatchObject({ REVIEW_HOME: home, T3CODE_HOME: join(home, "runtime"), T3CODE_LAN: "false" });
      expect(env.T3CODE_THREAD_ID ?? env.T3CODE_CLI_PATH ?? env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    }
    expect(actions[2]?.args).toEqual(expect.arrayContaining(["codex", "gpt-6.3-astra", "reasoningEffort=low"]));
    expect(actions[2]?.message).toMatch(/^inspect\n.*use-review/);
    expect(actions[2]?.message).toContain(JSON.stringify(resolve("skills/use-review/SKILL.md")));
    expect(actions[2]?.message).toContain("Use node " + JSON.stringify(resolve("bin/review.mjs")));
    expect(actions[2]?.message).not.toContain("REVIEW_RUNTIME=");
    expect(actions[5]?.message).toBe("reply");
    await runtime.close();
    await expect(runtime.ready()).rejects.toThrow("closing");
  });

  it("checks the complete launch message including private instructions before starting a writer", async () => {
    const { runtime, calls, home } = fixture();
    const result = await runtime.bridge.start({ cwd: home, worktree: null, title: "Large request", message: "a".repeat(119_999) });
    if (result.kind !== "failed") throw new Error("The oversized launch reached T3");
    expect(neverSent(result.error)).toBe(true);
    expect(result.error).toContain("too long");
    expect(calls().some(c => c.args[0] === "thread")).toBe(false);
  });

  it("uses the checked out tip of a linked worktree without asking for another tree", async () => {
    const { home, runtime, calls } = fixture({ REVIEW_PROVIDER: "claudeAgent" });
    const repo = makeReviewedRepo();
    git(repo.root, "branch", "side", "feature");
    const path = repo.worktree("side");
    const server = await startServer({ home, bridge: runtime.bridge, trackerMs: 0 });
    try {
      const external = await server.service.newReview({
        path, title: "Wrong writer", base: "main", tip: "side", thread: parseThreadId("01234567-abcd-4321-a321-001122334455"),
      });
      expect(external).toMatchObject({ ok: false, error: { code: "invalid_action" } });
      const created = await server.service.createReview({ path, title: "Linked", base: "main", tip: "side", instructions: "" });
      expect(created.ok).toBe(true);
      await server.service.idle();
      const call = calls().find((c) => c.args[1] === "start");
      expect(calls().filter(c => c.args[1] === "show")).toEqual([]);
      expect(call?.cwd).toBe(path);
      expect(call?.args).not.toContain("--worktree");
      expect(call?.args).toEqual(expect.arrayContaining(["claudeAgent", "claude-opus-5-5", "effort=low", "approval-required"]));
      if (!created.ok) throw new Error("Missing review");
      const fetchActivity = (n: number, token = server.uiToken) => fetch(
        `http://127.0.0.1:${server.port}/v1/ui/reviews/${created.data.review}/threads/${n}/activity`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect((await fetchActivity(1, readApi(home)!.agentToken)).status).toBe(401);
      expect((await fetchActivity(2)).status).toBe(404);
      const activity = await (await fetchActivity(1)).json() as { data: { messages: unknown[]; thread: object } };
      expect(activity.data.messages).toEqual([{ role: "assistant", text: "done" }]);
      expect(activity.data.thread).not.toHaveProperty("link");
    } finally {
      await server.close();
    }
  });

  it("fails closed on a stale record and never stops the unrelated pid", async () => {
    const { runtime, state, calls } = fixture({ STALL: "yes" }, 350);
    writeFileSync(state, JSON.stringify({ pid: process.pid, origin: "http://127.0.0.1:4321" }));
    await expect(runtime.ready()).rejects.toThrow("failed to start");
    expect(calls().some((c) => c.args[0] === "thread")).toBe(false);
  });

  it("does not start a second server when a live child's state is replaced", async () => {
    const { runtime, state, calls } = fixture();
    await runtime.ready();
    writeFileSync(state, JSON.stringify({ pid: process.pid, origin: "http://127.0.0.1:4321" }));
    await expect(runtime.ready()).rejects.toThrow("identity changed");
    expect(calls()).toHaveLength(1);
  });

  it("accepts an explicit retry after a failed launch and restarts after a crash", async () => {
    const flag = join(tempDir("allow-"), "ok");
    const { runtime, calls } = fixture({ FAIL: flag });
    await expect(runtime.ready()).rejects.toThrow("startup refused");
    writeFileSync(flag, "");
    await runtime.ready();
    const pid = calls()[1]!.pid;
    process.kill(pid, "SIGKILL");
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "runtime to exit");
    await runtime.ready();
    expect(calls()).toHaveLength(3);
  });

  it("can shut down during startup", async () => {
    const { runtime, calls } = fixture({ STALL: "yes" });
    const result = expect(runtime.ready()).rejects.toThrow("closing");
    await until(() => calls().length > 0, "child to start");
    await Promise.all([runtime.close(), runtime.close(), result]);
  });
});
