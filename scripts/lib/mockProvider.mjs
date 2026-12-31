// A mock model and the provider setup that points an installed `codex` or `claude` CLI at it, so a script starts a
// real writer and nothing is billed. The model answers every call with one fixed reply. It can also hold its answers
// open until the script lets them go, which keeps a writer working for as long as a step needs.
//
//   const mock = createMockModel("the reply");
//   await mock.listen();
//   writeProviderConfig(userHome, mock.origin);   // a temporary HOME, never the user's own
//   mock.hold();
//   ...start a writer, and do what needs a working one...
//   mock.release();
//   mock.close();
import { accessSync, constants, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

/** The provider CLIs a script can use, in the order it tries them, with the names the review app knows them by. */
export const PROVIDERS = [
  { cli: "codex", provider: "codex", name: "Codex", model: "gpt-6.1-terra" },
  { cli: "claude", provider: "claudeAgent", name: "Claude", model: "claude-sonnet-5-5" },
];

const usage = { input_tokens: 1, output_tokens: 1 };

/** The events of one whole answer, in the shape the request's API streams them. Null for a request that is no model call. */
function answer(request, body, reply) {
  if (request.method === "POST" && request.url.includes("/responses")) {
    const item = {
      type: "message",
      id: "msg_1",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: reply, annotations: [] }],
    };
    return [
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "resp_1", output: [item], usage: { ...usage, total_tokens: 2 } },
      },
    ];
  }
  if (request.method === "POST" && /\/messages(\?|$)/.test(request.url)) {
    const model = JSON.parse(body).model;
    return [
      {
        type: "message_start",
        message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
      { type: "message_stop" },
    ];
  }
  return null;
}

function sse(response, events) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}

/**
 * A model on 127.0.0.1 that speaks the Responses API and the Messages API and answers `reply` to every call.
 *
 * - `requests` lists every request it got, as `{ url, body }`, in order. A held call is listed as soon as it arrives.
 * - `listen()` starts it, and `origin` is its address from then on.
 * - `hold()` makes it keep every model call from now on open and unanswered. `release()` answers the calls it holds
 *   and goes back to answering at once. `open(text)` counts the held calls whose body has `text`, or all of them.
 * - `close()` drops what it still holds and stops it.
 */
export function createMockModel(reply) {
  const requests = [];
  const held = new Set();
  let holding = false;
  const server = createServer(async (request, response) => {
    let body = "";
    try {
      for await (const chunk of request) body += chunk;
    } catch {
      // The caller went away while it was sending, as a writer does when its host is stopped by force.
      return response.destroy();
    }
    requests.push({ url: request.url, body });
    const events = answer(request, body, reply);
    if (events === null) return response.writeHead(404, { "content-type": "application/json" }).end("{}");
    if (holding) {
      // Nothing is written while a call is held, not even the headers, so the caller sees a model that is slow to start.
      const released = await new Promise((done) => {
        const call = { body, release: () => done(true) };
        held.add(call);
        response.once("close", () => {
          held.delete(call);
          done(false);
        });
      });
      if (!released) return;
    }
    sse(response, events);
  });
  return {
    requests,
    get origin() {
      return `http://127.0.0.1:${server.address().port}`;
    },
    listen: () => new Promise((done) => server.listen(0, "127.0.0.1", done)),
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      const calls = [...held];
      held.clear();
      for (const call of calls) call.release();
      return calls.length;
    },
    open: (text) => [...held].filter((call) => text === undefined || call.body.includes(text)).length,
    close() {
      holding = false;
      held.clear();
      server.close();
      // A held call, or a connection a CLI keeps for its next call, would otherwise keep the script from ending.
      server.closeAllConnections();
    },
  };
}

/**
 * Points both provider CLIs at the mock model, through the config each reads from the home folder `home`. That must be
 * a temporary folder a script hands its processes as HOME, since these files would replace a person's own setup.
 */
export function writeProviderConfig(home, origin) {
  mkdirSync(path.join(home, ".codex"), { recursive: true });
  writeFileSync(
    path.join(home, ".codex", "config.toml"),
    `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "${origin}/v1"\nwire_api = "responses"\n`,
  );
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(
    path.join(home, ".claude", "settings.json"),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "smoke", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }),
  );
}

/** The variables that make a provider CLI take `home` for the user's home folder, on this platform. */
export function homeEnv(home) {
  // On Windows both CLIs ask the system for the profile folder, which is USERPROFILE, and never read HOME.
  return process.platform === "win32" ? { HOME: home, USERPROFILE: home } : { HOME: home };
}

function runnable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    // Windows has no execute bit. A file with one of the PATHEXT endings runs.
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where `name` is on the PATH of `env`, as the system would find it, or null. It asks no shell. */
export function findCommand(name, env = process.env) {
  // A copy of the environment on Windows can spell the variable `Path`.
  const value = (key) => env[Object.keys(env).find((k) => k.toUpperCase() === key) ?? key] ?? "";
  const endings = process.platform === "win32" ? (value("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const entry of value("PATH").split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (dir === "") continue;
    for (const ending of endings) {
      const file = path.join(dir, name + ending);
      if (runnable(file)) return file;
    }
  }
  return null;
}

/** The first of `PROVIDERS` whose CLI is installed, with `path` as where it is, or null when none is. */
export function installedProvider(env = process.env) {
  for (const provider of PROVIDERS) {
    const found = findCommand(provider.cli, env);
    if (found !== null) return { ...provider, path: found };
  }
  return null;
}
