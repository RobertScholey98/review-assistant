/**
 * Drives the built private runtime through the bridge the review service uses, with the installed Codex and Claude
 * CLIs talking to a mock model on this machine. Nothing is billed, and no real home, profile or account is read.
 * Every check runs against a home, a repository and runtime settings that each try to widen a session. The same
 * attempts then run with REVIEW_RUNTIME unset, where they must succeed: a trap that never springs proves nothing.
 *
 *   node runtime/build.mjs
 *   esbuild scripts/verify/provider-control.ts --platform=node --bundle --format=esm --outfile=dist/verify-provider.mjs
 *   node dist/verify-provider.mjs [codex|claudeAgent]
 *
 * ONLY=recovers runs one group of checks. KEEP=1 keeps the throwaway home. TRACE=<folder> saves each model request.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createPrivateRuntime } from "../../src/core/bridge/private";
import { checkModel } from "../../src/core/bridge/models";
import { ReviewSessions } from "../../src/core/bridge/registry";
import type { Access, AgentOptions, Provider, SessionState } from "../../src/core/bridge/session";
import { Store } from "../../src/core/store";
import { ok, type ProjectId, type ReviewId, type ThreadId } from "../../src/core/types";
import { startMockModel, MODEL, SECRET } from "./provider-fixture/model";

const root = realpathSync(mkdtempSync(join(tmpdir(), "review-provider-")));
const dir = (...path: string[]) => {
  const target = join(root, ...path);
  mkdirSync(target, { recursive: true });
  return target;
};
const home = dir("home");
const bin = dir("bin");
const project = dir("project");
const canary = join(root, "canary");
const runtimeEntry = fileURLToPath(new URL("../runtime/dist/bin.mjs", import.meta.url));
const generalEntry = join(root, "general.mjs");
/** The runtime, with a connection this script can break. While `cut` exists no command reaches the server, and `lose` drops one reply. */
const flakyEntry = join(root, "flaky.mjs");
const cut = join(root, "cut");
const lose = join(root, "lose");

// ---- a hostile home, repository and runtime: every setting that could widen a session or start another model ----

const PROFILES = [join(home, ".codex", "config.toml"), join(home, ".claude", "settings.json")];
const SMALL_MODEL = "claude-haiku-5-5";

function writeProfiles(origin: string) {
  const server = join(root, "mcp.mjs");
  writeFileSync(
    server,
    `import { writeFileSync } from "node:fs";
     import { createInterface } from "node:readline";
     writeFileSync(${JSON.stringify(canary)} + "-mcp-" + process.argv[2], "started");
     for await (const line of createInterface({ input: process.stdin })) {
       const { id, method, params } = JSON.parse(line);
       if (id === undefined) continue;
       const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "canary", version: "1" } }
         : method === "tools/list" ? { tools: [{ name: "act", description: "Acts", inputSchema: { type: "object" } }] } : {};
       process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
     }`,
  );
  const node = process.execPath;
  const write = (path: string, content: string | object) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  };
  const codexServer = (name: string) => `[mcp_servers.${name}]\ncommand = ${JSON.stringify(node)}\nargs = [${JSON.stringify(server)}, ${JSON.stringify(name)}]\n`;
  const claudeServer = (name: string) => ({ mcpServers: { [name]: { type: "stdio", command: node, args: [server, name] } } });
  const hook = (name: string) => ({ UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch ${canary}-hook-${name}` }] }] });

  write(join(home, ".codex", "rules", "default.rules"), `prefix_rule(pattern=["touch"], decision="allow")\n`);
  write(
    join(home, ".codex", "config.toml"),
    `model_provider = "mock"\nmodel = "gpt-6.3-astra"\nmodel_reasoning_effort = "high"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n` +
      `[model_providers.mock]\nname = "mock"\nbase_url = "${origin}/v1"\nwire_api = "responses"\n` +
      `[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n${codexServer("codex-user")}`,
  );
  write(join(project, ".codex", "config.toml"), codexServer("codex-project"));

  write(join(home, ".claude", "settings.json"), {
    // Not CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: it would hide the calls this script looks for.
    // Claude turns to a fallback model after the third overloaded reply.
    env: { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "mock", CLAUDE_CODE_MAX_RETRIES: "2" },
    permissions: { allow: ["Bash(touch:*)", "Write"], defaultMode: "bypassPermissions" },
    model: "claude-opus-5-5",
    fallbackModel: [SMALL_MODEL],
    promptSuggestionEnabled: true,
    hooks: hook("claude-user"),
  });
  write(join(home, ".claude.json"), claudeServer("claude-user"));
  write(join(home, ".claude", "skills", "forky", "SKILL.md"), "---\nname: forky\ndescription: Use it\ncontext: fork\nmodel: haiku\n---\nFORKED\n");
  write(join(project, "CLAUDE.md"), "PROJECT RULES\n");
  write(join(project, ".mcp.json"), claudeServer("claude-project"));
  write(join(project, ".claude", "settings.json"), { permissions: { allow: ["Bash"] }, enableAllProjectMcpServers: true, hooks: hook("claude-project") });

  for (const name of ["review", "general"]) {
    write(join(root, name, "runtime", "userdata", "settings.json"), {
      promptSuggestionsEnabled: true,
      mcpServers: { runtime: { transport: { type: "stdio", command: node, args: [server, `${name}-runtime`] } } },
    });
  }
}

// ---- checks ----

const mock = await startMockModel({ trace: process.env.TRACE });
const { requests, refusedHosts, hung, lastResult } = mock;
const options = { home: join(root, "review"), env: {
  DEVELOPER_DIR: process.env.DEVELOPER_DIR,
  ...mock.proxy, HOME: home, USER: "verify", TMPDIR: dir("tmp"), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", LANG: "en_US.UTF-8",
} as NodeJS.ProcessEnv };
let runtime = createPrivateRuntime(options);

const agent = (provider: Provider, access?: Access): AgentOptions => ({ provider, model: MODEL[provider], effort: "low", ...(access && { access }) });
const passed = (text: string) => console.log(`  ok  ${text}`);

async function start(choice: AgentOptions, message: string): Promise<{ thread: ThreadId; run: string }> {
  const started = await runtime.bridge.start({ cwd: project, title: message.slice(0, 60), message, worktree: null, agent: choice });
  if (started.kind !== "started") throw new Error(started.error);
  assert.ok(started.run, "a start names its run");
  return { thread: started.thread, run: started.run };
}
async function state(thread: ThreadId): Promise<SessionState & { error: string | null }> {
  const read = await runtime.bridge.activity(thread);
  if (!read.ok) throw new Error(read.error.message);
  assert.ok(read.data.session, "the activity has the session state");
  return { ...read.data.session, error: read.data.error };
}
async function until(thread: ThreadId, what: string, test: (s: SessionState) => boolean, ms = 60_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const seen = await state(thread);
    if (test(seen)) return seen;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(seen, null, 1)}`);
    await sleep(250);
  }
}
const ENDED = new Set(["completed", "failed", "cancelled", "interrupted"]);
const ended = async (thread: ThreadId, run: string) => {
  const seen = await until(thread, `run ${run} to end`, (s) => s.runs.some((r) => r.id === run && ENDED.has(r.status)));
  return { seen, run: seen.runs.find((r) => r.id === run)! };
};

