/**
 * A command and everything it starts, as one process group that is stopped as a whole.
 *
 * The group's leader is a small process of the app's own, which runs the steps and then waits. That settles three
 * things. The group's id can't pass to a stranger while the leader lives, so a signal only ever reaches what this app
 * started, and no pid is ever stored. A server the command left behind is still in a group the app can stop. And when the
 * app dies without closing, the leader loses its channel to it and takes the group down.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { Log } from "./log";

const WINDOWS = process.platform === "win32";
/** How long processes left behind by a command that ended by itself may hold its output. */
const LEFTOVER_MS = 500;

const LEADER = `
const { spawn } = require("node:child_process");
const { closeSync } = require("node:fs");
const windows = process.platform === "win32";
let stopping = false, released = false;
// Once the last step holds the output, only the project's processes do, and the app sees it close when they are gone.
const release = () => { if (!released) { released = true; for (const fd of [1, 2]) try { closeSync(fd); } catch {} } };
const die = () => { if (windows) process.exit(1); try { process.kill(-process.pid, "SIGKILL"); } catch { process.exit(1); } };
process.on("disconnect", die);
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => { stopping = true; release(); });
setInterval(() => {}, 1 << 30);
const report = (end) => { release(); if (process.connected) process.send(end, () => {}); };
process.once("message", ({ steps, cwd, env }) => {
  const run = (i) => {
    const step = steps[i];
    if (stopping) return report({ code: null, signal: "SIGTERM", error: null, step: step.name });
    const [file, args] = windows ? [env.ComSpec || env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", '"' + step.command + '"']] : ["/bin/sh", ["-c", step.command]];
    const child = spawn(file, args, { cwd, env: { ...env, npm_lifecycle_event: step.name }, stdio: ["ignore", "inherit", "inherit"], windowsVerbatimArguments: windows, windowsHide: true });
    const last = i === steps.length - 1;
    if (last) release();
    let ended = false;
    const end = (code, signal, error) => {
      if (ended) return;
      ended = true;
      if (code === 0 && !last) { if (process.connected) process.send({ next: steps[i + 1].name }, () => {}); run(i + 1); }
      else report({ code, signal, error, step: step.name });
    };
    child.on("error", (error) => end(null, null, error.message));
    child.on("exit", (code, signal) => end(code, signal, null));
  };
  run(0);
});
`;

export type Ended = {
  readonly code: number | null;
  readonly signal: string | null;
  /** Why the command couldn't run at all. */
  readonly error: string | null;
  /** The step that ended the run. */
  readonly step: string | null;
};

export type Job = { readonly steps: readonly { readonly name: string; readonly command: string }[]; readonly cwd: string; readonly env: NodeJS.ProcessEnv };

export class Group {
  readonly #leader: ChildProcess;
  readonly #graceMs: number;
  #report: Ended | null = null;
  #stopping = false;
  #open = 2;
  #deadline: NodeJS.Timeout | null = null;
  /** Resolves once every process of the group is gone. It never rejects. */
  readonly ended: Promise<Ended>;

  /** `onStep` hears the name of each step after the first as it begins, once the one before it has succeeded. */
  constructor(job: Job, log: Log, graceMs: number, onStep?: (name: string) => void) {
    this.#graceMs = graceMs;
    const env: NodeJS.ProcessEnv = { ...job.env };
    if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = "1";
    this.#leader = spawn(process.execPath, ["-e", LEADER], { cwd: tmpdir(), env, detached: !WINDOWS, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const leader = this.#leader;
    for (const [name, stream] of [["out", leader.stdout], ["err", leader.stderr]] as const) {
      stream?.on("data", (chunk: Buffer) => log.write(name, chunk));
      stream?.on("error", () => {});
      stream?.once("close", () => {
        this.#open -= 1;
        if (this.#open === 0 && this.#report !== null) this.#kill();
      });
    }
    leader.on("message", (message) => {
      if (typeof message === "object" && message !== null && "next" in message) return void onStep?.(String(message.next));
      this.#report = message as Ended;
      if (this.#open === 0) this.#kill();
      else if (!this.#stopping) this.#killIn(LEFTOVER_MS);
    });
    const closed = Promise.all([leader.stdout, leader.stderr].map((stream) => new Promise<void>((done) => (stream === null ? done() : stream.once("close", done)))));
    this.ended = new Promise((done) => {
      let finished = false;
      const finish = async (error: string | null): Promise<void> => {
        if (finished) return;
        finished = true;
        if (this.#deadline !== null) clearTimeout(this.#deadline);
        // A process that left the group may hold the output open for good, so the rest of it is waited for only briefly.
        await Promise.race([closed, delay(250, undefined, { ref: false })]);
        leader.stdout?.destroy();
        leader.stderr?.destroy();
        log.end();
        done(this.#report ?? { code: null, signal: leader.signalCode, error, step: null });
      };
      leader.once("error", (error) => void finish(error.message));
      leader.once("exit", () => void finish(this.#stopping ? null : "The command's process group ended unexpectedly."));
    });
    leader.send({ steps: job.steps, cwd: job.cwd, env: job.env }, () => {});
  }

  /** The group's id, which is its leader's pid. Only for asking the system about the group. */
  get id(): number | null {
    return this.#alive() ? (this.#leader.pid ?? null) : null;
  }

  /** Asks every process to end, and ends those that haven't within the grace period. */
  stop(): Promise<Ended> {
    if (!this.#stopping && this.#alive()) {
      this.#stopping = true;
      if (WINDOWS) this.#kill();
      else {
        this.#signal("SIGTERM");
        this.#killIn(this.#graceMs);
      }
    }
    return this.ended;
  }

  /** While this holds, the leader has not been reaped and the group's id is its own. */
  #alive(): boolean {
    return this.#leader.pid !== undefined && this.#leader.exitCode === null && this.#leader.signalCode === null;
  }

  #signal(signal: NodeJS.Signals): void {
    if (!this.#alive() || this.#leader.pid === undefined) return;
    try {
      process.kill(-this.#leader.pid, signal);
    } catch {
      // Every process of the group has ended.
    }
  }

  #killIn(ms: number): void {
    if (this.#deadline !== null) clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => this.#kill(), ms);
  }

  #kill(): void {
    if (!WINDOWS) this.#signal("SIGKILL");
    else if (this.#alive()) execFile("taskkill", ["/pid", String(this.#leader.pid), "/T", "/F"], { windowsHide: true }, () => {});
  }
}
