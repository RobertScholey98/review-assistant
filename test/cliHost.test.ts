import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/commands";
import type { Failure, NewReviewResult } from "../src/core/types";
import { buildId, readApi } from "../src/server/appData";
import type { StartedHost } from "../src/server/hostClient";
import { disposeTemps, tempDir } from "./helpers";
import { BUSY_MESSAGE, closeFakes, FAKE_BUILD, fakeHome, startFakeHost, type FakeHost, type FakeHostOptions } from "./hostClientFake";

/**
 * The `review` command against a fake host, run in this process. docs/v2/architecture.md holds the contract, and its
 * "CLI" section is what is tested here. No test may start a real host or open the real desktop app, so the host client
 * is mocked in two places: the step that spawns a host is one the test controls, and `openDesktop` only records. A
 * third mock only shortens a wait, for the one test of a host that never goes.
 */

const handles = vi.hoisted(() => ({
  /** Stands in for the step that spawns a host. `beforeEach` puts in one that refuses, and a test of the start path puts in its own. */
  start: (_home: string, _env: NodeJS.ProcessEnv): { readonly exited: () => boolean } => {
    throw new Error("no starter is set");
  },
  openDesktop: vi.fn<(home: string, env?: NodeJS.ProcessEnv) => void>(),
  /** How long a stop waits for a host's process to go. Null leaves the client's own wait, which is longer than a test may take. */
  stopMs: null as number | null,
}));

vi.mock("../src/server/hostClient", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/server/hostClient")>();
  return {
    ...original,
    openDesktop: handles.openDesktop,
    // The real connecting code with the spawn replaced. The waits are short, and still long enough for a fake host to come up on a slow machine.
    connectHost: (options: import("../src/server/hostClient").ConnectOptions = {}) =>
      original.connectWith((home, env) => handles.start(home, env), options, { startMs: 5000, exitGraceMs: 200, pollMs: 10 }),
    // The real stop. Only its wait is shortened, and only for a test that asks.
    stopHost: (home: string, api: import("../src/server/appData").ApiInfo, options: { readonly force?: boolean } = {}) =>
      original.stopHost(home, api, handles.stopMs === null ? options : { ...options, timeoutMs: handles.stopMs }),
  };
});

type Routes = NonNullable<FakeHostOptions["routes"]>;
type Run = { readonly code: number; readonly out: string; readonly err: string };

const REVIEW = "r_8f2k3a";
const REFS = ["--title", "Feature work", "--base", "main", "--tip", "feature"] as const;
/** The few fields of a new review that the command reads. */
const CREATED = { review: { id: REVIEW, title: "Feature work", base: "main", tip: "feature" }, thread: null } as unknown as NewReviewResult;
const REFUSAL: Failure = { code: "invalid_action", message: "feature has no commits that main lacks, so there is nothing to review." };
const OLDER_APP = "An older revdoc app is serving this home from its own window. Quit that app, then try again.";
const NOT_RUNNING = "revdoc's host is not running.\n";

/** What the agent routes answer when the server takes the command. */
const ROUTES: Routes = {
  "POST /v1/agent/handoff": () => ({ ok: true, data: { review: REVIEW } }),
  "POST /v1/agent/reviews": () => ({ ok: true, data: CREATED }),
  "GET /v1/agent/reviews": () => ({ ok: true, data: [] }),
};

let home = "";
let project = "";
let saved: NodeJS.ProcessEnv = {};
/** The homes a host was started for when the test had asked for no start. */
const unasked: string[] = [];

/** The starter every test begins with. A start that the test did not ask for fails the command, and then the test in `afterEach`. */
function refuseToStart(startHome: string): StartedHost {
  unasked.push(startHome);
  throw new Error("this test asked for no host to be started");
}

beforeEach(() => {
  saved = { ...process.env };
  home = fakeHome();
  project = tempDir("review-cli-project-");
  // Without REVIEW_HOME the command would reach the user's real home.
  process.env.REVIEW_HOME = home;
  // This run may itself be inside a T3 thread, or a shell that revdoc manages, and the command reads all of these.
  for (const name of ["REVIEW_APP", "REVIEW_RUNTIME", "REVIEW_MANAGED", "REVIEW_WRITER_TOKEN", "T3CODE_THREAD_ID"]) delete process.env[name];
  handles.start = refuseToStart;
  handles.stopMs = null;
  handles.openDesktop.mockReset();
});

afterEach(async () => {
  try {
    await closeFakes();
    disposeTemps();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
  }
  expect(unasked.splice(0)).toEqual([]);
});

