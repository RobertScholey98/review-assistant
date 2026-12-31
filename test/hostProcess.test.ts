import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished } from "vitest";
import { HOST_LOCK_FILE } from "../src/core/hostLockFile";
import { local } from "../src/core/http/local";
import { apiFile, checkReviewHome, readApi, writeApi, type ApiInfo } from "../src/server/appData";
import { disposeTemps, makeReviewedRepo, tempDir, until } from "./helpers";
import { buildHost, ended, endHosts, found, healthOf, named, signed, START_MS, startHost, stillRunning } from "./hostHarness";

// Twice in a row, because the ID rightly changes when the sources do.
const builds: string[] = [];
beforeAll(() => {
  builds.push(buildHost(), buildHost());
}, 120_000);

afterEach(endHosts);
afterAll(disposeTemps);

/** The files under the home that hold `text` anywhere in their bytes. */
function filesHolding(home: string, text: string): string[] {
  return readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      try {
        return readFileSync(file).includes(text);
      } catch (error) {
        // A temp file or a journal can go between the listing and the read, and a file that is gone holds nothing.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    });
}

it("writes the same build ID for a second build of the same sources", () => {
  expect(builds[0]).toMatch(/^[0-9a-f]{16}\n$/);
  expect(builds[1]).toBe(builds[0]);
});

it("says where it is in api.json and on /health, and prints nothing where there is no terminal", async () => {
  const home = tempDir("review-host-");
  const host = startHost(home);
  const api = await found(host);
  expect(api).toMatchObject({ host: true, pid: host.child.pid, build: expect.stringMatching(/^[0-9a-f]{16}$/) });
  expect(await healthOf(api.port)).toMatchObject({ ok: true, data: { pid: host.child.pid, build: api.build } });

  // Whatever started the host may keep its output, and its address carries the UI token. All of it has come once the
  // process has ended.
  expect(await signed(home, api.port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(host)).toBe(0);
  expect(host.stdout).toBe("");
  expect(host.stderr).toBe("");
});

it("refuses a second host on the same home and leaves the first as it was", async () => {
  const home = tempDir("review-host-");
  const first = startHost(home);
  const api = await found(first);
  const { port } = api;

  const second = startHost(home);
  expect(await ended(second)).toBe(1);
  expect(second.stderr).toBe(`revdoc is already running for this home (process ${first.child.pid}, port ${port}).\n`);
  expect(second.stdout).toBe("");

  expect(readApi(home)).toEqual(api);
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: first.child.pid } });
});

it("leaves one host running when two start at the same moment on a new home, and the other names it", async () => {
  const home = tempDir("review-host-");
  const pair = [startHost(home), startHost(home)];
  await until(() => pair.some((host) => host.exit !== undefined), "one of the two to give up", START_MS);
  const loser = pair.find((host) => host.exit !== undefined)!;
  const winner = pair.find((host) => host !== loser)!;
  const { port } = await found(winner);

  expect(loser.exit).toBe(1);
  expect(loser.stderr).toBe(`revdoc is already running for this home (process ${winner.child.pid}, port ${port}).\n`);
  expect(loser.stdout).toBe("");
  expect(readApi(home)).toMatchObject({ host: true, pid: winner.child.pid, port });
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: winner.child.pid } });
  expect(stillRunning(winner)).toBe(true);
  // The marker that keeps an older app out names the host that runs. The one that gave up wrote none over it.
  expect(readFileSync(join(home, "runtime-mode"), "utf8")).toBe(`private-host ${winner.child.pid}`);
}, 60_000);