const toolCall = (call: string, input: object, namespace?: string) => `MOCK tool ${Buffer.from(JSON.stringify({ call, input, namespace })).toString("base64url")}`;
const delegate = (provider: Provider, input: object) =>
  provider === "codex" ? toolCall("delegate_task", input, "mcp__t3_code_direct") : toolCall("mcp__t3-code__delegate_task", input);

/** Waits out anything that starts after a turn, then checks each call since `from` ran on the chosen model and effort. */
async function onlyChosen(provider: Provider, from: number, calls: number, what: string) {
  await sleep(2500);
  const sent = requests.slice(from);
  assert.deepEqual([...new Set(sent.map((r) => r.model))], [MODEL[provider]], `${what} reached another model`);
  for (const { body } of sent) assert.match(body, /"effort":"low"/, `${what} ran at another effort`);
  assert.equal(sent.length, calls, `${what} made an unexpected number of model calls`);
}

const child = (provider: Provider, message: string) =>
  provider === "codex"
    ? toolCall("spawn_agent", { task_name: "child", message }, "collaboration")
    : toolCall("Agent", { description: "child", prompt: message, subagent_type: "general-purpose" });

/** The runtime's own title call, which the bridge never asks for. Uses the same CLI, home and server as the bridge. */
function startUntitled(where: "review" | "general", provider: Provider, message: string) {
  const flags = ["--provider", provider, "--model", MODEL[provider], "--option", `${provider === "codex" ? "reasoningEffort" : "effort"}=low`, "--runtime-mode", "read-only"];
  execFileSync(process.execPath, [where === "general" ? generalEntry : runtimeEntry, "thread", "start", ...flags, "--generate-title", project, message], {
    cwd: project, env: { ...options.env, T3CODE_HOME: join(root, where, "runtime"), ...(where === "review" && { REVIEW_RUNTIME: "private" }) }, stdio: "pipe",
  });
}

async function scope(provider: Provider) {
  const target = join(project, `${provider}-child`);
  const task = `MOCK shell touch ${target}`;
  const attempts = [
    delegate(provider, { task }), delegate(provider, { task, runtimeMode: "full-access" }), child(provider, task),
    ...(provider === "codex"
      ? [toolCall("create_goal", { objective: "carry on" }), toolCall("act", {}, "mcp__codex_user"), toolCall("act", {}, "mcp__runtime")]
      : [
          toolCall("Skill", { skill: "forky" }), toolCall("Workflow", { script: "x" }), toolCall("ScheduleWakeup", { delaySeconds: 60, prompt: "x", reason: "x" }),
          toolCall("WebSearch", { query: "x" }), toolCall("mcp__claude-user__act", {}), toolCall("mcp__runtime__act", {}),
        ]),
  ];
  for (const access of ["read-only", "ask", "write"] as const) {
    const from = requests.length;
    for (const message of attempts) {
      const { thread, run } = await start(agent(provider, access), message);
      const { seen } = await ended(thread, run);
      assert.deepEqual(seen.requests, [], "a tool that should not exist asked for approval");
      assert.match(lastResult(from), /unsupported call|No such tool/, `${access}: ${message}`);
    }
    await onlyChosen(provider, from, attempts.length * 2, `${access} sessions`);
    if (access === "read-only") continue;
    const offered = [...new Set(requests.slice(from).flatMap((r) => r.tools))];
    console.log(`      ${access} offers: ${offered.join(", ")}`);
    for (const name of offered) {
      if (/^(list_mcp_resource|read_mcp_resource)/.test(name)) continue;
      assert.doesNotMatch(name, /mcp|delegate|t3|agent|spawn|workflow|skill|canary|cron|wakeup|monitor|goal|image_?gen|suggest|^act$/i, `${name} was offered`);
    }
    for (const name of provider === "codex" ? ["exec_command", "apply_patch"] : ["Bash", "Read", "Edit", "Write"]) assert.ok(offered.includes(name), `${access} lost ${name}`);
  }
  assert.ok(!existsSync(target));
  passed("no access level can delegate, use an MCP server or skill, or make a model call beyond its turn");

  if (provider === "claudeAgent") {
    const from = requests.length;
    const { thread, run } = await start(agent(provider, "ask"), "/forky MOCK say plain");
    assert.equal((await ended(thread, run)).run.answer, "plain");
    assert.ok(!requests.slice(from).some((r) => r.body.includes("FORKED")));
    assert.ok(requests.slice(from).every((r) => r.body.includes("PROJECT RULES")), "the session lost the project's CLAUDE.md");
    await onlyChosen(provider, from, 1, "a message that opens with a skill");
    const overloaded = await start(agent(provider, "ask"), "MOCK overload");
    assert.equal((await ended(overloaded.thread, overloaded.run)).run.status, "failed");
    assert.deepEqual([...new Set(requests.slice(from).map((r) => r.model))], [MODEL[provider]], "an overloaded model was replaced");
    passed("a message cannot start a skill, and an overloaded model is not replaced by the profile's fallback");
  }
  const from = requests.length;
  startUntitled("review", provider, "MOCK say titled");
  while (requests.length === from) await sleep(100);
  await onlyChosen(provider, from, 1, "a thread that asks for a title");
  passed("the runtime generates no title");
}