/** Keeps what is printed while `body` runs, and answers it with what `body` answered. */
async function printedBy<T>(body: () => Promise<T>): Promise<{ readonly value: T; readonly out: string; readonly err: string }> {
  if (process.env.REVIEW_HOME !== home) throw new Error("REVIEW_HOME is not this test's temp home, so the command is not run");
  let out = "";
  let err = "";
  const keep = (to: (text: string) => void) =>
    ((chunk: string | Uint8Array): boolean => {
      to(String(chunk));
      return true;
    }) as typeof process.stdout.write;
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(keep((text) => (out += text)));
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(keep((text) => (err += text)));
  try {
    return { value: await body(), out, err };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

/** Runs one command in this process and answers what it printed and its exit code. */
async function run(...argv: string[]): Promise<Run> {
  const { value: code, out, err } = await printedBy(() => runCli(argv));
  return { code, out, err };
}

/**
 * Runs `first`, and `second` beside it from the moment `when` holds, as a person does from two terminals. It answers
 * both exit codes, and what the two printed between them in the order it was printed.
 */
async function overlapping(first: readonly string[], when: () => boolean, second: readonly string[]): Promise<{ readonly codes: readonly number[]; readonly out: string; readonly err: string }> {
  const { value: codes, out, err } = await printedBy(async () => {
    const one = runCli(first);
    await vi.waitFor(() => expect(when()).toBe(true), { timeout: 5000, interval: 5 });
    return Promise.all([one, runCli(second)]);
  });
  return { codes, out, err };
}

/** What a run with --json answered: its exit code and the one line it printed on stdout, parsed. */
function answer(result: Run): { readonly code: number; readonly json: unknown } {
  expect(result.err).toBe("");
  expect(result.out).toMatch(/^[^\n]+\n$/);
  return { code: result.code, json: JSON.parse(result.out) };
}

/** A fake host that is already serving this test's home. */
const serve = (options: FakeHostOptions = {}): Promise<FakeHost> => startFakeHost({ routes: ROUTES, ...options, home });

/** Lets the command start a host: the starter brings a fake one up on the home it is given, as a spawned host would. */
function starter(options: FakeHostOptions = {}): { readonly homes: string[]; readonly host: () => Promise<FakeHost> } {
  const homes: string[] = [];
  const up: Promise<FakeHost>[] = [];
  handles.start = (startHome) => {
    homes.push(startHome);
    up.push(startFakeHost({ routes: ROUTES, ...options, home: startHome }));
    return { exited: () => false };
  };
  return {
    homes,
    host: async () => {
      const first = up[0];
      if (first === undefined) throw new Error("the command started no host");
      return first;
    },
  };
}

/**
 * A starter as `starter` gives, which also records, each time it is asked for a host, whether `old` was still alive. A
 * host holds its home until its process has gone, so a host started while `old` lived could only wait on it.
 */
function starterAfter(old: FakeHost, options: FakeHostOptions = {}): ReturnType<typeof starter> & { readonly oldAlive: boolean[] } {
  const started = starter(options);
  const bringUp = handles.start;
  const oldAlive: boolean[] = [];
  handles.start = (startHome, env) => {
    oldAlive.push(alive(old.pid));
    return bringUp(startHome, env);
  };
  return { ...started, oldAlive };
}

/** Each request the server saw, as its method and its path without the query. */
const seen = (host: FakeHost): string[] => host.requests.map((r) => `${r.method} ${r.path.split("?")[0]}`);

const sent = (host: FakeHost, route: string) => host.requests.filter((r) => `${r.method} ${r.path.split("?")[0]}` === route).map((r) => ({ body: r.body, signed: r.signed }));

/** What a stop names beside its force: the host it is meant for, so one that reaches a host which has since taken the port stops nothing. */
const meant = (host: FakeHost) => ({ pid: host.api.pid, startedAt: host.api.startedAt });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The names of what the home holds, in order. A start would add `start.lock`, a spawned host `server.log`, and a server `api.json`. */
const holds = (): string[] => readdirSync(home).sort();

/** The server is alive, was not asked to stop by anything it accepted, and is still the one the home's api.json names. */
function expectStillServing(host: FakeHost): void {
  expect({ alive: alive(host.pid), stopped: host.stopped, named: readApi(home) }).toEqual({ alive: true, stopped: false, named: host.api });
}

/** What `review host status --json` says of a running host. An older app has `host` false and neither a build nor a count of windows. */
const statusOf = (host: FakeHost, clients = 0) => ({
  running: true,
  home,
  host: true,
  pid: host.pid,
  port: host.port,
  version: host.api.version,
  build: FAKE_BUILD,
  clients,
  startedAt: host.api.startedAt,
});
const olderStatusOf = (host: FakeHost) => ({ ...statusOf(host), host: false, build: null, clients: null });

const runningLine = (host: FakeHost): string => `revdoc's host is running: pid ${host.pid}, port ${host.port}, build ${FAKE_BUILD}.\n`;
const olderLine = (host: FakeHost): string => `An older revdoc app is serving this home from its own window: pid ${host.pid}, port ${host.port}.\n`;
const closingLine = (host: FakeHost): string => `revdoc's host is closing: pid ${host.pid}.\n`;
const stoppedLine = (host: FakeHost): string => `stopped revdoc's host (pid ${host.pid}).\n`;
const startedLine = (host: FakeHost): string => `started revdoc's host: pid ${host.pid}, port ${host.port}, build ${FAKE_BUILD}.\n`;

/** How long a closing fake takes to go where a test waits for it. Long enough that the command is already waiting on it, even on a slow machine. */
const GOES_AFTER_MS = 400;

describe("how a command reaches the host", () => {
  it("starts the host for this home when none is running, and opens no window", async () => {
    const started = starter();

    expect(await run("list", "--project", project)).toEqual({ code: 0, out: "no reviews in this project. Start one with review handoff\n", err: "" });
    expect(started.homes).toEqual([home]);
    expect(seen(await started.host())).toContain("GET /v1/agent/reviews");
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("uses the host that is running and starts no other", async () => {
    const host = await serve();

    // The starter in place refuses, so a second host would fail the command.
    expect(await run("list", "--project", project)).toEqual({ code: 0, out: "no reviews in this project. Start one with review handoff\n", err: "" });
    expect(new URL(host.requests.at(-1)?.path ?? "", "http://127.0.0.1").searchParams.get("path")).toBe(project);
  });

  it("prints one line of JSON on stdout with --json", async () => {
    await serve();
    expect(answer(await run("list", "--project", project, "--json"))).toEqual({ code: 0, json: { ok: true, data: [] } });
  });

  it("serves an existing command from an older app's server as before", async () => {
    const host = await serve({ older: true });

    expect(await run("list", "--project", project)).toEqual({ code: 0, out: "no reviews in this project. Start one with review handoff\n", err: "" });
    expect(host.requests.at(-1)?.headers.authorization).toBe(`Bearer ${host.api.agentToken}`);
  });

  it("exits 3 with an unavailable failure on stderr, or as JSON on stdout, when the host cannot be started", async () => {
    handles.start = () => {
      throw new Error("the host is not built");
    };

    const asJson = answer(await run("list", "--project", project, "--json"));
    expect(asJson).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message: expect.stringContaining("the host is not built") } } });
    const { message } = (asJson.json as { error: { message: string } }).error;
    expect(await run("list", "--project", project)).toEqual({ code: 3, out: "", err: `error unavailable: ${message}\n` });
  });

  it("waits for a host that is closing to go, and is served by the host started after it", async () => {
    const old = await serve();
    old.beginClose(GOES_AFTER_MS);
    const started = starterAfter(old);

    expect(await run("list", "--project", project)).toEqual({ code: 0, out: "no reviews in this project. Start one with review handoff\n", err: "" });
    // One host was started, and only once the closing one had let go of the home.
    expect(started.oldAlive).toEqual([false]);
    const host = await started.host();
    expect(host.pid).not.toBe(old.pid);
    expect(seen(host)).toContain("GET /v1/agent/reviews");
    // The closing host was asked for nothing but its health, so the command was not put to it only to be refused.
    expect([...new Set(seen(old))]).toEqual(["GET /health"]);
    expect(readApi(home)).toEqual(host.api);
  });
});

