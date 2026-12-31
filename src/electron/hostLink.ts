import type { HostAttach } from "../core/http/local";
import { reason, type Failure } from "../core/types";
import type { ApiInfo } from "../server/appData";

/** The desktop's side of docs/v2/architecture.md: finding the home's host, replacing one of another build, and staying on one. */

export type HostClient = Pick<typeof import("../server/hostClient"), "connectHost" | "attachHost" | "stopHost">;
export type Attached = { readonly api: ApiInfo; readonly address: HostAttach };
export type Outcome =
  | { readonly kind: "attached"; readonly host: Attached }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "quit" };
/** Stands until the user answers, or until `signal` closes it because the work has finished. */
export type AskRestart = (signal: AbortSignal) => Promise<"restart" | "quit">;

const ROUNDS = 4;
const ROUND_GAP_MS = 250;
const WATCH_MS = 2000;
const REOPEN_MS = 1000;
const GIVE_UP_MS = 30_000;
/** A host that goes this soon after it was attached, this many times running, is not started again without asking. */
const BRIEF_MS = 60_000;
const BRIEF_LIVES = 3;
const OLDER_APP = "An older version of revdoc is running, and its server closes with its window, so this version can't use it. Quit the older one, then open revdoc again.";
const KEEPS_STARTING = "Another copy of revdoc keeps starting its own server. Quit it, then try again.";
const KEEPS_STOPPING = "It keeps stopping soon after it starts.";

