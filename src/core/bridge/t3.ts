import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { z } from "zod";
import { zBranded } from "../parse";
import { parseThreadId, REF_PATTERN, type AgentBridge, type SendResult, type Shown, type StartResult, type StatusResult } from "../types";

const TIMEOUT_MS = 15_000;
/** A status reading is asked for every 3 s while a dive is in progress, so one that takes longer than this is given up on. */
const STATUS_TIMEOUT_MS = 5000;
/** A start that makes a worktree checks the repo out first, which a large repo takes a while over. */
const START_TIMEOUT_MS = 120_000;

const WINDOWS = process.platform === "win32";

export function resolveT3Cli(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const fallback =
    platform === "win32" ? win32.join(env.USERPROFILE ?? homedir(), ".t3", "bin", "t3.cmd") : posix.join(env.HOME ?? homedir(), ".t3", "bin", "t3");
  return env.REVIEW_T3_CLI || env.T3CODE_CLI_PATH || fallback;
}

export type Run = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

/**
 * Runs `t3 thread <args>`. On Windows that goes through cmd.exe, which a .cmd needs, with every argument quoted; each
 * one is a fixed token, an id or a ref checked against its pattern, or a thread title cut down by `safeTitle`, so none
 * holds a quote or a `%`. Elsewhere the CLI runs directly, with no shell. Messages travel on stdin and the project is
 * named by the folder the CLI runs in, so no other user-written text reaches the command line.
 */
function runThread(cli: string, args: readonly string[], stdin: string, timeoutMs: number, cwd?: string): Promise<Run> {
  return new Promise((resolve) => {
    const child = WINDOWS
      ? spawn("cmd.exe", ["/d", "/s", "/c", `""${cli}" thread ${args.map((a) => `"${a}"`).join(" ")}"`], {
          windowsVerbatimArguments: true,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          cwd,
        })
      : spawn(cli, ["thread", ...args], { stdio: ["pipe", "pipe", "pipe"], cwd });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (!WINDOWS) child.kill("SIGKILL");
      else if (child.pid !== undefined) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + e.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin, "utf8");
  });
}

const startShape = z.object({ threadId: zBranded(z.string(), parseThreadId, "thread id"), runId: z.string().nullish() });
const sentShape = z.object({ runId: z.string() });
/**
 * The worktree a thread runs in. The app only tells the user of one, so a field T3 drops or reshapes reads as none and
 * never costs the rest of the reading.
 */
const worktreePath = z.string().nullable().catch(null);
/** All the bridge reads of `thread show`: where the thread is in T3, and the worktree it runs in. */
const showShape = z.object({ thread: z.object({ link: z.string(), worktreePath }) });
/**
 * All the bridge reads of `thread show` for a dive's status. It names no message field, so no message is ever parsed.
 * `status` is T3's own word, kept as a string, since T3 may grow one the app has not seen.
 */
const statusShape = z.object({
  thread: z.object({
    status: z.string(),
    activeRunId: z.string().nullable(),
    latestRunId: z.string().nullable(),
    pendingRequestCount: z.number().default(0),
    pendingBackgroundTasks: z.array(z.unknown()).optional(),
    link: z.string().optional(),
    worktreePath,
  }),
});
/** What `thread show` says of a thread T3 no longer has. */
const THREAD_GONE = /is no longer available/i;
/** What `thread send` says of a thread T3 no longer has (M7), naming that thread, so no other words that happen to say "not found" read as gone. */
const sendGone = (thread: string): string => `Thread ${thread} was not found.`;
/** A link the window can follow: its open handler passes only these to the browser, so any other string would be a dead button. */
const WEB_LINK = /^https?:\/\/./i;

const TITLE_MAX = 80;

/**
 * A thread title is the user's words, or an agent's, so before it goes on the command line it keeps only characters cmd.exe
 * treats as plain inside quotes. An empty result leaves the title to T3, which takes the message's first line.
 */
