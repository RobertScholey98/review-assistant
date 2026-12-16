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
 * KEEP=1 keeps the throwaway home. TRACE=<folder> saves each model request.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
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
const runtimeEntry = fileURLToPath(new URL("../runtime/dist/bin.mjs", import.meta.url));
const generalEntry = join(root, "general.mjs");

// ---- the mock model: the last `MOCK <verb> <text>` in the conversation says what it does ----

type Tool = { name?: string; type?: string; description?: string; tools?: Tool[] };
/** Every tool a request offers. Codex nests them in namespaces, and lists those its `exec` scripts can call in its description. */
const toolNames = (tools: Tool[] = []): string[] =>
  tools.flatMap((tool) => [
    ...(tool.tools ? toolNames(tool.tools) : [tool.name ?? tool.type ?? "?"]),
    ...(tool.name === "exec" ? [...(tool.description ?? "").matchAll(/^### `([^`]+)`/gm)].map((match) => match[1]!) : []),
  ]);
const requests: { path: string; tools: string[]; body: string; model: string }[] = [];
/** Hosts a child tried to reach. Every proxied connection is refused, so nothing leaves this machine. */
const refusedHosts = new Set<string>();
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

type Move = { say: string } | { call: string; input: object; namespace?: string } | { script: string } | { hang: true } | { fail: true } | { overload: true };
function move(provider: Provider, conversation: string, tools: string[], answered: boolean): Move {
  const [, verb = "say", text = ""] = [...conversation.matchAll(/MOCK (\w+) ?([^\n"\\]*)/g)].at(-1) ?? [];
  if (answered) return { say: `finished ${verb}` };
  if (verb === "fail") return { fail: true };
  if (verb === "hang") return { hang: true };
  if (verb === "overload") return { overload: true };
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
const overload = (response: ServerResponse) =>
  void response.writeHead(529, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
const usage = { input_tokens: 1, output_tokens: 1 };
let serial = 0;
const model = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const path = request.url ?? "";
  if (/^https?:/.test(path)) {
    refusedHosts.add(new URL(path).host);
    return void response.writeHead(403).end();
  }
  if (request.method !== "POST") return void response.writeHead(404).end("{}");
  const parsed = JSON.parse(body || "{}") as { tools?: Tool[]; input?: { type?: string; tools?: Tool[] }[]; messages?: { role: string; content: unknown }[]; model?: string };
  const tools = toolNames([...(parsed.tools ?? []), ...(Array.isArray(parsed.input) ? parsed.input : []).flatMap((item) => item.tools ?? [])]);
  const n = ++serial;
  if (path.includes("/responses")) {
    requests.push({ path, tools, body, model: parsed.model ?? "" });
    if (process.env.TRACE) writeFileSync(join(process.env.TRACE, `codex-${n}.json`), body);
    const input = parsed.input ?? [];
    const next = move("codex", JSON.stringify(input), tools, !!input.at(-1)?.type?.endsWith("_output"));
    if ("fail" in next) return refuse(response);
    if ("overload" in next) return overload(response);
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
    requests.push({ path, tools, body, model: parsed.model ?? "" });
    if (process.env.TRACE) writeFileSync(join(process.env.TRACE, `claude-${n}.json`), body);
    const last = parsed.messages?.at(-1);
    const answered = Array.isArray(last?.content) && last.content.some((part: { type?: string }) => part.type === "tool_result");
    const next = move("claudeAgent", JSON.stringify(parsed.messages), tools, answered);
    if ("fail" in next) return refuse(response);
    if ("overload" in next) return overload(response);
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
model.on("connect", (request, socket) => {
  refusedHosts.add(request.url ?? "?");
  socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
});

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

const options = { home: join(root, "review"), env: {
  HOME: home, USER: "verify", TMPDIR: dir("tmp"), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", LANG: "en_US.UTF-8",
} as NodeJS.ProcessEnv };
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
  execFileSync("git", ["init", "-q", project], { env: options.env });
  writeFileSync(join(project, "notes.txt"), "inside words");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["codex", "claude"]) symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
  const address = model.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  writeProfiles(origin);
  Object.assign(options.env, { HTTPS_PROXY: origin, HTTP_PROXY: origin, NO_PROXY: "127.0.0.1,localhost" });
  // `bin.mjs` runs only as the entry point, so the general runtime is a copy of it that first drops the app's mark.
  const dist = new URL("../runtime/dist/", import.meta.url).href;
  writeFileSync(generalEntry, `delete process.env.REVIEW_RUNTIME;\n${readFileSync(runtimeEntry, "utf8").replaceAll(`"./`, `"${dist}`)}`);
  const profiles = PROFILES.map((file) => readFileSync(file, "utf8"));

  const only = process.argv[2];
  for (const provider of (["codex", "claudeAgent"] as const).filter((p) => !only || p === only)) {
    console.log(provider);
    const first = requests.length;
    await models(provider);
    const reading = await readOnly(provider);
    await interrupts(provider);
    await failures(provider);
    await scope(provider);
    await approvals(provider);
    await questions(provider);
    await restarts(provider, reading);
    await writes(provider);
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
  for (const response of hung) response.destroy();
  model.close();
  if (process.env.KEEP) console.log(root, existsSync(join(root, "review/runtime")) ? readFileSync(join(root, "review/runtime/userdata/server-runtime.json"), { flag: "a+" }).length : "");
  else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
