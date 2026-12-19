import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../src/core/packageRoot";
import type { AgentBridge } from "../src/core/types";
import { createThreadBridge, type Run } from "../src/core/bridge/threads";

const WINDOWS = process.platform === "win32";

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

export function createFixtureBridge(options: { timeoutMs?: number; startTimeoutMs?: number; statusTimeoutMs?: number } = {}): AgentBridge {
  const cli = fileURLToPath(new URL(WINDOWS ? "test/fake-t3/t3.cmd" : "test/fake-t3/t3", packageRoot()));
  const invalid = WINDOWS && /["%\r\n]/.test(cli);
  const threads = createThreadBridge((...args) => runThread(cli, ...args), {
    ...options,
    unavailable: invalid ? `the t3 CLI path ${JSON.stringify(cli)} contains characters cmd.exe would misread` : undefined,
  });
  return { ...threads, runtimeKind: "external" };
}