export function safeTitle(title: string): string | null {
  const kept = title.replace(/[^A-Za-z0-9 ,.'()?+=/_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX).trim();
  return kept.length === 0 ? null : kept;
}

const parseJson = <T>(stdout: string, shape: z.ZodType<T>, command: string): { ok: true; value: T } | { ok: false; error: string } => {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { ok: false, error: `t3 thread ${command} printed something other than JSON: ${stdout.slice(0, 200)}` };
  }
  const parsed = shape.safeParse(json);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: `t3 thread ${command} changed shape: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
};

const describeFailure = (run: Run, timeoutMs: number): string =>
  run.timedOut
    ? `t3 did not answer within ${timeoutMs / 1000} s`
    : run.stderr.trim() || run.stdout.trim() || `t3 exited with code ${run.code ?? "unknown"}`;

export function createT3Bridge(options: { cli?: string; timeoutMs?: number; startTimeoutMs?: number; statusTimeoutMs?: number } = {}): AgentBridge {
  const cli = options.cli ?? resolveT3Cli();
  const invalid = WINDOWS && /["%\r\n]/.test(cli);
  return createThreadBridge((...args) => runThread(cli, ...args), {
    ...options,
    unavailable: invalid ? `the t3 CLI path ${JSON.stringify(cli)} contains characters cmd.exe would misread` : undefined,
  });
}

export type ThreadRunner = (args: readonly string[], stdin: string, timeoutMs: number, cwd?: string) => Promise<Run>;

/**
 * The same thread protocol is available in the private server, where external links have no destination. With `runs`,
 * a start or send also names the run it made, so its answer can be told from an earlier one.
 */
export function createThreadBridge(
  invoke: ThreadRunner,
  options: { unavailable?: string; links?: boolean; runs?: boolean; timeoutMs?: number; startTimeoutMs?: number; statusTimeoutMs?: number } = {},
): AgentBridge {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
  const statusTimeoutMs = options.statusTimeoutMs ?? STATUS_TIMEOUT_MS;
  const unusable = options.unavailable ?? "";
  const usable = !unusable;

  return {
    runtimeKind: "external",
    async start({ cwd, title, message, worktree }): Promise<StartResult> {
      if (!usable) return { kind: "failed", error: unusable };
      if (worktree !== null && !(REF_PATTERN.test(worktree.base) && REF_PATTERN.test(worktree.branch))) {
        return { kind: "failed", error: `"${worktree.base}" or "${worktree.branch}" is not a ref name that can go on a command line` };
      }
      const safe = safeTitle(title);
      const args = [
        "start",
        ...(safe === null ? [] : ["--title", safe]),
        ...(worktree === null ? [] : ["--worktree", worktree.base, "--branch", worktree.branch]),
        "--json",
        // The project is the folder the CLI runs in.
        ".",
        "-",
      ];
      const limit = worktree === null ? timeoutMs : startTimeoutMs;
      const run = await invoke(args, message, limit, cwd);
      if (run.code !== 0 || run.timedOut) return { kind: "failed", error: describeFailure(run, limit) };
      const parsed = parseJson(run.stdout, startShape, "start");
      if (!parsed.ok) return { kind: "failed", error: parsed.error };
      const { threadId, runId } = parsed.value;
      return { kind: "started", thread: threadId, ...(options.runs && runId ? { run: runId } : {}) };
    },

    /**
     * One `thread show`, since `thread start` doesn't print the link. A link the window couldn't follow reads as none.
     * The id goes on a command line, so its pattern is checked again here.
     */
    async show(thread): Promise<Shown | null> {
      if (!usable || parseThreadId(thread) === null) return null;
      const run = await invoke(["show", thread, "--json", "--messages", "1"], "", timeoutMs);
      if (run.code !== 0 || run.timedOut) return null;
      const parsed = parseJson(run.stdout, showShape, "show");
      if (!parsed.ok) return null;
      const { link, worktreePath } = parsed.value.thread;
      return { link: options.links !== false && WEB_LINK.test(link) ? link : null, worktreePath };
    },

    /**
     * `thread send <id> -`, with the message on stdin and no `--wait`. The id goes on a command line, so its pattern is
     * checked again here. A thread T3 no longer has reads as gone, with T3's words, so a caller can start another.
     */
    async send(thread, message): Promise<SendResult> {
      if (!usable) return { kind: "failed", error: unusable };
      if (parseThreadId(thread) === null) return { kind: "failed", error: `"${thread}" is not a T3 thread id` };
      const run = await invoke(["send", thread, ...(options.runs ? ["--json"] : []), "-"], message, timeoutMs);
      if (run.code === 0 && !run.timedOut) {
        // A message that answered a question joins the run that asked, and prints no run of its own.
        const sent = options.runs ? parseJson(run.stdout, sentShape, "send") : null;
        return { kind: "sent", ...(sent?.ok ? { run: sent.value.runId } : {}) };
      }
      const error = describeFailure(run, timeoutMs);
      return !run.timedOut && (run.stderr + run.stdout).includes(sendGone(thread)) ? { kind: "gone", error } : { kind: "failed", error };
    },

    /**
     * The `thread show` that `show` runs, read for the thread's status too. A thread T3 no longer has is `gone`. Any
     * other failure, a timeout and an answer the bridge can't read are `unreachable`, which says nothing about a run.
     */
    async status(thread): Promise<StatusResult> {
      if (!usable) return { kind: "unreachable", error: unusable };
      if (parseThreadId(thread) === null) return { kind: "unreachable", error: `"${thread}" is not a T3 thread id` };
      const run = await invoke(["show", thread, "--json", "--messages", "1"], "", statusTimeoutMs);
      if (run.code !== 0 || run.timedOut) {
        return !run.timedOut && THREAD_GONE.test(run.stderr + run.stdout) ? { kind: "gone" } : { kind: "unreachable", error: describeFailure(run, statusTimeoutMs) };
      }
      const parsed = parseJson(run.stdout, statusShape, "show");
      if (!parsed.ok) return { kind: "unreachable", error: parsed.error };
      const { status, activeRunId, latestRunId, pendingRequestCount, link, worktreePath, pendingBackgroundTasks } = parsed.value.thread;
      const background = pendingBackgroundTasks?.length ?? 0;
      return {
        kind: "ok",
        status: { status, activeRunId, latestRunId, pending: pendingRequestCount, ...(background ? { background } : {}), link: link !== undefined && options.links !== false && WEB_LINK.test(link) ? link : null, worktreePath },
      };
    },
  };
}