const MAKERS = [
  {
    name: "handoff",
    route: "POST /v1/agent/handoff",
    out: `${REVIEW}\nhanded off "Feature work": feature against main\nAn independent writer is starting. Follow its progress in revdoc.\n`,
    data: { review: REVIEW } as unknown,
    body: (path: string): unknown => ({ title: "Feature work", base: "main", tip: "feature", path, context: "" }),
  },
  {
    name: "new",
    route: "POST /v1/agent/reviews",
    out: `${REVIEW}\ncreated "Feature work": feature against main\nnext: review context ${REVIEW}\n`,
    data: CREATED as unknown,
    body: (path: string): unknown => ({ title: "Feature work", base: "main", tip: "feature", thread: null, path }),
  },
] as const;

describe.each(MAKERS)("review $name and the desktop window", ({ name, route, out, data, body }) => {
  const make = (...more: string[]): Promise<Run> => run(name, ...REFS, "--project", project, ...more);

  it("opens the window once, for this home, after the server took the command, when no window is open", async () => {
    const host = await serve({ clients: 0 });
    let before: string[] = [];
    handles.openDesktop.mockImplementation(() => {
      before = seen(host);
    });

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(handles.openDesktop.mock.calls).toHaveLength(1);
    expect(handles.openDesktop.mock.calls[0]?.[0]).toBe(home);
    expect(handles.openDesktop.mock.calls[0]?.[1]).toBe(process.env);
    expect(before).toContain(route);
  });

  it("signs the command with the home's key, and names no thread of the caller's", async () => {
    const host = await serve();

    await make();
    expect(sent(host, route)).toEqual([{ body: body(project), signed: true }]);
  });

  it("starts the host when none is running, then opens the window on it", async () => {
    const started = starter({ clients: 0 });

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(started.homes).toEqual([home]);
    expect(sent(await started.host(), route)).toHaveLength(1);
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when a window is already open, and prints the same", async () => {
    await serve({ clients: 2 });

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("opens nothing on an older app, which counts no windows because it has its own", async () => {
    const host = await serve({ older: true });

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(sent(host, route)).toHaveLength(1);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("opens nothing on a server that is not a host, though it counts no window open, and prints the same", async () => {
    // A server that a program runs inside itself. The desktop attaches only to a host, so a window could show nothing of it.
    const host = await serve({ embedded: true, clients: 0 });

    // The starter in place refuses, so a host started beside it would fail the command.
    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(sent(host, route)).toEqual([{ body: body(project), signed: true }]);
    expect(handles.openDesktop).not.toHaveBeenCalled();
    expectStillServing(host);
  });

  it("answers the same JSON from a server that is not a host, and opens nothing", async () => {
    await serve({ embedded: true, clients: 0 });

    expect(answer(await make("--json"))).toEqual({ code: 0, json: { ok: true, data } });
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("sends an older app's server the command and nothing else, and leaves it serving the home", async () => {
    const host = await serve({ older: true });

    // The starter in place refuses, so a host started beside the older app would fail the command.
    expect(await make()).toEqual({ code: 0, out, err: "" });
    // Its health aside, the one request is the command. So nothing asked it to stop, which only review host stop may.
    expect(seen(host).filter((request) => request !== "GET /health")).toEqual([route]);
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([]);
    expectStillServing(host);
    expect(holds()).not.toContain("start.lock");
  });

  it("opens nothing when REVIEW_APP is headless, and prints the same", async () => {
    await serve({ clients: 0 });
    process.env.REVIEW_APP = "headless";

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("opens nothing when the server refuses, exits 1 and prints the refusal on stderr, or as JSON on stdout", async () => {
    const host = await serve({ clients: 0, routes: { [route]: () => ({ ok: false, error: REFUSAL }) } });

    expect(await make()).toEqual({ code: 1, out: "", err: `error invalid_action: ${REFUSAL.message}\n` });
    expect(answer(await make("--json"))).toEqual({ code: 1, json: { ok: false, error: REFUSAL } });
    expect(sent(host, route)).toHaveLength(2);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("prints and exits the same when the window fails to open", async () => {
    await serve({ clients: 0 });
    handles.openDesktop.mockImplementation(() => {
      throw new Error("the desktop app is missing");
    });

    expect(await make()).toEqual({ code: 0, out, err: "" });
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
  });

  it("answers the same JSON whether or not a window opened", async () => {
    const host = await serve({ clients: 0 });

    const opened = answer(await make("--json"));
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
    host.clients = 1;
    const alreadyOpen = answer(await make("--json"));
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
    expect(opened).toEqual({ code: 0, json: { ok: true, data } });
    expect(alreadyOpen).toEqual(opened);
  });
});

describe("the commands that make no review", () => {
  it("open no window, even when none is open on the host", async () => {
    await serve({ clients: 0 });

    const codes = [(await run("list", "--project", project)).code, (await run("host", "status")).code, (await run("host", "start")).code, (await run("host", "stop")).code];
    expect(codes).toEqual([0, 0, 0, 0]);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });
});

describe("a host of another build", () => {
  it("is used as it is by every command, which neither stops it nor starts another", async () => {
    // Only the desktop app replaces a host of another build. Every test in this file runs against another build, and this one says so.
    expect(buildId()).not.toBe(FAKE_BUILD);
    // A window is open, so handoff and new have none to open.
    const host = await serve({ clients: 1 });
    const commands = [["list", "--project", project], ["handoff", ...REFS, "--project", project], ["new", ...REFS, "--project", project], ["host", "status"], ["host", "start"]];

    const codes: number[] = [];
    // The starter in place refuses, so a host started in its place would fail the command.
    for (const argv of commands) codes.push((await run(...argv)).code);
    expect(codes).toEqual([0, 0, 0, 0, 0]);
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([]);
    // Everything the five commands asked of it. No route under /v1/local is among them.
    expect([...new Set(seen(host))].sort()).toEqual(["GET /health", "GET /v1/agent/reviews", "POST /v1/agent/handoff", "POST /v1/agent/reviews"]);
    expectStillServing(host);
    expect(holds()).not.toContain("start.lock");
    // After all of them the status is of the same host, and the build in it is the host's own and not this command's.
    const status = answer(await run("host", "status", "--json"));
    expect(status).toEqual({ code: 0, json: { ok: true, data: statusOf(host, 1) } });
    expect((status.json as { data: { build: string } }).data.build).toBe(host.build);
  });
});

/** The commands `review --help` lists, in its order. `npm run lint:skill` reads the same lines. */
const LISTED = ["handoff", "new", "list", "context", "pull", "validate", "commit", "remove", "reply", "import", "host", "device"];

// `npm run lint:skill` runs `review --help` against the user's real home, so help must answer before anything reads
// the home, asks a server or starts a host.
describe.each([
  { name: "review --help", argv: ["--help"], code: 0 },
  { name: "review help", argv: ["help"], code: 0 },
  { name: "review with no arguments", argv: [] as string[], code: 2 },
])("$name", ({ argv, code }) => {
  it(`prints the usage on stdout, nothing on stderr, and exits ${code}`, async () => {
    const help = await run(...argv);

    expect({ code: help.code, err: help.err }).toEqual({ code, err: "" });
    const lines = help.out.split("\n");
    expect(lines[0]).toBe("usage:");
    expect(lines.filter((line) => line.startsWith("  review ")).map((line) => line.trim().split(/\s+/)[1])).toEqual(LISTED);
    expect(help.out.endsWith("\n")).toBe(true);
  });

  it("asks a host that is serving the home nothing, not even its health", async () => {
    const host = await serve();

    await run(...argv);
    expect(host.requests).toEqual([]);
    expectStillServing(host);
  });

  it("starts no host and leaves the home holding only what it held, when nothing serves it", async () => {
    const before = holds();

    // The starter in place refuses, so a start would fail this test.
    await run(...argv);
    // So no start.lock, no server.log and no api.json.
    expect(holds()).toEqual(before);
    expect(before).toEqual(["runtime-mode"]);
  });

  it("does not make a home that does not exist yet", async () => {
    // As on a machine where revdoc has never run.
    home = join(home, "not-made-yet");
    process.env.REVIEW_HOME = home;

    await run(...argv);
    expect(existsSync(home)).toBe(false);
  });
});

describe("review host status", () => {
  it("says the host is not running for a home nothing serves, exits 0 and starts nothing", async () => {
    expect(await run("host", "status")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, home } } });
    expect(existsSync(join(home, "api.json"))).toBe(false);
    expect(existsSync(join(home, "start.lock"))).toBe(false);
  });

  it("says the host is not running when the host the home names has died", async () => {
    const host = await serve();
    await host.close();

    expect(await run("host", "status")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
  });

  it("says a host that was told to stop is closing, with its pid, exits 0 and starts nothing", async () => {
    const host = await serve();
    host.beginClose();
    const before = holds();

    // The starter in place refuses, so a host started to answer would fail the command.
    expect(await run("host", "status")).toEqual({ code: 0, out: closingLine(host), err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, closing: true, home, pid: host.pid } } });
    // It was asked for its health and nothing else, and it is still closing on the home as it was.
    expect([...new Set(seen(host))]).toEqual(["GET /health"]);
    expect(alive(host.pid)).toBe(true);
    expect(holds()).toEqual(before);
    expect(holds()).not.toContain("start.lock");
    expect(readApi(home)).toEqual(host.api);
  });

  it("says the host is not running once a closing host has gone, as for a home nothing ever served", async () => {
    const host = await serve();
    host.beginClose();
    expect((await run("host", "status")).out).toBe(closingLine(host));
    await host.close();

    expect(await run("host", "status")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, home } } });
  });

  it("reports a running host with no window open on it", async () => {
    const host = await serve({ clients: 0 });

    expect(await run("host", "status")).toEqual({ code: 0, out: `${runningLine(host)}No window is open on it.\n`, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: statusOf(host, 0) } });
  });

  it("reports a running host with a window open on it", async () => {
    const host = await serve({ clients: 2 });

    expect(await run("host", "status")).toEqual({ code: 0, out: `${runningLine(host)}A window is open on it.\n`, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: statusOf(host, 2) } });
  });

  it("reports an older app in one line, with no build and no count of windows", async () => {
    const host = await serve({ older: true });

    expect(await run("host", "status")).toEqual({ code: 0, out: olderLine(host), err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: olderStatusOf(host) } });
  });

  it("only asks the server for its health, and never to stop", async () => {
    const host = await serve();

    await run("host", "status");
    await run("host", "status", "--json");
    expect([...new Set(seen(host))]).toEqual(["GET /health"]);
    expect(host.stopped).toBe(false);
    expect(alive(host.pid)).toBe(true);
  });

  it("writes nothing to a home that nothing serves", async () => {
    const before = holds();

    // The starter in place refuses, so a start would fail this test.
    await run("host", "status");
    await run("host", "status", "--json");
    // So no start.lock, no server.log and no api.json.
    expect(holds()).toEqual(before);
    expect(before).toEqual(["runtime-mode"]);
  });

  it("starts nothing for a home whose host has died, and leaves the api.json that names it", async () => {
    const host = await serve();
    await host.close();
    const before = holds();

    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, home } } });
    expect(holds()).toEqual(before);
    expect(holds()).not.toContain("start.lock");
    // A new server would have written its own.
    expect(readApi(home)).toEqual(host.api);
  });

  it("adds no start.lock and no new server beside a host that is running", async () => {
    const host = await serve();
    const before = holds();

    await run("host", "status");
    await run("host", "status", "--json");
    expect(holds()).toEqual(before);
    expect(holds()).not.toContain("start.lock");
    expectStillServing(host);
  });

  it("asks an older app only for its health, and leaves it serving the home", async () => {
    const host = await serve({ older: true });

    // The starter in place refuses, so a host started beside the older app would fail the command.
    await run("host", "status");
    await run("host", "status", "--json");
    expect([...new Set(seen(host))]).toEqual(["GET /health"]);
    expectStillServing(host);
    expect(holds()).not.toContain("start.lock");
  });

  it("fails with exit 3, and does not say not running, for a home that belongs to another runtime", async () => {
    await serve();
    writeFileSync(join(home, "runtime-mode"), "external");

    const text = await run("host", "status");
    expect({ code: text.code, out: text.out }).toEqual({ code: 3, out: "" });
    expect(text.err).toMatch(/^error unavailable: .+\n$/);
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message: expect.any(String) } } });
  });
});