const failed = (message: string): Outcome => ({ kind: "failed", message });
const isFailure = (found: ApiInfo | Failure): found is Failure => "code" in found;
const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** Waits for `first`, but no longer than `ms`. */
async function within(ms: number, first: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([first, new Promise<void>(done => { timer = setTimeout(done, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the home's server is still the one that was found. A process id can be used again, so its start is compared too. */
export async function stillThere(home: string, api: ApiInfo, client: HostClient): Promise<boolean> {
  try {
    const now = await client.connectHost({ home, start: false });
    return !isFailure(now) && now.pid === api.pid && now.startedAt === api.startedAt;
  } catch {
    return false;
  }
}

/** Finds the home's host, or starts one, and asks it for the window's address. A host of another build is replaced first. */
export async function attachDesktop({ home, build, client, ask }: { home: string; build: () => string; client: HostClient; ask: AskRestart }): Promise<Outcome> {
  let message: string | null = null;
  try {
    for (let round = 0; round < ROUNDS; round++) {
      if (round > 0) await wait(ROUND_GAP_MS);
      const api = await client.connectHost({ home });
      if (isFailure(api)) return failed(api.message);
      // An older app's server closes with its window, so it is neither attached to nor stopped.
      if (api.host !== true) return failed(OLDER_APP);
      // Read each round, because it comes from the disk: after a rebuild under an open app a new host has the new
      // build, and a value kept from launch would replace it for ever.
      if (api.build !== build()) {
        const ended = await replace(home, api, client, ask);
        if (ended === "quit") return { kind: "quit" };
        if (ended !== "gone") message = ended.message;
        continue;
      }
      const attached = await client.attachHost(home, api);
      if (!attached.ok) message = attached.error.message;
      // Another port or build is another host, which took the home between the two requests. The address is checked as
      // well as the port, because its origin is the one whose pages the desktop then trusts.
      else if (attached.data.port === api.port && attached.data.build === api.build
        && new URL(attached.data.url).origin === `http://127.0.0.1:${api.port}`) return { kind: "attached", host: { api, address: attached.data } };
    }
  } catch (error) {
    return failed(reason(error));
  }
  return failed(message ?? KEEPS_STARTING);
}

/** Stops a host of another build so the next round can start this one's. A failure is why it is still there. */
async function replace(home: string, api: ApiInfo, client: HostClient, ask: AskRestart): Promise<"gone" | "quit" | Failure> {
  const first = await client.stopHost(home, api);
  if (first.ok) return "gone";
  if (first.error.code !== "invalid_action") return first.error;

  // It refused because work is active. The question stands while the work does, and closes by itself when the host can stop.
  const same = () => stillThere(home, api, client);
  const question = new AbortController();
  const said: { answer?: "restart" | "quit" } = {};
  // Electron reports a question closed by its signal as its cancel answer, which nobody gave.
  const answered = ask(question.signal).then(answer => { if (!question.signal.aborted) said.answer = answer; });
  let gone = false;
  try {
    while (!gone && said.answer === undefined) {
      await within(WATCH_MS, answered);
      if (said.answer !== undefined) break;
      gone = !(await same());
      // Quit can be answered during the look, and stops nothing.
      if (!gone && said.answer === undefined) gone = (await client.stopHost(home, api)).ok;
    }
  } finally {
    question.abort();
  }
  if (said.answer === "quit") return "quit";
  // Force goes only to the host the question was about, and only once the user has said so. Each stop above was
  // awaited, so this one never overlaps another.
  if (gone || said.answer !== "restart" || !(await same())) return "gone";
  const forced = await client.stopHost(home, api, { force: true });
  return forced.ok ? "gone" : forced.error;
}

/** What to tell the user when the server already running on this home belongs to an older app, else null. Never starts one. */
export async function olderApp(home: string, client: HostClient): Promise<string | null> {
  try {
    const api = await client.connectHost({ home, start: false });
    return !isFailure(api) && api.host !== true ? OLDER_APP : null;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process is still a process.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Keeps the windows on a host for as long as the app runs. Never resolves in the app. */
export async function keepHost(o: {
  attach: () => Promise<Outcome>;
  show: (address: HostAttach, running: () => boolean) => Promise<void>;
  /** Follows the host's events until they end. False when the stream never opened. */
  read: (address: HostAttach, running: () => boolean) => Promise<boolean>;
  /** The host has gone, or may have. Nothing may be sent to its address until `show`, which can be for the same host. */
  lost: () => void;
  /** Whether this host, and not another, answers at its address. */
  there: (host: Attached) => Promise<boolean>;
  /** Attaching failed. True tries again. */
  retry: (message: string) => Promise<boolean>;
  /** Closes the app. Resolves only when the user decides to stay. */
  quit: () => Promise<void>;
  running?: (pid: number) => boolean;
}): Promise<void> {
  const running = o.running ?? alive;
  let brief = 0;
  for (;;) {
    const outcome = await o.attach();
    if (outcome.kind !== "attached") {
      if (outcome.kind === "quit" || !(await o.retry(outcome.message))) await o.quit();
      continue;
    }
    const { api: { pid }, address } = outcome.host;
    const began = Date.now();
    const present = () => running(pid);
    await o.show(address, present);
    let closedSince: number | null = null;
    let there = true;
    // A dead process is lost at once, and is looked for before each read, so its old token is not offered to whatever
    // takes the port. A live one that does not answer is busy or closing. A closing one keeps its port and host-lock.db
    // until its process ends, so starting another would fail, and it refuses every request. So from the moment the events
    // end nothing is sent until the same host answers.
    for (;;) {
      const opened = Date.now();
      if (there && present() && await o.read(address, present)) closedSince = null;
      else closedSince ??= Date.now();
      o.lost();
      if (!present() || (closedSince !== null && Date.now() - closedSince >= GIVE_UP_MS)) break;
      // The pause comes before the look, so the events are followed again as soon as the page may send.
      await wait(Math.max(0, opened + REOPEN_MS - Date.now()));
      there = await o.there(outcome.host);
      if (there) await o.show(address, present);
    }
    brief = Date.now() - began < BRIEF_MS ? brief + 1 : 0;
    if (brief < BRIEF_LIVES) continue;
    brief = 0;
    if (!(await o.retry(KEEPS_STOPPING))) await o.quit();
  }
}