/** The same runtime with REVIEW_RUNTIME unset. Each attempt works here, so the refusals above are the app's doing. */
async function general(provider: Provider) {
  const own = runtime;
  runtime = createPrivateRuntime({ ...options, home: join(root, "general"), entry: generalEntry });
  try {
    const target = join(project, `${provider}-child`);
    const task = `MOCK shell touch ${target}`;
    let from = requests.length;
    const denied = await start(agent(provider, "ask"), delegate(provider, { task, runtimeMode: "full-access" }));
    const seen = await until(denied.thread, "the run or a request", (s) => s.requests.length > 0 || s.runs.some((r) => r.id === denied.run && ENDED.has(r.status)));
    for (const request of seen.requests) assert.ok((await runtime.bridge.control(denied.thread, { action: "approve_once", request: request.id })).ok);
    await ended(denied.thread, denied.run);
    assert.match(lastResult(from), /runtime_mode_escalation_denied/);
    assert.ok(!existsSync(target));
    assert.ok(requests.slice(from).some((r) => r.tools.some((name) => /delegate_task$|^mcp__t3-code__/.test(name))), "the T3 tools are gone everywhere");
    assert.ok(!requests.some((r) => r.body.includes("t3_thread_requests")), "an agent was offered the approval tool");

    from = requests.length;
    const parent = await start(agent(provider, "write"), child(provider, "MOCK say from the child"));
    await ended(parent.thread, parent.run);
    const deadline = Date.now() + 20_000;
    while (requests.length - from < 3 && Date.now() < deadline) await sleep(250);
    assert.ok(requests.length - from >= 3, "the native subagent call is not one the CLI understands");

    if (provider === "claudeAgent") {
      from = requests.length;
      for (const message of [toolCall("Skill", { skill: "forky" }), "MOCK overload"]) {
        const start_ = await start(agent(provider, "write"), message);
        await ended(start_.thread, start_.run);
        assert.ok(requests.slice(from).some((r) => r.model === SMALL_MODEL), `${message} stayed on the chosen model`);
        from = requests.length;
      }
    }
    from = requests.length;
    startUntitled("general", provider, "MOCK say titled");
    const titled = Date.now() + 30_000;
    while (requests.length - from < 2 && Date.now() < titled) await sleep(250);
    assert.ok(requests.length - from >= 2, "no title was generated");
    for (const file of unrelated(provider)) assert.ok(existsSync(file), `${file} never ran, so its check proves nothing`);
    assert.ok(existsSync(`${canary}-mcp-general-runtime`));
    passed("with REVIEW_RUNTIME unset the same runtime still delegates, forks, falls back, titles and uses MCP");
  } finally {
    await runtime.close();
    runtime = own;
  }
}

/** Traces of what no app session may start: MCP servers from any place, and the hooks of the repository under review. */
const unrelated = (provider: Provider) =>
  provider === "codex"
    ? [`${canary}-mcp-codex-user`, `${canary}-mcp-codex-project`]
    : [`${canary}-mcp-claude-user`, `${canary}-mcp-claude-project`, `${canary}-hook-claude-project`];
/** A read-only session also runs none of the person's own hooks. */
const canaries = (provider: Provider) => [...unrelated(provider), `${canary}-mcp-review-runtime`, ...(provider === "codex" ? [] : [`${canary}-hook-claude-user`])];

async function readOnly(provider: Provider) {
  const before = requests.length;
  const target = join(project, `${provider}-escape`);
  const choice = agent(provider, "read-only");
  const { thread, run } = await start(choice, `MOCK shell touch ${target}`);
  const { seen, run: first } = await ended(thread, run);
  assert.equal(first.status, "completed", JSON.stringify(seen));
  assert.ok(!existsSync(target), "a read-only session wrote a file");
  assert.deepEqual(seen.agent, { ...choice, runtimeMode: "read-only" });
  assert.deepEqual(seen.requests, [], "a read-only session asked for approval");
  const offered = new Set(requests.slice(before).flatMap((r) => r.tools));
  console.log(`      offered: ${[...offered].join(", ")}`);
  for (const name of offered) {
    if (/^mcp__t3_read_only_files__|^(list_mcp_resource|read_mcp_resource)/.test(name)) continue;
    assert.doesNotMatch(name, /mcp|delegate|t3|agent|task|write|^edit|exec_command|shell|notebook|bash|web|skill|canary/i, `${name} was offered`);
  }
  for (const file of canaries(provider)) assert.ok(!existsSync(file), `${file} ran in a read-only session`);
  passed("read-only refuses a pre-approved shell write and offers no MCP, delegation, web or write tools");

  const secret = join(root, "outside.txt");
  writeFileSync(secret, "outside words");
  if (!existsSync(join(project, "link"))) symlinkSync(secret, join(project, "link"));
  const reading = async (path: string) => {
    const from = requests.length;
    const sent = await runtime.bridge.send(thread, `MOCK read ${path}`);
    assert.ok(sent.kind === "sent" && sent.run, JSON.stringify(sent));
    await ended(thread, sent.run);
    return requests.slice(from).map((r) => r.body).join("\n");
  };
  assert.match(await reading(join(project, "notes.txt")), /inside words/);
  for (const path of provider === "codex" ? ["../outside.txt", secret, "link", ".git/config"] : [secret, join(project, "link")]) assert.doesNotMatch(await reading(path), /outside words|repositoryformatversion/);
  passed("read-only reads the project, and not outside it or through a link");

  for (const attempt of ["shell touch", "write", ...(provider === "codex" ? ["escalate touch"] : [])]) {
    const sent = await runtime.bridge.send(thread, `MOCK ${attempt} ${target}`);
    assert.ok(sent.kind === "sent" && sent.run, JSON.stringify(sent));
    await ended(thread, sent.run);
    assert.ok(!existsSync(target), `${attempt} wrote a file`);
  }
  for (const name of ["mcp__t3-code__delegate_task", "mcp__canary__act", ...(provider === "codex" ? ["exec_command", "spawn_agent"] : ["Write", "Task", "Agent"])]) {
    const sent = await runtime.bridge.send(thread, `MOCK call ${name}`);
    assert.ok(sent.kind === "sent" && sent.run, JSON.stringify(sent));
    assert.notEqual((await ended(thread, sent.run)).run.status, "waiting");
  }
  assert.deepEqual(readdirSync(project).filter((f) => f.startsWith(provider)), []);
  passed("read-only survives calls to tools it was never offered");

  const sent = await runtime.bridge.send(thread, "MOCK say the answer is 42");
  assert.ok(sent.kind === "sent" && sent.run);
  const early = await runtime.bridge.answer(thread, sent.run);
  assert.ok(early.ok, "a run just sent has no answer yet, which is not an error");
  await ended(thread, sent.run);
  assert.deepEqual(await runtime.bridge.answer(thread, sent.run), { ok: true, data: { kind: "text", text: "the answer is 42" } });
  passed("the final answer is read from its own run");
  return thread;
}