describe("the agent token", () => {
  /** Everything the three host actions print, as text and as JSON. The stops come last, since a host is gone after one. */
  async function everythingPrinted(): Promise<string> {
    const runs: Run[] = [];
    for (const argv of [["host", "status"], ["host", "status", "--json"], ["host", "start"], ["host", "start", "--json"], ["host", "stop", "--json"], ["host", "stop"]]) runs.push(await run(...argv));
    return runs.map((r) => r.out + r.err).join("");
  }

  it("never appears in what review host prints of a host", async () => {
    const host = await serve();

    const printed = await everythingPrinted();
    // The output did describe this host, so a token in it would have shown.
    expect(printed).toContain(`pid ${host.pid}, port ${host.port}`);
    expect(printed).not.toContain(host.api.agentToken);
  });

  it("never appears in what review host prints of an older app", async () => {
    const host = await serve({ older: true });

    const printed = await everythingPrinted();
    expect(printed).toContain(`pid ${host.pid}, port ${host.port}`);
    expect(printed).not.toContain(host.api.agentToken);
  });

  it("never appears in what review host prints of a closing host", async () => {
    const host = await serve();
    host.beginClose();

    const runs = [await run("host", "status"), await run("host", "status", "--json")];
    host.beginClose(GOES_AFTER_MS);
    runs.push(await run("host", "stop", "--json"));
    const printed = runs.map((r) => r.out + r.err).join("");
    // The api.json the command read for it holds the token, and the output did describe this host.
    expect(printed).toContain(`pid ${host.pid}`);
    expect(printed).toContain(`"pid":${host.pid}`);
    expect(printed).not.toContain(host.api.agentToken);
  });
});

