// Launches dist/bin.mjs in a throwaway home, checks the CLI against it, and shuts it down.
//   node scripts/smoke.mjs           server, project and thread commands, native modules, shutdown
//   node scripts/smoke.mjs --turns   also runs one Codex and one Claude turn. The installed CLIs talk
//                                    to a mock model on this machine, so nothing is billed.
// RUNTIME_EXEC picks the host binary, for example Electron's. Set KEEP=1 to keep the home.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const review = process.argv.includes("--review");
const turns = review || process.argv.includes("--turns");
const bin = path.resolve(import.meta.dirname, "../dist/bin.mjs");
const exec = process.env.RUNTIME_EXEC || process.execPath;
const root = mkdtempSync(path.join(tmpdir(), "ra-runtime-smoke-"));
const dir = (name) => {
  const target = path.join(root, name);
  mkdirSync(target, { recursive: true });
  return target;
};
const home = dir("home");
const repo = dir("repo");
const binDir = dir("bin");
const runtimeState = path.join(root, "t3/userdata/server-runtime.json");

// Built from nothing, so no T3CODE_*, API key or real home reaches the server or its agents.
const env = {
  ...(process.env.DEVELOPER_DIR && { DEVELOPER_DIR: process.env.DEVELOPER_DIR }),
  HOME: home,
  USER: "smoke",
  TMPDIR: dir("tmp"),
  PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
  SHELL: "/bin/sh",
  LANG: "en_US.UTF-8",
  T3CODE_HOME: path.join(root, "t3"),
  T3CODE_NO_BROWSER: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  ELECTRON_RUN_AS_NODE: "1",
};
// Async, because the mock model answers from this process while a command waits.
const cli = async (...args) => {
  const input = typeof args.at(-1) === "object" ? args.pop() : undefined;
  const result = promisify(execFile)(exec, [bin, ...args], { env, cwd: repo, timeout: 120_000 });
  if (input) result.child.stdin.end(JSON.stringify(input));
  return (await result).stdout;
};
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createTcpServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const REPLY = "smoke reply";
const requests = [];
const sse = (response, events) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
};
const usage = { input_tokens: 1, output_tokens: 1 };
const mockModel = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push({ url: request.url, body });
  if (request.method === "POST" && request.url.includes("/responses")) {
    const item = {
      type: "message",
      id: "msg_1",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: REPLY, annotations: [] }],
    };
    return sse(response, [
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "resp_1", output: [item], usage: { ...usage, total_tokens: 2 } },
      },
    ]);
  }
  if (request.method === "POST" && /\/messages(\?|$)/.test(request.url)) {
    const model = JSON.parse(body).model;
    return sse(response, [
      {
        type: "message_start",
        message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: REPLY } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
      { type: "message_stop" },
    ]);
  }
  response.writeHead(404, { "content-type": "application/json" }).end("{}");
});

let server;
let log = "";
try {
  execFileSync("git", ["init", "-q", repo], { env });
  symlinkSync(process.execPath, path.join(binDir, "node"));
  if (turns) {
    for (const name of ["codex", "claude"]) {
      symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), path.join(binDir, name));
    }
    await new Promise((resolve) => mockModel.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${mockModel.address().port}`;
    mkdirSync(path.join(home, ".codex"));
    writeFileSync(
      path.join(home, ".codex/config.toml"),
      `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "${origin}/v1"\nwire_api = "responses"\n`,
    );
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(
      path.join(home, ".claude/settings.json"),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "smoke", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }),
    );
  }

  if (review) {
    const { verifyHandoff } = await import("../../scripts/verify/handoff.mjs");
    await verifyHandoff({ env, repo, home, requests, reply: REPLY });
  } else {
    const port = await freePort();
    const started = performance.now();
    server = spawn(exec, [bin, "serve", "--host", "127.0.0.1", "--port", String(port)], { env, cwd: repo });
    for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (log += chunk));
    while (!existsSync(runtimeState)) {
      assert.equal(server.exitCode, null, "server exited during startup");
      assert.ok(performance.now() - started < 60_000, "server did not become ready");
      await sleep(100);
    }
    const state = JSON.parse(readFileSync(runtimeState, "utf8"));
    assert.equal(state.pid, server.pid);
    const environment = await (await fetch(`${state.origin}/.well-known/t3/environment`)).json();
    assert.equal(environment.orchestrationProtocolVersion, 2);
    console.log(`ready on ${state.origin} in ${Math.round(performance.now() - started)} ms`);

    assert.match(await cli("status"), /Service\s+not installed/);
    assert.match(await cli("project", "add", repo), /Added project/);
    assert.deepEqual(JSON.parse(await cli("thread", "list", "--json")), []);
    console.log("status, project add and thread list work");

    const loaded = execFileSync(
      exec,
      [
        "-e",
        `const load = require("node:module").createRequire(${JSON.stringify(bin)});
         for (const name of ["koffi", "ffi-rs", "@ff-labs/fff-node", "playwright-core"]) load(name);
         const pty = load("node-pty").spawn("/bin/sh", ["-c", "echo pty-ok"], {});
         pty.onData((data) => process.stdout.write(data));
         pty.onExit(() => process.exit());`,
      ],
      { env, encoding: "utf8", timeout: 30_000 },
    );
    assert.match(loaded, /pty-ok/);
    console.log("native modules load and a terminal runs");

    if (turns) {
      for (const [provider, model] of [["codex", "gpt-5.5"], ["claudeAgent", "claude-sonnet-5-5"]]) {
        const before = requests.length;
        const output = await cli("thread", "start", repo, "Say hello", "--provider", provider, "--model", model, "--wait", "--json");
        assert.match(output, new RegExp(REPLY), output);
        const sent = requests.slice(before).map((entry) => entry.body).join("\n");
        assert.match(sent, /delegate_task/, `${provider} was not offered the delegation tools`);
        console.log(`${provider} turn completed with delegation tools attached`);
        const data = Buffer.from("A private file with sample code 328941.");
        const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
        const start = requests.length;
        const answer = await cli("thread", "start", repo, "-", "--provider", provider, "--model", model,
          "--review-files", "--runtime-mode", "read-only", "--wait", "--json", {
            message: "Describe both files.",
            attachments: [
              { name: "test.txt", type: "file", mimeType: "text/plain", sizeBytes: data.length, data: data.toString("base64") },
              { name: "test.png", type: "image", mimeType: "image/png", sizeBytes: image.length, data: image.toString("base64") },
            ],
          });
        assert.match(answer, new RegExp(REPLY), answer);
        const payload = requests.slice(start).map(entry => entry.body).join("\n");
        assert.match(payload, /328941/);
        assert.match(payload, /iVBOR/);
        console.log(`${provider} received both private attachments`);
      }
    }

    const exited = new Promise((resolve) => server.once("exit", (code, signal) => resolve({ code, signal })));
    server.kill("SIGTERM");
    const exit = await Promise.race([exited, sleep(15_000).then(() => null)]);
    assert.ok(exit, "server did not stop within 15 s");
    assert.ok(!existsSync(runtimeState), "server left server-runtime.json behind");
    console.log(`stopped cleanly (${JSON.stringify(exit)})`);
  }
} catch (error) {
  console.error(error.stdout ?? "", error.stderr ?? "");
  console.error(log.slice(-6000));
  console.error("model requests:", requests.map((entry) => entry.url));
  throw error;
} finally {
  if (server?.exitCode === null) server.kill("SIGKILL");
  mockModel.close();
  if (process.env.KEEP) console.log(root);
  else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