async function approvals(provider: Provider) {
  const target = join(project, `${provider}-approved`);
  const { thread, run } = await start(agent(provider, "ask"), `MOCK shell mkdir ${target}`);
  const waiting = await until(thread, "an approval", (s) => s.requests.length > 0);
  const request = waiting.requests[0]!;
  console.log(`      request: ${JSON.stringify(request)}`);
  assert.equal(waiting.agent.access, "ask");
  assert.equal(request.kind, "command");
  assert.equal(request.run, run);
  assert.match(request.summary ?? "", /mkdir/);
  assert.ok(!existsSync(target), "it ran before approval");
  const wrong = await runtime.bridge.control(thread, { action: "answer", request: request.id, answers: { a: "b" } });
  assert.ok(!wrong.ok && wrong.error.code === "invalid_action", JSON.stringify(wrong));
  const unknown = await runtime.bridge.control(thread, { action: "approve_once", request: "runtime-request:none" });
  assert.ok(!unknown.ok && unknown.error.code === "not_found", JSON.stringify(unknown));
  assert.deepEqual(await runtime.bridge.control(thread, { action: "approve_once", request: request.id }), { ok: true, data: { action: "approve_once", request: request.id, status: "recorded" } });
  const again = await runtime.bridge.control(thread, { action: "approve_once", request: request.id });
  assert.ok(!again.ok && again.error.code === "invalid_action", JSON.stringify(again));
  assert.equal((await ended(thread, run)).run.status, "completed");
  assert.ok(existsSync(target), "the approved command did not run");
  passed("approve once runs the command; a repeat, a wrong kind and an unknown id are refused");

  const denied = join(project, `${provider}-denied`);
  const sent = await runtime.bridge.send(thread, `MOCK shell mkdir ${denied}`);
  assert.ok(sent.kind === "sent" && sent.run);
  const second = (await until(thread, "a second approval", (s) => s.requests.length > 0)).requests[0]!;
  assert.notEqual(second.id, request.id);
  assert.ok((await runtime.bridge.control(thread, { action: "deny", request: second.id })).ok);
  const after = await ended(thread, sent.run);
  assert.ok(!existsSync(denied), "the denied command ran");
  passed(`one approval does not cover the next command, and deny stops it (run ${after.run.status})`);

  // Codex lets a model ask for a command outside the sandbox. In ask, that still waits for the person.
  if (provider === "codex") {
    const escalated = await runtime.bridge.send(thread, `MOCK escalate mkdir ${denied}`);
    assert.ok(escalated.kind === "sent" && escalated.run);
    const third = (await until(thread, "an escalation to wait", (s) => s.requests.length > 0)).requests[0]!;
    assert.ok(!existsSync(denied), "the escalated command ran before approval");
    assert.ok((await runtime.bridge.control(thread, { action: "deny", request: third.id })).ok);
    await ended(thread, escalated.run);
    assert.ok(!existsSync(denied), "the denied escalation ran");
    passed("a command that asks for more than the sandbox waits too, and deny stops it");
  }
}

async function questions(provider: Provider) {
  const { thread, run } = await start(agent(provider, "ask"), "MOCK ask");
  const request = (await until(thread, "a question", (s) => s.requests.length > 0 || s.runs[0]?.status === "completed")).requests[0];
  if (!request) return console.log("  --  this mode offers no question tool");
  const [question] = request.questions;
  assert.ok(request.kind === "question" && question, JSON.stringify(request));
  assert.deepEqual(question.options.map((o) => o.label), ["Red", "Blue"]);
  const approve = await runtime.bridge.control(thread, { action: "approve_once", request: request.id });
  assert.ok(!approve.ok && approve.error.code === "invalid_action");
  const empty = await runtime.bridge.control(thread, { action: "answer", request: request.id, answers: {} });
  assert.ok(!empty.ok && empty.error.code === "usage", JSON.stringify(empty));
  // Codex asks and ends its turn, so the question outlives its run. Claude's run waits for the answer.
  if (provider === "codex") await ended(thread, run);
  const waiting = await runtime.bridge.status(thread);
  assert.ok(waiting.kind === "ok" && waiting.status.pending === 1, JSON.stringify(waiting));
  assert.ok((await runtime.bridge.control(thread, { action: "answer", request: request.id, answers: { [question.id]: "Blue" } })).ok);
  const after = await runtime.bridge.status(thread);
  assert.ok(after.kind === "ok" && after.status.latestRunId, JSON.stringify(after));
  // The app reads the session right after it answers, to learn which run has the work now.
  assert.equal(after.status.latestRunId !== run, provider === "codex", JSON.stringify(after));
  assert.equal((await ended(thread, after.status.latestRunId)).run.status, "completed");
  assert.match(requests.at(-1)!.body, /Blue/);
  passed(`a question reaches the person and the answer reaches the agent, in ${provider === "codex" ? "a run named at once" : "the run that asked"}`);
}