describe("review host start", () => {
  it("starts a host for this home when none is running, says so, and opens no window", async () => {
    const started = starter();

    const result = await run("host", "start");
    const host = await started.host();
    expect(result).toEqual({ code: 0, out: `started revdoc's host: pid ${host.pid}, port ${host.port}, build ${FAKE_BUILD}.\n`, err: "" });
    expect(started.homes).toEqual([home]);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("answers the status of the host it started as JSON, with started true", async () => {
    const started = starter();

    const result = answer(await run("host", "start", "--json"));
    const host = await started.host();
    expect(result).toEqual({ code: 0, json: { ok: true, data: { ...statusOf(host, 0), started: true } } });
  });

  it("starts nothing when a host is already running, and prints its status", async () => {
    const host = await serve({ clients: 0 });

    // The starter in place refuses, so a second start would fail the command.
    expect(await run("host", "start")).toEqual({ code: 0, out: `${runningLine(host)}No window is open on it.\n`, err: "" });
    expect(answer(await run("host", "start", "--json"))).toEqual({ code: 0, json: { ok: true, data: { ...statusOf(host, 0), started: false } } });
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("exits 3 with an unavailable failure on stderr, or as JSON on stdout, when the host cannot be started", async () => {
    handles.start = () => {
      throw new Error("the host is not built");
    };

    const asJson = answer(await run("host", "start", "--json"));
    expect(asJson).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message: expect.stringContaining("the host is not built") } } });
    const { message } = (asJson.json as { error: { message: string } }).error;
    expect(await run("host", "start")).toEqual({ code: 3, out: "", err: `error unavailable: ${message}\n` });
  });

  it("starts nothing when an older app is serving the home, and prints its status", async () => {
    const host = await serve({ older: true });

    expect(await run("host", "start")).toEqual({ code: 0, out: olderLine(host), err: "" });
    expect(answer(await run("host", "start", "--json"))).toEqual({ code: 0, json: { ok: true, data: { ...olderStatusOf(host), started: false } } });
  });

  it("waits for a host that is closing to go, then starts a host and names the new one", async () => {
    const old = await serve();
    old.beginClose(GOES_AFTER_MS);
    const started = starterAfter(old);

    const result = await run("host", "start");
    const host = await started.host();
    // One host was started, and only once the closing one had let go of the home.
    expect(started.oldAlive).toEqual([false]);
    expect(host.pid).not.toBe(old.pid);
    expect(result).toEqual({ code: 0, out: startedLine(host), err: "" });
    expect(readApi(home)).toEqual(host.api);
  });

  it("answers the host it started after a closing one as JSON, with started true", async () => {
    const old = await serve();
    old.beginClose(GOES_AFTER_MS);
    const started = starterAfter(old);

    const result = answer(await run("host", "start", "--json"));
    expect(result).toEqual({ code: 0, json: { ok: true, data: { ...statusOf(await started.host(), 0), started: true } } });
    expect(started.oldAlive).toEqual([false]);
  });
});

