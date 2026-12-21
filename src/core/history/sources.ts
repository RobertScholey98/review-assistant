/**
 * Reads many blobs through one `git cat-file --batch`, and keeps what each parsed to. A blob's id names its content, so
 * a parse is good for as long as the app runs and a review that hasn't moved reads nothing again.
 */
import { spawn } from "node:child_process";
import { posix } from "node:path";
import { parseModule, type Module } from "./imports";

/** The same ceiling as `Git.text`. A larger file is nearly always generated. */
const MAX_BYTES = 1024 * 1024;
const BATCH_BYTES = 32 * 1024 * 1024;
const BATCH_FILES = 256;
const TIMEOUT_MS = 30_000;
const KEPT = 6_000;

/** The oldest entry goes first. Null records a blob that is too large, isn't text or can't be parsed. */
class Kept<V> {
  readonly #map = new Map<string, V>();
  get(key: string) { return this.#map.get(key); }
  set(key: string, value: V) {
    if (this.#map.size >= KEPT) this.#map.delete(this.#map.keys().next().value!);
    this.#map.set(key, value);
  }
}
const modules = new Kept<Module | null>();
const documents = new Kept<unknown>();

function batch(repo: string, mode: "--batch" | "--batch-check", shas: readonly string[], limit = BATCH_BYTES): Promise<Buffer> {
  return new Promise((done, fail) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
    const child = spawn("git", ["cat-file", mode], { cwd: repo, env, windowsHide: true, timeout: TIMEOUT_MS, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > limit + 128 * shas.length) {
        child.kill();
        fail(new RangeError("Git returned more than the source batch limit."));
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", fail);
    child.on("close", (code) => code === 0 ? done(Buffer.concat(chunks)) : fail(new Error("Git couldn't read the source files.")));
    child.stdin.on("error", () => {}); // A refused command can close the pipe first.
    child.stdin.end(shas.join("\n") + "\n");
  });
}

type Wait = { done: (text: string | null) => void; fail: (error: unknown) => void };

function deliver(out: Buffer, part: readonly string[], queue: Map<string, Wait>) {
  let at = 0;
  for (const sha of part) {
    const line = out.indexOf(10, at);
    if (line < 0) throw new Error("Git returned an incomplete source header.");
    const [oid, type, length] = out.toString("latin1", at, line).split(" ");
    at = line + 1;
    if (oid === sha && type === "missing") {
      queue.get(sha)!.fail(new Error("A source file is missing from the repository."));
      continue;
    }
    const size = Number(length);
    if (oid !== sha || !Number.isSafeInteger(size) || size < 0 || out[at + size] !== 10)
      throw new Error("Git returned an invalid source record.");
    const body = out.subarray(at, at + size);
    at += size + 1;
    if (type !== "blob") queue.get(sha)!.fail(new Error("A source file is missing from the repository."));
    else queue.get(sha)!.done(size > MAX_BYTES || body.includes(0) ? null : body.toString("utf8"));
  }
}

/** One scan's view of the repo. Requests made together are read together. */
export class Sources {
  readonly #repo: string;
  readonly #texts = new Map<string, Promise<string | null>>();
  readonly #parsing = new Map<string, Promise<Module | null>>();
  #queue = new Map<string, Wait>();
  constructor(repo: string) { this.#repo = repo; }

  text(sha: string): Promise<string | null> {
    const hit = this.#texts.get(sha);
    if (hit) return hit;
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return Promise.resolve(null);
    const read = new Promise<string | null>((done, fail) => {
      if (!this.#queue.size) setImmediate(() => {
        const queue = this.#queue;
        this.#queue = new Map();
        void this.#flush(queue);
      });
      this.#queue.set(sha, { done, fail });
    });
    this.#texts.set(sha, read);
    // A parse or a document is what gets kept. The text itself is only needed once.
    const forget = () => { this.#texts.delete(sha); };
    read.then(forget, forget);
    return read;
  }

  async #flush(queue: Map<string, Wait>) {
    try {
      const keys = [...queue.keys()];
      // A small comparison fits in one bounded read. On overflow, ask for
      // sizes first so the other files still get read without the large one.
      if (keys.length <= 8) {
        const out = await batch(this.#repo, "--batch", keys, keys.length * MAX_BYTES).catch(error => {
          if (error instanceof RangeError) return null;
          throw error;
        });
        if (out) return deliver(out, keys, queue);
      }
      const sizes = (await batch(this.#repo, "--batch-check", keys)).toString("latin1").split("\n");
      let part: string[] = [];
      let bytes = 0;
      const read = async () => {
        if (!part.length) return;
        const out = await batch(this.#repo, "--batch", part);
        deliver(out, part, queue);
        part = [];
        bytes = 0;
      };
      for (const [i, sha] of [...queue.keys()].entries()) {
        const [, type, length] = (sizes[i] ?? "").split(" ");
        const size = Number(length);
        if (type !== "blob") { queue.get(sha)!.fail(new Error("A source file is missing from the repository.")); continue; }
        if (size > MAX_BYTES) { queue.get(sha)!.done(null); continue; }
        if (part.length >= BATCH_FILES || bytes + size > BATCH_BYTES) await read();
        part.push(sha);
        bytes += size;
      }
      await read();
    } catch (error) {
      for (const wait of queue.values()) wait.fail(error); // Those already answered ignore this.
    }
  }

  /** Null when the file can't be read as source. A failure of git itself is thrown, and asked again next time. */
  module(path: string, sha: string): Promise<Module | null> {
    const key = sha + posix.extname(path);
    const kept = modules.get(key);
    if (kept !== undefined) return Promise.resolve(kept);
    const running = this.#parsing.get(key);
    if (running) return running;
    const made = this.text(sha).then(async (text) => {
      // Parsing holds the thread that also serves the window, so each file takes its own turn.
      await new Promise((next) => setImmediate(next));
      const parsed = text === null ? null : parseModule(path, text);
      modules.set(key, parsed);
      return parsed;
    }).finally(() => this.#parsing.delete(key));
    this.#parsing.set(key, made);
    return made;
  }

  /** A JSON file that may hold comments and trailing commas, as a tsconfig does. Null when it can't be read. */
  async json(sha: string): Promise<unknown> {
    const kept = documents.get(sha);
    if (kept !== undefined) return kept;
    const text = await this.text(sha);
    let value: unknown = null;
    if (text !== null) try {
      const plain = text.replace(/^\uFEFF/, "").replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[^]*?\*\//g, "$1");
      value = JSON.parse(plain.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, "$1"));
    } catch { /* An invalid file says nothing. */ }
    documents.set(sha, value);
    return value;
  }
}
