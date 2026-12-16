import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fail, ok, parseThreadId, type Result, type SessionActivity, type ThreadId } from "../types";
import { packageRoot } from "../packageRoot";
import { createThreadBridge, type Run } from "./t3";

const activityShape = z.object({
  thread: z.object({ status: z.string(), model: z.string(), providerInstanceId: z.string(), pendingRequestCount: z.number().int().nonnegative() }),
  messages: z.array(z.object({ role: z.enum(["user", "assistant", "system"]), text: z.string() })).max(20),
  error: z.string().nullable().default(null),
});

type Options = {
  home: string;
  entry?: string;
  startupMs?: number;
  env?: NodeJS.ProcessEnv;
};

function environment(source: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^(T3CODE_|OTEL_|REVIEW_T3_|VITE_DEV_SERVER_URL$|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$|REVIEW_PARENT_IPC$|CLAUDECODE$|CODEX_THREAD_ID$)/i.test(key)) env[key] = value;
  }
  return {
    ...env,
    REVIEW_HOME: home,
    REVIEW_RUNTIME: "private",
    T3CODE_HOME: join(home, "runtime"),
    T3CODE_NO_BROWSER: "true",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_LAN: "false",
    T3CODE_TAILSCALE_SERVE: "false",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  };
}

function ownsState(file: string, child: ChildProcess): boolean {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false;
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state.pid === child.pid && /^http:\/\/127\.0\.0\.1:\d+$/.test(state.origin);
  } catch {
    return false;
  }
}

async function stop(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    child.kill("SIGTERM");
  });
}

const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

/** One lazy server per running review app. Its CLI discovers only the owned server through this private home. */
export function createPrivateRuntime(options: Options) {
  const home = resolve(options.home);
  const env = environment(options.env ?? process.env, home);
  const dir = join(home, "runtime");
  const state = join(dir, "userdata", "server-runtime.json");
  const entry = options.entry ?? fileURLToPath(new URL("runtime/dist/bin.mjs", packageRoot()));
  const cli = fileURLToPath(new URL("bin/review.mjs", packageRoot()));
  const skill = fileURLToPath(new URL("skills/use-review/SKILL.md", packageRoot()));
  const node = process.execPath;
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  const shutdown = new AbortController();
  let active: ChildProcess | undefined;
  let starting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  async function launch() {
    if (!existsSync(entry)) throw new Error("Private runtime missing. Run pnpm --dir runtime install and pnpm --dir runtime build.");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const child = spawn(node, [entry, "serve", "--host", "127.0.0.1", "--base-dir", dir], {
      env: { ...env, REVIEW_PARENT_IPC: "1" }, cwd: dir, windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    active = child;
    let failure = "";
    child.stderr?.setEncoding("utf8").on("data", (text: string) => { failure = (failure + text).slice(-1200); });
    child.on("error", (error) => { failure = error.message; });
    child.once("close", () => { if (active === child) active = undefined; });
    const deadline = Date.now() + (options.startupMs ?? 30_000);
    while (!shutdown.signal.aborted && active === child && Date.now() < deadline) {
      if (ownsState(state, child)) return;
      await delay(50);
    }
    if (!shutdown.signal.aborted) await stop(child);
    throw new Error(shutdown.signal.aborted ? "Review Assistant is closing." :
      "Private runtime failed to start. " + (failure.trim() || "No matching local server became ready."));
  }

  async function ready() {
    if (shutdown.signal.aborted) throw new Error("Review Assistant is closing.");
    if (starting) return starting;
    if (active && ownsState(state, active)) return;
    if (active && active.exitCode === null && active.signalCode === null) throw new Error("Private server identity changed. Restart Review Assistant.");
    starting = launch().finally(() => { starting = undefined; });
    return starting;
  }

  async function command(args: string[], stdin: string, timeout: number, cwd: string): Promise<Run> {
    await ready();
    if (!active || !ownsState(state, active) || shutdown.signal.aborted) throw new Error("Private runtime is unavailable.");
    return new Promise((done) => {
      const child = execFile(node, [entry, ...args], {
        cwd, env, timeout, windowsHide: true, signal: shutdown.signal, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        done({ code: error ? (typeof error.code === "number" ? error.code : null) : 0, stdout,
          stderr: stderr || error?.message || "", timedOut: !!error?.killed && !shutdown.signal.aborted });
      });
      child.stdin?.on("error", () => {}).end(stdin, "utf8");
    });
  }

  async function register(cwd: string) {
    const result = await command(["project", "add", resolve(cwd)], "", 30_000, cwd);
    if (result.code !== 0 && !/An active project already exists for /.test(result.stderr + result.stdout)) {
      throw new Error(result.stderr || result.stdout || "Unable to register this checkout.");
    }
  }

  async function activity(thread: ThreadId): Promise<Result<SessionActivity>> {
    if (!parseThreadId(thread)) return fail("usage", "Invalid thread id.");
    try {
      const result = await command(["thread", "show", thread, "--json", "--messages", "20"], "", 15_000, dir);
      if (result.code !== 0) return fail("unavailable", result.stderr || "Unable to read session activity.");
      const parsed = activityShape.safeParse(JSON.parse(result.stdout));
      return parsed.success ? ok(parsed.data) : fail("unavailable", "The private runtime returned an unfamiliar session record.");
    } catch (error) {
      return fail("unavailable", errorText(error));
    }
  }

  const bridge = createThreadBridge(async (args, message, timeoutMs, cwd = dir) => {
    try {
      if (args[0] === "start") {
        const provider = env.REVIEW_PROVIDER || "codex";
        const model = env.REVIEW_MODEL || (provider === "codex" ? "gpt-6.3-astra" : "claude-opus-5-5");
        if (provider !== "codex" && provider !== "claudeAgent") throw new Error("Choose codex or claudeAgent as REVIEW_PROVIDER.");
        const effort = provider === "codex" ? "reasoningEffort=high" : "effort=high";
        args = ["start", "--provider", provider, "--model", model, "--option", effort, ...args.slice(1)];
        await register(cwd);
        message += `\nRead the bundled use-review instructions at ${JSON.stringify(skill)} before starting.`;
        message += `\nUse REVIEW_RUNTIME=private and node ${JSON.stringify(cli)} for every review command, even if another version is on PATH.`;
      }
      return await command(["thread", ...args], message, timeoutMs, cwd);
    } catch (e) {
      return { code: null, stdout: "", stderr: errorText(e), timedOut: false };
    }
  }, { links: false, statusTimeoutMs: 15_000, timeoutMs: 30_000 });

  return {
    bridge: { ...bridge, activity, registersCheckout: true }, ready, register,
    close() {
      shutdown.abort();
      return closing ??= active ? stop(active) : Promise.resolve();
    },
  };
}