describe("review host stop", () => {
  it("says the host is not running when nothing is, exits 0 and starts nothing", async () => {
    expect(await run("host", "stop")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 0, json: { ok: true, data: { stopped: false, pid: null } } });
  });

  it("stops a host, and returns only once the host's process has gone", async () => {
    // The process lives on for a while after the host answers, as a real host does while it closes.
    const host = await serve({ stopDelayMs: 300 });

    const result = await run("host", "stop");
    expect(alive(host.pid)).toBe(false);
    expect(result).toEqual({ code: 0, out: `stopped revdoc's host (pid ${host.pid}).\n`, err: "" });
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([{ body: meant(host), signed: true }]);
  });

  it("answers the pid it stopped as JSON", async () => {
    const host = await serve();

    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 0, json: { ok: true, data: { stopped: true, pid: host.pid } } });
    expect(alive(host.pid)).toBe(false);
  });

  it("is harmless a second time", async () => {
    await serve();

    expect((await run("host", "stop")).code).toBe(0);
    expect(await run("host", "stop")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
  });

  it.each([
    { name: "review host stop", argv: ["host", "stop"] },
    { name: "review host stop --force", argv: ["host", "stop", "--force"] },
  ])("$name waits for a host that is already closing to go, asks it for no stop, and says it stopped", async ({ argv }) => {
    const host = await serve();
    host.beginClose(GOES_AFTER_MS);

    const result = await run(...argv);
    // The home is free only now, which is what a caller that starts something next needs to know.
    expect(alive(host.pid)).toBe(false);
    expect(result).toEqual({ code: 0, out: stoppedLine(host), err: "" });
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([]);
  });

  it("answers the pid of a closing host it waited for as JSON", async () => {
    const host = await serve();
    host.beginClose(GOES_AFTER_MS);

    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 0, json: { ok: true, data: { stopped: true, pid: host.pid } } });
    expect(alive(host.pid)).toBe(false);
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([]);
  });

  it("is harmless a second time while the host is still closing from the first, and both wait for it to go", async () => {
    // With stopsAhead the fake keeps its port and refuses as closing from the first stop on, which is what a real host
    // does for as long as its close takes. So the second stop finds a closing host, and not a port nothing listens on.
    const host = await serve({ stopsAhead: true, stopDelayMs: GOES_AFTER_MS });

    const both = await overlapping(["host", "stop"], () => host.stopped, ["host", "stop"]);
    expect(alive(host.pid)).toBe(false);
    expect(both).toEqual({ codes: [0, 0], out: stoppedLine(host) + stoppedLine(host), err: "" });
    // The first asked. The second found the host closing and asked nothing.
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([{ body: meant(host), signed: true }]);
  });

  it("exits 3 with the client's failure when a closing host outstays the wait, and does not say it stopped", async () => {
    const host = await serve();
    // With no time given the fake never goes, as a host whose close is stuck.
    host.beginClose();
    handles.stopMs = 300;
    const message = `revdoc's host (pid ${host.pid}) didn't stop within 0.3 s.`;

    expect(await run("host", "stop")).toEqual({ code: 3, out: "", err: `error unavailable: ${message}\n` });
    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message } } });
    expect(alive(host.pid)).toBe(true);
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([]);
  });

  it("hands back a busy host's refusal with how to force it, exits 1 and leaves the host running", async () => {
    const host = await serve({ busy: true });
    const message = `${BUSY_MESSAGE} Run review host stop --force to stop it anyway.`;

    expect(await run("host", "stop")).toEqual({ code: 1, out: "", err: `error invalid_action: ${message}\n` });
    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 1, json: { ok: false, error: { code: "invalid_action", message } } });
    expect(host.stopped).toBe(false);
    expect(alive(host.pid)).toBe(true);
  });

  it("stops a busy host with --force", async () => {
    const host = await serve({ busy: true });

    expect(await run("host", "stop", "--force")).toEqual({ code: 0, out: `stopped revdoc's host (pid ${host.pid}).\n`, err: "" });
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([{ body: { ...meant(host), force: true }, signed: true }]);
    expect(alive(host.pid)).toBe(false);
  });

  it("answers the pid of a busy host it stopped with --force as JSON", async () => {
    const host = await serve({ busy: true });

    expect(answer(await run("host", "stop", "--force", "--json"))).toEqual({ code: 0, json: { ok: true, data: { stopped: true, pid: host.pid } } });
    expect(sent(host, "POST /v1/local/shutdown")).toEqual([{ body: { ...meant(host), force: true }, signed: true }]);
    expect(alive(host.pid)).toBe(false);
  });

  it("asks an older app to stop once, is refused, and the older app goes on serving the home", async () => {
    const host = await serve({ older: true });

    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message: OLDER_APP } } });
    // An older app has no such route, so it refuses the one request and stays up.
    expect(sent(host, "POST /v1/local/shutdown")).toHaveLength(1);
    expectStillServing(host);
    // The starter in place refuses, so this list is answered by the older app and by no host started in its place.
    expect(await run("list", "--project", project)).toEqual({ code: 0, out: "no reviews in this project. Start one with review handoff\n", err: "" });
  });

  it("is unavailable for an older app, which it tells the user to quit, and leaves it running", async () => {
    const host = await serve({ older: true });

    expect(await run("host", "stop")).toEqual({ code: 3, out: "", err: `error unavailable: ${OLDER_APP}\n` });
    expect(answer(await run("host", "stop", "--json"))).toEqual({ code: 3, json: { ok: false, error: { code: "unavailable", message: OLDER_APP } } });
    expect(alive(host.pid)).toBe(true);
  });
});

