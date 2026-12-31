import { createHash } from "node:crypto";
import type { AgentRuntime } from "../agentRuntime";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fail, ok, parseThreadId, type Result, type StartInput, type StartResult, type ThreadId } from "../types";
import { packageRoot } from "../packageRoot";
import {
  agentOptionsShape, carriedOn, controlMessage, PROVIDERS, readActivity, readAnswer, readControl, RUNTIME_MODE, safeText, sessionControlShape, shownShape,
  type AgentOptions, type ControlAck, type ControllableActivity, type RunAnswer, type SessionControl,
} from "./session";
import { savedModels } from "./modelCache";
import { EFFORT_OPTION, findModel, providerChoice, refreshedCatalog, supportsEffort, type ModelCatalog } from "./models";
import { createThreadBridge, type Run } from "./threads";

/** The runtime starts the run that carries on just after it opens, so a cancelled run is read again after this long. */
const RESUME_MS = 1500;
/** How long a person who asks for the models waits for the check the runtime makes as it opens. */
const MODELS_MS = 15_000;

const issues = (error: z.ZodError) => error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

type Options = {
  home: string;
  entry?: string;
  startupMs?: number;
  modelsMs?: number;
  env?: NodeJS.ProcessEnv;
};

function environment(source: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^(T3CODE_|OTEL_|REVIEW_T3_|REVIEW_WRITER_TOKEN$|REVIEW_MANAGED$|VITE_DEV_SERVER_URL$|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$|REVIEW_PARENT_IPC$|CLAUDECODE$|CODEX_THREAD_ID$)/i.test(key)) env[key] = value;
  }
  // Only the provider subprocess needs installer paths for node and the local CLIs.
  if (process.platform === "darwin" && env.PATH?.split(":").every(d => ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].includes(d))) {
    env.PATH += ":/opt/homebrew/bin:/usr/local/bin" + (env.HOME?.startsWith("/") ? ":" + join(env.HOME, ".local/bin") : "");
  }
  return {
    ...env,
    REVIEW_HOME: home,
    REVIEW_RUNTIME: "private",
    REVIEW_MANAGED: "1",
    T3CODE_HOME: join(home, "runtime"),
    T3CODE_NO_BROWSER: "true",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_LAN: "false",
    T3CODE_TAILSCALE_SERVE: "false",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  };
}

