import { writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Provider } from "../../../src/core/bridge/session";

export const MODEL = { codex: "gpt-6.1-terra", claudeAgent: "claude-sonnet-5-5" };

// ---- the mock model: the last `MOCK <verb> <text>` in the conversation says what it does ----

type Tool = { name?: string; type?: string; description?: string; tools?: Tool[] };
/** Every tool a request offers. Codex nests them in namespaces, and lists those its `exec` scripts can call in its description. */
const toolNames = (tools: Tool[] = []): string[] =>
  tools.flatMap((tool) => [
    ...(tool.tools ? toolNames(tool.tools) : [tool.name ?? tool.type ?? "?"]),
    ...(tool.name === "exec" ? [...(tool.description ?? "").matchAll(/^### `([^`]+)`/gm)].map((match) => match[1]!) : []),
  ]);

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
  if (verb === "escalate") return { script: `text(await tools.exec_command({ cmd: ${JSON.stringify(text)}, sandbox_permissions: "require_escalated", justification: "Allow this command to write in the disposable test checkout?" }))` };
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

export const SECRET = "sk-ant-verify0123456789abcdef";
const refuse = (response: ServerResponse) =>
  void response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `The mock refused key ${SECRET}` } }));
const overload = (response: ServerResponse) =>
  void response.writeHead(529, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
const usage = { input_tokens: 1, output_tokens: 1 };

/** The window sends real review prompts, so it supplies fixed moves in request order, or picks each from the conversation, instead of embedding MOCK lines. */
export async function startMockModel({ script, trace }: { script?: readonly string[] | ((conversation: string) => string | Promise<string>); trace?: string } = {}) {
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

  const respond = async (provider: Provider, conversation: string, tools: string[], answered: boolean) =>
    typeof script === "function" ? move(provider, await script(conversation), tools, false) : script ? move(provider, script[requests.length - 1] ?? "MOCK fail", tools, false) : move(provider, conversation, tools, answered);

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
      if (trace) writeFileSync(join(trace, `codex-${n}.json`), body);
      const input = parsed.input ?? [];
      const next = await respond("codex", JSON.stringify(input), tools, !!input.at(-1)?.type?.endsWith("_output"));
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
      if (trace) writeFileSync(join(trace, `claude-${n}.json`), body);
      const last = parsed.messages?.at(-1);
      const answered = Array.isArray(last?.content) && last.content.some((part: { type?: string }) => part.type === "tool_result");
      const next = await respond("claudeAgent", JSON.stringify(parsed.messages), tools, answered);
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

  await new Promise<void>((resolve, reject) => model.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = model.address();
  if (!address || typeof address === "string") throw Error("No local model address");
  const origin = `http://127.0.0.1:${address.port}`;
  const proxy = { HTTPS_PROXY: origin, HTTP_PROXY: origin, NO_PROXY: "127.0.0.1,localhost" };
  const close = () => {
    for (const response of hung) response.destroy();
    model.close();
    model.closeAllConnections();
  };
  return { origin, proxy, requests, refusedHosts, hung, lastResult, close };
}