const STOP_CLOSED = "A writer can't stop revdoc's host. Only the person running revdoc can.";
const START_CLOSED = "A writer can't start revdoc's host. Only the person running revdoc can.";

/** What marks a session as a writer's. revdoc gives every writer REVIEW_MANAGED, and its run's grant in REVIEW_WRITER_TOKEN where the run has one. */
const WRITERS = [
  { marked: "REVIEW_MANAGED", env: { REVIEW_MANAGED: "1" } },
  { marked: "REVIEW_WRITER_TOKEN", env: { REVIEW_WRITER_TOKEN: "the-grant-of-one-run" } },
  { marked: "REVIEW_MANAGED and REVIEW_WRITER_TOKEN", env: { REVIEW_MANAGED: "1", REVIEW_WRITER_TOKEN: "the-grant-of-one-run" } },
];

const STOPS = [
  { name: "review host stop", argv: ["host", "stop"] },
  { name: "review host stop --force", argv: ["host", "stop", "--force"] },
];

// A stop is signed with the home's key and not with a run's grant, so a server could not tell a writer's stop from the
// user's. The command itself refuses, and these tests hold it to refusing before it reaches a server at all.
describe.each(WRITERS)("review host in a writer's session, marked by $marked", ({ env }) => {
  // The file's beforeEach has already taken both variables out, and its afterEach puts the environment back.
  beforeEach(() => {
    Object.assign(process.env, env);
  });

  it.each(STOPS)("refuses $name with exit 1 and the reason on stderr, asks the host nothing, and the host goes on serving", async ({ argv }) => {
    const host = await serve();
    const before = holds();

    expect(await run(...argv)).toEqual({ code: 1, out: "", err: `error invalid_action: ${STOP_CLOSED}\n` });
    // Not even its health, so nothing that could carry a signature reached it.
    expect(host.requests).toEqual([]);
    expectStillServing(host);
    expect(holds()).toEqual(before);
  });

  it.each(STOPS)("answers $name --json with the refusal as one line on stdout, exits 1 and asks the host nothing", async ({ argv }) => {
    const host = await serve();

    expect(answer(await run(...argv, "--json"))).toEqual({ code: 1, json: { ok: false, error: { code: "invalid_action", message: STOP_CLOSED } } });
    expect(host.requests).toEqual([]);
    expectStillServing(host);
  });

  it("leaves a host that has a writer at work running when asked to stop it with --force, and says nothing of forcing", async () => {
    const host = await serve({ busy: true });

    expect(await run("host", "stop", "--force")).toEqual({ code: 1, out: "", err: `error invalid_action: ${STOP_CLOSED}\n` });
    // Without --force the server's own refusal would gain a line on how to force it. This one must not.
    expect(await run("host", "stop")).toEqual({ code: 1, out: "", err: `error invalid_action: ${STOP_CLOSED}\n` });
    expect(host.requests).toEqual([]);
    expectStillServing(host);
  });

  it("refuses review host start with exit 1 when nothing is running, starts no host and leaves the home holding only what it held", async () => {
    const before = holds();

    // The starter in place refuses, so a start would fail this test.
    expect(await run("host", "start")).toEqual({ code: 1, out: "", err: `error invalid_action: ${START_CLOSED}\n` });
    expect(answer(await run("host", "start", "--json"))).toEqual({ code: 1, json: { ok: false, error: { code: "invalid_action", message: START_CLOSED } } });
    // So no start.lock, no server.log and no api.json.
    expect(holds()).toEqual(before);
    expect(before).toEqual(["runtime-mode"]);
  });

  it("refuses review host start when a host is already running, and asks it nothing", async () => {
    const host = await serve();
    const before = holds();

    expect(await run("host", "start")).toEqual({ code: 1, out: "", err: `error invalid_action: ${START_CLOSED}\n` });
    expect(answer(await run("host", "start", "--json"))).toEqual({ code: 1, json: { ok: false, error: { code: "invalid_action", message: START_CLOSED } } });
    expect(host.requests).toEqual([]);
    expectStillServing(host);
    expect(holds()).toEqual(before);
  });

  it("refuses stop and start for a closing host too, asks it nothing and starts nothing", async () => {
    const host = await serve();
    host.beginClose();
    const before = holds();

    // The starter in place refuses, so a start would fail this test.
    for (const argv of [["host", "stop"], ["host", "stop", "--force"]]) expect(await run(...argv)).toEqual({ code: 1, out: "", err: `error invalid_action: ${STOP_CLOSED}\n` });
    expect(await run("host", "start")).toEqual({ code: 1, out: "", err: `error invalid_action: ${START_CLOSED}\n` });
    // Not even its health, so the refusal came before the command looked for a host, closing or not.
    expect(host.requests).toEqual([]);
    expect(alive(host.pid)).toBe(true);
    expect(holds()).toEqual(before);
  });

  it("still reports a closing host with review host status", async () => {
    const host = await serve();
    host.beginClose();

    expect(await run("host", "status")).toEqual({ code: 0, out: closingLine(host), err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, closing: true, home, pid: host.pid } } });
  });

  it("still reports a running host with review host status", async () => {
    const host = await serve({ clients: 0 });

    expect(await run("host", "status")).toEqual({ code: 0, out: `${runningLine(host)}No window is open on it.\n`, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: statusOf(host, 0) } });
    expectStillServing(host);
  });

  it("still says with review host status that the host is not running, for a home nothing serves", async () => {
    expect(await run("host", "status")).toEqual({ code: 0, out: NOT_RUNNING, err: "" });
    expect(answer(await run("host", "status", "--json"))).toEqual({ code: 0, json: { ok: true, data: { running: false, home } } });
  });

  it.each([
    { name: "review host bogus", argv: ["host", "bogus"], message: 'review host takes status, start or stop, not "bogus"' },
    { name: "review host status --force", argv: ["host", "status", "--force"], message: "--force only applies to review host stop" },
    { name: "review host start --force", argv: ["host", "start", "--force"], message: "--force only applies to review host stop" },
  ])("answers $name with its usage error and exit 2, as it does for anyone", async ({ argv, message }) => {
    expect(await run(...argv)).toEqual({ code: 2, out: "", err: `error usage: ${message}\n` });
    expect(answer(await run(...argv, "--json"))).toEqual({ code: 2, json: { ok: false, error: { code: "usage", message } } });
  });
});