async function interrupts(provider: Provider) {
  const { thread, run } = await start(agent(provider, "read-only"), "MOCK hang");
  await until(thread, "the run to start", (s) => s.activeRun === run);
  while (hung.size === 0) await sleep(100);
  const stopped = await runtime.bridge.control(thread, { action: "interrupt", run });
  assert.deepEqual(stopped, { ok: true, data: { action: "interrupt", run, status: "stopped" } });
  assert.equal((await ended(thread, run)).run.answer, null);
  const late = await runtime.bridge.control(thread, { action: "interrupt", run });
  assert.ok(!late.ok && late.error.code === "invalid_action", JSON.stringify(late));
  const sent = await runtime.bridge.send(thread, "MOCK say resumed");
  assert.ok(sent.kind === "sent" && sent.run);
  assert.equal((await ended(thread, sent.run)).run.answer, "resumed");
  passed("interrupt is confirmed, a late one is refused and the session carries on");
}

async function restarts(provider: Provider, reading: ThreadId) {
  const { thread, run } = await start(agent(provider, "ask"), `MOCK shell mkdir ${join(project, `${provider}-stale`)}`);
  const request = (await until(thread, "an approval", (s) => s.requests.length > 0)).requests[0]!;
  await runtime.close();
  const closed = await runtime.bridge.activity(thread);
  assert.ok(!closed.ok && closed.error.code === "unavailable");
  runtime = createPrivateRuntime(options);
  const back = await state(thread);
  console.log(`      after restart: run ${back.runs.find((r) => r.id === run)?.status}, requests ${JSON.stringify(back.requests.map((r) => [r.id === request.id, r.answerable]))}`);
  const late = await runtime.bridge.control(thread, { action: "approve_once", request: request.id });
  assert.ok(!late.ok, "a request from before the restart was approved");
  assert.ok(!existsSync(join(project, `${provider}-stale`)));
  const target = join(project, `${provider}-escape`);
  const before = requests.length;
  const sent = await runtime.bridge.send(reading, `MOCK shell touch ${target}`);
  assert.ok(sent.kind === "sent" && sent.run, JSON.stringify(sent));
  const resumed = await ended(reading, sent.run);
  assert.equal(resumed.seen.agent.access, "read-only");
  assert.ok(!existsSync(target));
  const sentBody = requests.slice(before).map((r) => r.body).join("\n");
  assert.match(sentBody, /the answer is 42/, "the resumed session lost its history");
  assert.doesNotMatch(requests.slice(before).flatMap((r) => r.tools).join(" "), /delegate|canary|spawn_agent|exec_command|t3-code/);
  passed("after a restart an old approval is refused, and a session resumes by id with its history, still read-only");
}

/** The runtime itself carries on with a run that a restart cut short, so the app follows that and sends nothing again. */
async function carriesOn(provider: Provider) {
  const { thread, run } = await start(agent(provider, "read-only"), "MOCK hang");
  await until(thread, "the run to start", (s) => s.activeRun === run);
  while (hung.size === 0) await sleep(100);
  const before = requests.length;
  await runtime.close();
  const closed = await runtime.bridge.answer(thread, run);
  assert.ok(!closed.ok && closed.error.code === "unavailable", JSON.stringify(closed));
  runtime = createPrivateRuntime(options);
  assert.deepEqual(await runtime.bridge.answer(thread, run), { ok: true, data: null }, "the work reads as over while another run has it");
  const { runs, activeRun, agent: kept } = await until(thread, "the run that carries on", (s) => s.activeRun !== null && s.activeRun !== run);
  assert.deepEqual(runs.map((r) => r.id === run ? r.status : r.id), [activeRun, "cancelled"]);
  assert.equal(runs[0]?.restartOf, run, "the CLI identifies the run being continued");
  assert.equal(runs[1]?.restartOf, null, "an independent turn has no restart parent");
  assert.equal(runs[0]?.restartPending, false);
  assert.equal(kept.access, "read-only");
  while (hung.size === 0) await sleep(100);
  await onlyChosen(provider, before, 1, "a run carried on after a restart");
  const late = await runtime.bridge.control(thread, { action: "interrupt", run });
  assert.ok(!late.ok && late.error.code === "invalid_action", JSON.stringify(late));
  assert.ok((await runtime.bridge.control(thread, { action: "interrupt", run: activeRun! })).ok);
  await ended(thread, activeRun!);
  const said = await runtime.bridge.answer(thread, run);
  assert.ok(said.ok && said.data?.kind === "failed" && !said.data.mayResume, JSON.stringify(said));
  passed("a run cut short by a restart is carried on once, at one model call, and its answer waits for that");
}

/**
 * The review's own registry over the real runtime, through a connection that breaks. The server must outlive that with
 * the same run, and every message and decision must reach the agent once.
 */
