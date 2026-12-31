import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/commands";
import { readApi } from "../src/server/appData";
import type { StartedHost } from "../src/server/hostClient";
import { startServer, type RunningServer } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, makeReviewedRepo, tempDir, until, type TestRepo } from "./helpers";

/**
 * When `review handoff` and `review new` open the desktop window, against the real server. test/cliHost.test.ts
 * decides the same cases against a stand-in whose count of windows is a number the test sets. Here the count is the
 * one `/health` really gives, from the UI event streams that are open, so the two sides are tested together.
 *
 * No test may start a host or open the desktop app: the step that spawns a host throws, and `openDesktop` only records.
 */

const handles = vi.hoisted(() => ({
  openDesktop: vi.fn<(home: string, env?: NodeJS.ProcessEnv) => void>(),
}));

vi.mock("../src/server/hostClient", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/server/hostClient")>();
  return {
    ...original,
    openDesktop: handles.openDesktop,
    connectHost: (options: import("../src/server/hostClient").ConnectOptions = {}) =>
      original.connectWith(
        (): StartedHost => {
          throw new Error("this test asked for no host to be started");
        },
        options,
        { startMs: 5000, exitGraceMs: 200, pollMs: 10 },
      ),
  };
});

const MAKERS = ["handoff", "new"] as const;

let saved: NodeJS.ProcessEnv = {};
let repo: TestRepo;
const opened: (() => unknown)[] = [];

beforeEach(() => {
  saved = { ...process.env };
  // This run may itself be inside a T3 thread, or a shell that revdoc manages, and the command reads all of these.
  for (const name of ["REVIEW_APP", "REVIEW_RUNTIME", "REVIEW_MANAGED", "REVIEW_WRITER_TOKEN", "T3CODE_THREAD_ID"]) delete process.env[name];
  handles.openDesktop.mockReset();
  repo = makeReviewedRepo();
});

afterEach(async () => {
  try {
    for (const close of opened.splice(0).reverse()) await close();
    disposeTemps();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
  }
});

/** Starts the real server in this process, as the host process starts it or as a test does, and points the command at its home. */
async function serve(as: "host" | "in-process"): Promise<{ readonly home: string; readonly server: RunningServer }> {
  const home = tempDir("review-cli-window-");
  const bridge = new FakeRuntime();
  const server = await startServer({
    home,
    bridge,
    trackerMs: 0,
    log: () => {},
    ...(as === "host" && { host: { idleMs: 0, stop: () => {}, signal: new AbortController().signal } }),
  });
  opened.push(() => server.close());
  // Without REVIEW_HOME the command would reach the user's real home.
  process.env.REVIEW_HOME = home;
  return { home, server };
}

/** Opens a UI event stream, as a window does, and waits until `/health` counts it. */
async function openWindow(server: RunningServer): Promise<void> {
  const abort = new AbortController();
  opened.push(() => abort.abort());
  const res = await fetch(`http://127.0.0.1:${server.port}/v1/ui/events`, { headers: { authorization: `Bearer ${server.uiToken}` }, signal: abort.signal });
  // Reading keeps the stream open, and an abort ends the read.
  void res.body?.getReader().read().catch(() => {});
  await until(async () => (await clients(server)) === 1, "the stream to be counted");
}

async function clients(server: RunningServer): Promise<number | undefined> {
  const res = await fetch(`http://127.0.0.1:${server.port}/health`);
  return ((await res.json()) as { data?: { clients?: number } }).data?.clients;
}

/** Runs one command in this process and answers its exit code. What it prints is dropped. */
async function run(...argv: string[]): Promise<number> {
  if (!process.env.REVIEW_HOME?.includes("review-cli-window-")) throw new Error("REVIEW_HOME is not this test's temp home, so the command is not run");
  const quiet = (() => true) as typeof process.stdout.write;
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(quiet);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(quiet);
  try {
    return await runCli(argv);
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

const make = (name: (typeof MAKERS)[number], title = "Feature work"): Promise<number> => run(name, "--title", title, "--base", "main", "--tip", "feature", "--project", repo.root);

describe.each(MAKERS)("review %s against the real host's count of windows", (name) => {
  it("opens the window once, for this home, when no window's stream is open", async () => {
    const { home, server } = await serve("host");
    expect(readApi(home)).toMatchObject({ host: true });
    expect(await clients(server)).toBe(0);

    expect(await make(name)).toBe(0);
    expect(handles.openDesktop.mock.calls.map((call) => call[0])).toEqual([home]);
  });

  it("opens nothing while one window's stream is open, and opens one again after that window has closed", async () => {
    const { server } = await serve("host");
    await openWindow(server);

    expect(await make(name)).toBe(0);
    expect(handles.openDesktop).not.toHaveBeenCalled();

    // The window closes, which is the last of what `opened` holds.
    await opened.pop()?.();
    await until(async () => (await clients(server)) === 0, "the stream to be gone");
    expect(await make(name, "More work")).toBe(0);
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when REVIEW_APP is headless, though no window is open", async () => {
    const { server } = await serve("host");
    process.env.REVIEW_APP = "headless";

    expect(await make(name)).toBe(0);
    expect(await clients(server)).toBe(0);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });

  it("exits 0 when the window fails to open", async () => {
    await serve("host");
    handles.openDesktop.mockImplementation(() => {
      throw new Error("the desktop app is missing");
    });

    expect(await make(name)).toBe(0);
    expect(handles.openDesktop).toHaveBeenCalledTimes(1);
  });

  // A server that `startServer` runs with no `host` option, as tests do, writes an api.json with no `host` and still
  // counts its windows, so its `/health` says 0. The desktop attaches to no such server (`attachDesktop` in
  // src/electron/hostLink.ts), so the window that opens can only say that an older app is running. A test that
  // forgets REVIEW_APP=headless also opens the real app on the machine that runs it.
  // Fails until `openWindowIfNoneOpen` in src/cli/commands.ts opens a window only for a server whose api.json says
  // `host`.
  it.fails("opens nothing on a server that is not a host, though it counts no windows", async () => {
    const { home, server } = await serve("in-process");
    expect(readApi(home)).not.toHaveProperty("host");
    expect(await clients(server)).toBe(0);

    expect(await make(name)).toBe(0);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });
});

describe("the commands that make no review, against the real host", () => {
  it("open no window, though none is open and each reaches the server", async () => {
    const { home, server } = await serve("host");
    expect(await make("new")).toBe(0);
    handles.openDesktop.mockReset();
    const [review] = await server.service.list({ includeCheckout: false }).then((listed) => (listed.ok ? listed.data.map((r) => r.id) : []));
    if (review === undefined) throw new Error("review new made no review");
    const out = tempDir("review-cli-window-out-");
    const guide = `${home}/no-such-guide.html`;

    const codes: Record<string, number> = {};
    for (const argv of [
      ["list", "--project", repo.root],
      ["context", review],
      ["pull", review, "--out", out],
      ["validate", review, "--from", out],
      ["commit", review, "--from", out],
      ["remove", review, "no-such-item", "--from", out],
      ["reply", review, "1", "--", "Done."],
      ["import", guide, "--project", repo.root],
      ["host", "status"],
      ["host", "start"],
    ]) codes[argv.slice(0, argv[0] === "host" ? 2 : 1).join(" ")] = await run(...argv);

    // These three succeed, so the others were refused by what they were given and not by a server they never reached.
    expect(codes).toMatchObject({ list: 0, context: 0, pull: 0, "host status": 0, "host start": 0 });
    expect(await clients(server)).toBe(0);
    expect(handles.openDesktop).not.toHaveBeenCalled();
  });
});
