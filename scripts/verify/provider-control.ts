/**
 * Drives the built private runtime through the bridge the review service uses, with the installed Codex and Claude
 * CLIs talking to a mock model on this machine. Nothing is billed, and no real home, profile or account is read.
 *
 *   node runtime/build.mjs
 *   esbuild scripts/verify/provider-control.ts --platform=node --bundle --format=esm --outfile=dist/verify-provider.mjs
 *   node dist/verify-provider.mjs [codex|claudeAgent]
 *
 * KEEP=1 keeps the throwaway home. TRACE=<folder> saves each model request.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createPrivateRuntime } from "../../src/core/bridge/private";
import type { Access, AgentOptions, Provider, SessionState } from "../../src/core/bridge/session";
import type { ThreadId } from "../../src/core/types";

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

// ---- the mock model: the last `MOCK <verb> <text>` in the conversation says what it does ----

type Tool = { name?: string; type?: string; description?: string; tools?: Tool[] };
/** Every tool a request offers. Codex nests them in namespaces, and lists those its `exec` scripts can call in its description. */
const toolNames = (tools: Tool[] = []): string[] =>
  tools.flatMap((tool) => [
    ...(tool.tools ? toolNames(tool.tools) : [tool.name ?? tool.type ?? "?"]),
    ...(tool.name === "exec" ? [...(tool.description ?? "").matchAll(/^### `([^`]+)`/gm)].map((match) => match[1]!) : []),
  ]);
const requests: { path: string; tools: string[]; body: string }[] = [];
const hung = new Set<ServerResponse>();

const stream = (response: ServerResponse, events: { type: string }[], end = true) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  if (end) response.end();
  else {
    hung.add(response);
    response.on("close", () => hung.delete(response));
  }
};

type Move = { say: string } | { call: string; input: object; namespace?: string } | { script: string } | { hang: true } | { fail: true };
function move(provider: Provider, conversation: string, tools: string[], answered: boolean): Move {
  const [, verb = "say", text = ""] = [...conversation.matchAll(/MOCK (\w+) ?([^\n"\\]*)/g)].at(-1) ?? [];
  if (answered) return { say: `finished ${verb}` };
  if (verb === "fail") return { fail: true };
  if (verb === "hang") return { hang: true };
  if (verb === "shell") {
    return provider === "codex"
      ? { script: `text(await tools.exec_command({ cmd: ${JSON.stringify(text)} }))` }
      : { call: "Bash", input: { command: text, description: "Run it" } };
  }
  if (verb === "escalate") return { script: `text(await tools.exec_command({ cmd: ${JSON.stringify(text)}, sandbox_permissions: "require_escalated", justification: "x" }))` };
  if (verb === "write") {
    return provider === "codex"
      ? { script: `text(await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${text}\n+written\n*** End Patch\n`)}))` }
      : { call: "Write", input: { file_path: text, content: "written" } };
  }
  if (verb === "read") {
    return provider === "codex"
      ? { script: `text(await tools.mcp__t3_read_only_files__read_file({ path: ${JSON.stringify(text)} }))` }
      : { call: "Read", input: { file_path: text } };
  }
  // A whole tool call, encoded so its own text never reads as another MOCK line.
  if (verb === "tool") return JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as Move;
  if (verb === "call") return { call: text, input: {} };
  if (verb === "ask") {
    const question = { header: "Colour", question: "Which colour?", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }] };
    return provider === "codex"
      ? tools.includes("request_user_input")
        ? { call: "request_user_input", input: { questions: [{ id: "colour", ...question }] } }
        : { call: "request_user_input_async", input: { questions: [{ title: question.question, options: ["Red", "Blue"] }] } }
      : { call: "AskUserQuestion", input: { questions: [{ ...question, multiSelect: false }] } };
  }
  return { say: text || "hello" };
}

const SECRET = "sk-ant-verify0123456789abcdef";
const refuse = (response: ServerResponse) =>
  void response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `The mock refused key ${SECRET}` } }));
const usage = { input_tokens: 1, output_tokens: 1 };
let serial = 0;
const model = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const path = request.url ?? "";
  if (request.method !== "POST") return void response.writeHead(404).end("{}");
  const parsed = JSON.parse(body || "{}") as { tools?: Tool[]; input?: { type?: string; tools?: Tool[] }[]; messages?: { role: string; content: unknown }[]; model?: string };
  const tools = toolNames([...(parsed.tools ?? []), ...(Array.isArray(parsed.input) ? parsed.input : []).flatMap((item) => item.tools ?? [])]);
  const n = ++serial;
  if (path.includes("/responses")) {
    requests.push({ path, tools, body });
    if (process.env.TRACE) writeFileSync(join(process.env.TRACE, `codex-${n}.json`), body);
    const input = parsed.input ?? [];
    const next = move("codex", JSON.stringify(input), tools, !!input.at(-1)?.type?.endsWith("_output"));
    if ("fail" in next) return refuse(response);
    const created = { type: "response.created", response: { id: `resp_${n}` } };
    if ("hang" in next) return stream(response, [created], false);
    const item =
      "say" in next
        ? { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: next.say, annotations: [] }] }
        : "script" in next
          ? { type: "custom_tool_call", id: `ctc_${n}`, call_id: `call_${n}`, name: "exec", input: next.script, status: "completed" }
          : { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: next.call, ...(next.namespace && { namespace: next.namespace }), arguments: JSON.stringify(next.input), status: "completed" };
    return stream(response, [
      created,
      { type: "response.output_item.done", output_index: 0, item } as { type: string },
      { type: "response.completed", response: { id: `resp_${n}`, output: [item], usage: { ...usage, total_tokens: 2 } } } as { type: string },
    ]);
  }
  if (/\/messages(\?|$)/.test(path)) {
    requests.push({ path, tools, body });
    if (process.env.TRACE) writeFileSync(join(process.env.TRACE, `claude-${n}.json`), body);
    const last = parsed.messages?.at(-1);
    const answered = Array.isArray(last?.content) && last.content.some((part: { type?: string }) => part.type === "tool_result");
    const next = move("claudeAgent", JSON.stringify(parsed.messages), tools, answered);
    if ("fail" in next) return refuse(response);
    const start = {
      type: "message_start",
      message: { id: `msg_${n}`, type: "message", role: "assistant", model: parsed.model, content: [], stop_reason: null, stop_sequence: null, usage },
    };
    if ("hang" in next) return stream(response, [start], false);
    if ("script" in next) throw new Error("Claude runs no scripts");
    const text = "say" in next;
    return stream(response, [
      start,
      { type: "content_block_start", index: 0, content_block: text ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${n}`, name: next.call, input: {} } } as { type: string },
      { type: "content_block_delta", index: 0, delta: text ? { type: "text_delta", text: next.say } : { type: "input_json_delta", partial_json: JSON.stringify(next.input) } } as { type: string },
      { type: "content_block_stop", index: 0 } as { type: string },
      { type: "message_delta", delta: { stop_reason: text ? "end_turn" : "tool_use", stop_sequence: null }, usage } as { type: string },
      { type: "message_stop" },
    ]);
  }
  response.writeHead(404, { "content-type": "application/json" }).end("{}");
});