describe("a session with REVIEW_MANAGED and REVIEW_WRITER_TOKEN set to nothing", () => {
  beforeEach(() => {
    process.env.REVIEW_MANAGED = "";
    process.env.REVIEW_WRITER_TOKEN = "";
  });

  it("is not a writer's, so review host stop stops the host as before", async () => {
    const host = await serve();

    expect(await run("host", "stop")).toEqual({ code: 0, out: `stopped revdoc's host (pid ${host.pid}).\n`, err: "" });
    expect(sent(host, "POST /v1/local/shutdown")).toHaveLength(1);
    expect(alive(host.pid)).toBe(false);
  });

  it("is not a writer's, so review host start starts a host as before", async () => {
    const started = starter();

    const result = await run("host", "start");
    const host = await started.host();
    expect(result).toEqual({ code: 0, out: `started revdoc's host: pid ${host.pid}, port ${host.port}, build ${FAKE_BUILD}.\n`, err: "" });
    expect(started.homes).toEqual([home]);
  });
});

describe("review host with arguments it cannot take", () => {
  it("names the three actions when it is given none", async () => {
    expect(await run("host")).toEqual({ code: 2, out: "", err: "error usage: review host takes <status|start|stop>, got 0\n" });
  });

  it("names the three actions when it is given another", async () => {
    await serve();

    expect(await run("host", "restart")).toEqual({ code: 2, out: "", err: 'error usage: review host takes status, start or stop, not "restart"\n' });
  });

  it.each(["status", "start"])("refuses --force with %s, and asks the server nothing", async (action) => {
    const host = await serve();

    expect(await run("host", action, "--force")).toEqual({ code: 2, out: "", err: "error usage: --force only applies to review host stop\n" });
    expect(host.requests).toEqual([]);
  });

  it("prints a usage error as JSON on stdout with --json", async () => {
    expect(answer(await run("host", "restart", "--json"))).toEqual({ code: 2, json: { ok: false, error: { code: "usage", message: 'review host takes status, start or stop, not "restart"' } } });
  });

  it.each([
    { name: "review host", argv: ["host"], message: "review host takes <status|start|stop>, got 0" },
    { name: "review host bogus", argv: ["host", "bogus"], message: 'review host takes status, start or stop, not "bogus"' },
    { name: "review host status --force", argv: ["host", "status", "--force"], message: "--force only applies to review host stop" },
  ])("answers $name --json with one usage failure, exits 2 and asks the server nothing", async ({ argv, message }) => {
    const host = await serve();

    expect(answer(await run(...argv, "--json"))).toEqual({ code: 2, json: { ok: false, error: { code: "usage", message } } });
    expect(host.requests).toEqual([]);
  });

  it("is listed by review help, which exits 0", async () => {
    const help = await run("help");

    expect({ code: help.code, err: help.err }).toEqual({ code: 0, err: "" });
    expect(help.out.split("\n")).toContain("  review host     <status|start|stop> [--force]");
  });
});