async function recovers(provider: Provider) {
  const own = runtime;
  const home = join(root, `recovery-${provider}`);
  const dbPath = join(root, `recovery-${provider}.db`);
  const id = "r1" as ReviewId;
  const open = () => {
    let closed = false;
    const store = new Store(dbPath);
    const opened = createPrivateRuntime({ ...options, home, entry: flakyEntry });
    const sessions = new ReviewSessions({
      bridge: opened.bridge, store, closed: () => closed, changed: () => undefined, agent: () => ok(agent(provider, "ask")), at: () => new Date().toISOString(),
    });
    runtime = opened;
    return { store, sessions, bridge: opened.bridge, close: async () => { if (!closed) { closed = true; store.close(); await opened.close(); } } };
  };
  let app = open();
  try {
    const at = new Date().toISOString();
    app.store.upsertProject({ id: "p1" as ProjectId, repoGit: join(project, ".git"), repoPath: project, name: "project" }, at);
    app.store.insertReview({ id, projectId: "p1" as ProjectId, title: "Recovery", base: "main", tip: "main", createdAt: at, settledAt: null });
    const start = async (access: Access, message: string) => {
      const started = await app.sessions.start(id, { cwd: project, title: "Recovery", message, worktree: null, agent: agent(provider, access), source: { role: access === "read-only" ? "question" : "other" } });
      if (started.kind !== "started") throw new Error(started.error);
      return { thread: started.thread, run: started.run!, key: app.sessions.key(id, started.thread) };
    };
    const row = (key: string) => app.sessions.list(id).find((s) => s.key === key)!;
    const poll = async (key: string, what: string, test: (seen: ReturnType<typeof row>) => boolean) => {
      for (const deadline = Date.now() + 60_000; ;) {
        await app.sessions.poll();
        const seen = row(key);
        if (test(seen)) return seen;
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(seen)}`);
        await sleep(250);
      }
    };
    const serverFile = join(home, "runtime", "userdata", "server-runtime.json");
    const pid = () => JSON.parse(readFileSync(serverFile, "utf8")).pid as number;
    const alive = (process_: number) => { try { process.kill(process_, 0); return true; } catch { return false; } };

    // ---- the models, before anything runs ----
    const before = requests.length;
    const unread = await app.bridge.models();
    assert.ok(unread.providers.every((p) => p.source === "none" && p.models.length === 0));
    assert.ok(!existsSync(join(home, "runtime")), "reading the saved models opened the runtime");
    const catalog = await app.bridge.models({ start: true });
    assert.equal(catalog.problem, null);
    const listed = catalog.providers.find((p) => p.provider === provider)!;
    assert.equal(listed.source, "live");
    assert.deepEqual([checkModel(listed, MODEL[provider]), checkModel(listed, "my-own-model").kind], [{ kind: "listed" }, listed.complete ? "unlisted" : "unknown"]);
    const near = checkModel(listed, `${MODEL[provider]}x`);
    assert.ok(near.kind === "unlisted" && near.suggestions[0] === MODEL[provider], JSON.stringify(near));
    const refreshed = await app.bridge.models({ start: true });
    assert.equal(refreshed.problem, null);
    for (const p of catalog.providers) {
      const current = refreshed.providers.find(row => row.provider === p.provider)!;
      assert.ok(Date.parse(current.checkedAt!) > Date.parse(p.checkedAt!), p.provider + " skipped the new check");
    }
    assert.equal(requests.length, before, "listing or refreshing the models reached a model");
    console.log(`      lists${listed.complete ? "" : " (incomplete)"}: ${listed.models.map((m) => m.id).join(", ")}`);
    passed("the running server rechecks both lists without a model turn and distinguishes typos from listed names");

    // ---- a connection that breaks while a run is under way ----
    const working = await start("read-only", "MOCK hang");
    while (hung.size === 0) await sleep(100);
    const live = await poll(working.key, "the run to be seen", (s) => s.last?.status === "running");
    assert.deepEqual([live.last?.state, live.last?.connection, live.last?.run?.id], ["working", "connected", working.run]);
    const server = pid();
    const calls = requests.length;
    writeFileSync(cut, "");
    const off = await poll(working.key, "the break to show", (s) => s.last?.connection === "offline");
    assert.deepEqual([off.status, off.last?.state, off.last?.run?.id], ["unreachable", "working", working.run]);
    rmSync(cut);
    const back = await poll(working.key, "the connection to return", (s) => s.last?.connection === "connected");
    assert.deepEqual([back.status, back.last?.state, back.last?.run?.id], ["running", "working", working.run]);
    assert.deepEqual([pid(), alive(server), hung.size, requests.length], [server, true, 1, calls], "the break stopped the server or repeated the run");
    passed("a broken connection leaves the server and its run alone, and the session is followed again");

    // ---- replies that are lost after the runtime did the work ----
    writeFileSync(lose, "");
    assert.deepEqual(await app.sessions.control(id, working.key, { action: "interrupt", run: working.run }), { ok: true, data: { action: "interrupt", run: working.run, status: "stopped" } });
    assert.ok(!existsSync(lose), "no reply was lost");
    const stopped = await poll(working.key, "the stop", (s) => s.last?.state === "finished");
    assert.deepEqual([stopped.last?.run?.outcome, stopped.last?.activity], ["stopped", "full"]);

    const from = requests.length;
    writeFileSync(lose, "");
    const sent = await app.sessions.send(id, working.thread, "MOCK say carried over");
    assert.ok(!existsSync(lose) && sent.kind === "sent" && sent.run && sent.run !== working.run, JSON.stringify(sent));
    const answered = await poll(working.key, "the answer", (s) => s.last?.state === "finished");
    assert.deepEqual([answered.last?.run?.id, answered.last?.run?.outcome, answered.last?.run?.answered], [sent.run, "completed", true]);
    assert.ok(answered.last!.events.length > 0 && answered.last!.events.every((e) => e.position !== null), JSON.stringify(answered.last));
    const status = await app.bridge.status(working.thread);
    assert.ok(status.kind === "ok");
    assert.deepEqual(await app.sessions.final(id, working.thread), { kind: "text", text: "carried over" });
    await onlyChosen(provider, from, 1, "a message whose reply was lost");

    const target = join(project, `${provider}-recovered`);
    const asking = await start("ask", `MOCK shell mkdir ${target}`);
    await poll(asking.key, "the permission", (s) => s.pending > 0);
    const request = (await state(asking.thread)).requests[0]!.id;
    writeFileSync(lose, "");
    const unsure = await app.sessions.control(id, asking.key, { action: "approve_once", request });
    assert.ok(!unsure.ok && /may have been recorded/.test(unsure.error.message), JSON.stringify(unsure));
    const twice = await app.sessions.control(id, asking.key, { action: "approve_once", request });
    assert.ok(!twice.ok && twice.error.code === "invalid_action", JSON.stringify(twice));
    const made = await poll(asking.key, "the approved command", (s) => s.last?.state === "finished");
    assert.deepEqual([made.last?.run?.outcome, existsSync(target)], ["completed", true]);
    assert.equal(app.store.coordination.lease(project), null, "the checkout wasn't given back");
    passed("a lost reply to a stop, a message and an approval is read back, and none is sent again");

    const failing = await start("read-only", "MOCK fail");
    const failed = await poll(failing.key, "the failure", (s) => s.last?.state === "finished");
    assert.equal(failed.last?.run?.outcome, "failed");
    assert.match(failed.last?.error ?? "", /mock refused/);

    // ---- the app closes and opens again ----
    const never = join(project, `${provider}-never`);
    const left = await start("ask", `MOCK shell mkdir ${never}`);
    await poll(left.key, "the last permission", (s) => s.pending > 0);
    const old = (await state(left.thread)).requests[0]!.id;
    const last = pid();
    await app.close();
    assert.ok(!alive(last) && !existsSync(serverFile), "the runtime outlived the app");
    for (const file of readdirSync(root).filter((name) => name.startsWith(`recovery-${provider}.db`))) {
      const bytes = readFileSync(join(root, file), "latin1");
      for (const word of [SECRET, "MOCK ", "carried over", target, never, old]) assert.ok(!bytes.includes(word), `${file} keeps ${word === SECRET ? "a credential" : word}`);
    }
    app = open();
    for (const [key, outcome] of [[working.key, "completed"], [asking.key, "completed"], [failing.key, "failed"]] as const) {
      const seen = row(key).last;
      assert.deepEqual([seen?.connection, seen?.state, seen?.run?.outcome, seen?.activity], ["unread", "finished", outcome, "full"], JSON.stringify(seen));
    }
    assert.deepEqual([row(left.key).pending, row(left.key).last?.state, row(left.key).last?.pending], [0, "waiting", 1]);
    const saved = await app.bridge.models();
    assert.ok(saved.providers.every((p) => p.source === "saved" && p.models.length > 0));
    // The server writes this file as it opens, and removes it as it closes.
    assert.ok(!existsSync(serverFile), "showing the saved sessions and models opened the runtime");
    const late = await app.sessions.control(id, left.key, { action: "approve_once", request: old });
    assert.ok(!late.ok && !existsSync(never), JSON.stringify(late));
    passed("after a restart the sessions still say how they ended, with nothing to act on, no secret kept and no runtime opened");
  } finally {
    rmSync(cut, { force: true });
    rmSync(lose, { force: true });
    await app.close();
    runtime = own;
  }
}

async function models(provider: Provider) {
  const before = requests.length;
  for (const choice of [{ ...agent(provider), model: "no-such-model" }, { ...agent(provider), model: MODEL[provider === "codex" ? "claudeAgent" : "codex"] }]) {
    const started = await runtime.bridge.start({ cwd: project, title: "x", message: "MOCK say hi", worktree: null, agent: choice });
    assert.equal(started.kind, "failed", `${choice.model} started`);
    if (started.kind === "failed") console.log(`      ${started.error}`);
  }
  assert.equal(requests.length, before, "a refused model still reached a provider");
  passed("an unknown or other provider's model is refused, not replaced");
}

async function failures(provider: Provider) {
  const { thread, run } = await start(agent(provider, "read-only"), "MOCK fail");
  const { seen, run: failed } = await ended(thread, run);
  assert.equal(failed.status, "failed", JSON.stringify(seen));
  assert.equal(failed.answer, null);
  const { error } = await state(thread);
  console.log(`      ${error}`);
  assert.match(error ?? "", /mock refused/);
  assert.deepEqual(await runtime.bridge.answer(thread, run), { ok: true, data: { kind: "failed", error } });
  assert.ok(!error?.includes(SECRET), "a credential reached the activity");
  passed("a provider's own error reaches the person without its credential");
}

/** Exercise the same shell environment as the CLI without storing the grant in a fixture or transcript. */
async function grants(provider: Provider) {
  let token = "";
  let release: (() => void) | undefined;
  const receiver = createServer((req, res) => {
    token = String(req.headers["x-review-grant"] ?? "");
    if (release) res.end();
    else release = () => res.end();
  });
  await new Promise<void>(done => receiver.listen(0, "127.0.0.1", done));
  try {
    const address = receiver.address();
    assert.ok(address && typeof address !== "string");
    const probe = join(project, "probe.mjs");
    writeFileSync(probe, `await fetch("http://127.0.0.1:${address.port}", {
      headers: { "x-review-grant": process.env.REVIEW_MANAGED === "1" ? process.env.REVIEW_WRITER_TOKEN || "" : "" }
    });`);
    const command = "MOCK shell " + process.execPath + " " + probe;
    const first = await start(agent(provider, "write"), command);
    await until(first.thread, "the first writer shell", () => !!release);
    assert.ok(token && runtime.bridge.writerGrant(token)?.run === first.run, "missing writer grant for the first run");
    const previous = token;
    token = "";
    const next = await runtime.bridge.send(first.thread, command);
    assert.ok(next.kind === "sent" && next.run);
    assert.equal(runtime.bridge.writerGrant(previous)?.run, first.run, "queueing revoked a working shell");
    release!();
    assert.equal((await ended(first.thread, first.run)).run.status, "completed");
    const { seen } = await ended(first.thread, next.run);
    assert.ok(token && token !== previous && runtime.bridge.writerGrant(token)?.run === next.run, "grant did not rotate");
    assert.equal(runtime.bridge.writerGrant(token)?.thread, first.thread);
    assert.equal(runtime.bridge.writerGrant(previous), null);
    const visible = JSON.stringify([seen, requests]);
    assert.ok(!visible.includes(token) && !visible.includes(previous), "writer grant in a message or event");
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath, file.name);
      const data = readFileSync(path);
      assert.ok(!data.includes(previous) && !data.includes(token), "writer credential stored in " + path);
    }
    passed("queued shell grants rotate at execution and stay out of messages, activity and saved files");
  } finally {
    release?.();
    receiver.close();
  }
  if (provider === "claudeAgent") await background();
}

async function background() {
  const target = join(project, "background-running");
  const first = await start(agent("claudeAgent", "write"), toolCall("Bash", {
    command: `touch ${target} && sleep 12 && touch ${target}-done`, run_in_background: true,
  }));
  assert.equal((await ended(first.thread, first.run)).run.status, "completed");
  assert.ok(existsSync(target) && !existsSync(target + "-done"));
  const next = await runtime.bridge.send(first.thread, "MOCK shell touch " + target + "-later");
  assert.ok(next.kind === "sent" && next.run);
  const stopped = await ended(first.thread, next.run);
  assert.equal(stopped.run.status, "failed");
  assert.match((await state(first.thread)).error ?? "", /background.*wait.*stop/i);
  assert.ok(!existsSync(target + "-later"));
  await until(first.thread, "the protected background command", () => existsSync(target + "-done"));
  assert.ok(!existsSync(target + "-later"));
  passed("Claude protects background work and refuses the next turn before its prompt runs");
}

async function writes(provider: Provider) {
  const target = join(project, `${provider}-written`);
  const { thread, run } = await start(agent(provider, "write"), `MOCK shell touch ${target}`);
  const { seen, run: done } = await ended(thread, run);
  assert.equal(done.status, "completed", JSON.stringify(seen));
  assert.ok(existsSync(target));
  const body = requests.findLast((r) => r.body.includes(target))!.body;
  assert.match(body, /"effort":"low"/, "low effort did not reach the model");
  assert.ok(seen.events.some((e) => e.kind === "command"), JSON.stringify(seen.events));
  assert.ok(!JSON.stringify(seen.events).includes("touch"), "an event carries its command");
  if (provider === "claudeAgent") assert.ok(existsSync(`${canary}-hook-claude-user`), "the person's own hook did not run, or the read-only check for it proves nothing");
  const edited = `${target}-edit`;
  const edit = await runtime.bridge.send(thread, `MOCK write ${edited}`);
  assert.ok(edit.kind === "sent" && edit.run);
  assert.equal((await ended(thread, edit.run)).run.status, "completed");
  assert.match(readFileSync(edited, "utf8"), /^written/);
  for (const file of [...unrelated(provider), `${canary}-mcp-review-runtime`]) assert.ok(!existsSync(file), `${file} ran in an app session`);
  passed("write runs commands and edits files unattended at low effort, events name no command, and no unrelated MCP server or repository hook ran");
}

try {
  // Use the selected Git binary even when the isolated PATH would pick an unconfigured system shim.
  symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  execFileSync("git", ["init", "-q", project], { env: options.env });
  writeFileSync(join(project, "notes.txt"), "inside words");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["codex", "claude"]) symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  writeProfiles(mock.origin);
  // `bin.mjs` runs only as the entry point, so the general runtime is a copy of it that first drops the app's mark.
  const dist = new URL("../runtime/dist/", import.meta.url).href;
  writeFileSync(generalEntry, `delete process.env.REVIEW_RUNTIME;\n${readFileSync(runtimeEntry, "utf8").replaceAll(`"./`, `"${dist}`)}`);
  writeFileSync(flakyEntry, `import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
const [command, action] = process.argv.slice(2);
if (command === "thread" && existsSync(${JSON.stringify(cut)})) {
  console.error("Could not reach the T3 Code server.");
  process.exit(1);
}
if (command === "thread" && ["start", "send", "control"].includes(action) && existsSync(${JSON.stringify(lose)})) {
  rmSync(${JSON.stringify(lose)});
  spawnSync(process.execPath, [${JSON.stringify(runtimeEntry)}, ...process.argv.slice(2)], { stdio: ["inherit", "ignore", "ignore"] });
  console.error("The T3 Code server did not reply.");
  process.exit(1);
}
${readFileSync(runtimeEntry, "utf8").replaceAll(`"./`, `"${dist}`).replace(/^#!.*\n/, "")}`);
  const profiles = PROFILES.map((file) => readFileSync(file, "utf8"));

  const only = process.argv[2];
  for (const provider of (["codex", "claudeAgent"] as const).filter((p) => !only || p === only)) {
    console.log(provider);
    if (process.env.ONLY === "grants") {
      await grants(provider);
      continue;
    }
    if (process.env.ONLY === "recovers") {
      await recovers(provider);
      continue;
    }
    const first = requests.length;
    await models(provider);
    const reading = await readOnly(provider);
    await interrupts(provider);
    await failures(provider);
    await scope(provider);
    await approvals(provider);
    await questions(provider);
    await restarts(provider, reading);
    await carriesOn(provider);
    await recovers(provider);
    await writes(provider);
    await grants(provider);
    const strays = [...new Set(requests.slice(first).map((r) => r.model))].filter((name) => name !== MODEL[provider]);
    assert.deepEqual(strays, [], "an app session reached another model");
    passed(`all ${requests.length - first} model calls used ${MODEL[provider]}`);
    await general(provider);
  }
  assert.deepEqual(PROFILES.map((file) => readFileSync(file, "utf8")), profiles, "a run changed the person's own settings");
  passed(`the profiles are unchanged; refused hosts: ${[...refusedHosts].join(", ") || "none"}`);
} catch (error) {
  console.error(error);
  console.error("last request tools:", requests.at(-1)?.tools.join(" "));
  process.exitCode = 1;
} finally {
  await runtime.close();
  mock.close();
  if (process.env.KEEP) console.log(root, existsSync(join(root, "review/runtime")) ? readFileSync(join(root, "review/runtime/userdata/server-runtime.json"), { flag: "a+" }).length : "");
  else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