// Windows can report a dead pid before Node delivers the child's exit event.
// Only a definite absence permits another server to take over this home.
function exited(child: ChildProcess): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  if (!child.pid) return false;
  try {
    process.kill(child.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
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
  const grants = new Map<string, { thread: ThreadId; run: string }>();
  let active: ChildProcess | undefined;
  let openedAt: number | null = null;
  let starting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  async function launch() {
    if (!existsSync(entry)) throw new Error("Private runtime missing. Reinstall revdoc, or run pnpm --dir runtime install --frozen-lockfile and pnpm --dir runtime build from source. Then retry.");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    openedAt = Date.now();
    const child = spawn(node, [entry, "serve", "--host", "127.0.0.1", "--base-dir", dir], {
      env: { ...env, REVIEW_PARENT_IPC: "1" }, cwd: dir, windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    active = child;
    grants.clear();
    child.on("message", message => {
      if (active !== child || !message || typeof message !== "object") return;
      const grant = z.object({ kind: z.literal("review:writer"), hash: z.string().regex(/^[0-9a-f]{64}$/), thread: z.string(), run: z.string().min(1) }).safeParse(message);
      if (!grant.success) return;
      const thread = parseThreadId(grant.data.thread);
      if (!thread) return;
      for (const [hash, prior] of grants) if (prior.thread === thread) grants.delete(hash);
      grants.set(grant.data.hash, { thread, run: grant.data.run });
    });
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
    throw new Error(shutdown.signal.aborted ? "revdoc is closing." :
      "Private runtime failed to start. " + (failure.trim() || "No matching local server became ready."));
  }

  async function ready() {
    if (shutdown.signal.aborted) throw new Error("revdoc is closing.");
    if (starting) return starting;
    if (active && !exited(active)) {
      if (ownsState(state, active)) return;
      throw new Error("Private server identity changed. Restart revdoc.");
    }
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

  const choiceFor = (provider: AgentOptions["provider"], model?: string, effort?: string) =>
    providerChoice(provider, savedModels(dir, provider, null), model, effort);

  function defaultAgent(): AgentOptions {
    const provider = env.REVIEW_PROVIDER || "codex";
    if (provider !== "codex" && provider !== "claudeAgent") throw new Error("Choose codex or claudeAgent as REVIEW_PROVIDER.");
    const chosen = agentOptionsShape.safeParse(choiceFor(provider, env.REVIEW_MODEL, env.REVIEW_EFFORT));
    if (!chosen.success) throw new Error(`Check REVIEW_MODEL and REVIEW_EFFORT. ${issues(chosen.error)}`);
    return chosen.data;
  }

  async function activity(thread: ThreadId): Promise<Result<ControllableActivity>> {
    if (!parseThreadId(thread)) return fail("usage", "Invalid thread id.");
    try {
      const result = await command(["thread", "show", thread, "--json", "--session", "--messages", "20"], "", 15_000, dir);
      if (result.code !== 0) return fail("unavailable", safeText(result.stderr) || "Unable to read session activity.");
      const parsed = shownShape.safeParse(JSON.parse(result.stdout));
      return parsed.success ? ok(readActivity(parsed.data)) : fail("unavailable", "The private runtime returned an unfamiliar session record.");
    } catch (error) {
      return fail("unavailable", errorText(error));
    }
  }

  async function answer(thread: ThreadId, run: string): Promise<Result<RunAnswer | null>> {
    let read = await activity(thread);
    if (read.ok && carriedOn(read.data.session?.runs ?? [], run)?.status === "cancelled") {
      await delay(RESUME_MS, undefined, { signal: shutdown.signal }).catch(() => undefined);
      read = await activity(thread);
    }
    return read.ok ? readAnswer(read.data, run) : read;
  }

  async function control(thread: ThreadId, input: SessionControl): Promise<Result<ControlAck>> {
    if (!parseThreadId(thread)) return fail("usage", "Invalid thread id.");
    const checked = sessionControlShape.safeParse(input);
    if (!checked.success) return fail("usage", issues(checked.error));
    try {
      // An interrupt waits up to 15 s for the provider to confirm it.
      const result = await command(["thread", "control", thread, "-"], controlMessage(checked.data), 45_000, dir);
      if (result.timedOut) return fail("unavailable", "The session did not confirm in time. Check its state before trying again.");
      if (result.code !== 0) return fail("unavailable", safeText(result.stderr) || "The session could not be reached.");
      return readControl(checked.data, JSON.parse(result.stdout));
    } catch (error) {
      return fail("unavailable", errorText(error));
    }
  }

  const readModels = () => {
    const open = active !== undefined && ownsState(state, active);
    return PROVIDERS.map(provider => savedModels(dir, provider, open ? openedAt : null));
  };
  // A failed probe can replace the runtime files with an empty list or presets.
  // Keep the last usable catalogue across window reloads. Execution still checks
  // the runtime directly, and a successful empty list clears the saved models.
  let lastCatalog: ModelCatalog | undefined;
  const remember = (next: ModelCatalog) => lastCatalog = refreshedCatalog(lastCatalog, next);
  let checking: Promise<ModelCatalog> | undefined;
  function models({ start = false }: { readonly start?: boolean } = {}): Promise<ModelCatalog> {
    if (start && checking) return checking;
    const saved = remember({ providers: readModels(), problem: null });
    if (!start) return Promise.resolve(saved);
    checking = refreshModels().then(remember).finally(() => { checking = undefined; });
    return checking;
  }

  async function refreshModels(): Promise<ModelCatalog> {
    try {
      // Boot already schedules a probe. An existing runtime must actually run a
      // new one, even if its previous snapshot was written during this session.
      const previous = active && ownsState(state, active) ? readModels() : undefined;
      await ready();
      if (previous && active?.connected) active.send("review:refresh-providers", () => {});
      const deadline = Date.now() + (options.modelsMs ?? MODELS_MS);
      let providers = readModels();
      const fresh = () => providers.every((p, i) => p.source === "live" && p.checkedAt !== previous?.[i]?.checkedAt);
      while (!fresh() && Date.now() < deadline) {
        await delay(100, undefined, { signal: shutdown.signal });
        providers = readModels();
      }
      return { providers, problem: fresh() ? null : "The runtime hasn't finished checking every provider. Try again in a moment." };
    } catch (error) {
      return { providers: readModels(), problem: shutdown.signal.aborted ? "revdoc is closing." : safeText(errorText(error), 300) };
    }
  }

  const invoke = async (args: readonly string[], message: string, timeoutMs: number, cwd = dir): Promise<Run> => {
    try {
      const run = await command(["thread", ...args], message, timeoutMs, cwd);
      return run.code === 0 ? run : { ...run, stderr: safeText(run.stderr) };
    } catch (e) {
      return { code: null, stdout: "", stderr: errorText(e), timedOut: false };
    }
  };
  const settings = { links: false, runs: true, statusTimeoutMs: 15_000, timeoutMs: 30_000 };
  const threads = createThreadBridge(invoke, settings);

  /** The runtime refuses a model or effort the provider does not list, so a start never runs on another one. */
  async function start({ agent, attachments, ...input }: StartInput & { readonly agent?: AgentOptions }): Promise<StartResult> {
    let chosen: AgentOptions;
    let option: string[] = [];
    try {
      const checked = agent === undefined ? null : agentOptionsShape.safeParse(agent);
      if (checked?.success === false) return { kind: "failed", error: `This agent cannot be started. ${issues(checked.error)}` };
      chosen = checked?.data ?? defaultAgent();
      const { provider, model, effort } = chosen;
      const levels = findModel(savedModels(dir, provider, null), model)?.efforts;
      if (!supportsEffort(levels, effort)) {
        const field = agent ? "effort" : "REVIEW_EFFORT";
        return { kind: "failed", error: `Check ${field} for ${model}. Refresh models and choose an available reasoning level.` };
      }
      // A model without an effort descriptor must start without an option, even for legacy settings.
      if (levels?.length !== 0) option = ["--option", `${EFFORT_OPTION[provider]}=${effort}`];
      await register(input.cwd);
    } catch (e) {
      return { kind: "failed", error: safeText(errorText(e)) };
    }
    const { provider, model, access } = chosen;
    if (attachments?.length && access !== "read-only") return { kind: "failed", error: "Chat files require read-only access." };
    const flags = [
      "--provider", provider, "--model", model, ...option,
      ...(access === undefined ? [] : ["--runtime-mode", RUNTIME_MODE[access]]),
    ];
    // A command grant and a successful write are separate events. Codex can run an
    // approved command while keeping the checkout read-only.
    const grants = access === "ask" ? [
      "Explain each requested permission and limit it to the exact action needed.",
      ...(provider === "codex" ? [
        "For a command that must write, ask for write access for that command and identify the affected paths. An ordinary command approval can still leave files read-only.",
      ] : []),
      "If the reviewer declines, stop and report what is blocked. Check the result of each command before continuing, especially the commit and reply. Never repeat a write whose outcome is uncertain.",
    ] : [];
    // A read-only session has no way to run the CLI. The app reads its last message instead.
    const instructions = access === "read-only"
      ? "You can read files here and nothing else. Give your whole answer in your last message."
      : `Read the bundled use-review instructions at ${JSON.stringify(skill)} before starting.` +
        `\nUse node ${JSON.stringify(cli)} for every review command, even if another version is on PATH.`;
    return createThreadBridge(
      ([command = "start", ...args], message, timeoutMs, cwd) => command === "start" && attachments?.length
        ? invoke([command, ...flags, "--review-files", ...args], JSON.stringify({ message, attachments }), timeoutMs, cwd)
        : invoke([command, ...flags, ...args], message, timeoutMs, cwd),
      settings,
    ).start({ ...input, message: [input.message, instructions, ...grants].join("\n") });
  }

  const writerGrant = (token: string) => active?.connected ? grants.get(createHash("sha256").update(token).digest("hex")) ?? null : null;
  // A credential is kept after its turn has ended, so a thread named here may have stopped. The caller asks.
  const writerThreads = () => active?.connected ? Array.from(grants.values(), (grant) => grant.thread) : [];
  const bridge = { writerGrant, writerThreads, ...threads, defaultAgent, providerChoice: choiceFor, start, activity, answer, control, models } satisfies AgentRuntime;

  return {
    bridge, ready, register,
    close() {
      shutdown.abort();
      return closing ??= active ? stop(active) : Promise.resolve();
    },
  };
}
