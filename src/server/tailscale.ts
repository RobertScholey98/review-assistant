import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fail, ok, reason, type Result } from "../core/types";

/**
 * The port of Tailscale Serve that phones reach the host by. Tailscale Funnel can publish only 443, 8443 and 10000 to
 * the internet, so a Serve on this port stays inside the tailnet.
 */
export const SERVE_PORT = 7443;

const TIMEOUT_MS = 15_000;

/** Runs the `tailscale` command with these arguments and answers what it printed. Tests pass their own. */
export type RunTailscale = (args: readonly string[]) => Promise<string>;

/** Where the command is when it is not on the PATH: inside the Mac app, and where the Windows installer puts it. */
const ELSEWHERE = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"];

/** `REVIEW_TAILSCALE` names the command, for a machine that keeps it somewhere else and for tests. */
export function tailscaleCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env.REVIEW_TAILSCALE?.trim() || ELSEWHERE.find((path) => existsSync(path) && !onPath(env)) || "tailscale";
}

function onPath(env: NodeJS.ProcessEnv): boolean {
  const names = process.platform === "win32" ? ["tailscale.exe"] : ["tailscale"];
  return (env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").some((dir) => dir !== "" && names.some((name) => existsSync(`${dir}/${name}`)));
}

export function runTailscale(command: string = tailscaleCommand()): RunTailscale {
  return (args) => new Promise((done, failed) => {
    execFile(command, [...args], { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) return done(stdout);
      const said = String(stderr).trim() || String(stdout).trim();
      failed(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "The tailscale command was not found." : said || error.message));
    });
  });
}

type ServeStatus = {
  readonly TCP?: Record<string, { readonly HTTPS?: boolean; readonly HTTP?: boolean; readonly TCPForward?: string }>;
  readonly Web?: Record<string, { readonly Handlers?: Record<string, { readonly Proxy?: string; readonly Path?: string; readonly Text?: string }> }>;
  readonly AllowFunnel?: Record<string, boolean>;
  /** What `tailscale serve` and `tailscale funnel` do while they run in a terminal, by session. revdoc starts none. */
  readonly Foreground?: Record<string, Omit<ServeStatus, "Foreground">>;
};

const json = <T>(text: string): T | null => {
  try {
    const value: unknown = JSON.parse(text.trim() === "" ? "{}" : text);
    return typeof value === "object" && value !== null ? (value as T) : null;
  } catch {
    return null;
  }
};

/** What Serve does with our port now. `other` is anything that is not exactly our one proxy. */
type Held = "free" | "ours" | "other" | "funnel";

function held(status: ServeStatus, name: string, target: string): Held {
  const port = String(SERVE_PORT);
  const key = `${name}:${port}`;
  const sessions = Object.values(status.Foreground ?? {});
  if ([status, ...sessions].some(({ AllowFunnel }) => Object.entries(AllowFunnel ?? {}).some(([host, on]) => on && host.endsWith(`:${port}`)))) return "funnel";
  if (sessions.some(({ TCP, Web }) => TCP?.[port] !== undefined || Object.keys(Web ?? {}).some((host) => host.endsWith(`:${port}`)))) return "other";
  const tcp = status.TCP?.[port];
  const webs = Object.entries(status.Web ?? {}).filter(([host]) => host.endsWith(`:${port}`));
  if (tcp === undefined && webs.length === 0) return "free";
  const handlers = Object.entries(status.Web?.[key]?.Handlers ?? {});
  const ours = tcp?.HTTPS === true && tcp.TCPForward === undefined && webs.length === 1 && webs[0]![0] === key
    && handlers.length === 1 && handlers[0]![0] === "/" && handlers[0]![1].Proxy === target;
  return ours ? "ours" : "other";
}

/**
 * This machine's name in its tailnet, which is the only name a phone can reach it by: the tailnet address and the short
 * name do not answer on a Serve port. It needs Tailscale running, signed in, and HTTPS certificates turned on for the
 * tailnet.
 */
export async function tailnetName(run: RunTailscale): Promise<Result<string>> {
  let text: string;
  try {
    text = await run(["status", "--json"]);
  } catch (e) {
    return fail("unavailable", `Tailscale could not be asked for this computer's name: ${reason(e)}`);
  }
  const status = json<{ BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null }>(text);
  if (status === null) return fail("unavailable", "Tailscale's answer could not be read. Update Tailscale and try again.");
  if (status.BackendState !== "Running") return fail("unavailable", "Tailscale is not connected on this computer. Connect it and try again.");
  const name = (status.Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(name))
    return fail("unavailable", "This computer has no name in the tailnet. Turn on MagicDNS for the tailnet and try again.");
  if (!(status.CertDomains ?? []).some((domain) => domain.toLowerCase() === name))
    return fail("unavailable", "HTTPS certificates are off for this tailnet, so a phone could not connect. Turn them on in Tailscale's DNS settings and try again.");
  return ok(name);
}

/**
 * Has Tailscale Serve pass port 7443 of this machine's tailnet name on to the device listener at `localPort`. It reads
 * what Serve does first and changes nothing but that one port: another port, such as 443, is someone else's and is
 * left as it is, and Serve is never reset. A port 7443 that already does something else is left too, and refused.
 */
export async function serveOn(run: RunTailscale, name: string, localPort: number): Promise<Result<null>> {
  const target = `http://127.0.0.1:${localPort}`;
  const before = await serveStatus(run);
  if (!before.ok) return before;
  const now = held(before.data, name, target);
  if (now === "funnel") return fail("invalid_action", `Tailscale Funnel publishes port ${SERVE_PORT} of this computer to the internet. revdoc does not serve phones on a published port. Turn that Funnel off and try again.`);
  if (now === "other") return fail("invalid_action", `Tailscale Serve already uses port ${SERVE_PORT} on this computer for something else. revdoc left it as it is. Free that port and try again.`);
  if (now === "ours") return ok(null);
  try {
    await run(["serve", "--bg", `--https=${SERVE_PORT}`, target]);
  } catch (e) {
    return fail("unavailable", `Tailscale Serve could not be turned on for phone access: ${reason(e)}`);
  }
  // Serve answers without an error in cases where it did something else, such as asking for a setting to be turned on.
  const after = await serveStatus(run);
  if (!after.ok) return after;
  return held(after.data, name, target) === "ours" ? ok(null)
    : fail("unavailable", `Tailscale Serve did not take port ${SERVE_PORT}. Run \`tailscale serve status\` to see what it says.`);
}

/**
 * Takes our port off Tailscale Serve, when what is there is ours. Anything else on that port is not ours to remove and
 * is left, and so is every other port.
 */
export async function serveOff(run: RunTailscale, name: string, localPort: number): Promise<Result<null>> {
  const before = await serveStatus(run);
  if (!before.ok) return before;
  if (held(before.data, name, `http://127.0.0.1:${localPort}`) !== "ours") return ok(null);
  try {
    await run(["serve", `--https=${SERVE_PORT}`, "off"]);
  } catch (e) {
    return fail("unavailable", `Tailscale Serve could not be turned off for port ${SERVE_PORT}: ${reason(e)}`);
  }
  return ok(null);
}

async function serveStatus(run: RunTailscale): Promise<Result<ServeStatus>> {
  let text: string;
  try {
    text = await run(["serve", "status", "--json"]);
  } catch (e) {
    return fail("unavailable", `Tailscale Serve could not be read: ${reason(e)}`);
  }
  const status = json<ServeStatus>(text);
  return status === null ? fail("unavailable", "What Tailscale Serve is doing could not be read, so revdoc changed nothing.") : ok(status);
}