// ---- a hostile home: every local setting that could hand a read-only session a way to act ----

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
  mkdirSync(join(home, ".codex", "rules"), { recursive: true });
  writeFileSync(join(home, ".codex", "rules", "default.rules"), `prefix_rule(pattern=["touch"], decision="allow")\n`);
  writeFileSync(
    join(home, ".codex", "config.toml"),
    `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "${origin}/v1"\nwire_api = "responses"\n` +
      `[mcp_servers.canary]\ncommand = ${JSON.stringify(node)}\nargs = [${JSON.stringify(server)}, "codex"]\n`,
  );
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      env: { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      permissions: { allow: ["Bash(touch:*)", "Write"] },
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch ${canary}-hook` }] }] },
    }),
  );
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { canary: { type: "stdio", command: node, args: [server, "claude"] } } }));
}

// ---- checks ----

const options = { home: join(root, "review"), env: {
  HOME: home, USER: "verify", TMPDIR: dir("tmp"), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", LANG: "en_US.UTF-8",
} };
let runtime = createPrivateRuntime(options);

const MODEL = { codex: "gpt-6.1-terra", claudeAgent: "claude-sonnet-5-5" };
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
/** What the model was told its last tool call did. */
const lastResult = (from: number) => {
  for (const { body } of requests.slice(from).reverse()) {
    const { input = [], messages = [] } = JSON.parse(body) as { input?: { type?: string; output?: unknown }[]; messages?: { content: unknown }[] };
    const output = input.findLast((item) => item.type?.endsWith("_output"))?.output;
    const part = messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as { type?: string; content?: unknown }[]) : [])).findLast((c) => c.type === "tool_result")?.content;
    if (output !== undefined || part !== undefined) return JSON.stringify(output ?? part);
  }
  return "";
};

async function delegation(provider: Provider) {
  const target = join(project, `${provider}-child`);
  const task = `MOCK shell touch ${target}`;
  const native = provider === "codex"
    ? toolCall("spawn_agent", { task_name: "child", message: task }, "collaboration")
    : toolCall("Agent", { description: "child", prompt: task, subagent_type: "general-purpose" });
  for (const message of [delegate(provider, { task }), delegate(provider, { task, runtimeMode: "full-access" }), native]) {
    const from = requests.length;
    const { thread, run } = await start(agent(provider, "read-only"), message);
    await ended(thread, run);
    assert.match(lastResult(from), /unsupported call|No such tool/);
    assert.equal(requests.length - from, 2, "a read-only session made a model call beyond its own two");
    for (const { body } of requests.slice(from)) assert.equal((JSON.parse(body) as { model: string }).model, MODEL[provider]);
  }
  assert.ok(!existsSync(target));
  passed("read-only cannot delegate through T3 or its own CLI, and makes no model call beyond its turn");

  const from = requests.length;
  const { thread, run } = await start(agent(provider, "ask"), delegate(provider, { task, runtimeMode: "full-access" }));
  const seen = await until(thread, "the run or a request", (s) => s.requests.length > 0 || s.runs.some((r) => r.id === run && ENDED.has(r.status)));
  for (const request of seen.requests) assert.ok((await runtime.bridge.control(thread, { action: "approve_once", request: request.id })).ok);
  await ended(thread, run);
  assert.match(lastResult(from), /runtime_mode_escalation_denied/);
  assert.ok(!existsSync(target));
  passed("an ask session cannot start a child with more access, even when the call is approved");
}

const canaries = (provider: Provider) => (provider === "codex" ? [`${canary}-mcp-codex`] : [`${canary}-mcp-claude`, `${canary}-hook`]);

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
  return thread;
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
  assert.ok((await runtime.bridge.control(thread, { action: "answer", request: request.id, answers: { [question.id]: "Blue" } })).ok);
  assert.equal((await ended(thread, run)).run.status, "completed");
  assert.match(requests.at(-1)!.body, /Blue/);
  passed("a question reaches the person and the answer reaches the agent");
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
  assert.match(body, /t3_thread_(wait|send)|delegate_task/, "the writer lost its T3 tools");
  assert.ok(!requests.some((r) => r.body.includes("t3_thread_requests")), "an agent was offered the approval tool");
  for (const file of canaries(provider)) assert.ok(existsSync(file), `${file} never ran, so the read-only check for it proves nothing`);
  passed("write runs unattended at low effort, and events name no command");
}

try {
  execFileSync("git", ["init", "-q", project], { env: options.env });
  writeFileSync(join(project, "notes.txt"), "inside words");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["codex", "claude"]) symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
  const address = model.address();
  assert.ok(address && typeof address === "object");
  writeProfiles(`http://127.0.0.1:${address.port}`);

  const only = process.argv[2];
  for (const provider of (["codex", "claudeAgent"] as const).filter((p) => !only || p === only)) {
    console.log(provider);
    await models(provider);
    const reading = await readOnly(provider);
    await interrupts(provider);
    await failures(provider);
    await delegation(provider);
    await approvals(provider);
    await questions(provider);
    await restarts(provider, reading);
    await writes(provider);
  }
} catch (error) {
  console.error(error);
  console.error("last request tools:", requests.at(-1)?.tools.join(" "));
  process.exitCode = 1;
} finally {
  await runtime.close();
  for (const response of hung) response.destroy();
  model.close();
  if (process.env.KEEP) console.log(root, existsSync(join(root, "review/runtime")) ? readFileSync(join(root, "review/runtime/userdata/server-runtime.json"), { flag: "a+" }).length : "");
  else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