// This is the stop that also works on Windows, where a signal ends a process at once.
it("stops when a signed request asks it to, and the next host takes the same port", async () => {
  const home = tempDir("review-host-");
  const first = startHost(home);
  const api = await found(first);
  const { port } = api;

  expect(await signed(home, port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(first)).toBe(0);

  const second = startHost(home);
  expect(await found(second)).toMatchObject({ host: true, pid: second.child.pid, port });
}, 60_000);

// A caller reads `api.json`, asks `/health` and then sends its stop. The host it read about can end in between and the
// next one take its port, and the home's key signs a call to either.
it("refuses a forced stop meant for the host that had its port before, and goes on running", async () => {
  const home = tempDir("review-host-");
  const first = startHost(home);
  const earlier = await found(first);
  expect(await signed(home, earlier.port, local.shutdown(named(earlier)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(first)).toBe(0);

  const second = startHost(home);
  const later = await found(second);
  expect(later.port).toBe(earlier.port);
  expect(named(later)).not.toEqual(named(earlier));

  expect(await signed(home, later.port, local.shutdown({ ...named(earlier), force: true }))).toEqual({
    ok: false,
    error: { code: "not_found", message: "That host is no longer running here." },
  });
  // A host that had taken the stop would answer from then on that it is closing.
  expect(await healthOf(later.port)).toMatchObject({ ok: true, data: { pid: second.child.pid } });
  expect(readApi(home)).toEqual(later);
  expect(stillRunning(second)).toBe(true);

  expect(await signed(home, later.port, local.shutdown(named(later)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(second)).toBe(0);
}, 60_000);

it.skipIf(process.platform === "win32")("closes and exits 0 on SIGTERM", async () => {
  const host = startHost(tempDir("review-host-"));
  await found(host);
  host.child.kill("SIGTERM");
  expect(await ended(host)).toBe(0);
});

it.skipIf(process.platform === "win32")("gives up without a word on SIGTERM while it waits for the home, and exits 0", async () => {
  const home = tempDir("review-host-");
  // The home has been used, and its lock is held here for as long as the host lives, as a server that is closing holds it.
  checkReviewHome(home, true);
  const holder = new DatabaseSync(join(home, HOST_LOCK_FILE), { timeout: 0 });
  onTestFinished(() => {
    if (holder.isOpen) holder.close();
  });
  holder.exec("BEGIN EXCLUSIVE");
  // A host that finds the home taken asks the server the file names whether it still runs. Being asked tells the test
  // that the host is waiting, and a host listens for signals before it can ask. The answer is some other process's,
  // so the host goes on waiting.
  let asked = 0;
  const named = createServer((_req, res) => {
    asked += 1;
    res.end(JSON.stringify({ ok: true, data: { pid: 0 } }));
  });
  onTestFinished(() => {
    named.close();
    named.closeAllConnections();
  });
  await new Promise<void>((done) => named.listen(0, "127.0.0.1", () => done()));
  const api: ApiInfo = { port: (named.address() as AddressInfo).port, agentToken: "agent", pid: process.pid, version: "0.0.0", startedAt: new Date().toISOString(), host: true };
  writeApi(home, api);

  const host = startHost(home);
  await until(() => stillRunning(host) && asked > 0, "the host to wait for the home", START_MS);
  host.child.kill("SIGTERM");
  // A host that went on waiting would give up with an error many seconds later.
  expect(await ended(host)).toBe(0);
  expect(host.stdout).toBe("");
  expect(host.stderr).toBe("");
  // It wrote no file of its own, so the one that was there still stands.
  expect(readApi(home)).toEqual(api);

  holder.exec("ROLLBACK");
  holder.close();
  const next = new DatabaseSync(join(home, HOST_LOCK_FILE), { timeout: 0 });
  try {
    next.exec("BEGIN EXCLUSIVE");
  } finally {
    next.close();
  }
});

// The app's own executable runs the host as Node by this variable. An Electron program that inherited it, such as VS Code
// or an app under review, would come up as plain Node too.
it.skipIf(process.platform === "win32")("hands nothing it starts the variable that made it run as Node", async () => {
  const home = tempDir("review-host-");
  const bin = tempDir("review-host-bin-");
  const seen = join(bin, "seen");
  mkdirSync(join(bin, "path"));
  // A git that first writes down whether it was given the variable, and then is the real one.
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "path", "git"), `#!/bin/sh\necho "\${ELECTRON_RUN_AS_NODE-none}" >> "${seen}"\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "path", "git"), 0o755);
  const host = startHost(home, { env: { ELECTRON_RUN_AS_NODE: "1", PATH: `${join(bin, "path")}${delimiter}${process.env.PATH}` } });
  const { port, agentToken } = await found(host);
  const { root: repo } = makeReviewedRepo();
  const listed = await fetch(`http://127.0.0.1:${port}/v1/agent/reviews?path=${encodeURIComponent(repo)}`, { headers: { authorization: `Bearer ${agentToken}` } });
  expect(await listed.json()).toMatchObject({ ok: true });
  expect(new Set(readFileSync(seen, "utf8").trim().split("\n"))).toEqual(new Set(["none"]));
});

it("starts on a home whose last host was killed", async () => {
  const home = tempDir("review-host-");
  const killed = startHost(home);
  await found(killed);
  killed.child.kill("SIGKILL");
  await ended(killed);
  // Nothing closed, so the file still names the host that is gone.
  expect(readApi(home)).toMatchObject({ pid: killed.child.pid });

  const next = startHost(home);
  expect(await found(next)).toMatchObject({ host: true, pid: next.child.pid });
}, 60_000);

it("exits 0 by itself once it has been idle for REVIEW_HOST_IDLE_MS", async () => {
  const home = tempDir("review-host-");
  const host = startHost(home, { env: { REVIEW_HOST_IDLE_MS: "300" } });
  // It isn't asked anything, since each question would start its wait again. The file shows that it had come up.
  expect(await ended(host)).toBe(0);
  expect(readApi(home)).toMatchObject({ pid: host.child.pid });
});

it("keeps the UI token off disk when it is started as the CLI starts it", async () => {
  const home = tempDir("review-host-");
  const host = startHost(home, { launched: true });
  const api = await found(host);

  const attached = await signed(home, api.port, local.attach(named(api)));
  if (!attached.ok) throw new Error(`attach: ${attached.error.message}`);
  const { uiToken } = attached.data;
  expect(attached.data.url).toBe(`http://127.0.0.1:${api.port}/#ui=${uiToken}`);

  // The agent token is meant to be on disk, so finding it shows that the search reads what the host wrote.
  expect(filesHolding(home, api.agentToken)).toEqual([apiFile(home)]);
  expect(filesHolding(home, uiToken)).toEqual([]);

  // A close writes too, to the log and the database.
  expect(await signed(home, api.port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(host)).toBe(0);
  expect(filesHolding(home, uiToken)).toEqual([]);
}, 60_000);
