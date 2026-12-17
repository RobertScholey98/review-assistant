/**
 * The committed files a read-only session answers from. Such a session can open files and nothing else, and the user's
 * checkout may be dirty or on another branch, so each comparison gets a plain copy of its own: the tip's files where the
 * repository has them, and beside them the diff, the old version of what changed and what earlier answers read.
 *
 * A copy is made from git objects alone. It is no worktree: it has no `.git`, no link and no hook, and no file in it is
 * ever read from a checkout. Every question on the same commits shares it. It is written to the side and moved into place
 * whole, so one that exists is complete, and it only ever gains files. Deleting the whole folder costs no more than
 * making the copies again, at the same paths.
 *
 *   <dir>/<key>/manifest.json      what is in it and what isn't, which no session sees
 *   <dir>/<key>/source-<tip>/      where a session runs
 *       src/app.ts                 a file at the tip
 *       .review-source/change.diff
 *       .review-source/left-out.txt
 *       .review-source/<commit>/   files as another commit has them, the one the change started from among them
 *       .review-source/set-aside/  files an assistant would obey, with `.txt` added
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseChanges, SHA } from "../planning/repository";
import { fail, ok, reason, type Result } from "../types";
import { actsOnReader, answerLocations, holdsKey, named, ranker, REASON, safeName, secretName, stems, type Reason } from "./sourceRules";
import type { AnswerCitation, Delivered, Source, SourceRequest } from "./types";

export type SourceLimits = {
  /** The most files a copy starts with, and their bytes together. */
  readonly files: number;
  readonly bytes: number;
  /** The largest file. Citations are checked against files of the same size. */
  readonly file: number;
  readonly diff: number;
  /** How many copies are kept, and for how long one nobody asks for is. */
  readonly copies: number;
  readonly days: number;
};
/** A provider's own search stops at 50,000 files and reads none over 1 MB, so more would look present and not be found. */
export const SOURCE_LIMITS: SourceLimits = { files: 20_000, bytes: 64 * 1024 * 1024, file: 1_000_000, diff: 2 * 1024 * 1024, copies: 12, days: 14 };

const VERSION = 1;
const GIT_MS = 60_000;
const GIT_MAX = 256 * 1024 * 1024;
const BATCH_BYTES = 16 * 1024 * 1024;
const BATCH_FILES = 4000;
/** How long a copy is safe from being cleared after it was last asked for, so none goes while a session reads it. */
const IN_USE_MS = 2 * 60 * 60 * 1000;
const STAGING = ".making-";
const DIFFED_MAX = 2000;
const EARLIER_MAX = 4;
const EARLIER_PATHS = 60;
const NAMED_OUT = 12;

type Run = { readonly code: number | null; readonly out: Buffer; readonly err: string };
type Entry = { readonly mode: string; readonly blob: string };
type Tree = ReadonlyMap<string, Entry>;
type Put = "in" | Reason;

type Manifest = {
  readonly version: number;
  readonly base: string;
  readonly tip: string;
  /** The folder a session runs in, and the one inside it for what isn't at the tip. */
  readonly folder: string;
  readonly extras: string;
  /** What the first writing put there, to tell a copy something has since cleared part of. */
  readonly files: number;
  bytes: number;
  readonly diff: Source["diff"];
  readonly changed: readonly string[];
  readonly setAside: readonly string[];
  /** The tip's files that are not in the copy. */
  leftOut: Record<string, Reason>;
  /** The files of other commits that were asked for. `same` reads as it does at the tip, and `none` isn't there. */
  older: Record<string, Record<string, Put | "same" | "none">>;
};

const short = (commit: string): string => commit.slice(0, 12);
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const sourceKey = (repo: string, base: string, tip: string) => sha(JSON.stringify([VERSION, repo, base, tip])).slice(0, 32);
const codeOf = (e: unknown): string => (typeof e === "object" && e !== null && "code" in e ? String(e.code) : "");
const missing = (e: unknown): null => {
  if (codeOf(e) === "ENOENT" || codeOf(e) === "ENOTDIR") return null;
  throw e;
};

/** Work on many things, a few at a time. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>, width = 24): Promise<void> {
  const left = items.values();
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (const item of left) await work(item);
  }));
}

/** Only settings about where git finds its own config are kept: a caller's GIT_DIR or index would read another repository. */
const KEPT = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES", "GIT_EXEC_PATH"]);
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || KEPT.has(key)));
  return { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}
const SAFE = ["--no-pager", "--literal-pathspecs", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

export class SourceCache {
  readonly #dir: string;
  readonly #limits: SourceLimits;
  readonly #now: () => Date;
  readonly #log: (line: string) => void;
  readonly #stop = new AbortController();
  /** One thing at a time for each copy, so two questions on new commits make it once. */
  readonly #lanes = new Map<string, Promise<unknown>>();
  /** The copies this process has checked, as their manifests read. */
  readonly #known = new Map<string, Manifest>();

  constructor(options: { readonly dir: string; readonly limits?: Partial<SourceLimits>; readonly now?: () => Date; readonly log?: (line: string) => void }) {
    this.#dir = options.dir;
    this.#limits = { ...SOURCE_LIMITS, ...options.limits };
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? (() => {});
  }

  /** The copy of these commits, made now if there is none. It fails rather than answer with anything else. */
  async prepare(request: SourceRequest): Promise<Result<Source>> {
    if (this.#stop.signal.aborted) return fail("unavailable", "Review Assistant is closing.");
    if (![request.base, request.tip].every((commit) => SHA.test(commit))) return fail("usage", "a source is made for two full commit ids");
    const key = sourceKey(request.repo, request.base, request.tip);
    try {
      return ok(await this.#inTurn(key, () => this.#prepare(key, request)));
    } catch (e) {
      this.#known.delete(key);
      this.#log(`the committed files of ${short(request.tip)} couldn't be prepared: ${reason(e)}`);
      return fail("unavailable", `The committed files at ${short(request.tip)} couldn't be prepared, so nothing was asked. ${this.#stop.signal.aborted ? "Review Assistant is closing." : e instanceof SourceError ? e.message : "Check the disk and try again."}`);
    }
  }

  /** Re-read the referenced blobs from Git. Never resolve model text against a path on disk. */
  async citations(repo: string, { base, tip }: Delivered, answer: string): Promise<AnswerCitation[]> {
    const refs = answerLocations(answer);
    if (!refs.length || this.#stop.signal.aborted) return [];
    const key = sourceKey(repo, base, tip);
    return this.#inTurn(key, async () => {
      const manifest = await this.#held(key, join(this.#dir, key));
      if (!manifest || manifest.tip !== tip || manifest.base !== base) return [];
      const names = [...new Set(refs.map(r => r.file))].filter(path => !Object.hasOwn(manifest.leftOut, path));
      if (!names.length) return [];
      const tree = await this.#tree(repo, tip, names);
      if (!tree) return [];
      const regular = names.flatMap(file => {
        const entry = tree.get(file);
        return entry?.mode.startsWith("100") ? [{ file, entry }] : [];
      });
      const sizes = await this.#sizes(repo, regular.map(r => r.entry));
      const wanted = regular.flatMap(({ file, entry }) => {
        const size = sizes.get(entry.blob);
        return size && size <= this.#limits.file ? [[entry.blob, size, file] as const] : [];
      });
      const snippets = new Map<typeof refs[number], string>();
      await this.#blobs(repo, wanted, async (file, bytes) => {
        if (!bytes || bytes.includes(0) || holdsKey(bytes)) return;
        const lines = bytes.toString("utf8").split(/\r?\n/);
        for (const ref of refs) {
          if (ref.file !== file || !lines[ref.to - 1]?.trim()) continue;
          const code = lines.slice(ref.from - 1, ref.to).join("\n");
          if (code.length <= 512 && !code.includes("\ufffd")) snippets.set(ref, code);
        }
      });
      return refs.flatMap(ref => {
        const code = snippets.get(ref);
        return code ? [{ ...ref, code }] : [];
      });
    });
  }

  async #inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#lanes.get(key) ?? Promise.resolve()).then(work);
    const lane = turn.catch(() => {});
    this.#lanes.set(key, lane);
    try {
      return await turn;
    } finally {
      if (this.#lanes.get(key) === lane) this.#lanes.delete(key);
    }
  }

  async #prepare(key: string, request: SourceRequest): Promise<Source> {
    const at = join(this.#dir, key);
    let manifest = await this.#held(key, at);
    if (manifest === null) {
      manifest = await this.#make(key, request);
      void this.sweep().catch((e: unknown) => this.#log(`old source copies weren't cleared: ${reason(e)}`));
    }
    const before = JSON.stringify([manifest.leftOut, manifest.older]);
    await this.#add(manifest, at, request);
    if (JSON.stringify([manifest.leftOut, manifest.older]) !== before) await this.#write(at, manifest);
    const used = this.#now();
    await utimes(join(at, "manifest.json"), used, used);
    this.#known.set(key, manifest);
    return this.#read(manifest, at, request);
  }

  /** A copy made before, when all of it is still there. Clearing tools take files one by one, so the first use counts them. */
  async #held(key: string, at: string): Promise<Manifest | null> {
    const known = this.#known.get(key);
    if (known !== undefined && (await stat(join(at, known.folder, known.extras)).catch(missing)) !== null && (await stat(join(at, "manifest.json")).catch(missing)) !== null) return known;
    this.#known.delete(key);
    const text = await readFile(join(at, "manifest.json"), "utf8").catch(missing);
    let manifest: Manifest | null = null;
    try {
      manifest = text === null ? null : (JSON.parse(text) as Manifest);
    } catch {
      // A manifest cut short says nothing of what is there.
    }
    if (manifest?.version === VERSION) {
      const { files, bytes } = await measure(join(at, manifest.folder));
      if (files >= manifest.files && bytes === manifest.bytes) return manifest;
      this.#log(`the source copy ${key} is missing files, so it is made again`);
    }
    await rm(at, { recursive: true, force: true });
    return null;
  }

  async #write(at: string, manifest: Manifest): Promise<void> {
    const next = join(at, `manifest-${randomUUID()}.json`);
    await writeFile(next, JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
    await rename(next, join(at, "manifest.json"));
  }

  // ---- making one ----

  async #make(key: string, request: SourceRequest): Promise<Manifest> {
    const { repo, base, tip } = request;
    const [tipTree, baseTree, changes] = await Promise.all([this.#tree(repo, tip), this.#tree(repo, base), this.#changes(repo, base, tip)]);
    if (tipTree === null || baseTree === null) throw new SourceError(`Git can't read ${tipTree === null ? "that commit" : `the commit it is compared with, ${short(base)}`} in this repository.`);
    const changed = changes?.map((change) => change.path) ?? differing(baseTree, tipTree);
    const renamed = changes?.flatMap((change) => (change.from === null ? [] : [change.from])) ?? [];
    const wanted = named(request.wanted, new Set([...tipTree.keys(), ...baseTree.keys()]));

    const sizes = await this.#sizes(repo, [...tipTree.values(), ...[...changed, ...renamed].flatMap((path) => baseTree.get(path) ?? [])]);
    const leftOut: Record<string, Reason> = {};
    const older: Record<string, Put> = {};
    const refusal = (path: string, { mode, blob }: Entry): Reason | null => {
      const size = sizes.get(blob);
      return mode === "120000" ? "link" : mode === "160000" ? "submodule" : !safeName(path) ? "name" : secretName(path) ? "secret" : size === undefined ? "absent" : size > this.#limits.file ? "large" : null;
    };
    type Candidate = { readonly path: string; readonly entry: Entry; readonly old: boolean };
    const candidates: Candidate[] = [];
    const offer = (path: string, entry: Entry, old: boolean): void => {
      const why = refusal(path, entry);
      if (why === null) candidates.push({ path, entry, old });
      else (old ? older : leftOut)[path] = why;
    };
    for (const [path, entry] of tipTree) offer(path, entry, false);
    for (const path of new Set([...changed, ...renamed])) {
      const entry = baseTree.get(path);
      if (entry !== undefined) offer(path, entry, true);
    }
    const sizeOf = ({ entry }: Candidate): number => sizes.get(entry.blob) ?? 0;
    const fits = candidates.length <= this.#limits.files && candidates.reduce((sum, one) => sum + sizeOf(one), 0) <= this.#limits.bytes;
    // Only a copy that leaves something out needs to know who uses the change.
    const interest = { wanted, changed: new Set([...changed, ...renamed]) };
    const rank = ranker({ ...interest, callers: fits ? new Set() : await this.#callers(repo, tip, stems([...wanted, ...changed, ...renamed])) });
    const ranked = candidates.map((one) => [rank(one.path), one] as const).sort(([a], [b]) => a - b);
    const chosen: Candidate[] = [];
    let bytes = 0;
    for (const [, one] of ranked) {
      if (chosen.length < this.#limits.files && bytes + sizeOf(one) <= this.#limits.bytes) {
        chosen.push(one);
        bytes += sizeOf(one);
      } else (one.old ? older : leftOut)[one.path] = "limit";
    }

    const tops = new Set([...tipTree.keys()].map((path) => path.split("/")[0]!.normalize("NFC").toLowerCase()));
    let extras = ".review-source";
    for (let n = 2; tops.has(extras); n += 1) extras = `.review-source-${n}`;
    const folder = `source-${short(tip)}`;
    const staging = join(this.#dir, `${STAGING}${randomUUID()}`);
    const root = join(staging, folder);
    const writer = new Writer();
    try {
      await mkdir(join(root, extras), { recursive: true, mode: 0o700 });
      const setAside: string[] = [];
      await this.#blobs(repo, chosen.map((one) => [one.entry.blob, sizeOf(one), one] as const), async ({ path, old }, content) => {
        const put = content === null ? "absent" : await writer.put(join(root, placeOf(extras, path, old ? base : null)), content);
        if (old) older[path] = put;
        else if (put !== "in") leftOut[path] = put;
        else if (actsOnReader(path)) setAside.push(path);
      });
      // A file whose words are withheld at either commit must not come back in the diff.
      const hidden = (path: string | null): boolean => path !== null && [leftOut[path], older[path]].some((why) => why === "secret" || why === "name");
      const diffed = (changes ?? []).filter((change) => !hidden(change.path) && !hidden(change.from)).sort((a, b) => rank(a.path) - rank(b.path));
      const diff = changes === null ? null : await this.#diff(repo, base, tip, diffed);
      if (diff !== null) await writer.put(join(root, extras, "change.diff"), diff.bytes, true);
      const list = Object.entries(leftOut).sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, why]) => `${line(path)}\t${REASON[why].why}`);
      const was = Object.entries(older).flatMap(([path, why]) => (why === "in" ? [] : [`${line(path)}\t${REASON[why].why}, as it was before the change`]));
      const cut = (diff?.cut ?? []).map((path) => `${line(path)}\tits diff is not in change.diff`);
      if (list.length + was.length + cut.length > 0) await writer.put(join(root, extras, "left-out.txt"), Buffer.from(`${[...list, ...was, ...cut].join("\n")}\n`), true);

      const manifest: Manifest = {
        version: VERSION, base, tip, folder, extras, files: writer.files, bytes: writer.bytes,
        diff: diff === null ? "none" : diff.cut.length + (changes?.length ?? 0) - diffed.length > 0 ? "cut" : "whole",
        changed: interest.changed.size > DIFFED_MAX ? [...interest.changed].slice(0, DIFFED_MAX) : [...interest.changed],
        setAside: setAside.sort(), leftOut, older: { [base]: older },
      };
      await this.#write(staging, manifest);
      if (this.#stop.signal.aborted) throw new SourceError("Review Assistant is closing.");
      const at = join(this.#dir, key);
      try {
        await rename(staging, at);
      } catch (e) {
        // Another process made the same copy first, and it has the same files.
        const theirs = await this.#held(key, at);
        if (theirs === null) throw e;
        return theirs;
      }
      return manifest;
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Puts in what this question names and the limit left out, and the files as earlier commits had them. */
  async #add(manifest: Manifest, at: string, request: SourceRequest): Promise<void> {
    const root = join(at, manifest.folder);
    const writer = new Writer();
    const put = async (commit: string, entries: readonly (readonly [string, Entry])[], old: boolean, set: (path: string, put: Put) => void): Promise<void> => {
      const sizes = await this.#sizes(request.repo, entries.map(([, entry]) => entry));
      const ready: (readonly [string, number, string])[] = [];
      for (const [path, { mode, blob }] of entries) {
        const size = sizes.get(blob);
        const why: Reason | null = mode === "120000" ? "link" : mode === "160000" ? "submodule" : !safeName(path) ? "name" : secretName(path) ? "secret" : size === undefined ? "absent" : size > this.#limits.file ? "large" : null;
        if (why !== null || size === undefined) set(path, why ?? "absent");
        // What is added later may go a quarter over, so a file the user names is there even when the copy is full.
        else if (manifest.bytes + writer.bytes + ready.reduce((sum, [, one]) => sum + one, 0) + size > this.#limits.bytes * 1.25 + this.#limits.file) set(path, "limit");
        else ready.push([blob, size, path]);
      }
      await this.#blobs(request.repo, ready, async (path, content) => {
        set(path, content === null ? "absent" : await writer.put(join(root, placeOf(manifest.extras, path, old ? commit : null)), content));
      });
    };

    const cut = new Set(Object.keys(manifest.leftOut).filter((path) => manifest.leftOut[path] === "limit"));
    const late = cut.size === 0 ? [] : [...named(request.wanted, cut)].slice(0, EARLIER_PATHS);
    if (late.length > 0) {
      const tree = await this.#tree(request.repo, request.tip, late);
      await put(request.tip, [...(tree ?? [])], false, (path, how) => {
        if (how === "in") delete manifest.leftOut[path];
        else manifest.leftOut[path] = how;
      });
    }

    const before = manifest.older[request.base] ?? {};
    const cutBefore = new Set(Object.keys(before).filter((path) => before[path] === "limit"));
    const lateBefore = cutBefore.size === 0 ? [] : [...named(request.wanted, cutBefore)].slice(0, EARLIER_PATHS);
    if (lateBefore.length > 0) {
      const tree = await this.#tree(request.repo, request.base, lateBefore);
      await put(request.base, [...(tree ?? [])], true, (path, how) => void (before[path] = how));
    }

    for (const { commit, paths } of earlierOf(request)) {
      const had = manifest.older[commit] ?? {};
      const asked = paths.filter((path) => had[path] === undefined || had[path] === "limit");
      if (asked.length === 0) continue;
      const [then, now] = await Promise.all([this.#tree(request.repo, commit, asked), this.#tree(request.repo, request.tip, asked)]);
      // A commit this clone no longer has is asked for again next time, and said to be missing now.
      if (then === null) continue;
      const folder: Record<string, Put | "same" | "none"> = { ...had };
      const differ = asked.flatMap((path) => {
        const entry = then.get(path);
        if (entry !== undefined && entry.blob !== now?.get(path)?.blob) return [[path, entry] as const];
        folder[path] = entry === undefined ? "none" : "same";
        return [];
      });
      await put(commit, differ, true, (path, how) => void (folder[path] = how));
      manifest.older[commit] = folder;
    }
    manifest.bytes += writer.bytes;
  }

  #read(manifest: Manifest, at: string, request: SourceRequest): Source {
    const { base, tip, extras, leftOut } = manifest;
    const gone = Object.entries(leftOut);
    const why = new Map<Reason, number>();
    for (const [, one] of gone) why.set(one, (why.get(one) ?? 0) + 1);
    const concerned = named([...request.wanted, ...manifest.changed], new Set(gone.map(([path]) => path)));
    const older = manifest.older[base] ?? {};
    const was = Object.entries(older).flatMap(([path, one]) => (one === "in" || one === "same" || one === "none" ? [] : [{ path, why: `${REASON[one].why}, as it was before the change`, gap: REASON[one].gap }]));
    const out = [...[...concerned].map((path) => ({ path, why: REASON[leftOut[path]!].why as string })), ...was.filter(({ path }) => !concerned.has(path)).map(({ path, why: one }) => ({ path, why: one }))];
    return {
      cwd: join(at, manifest.folder),
      base,
      tip,
      extras,
      diff: manifest.diff,
      setAside: manifest.setAside.length > 0,
      before: Object.values(older).includes("in") ? short(base) : null,
      leftOut: {
        counts: [...why].map(([one, count]) => ({ why: REASON[one].why, count })),
        named: out.slice(0, NAMED_OUT),
        more: Math.max(0, out.length - NAMED_OUT),
      },
      partial: manifest.diff !== "whole" || [...why.keys()].some((one) => REASON[one].gap) || was.some((one) => one.gap),
      earlier: earlierOf(request).map(({ commit, paths }) => {
        const had = manifest.older[commit];
        return { commit, known: had !== undefined, folder: had !== undefined && paths.some((path) => had[path] === "in") ? short(commit) : null };
      }),
    };
  }

  // ---- git ----

  #git(repo: string, args: readonly string[], options: { readonly stdin?: string; readonly max?: number; readonly ms?: number } = {}): Promise<Run> {
    const max = options.max ?? GIT_MAX;
    return new Promise((done) => {
      const child = spawn("git", [...SAFE, ...args], { cwd: repo, env: gitEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"], timeout: options.ms ?? GIT_MS, signal: this.#stop.signal });
      const chunks: Buffer[] = [];
      let size = 0;
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) child.kill();
        else chunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => void (err = (err + chunk.toString("utf8")).slice(0, 500)));
      child.on("error", (e) => done({ code: null, out: Buffer.alloc(0), err: e.message }));
      child.on("close", (code) => done({ code: size > max ? null : code, out: Buffer.concat(chunks), err }));
      // Git may stop reading early, which closes the pipe while the rest is still being written.
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin ?? "");
    });
  }

  /** Every entry of a commit, or those of some paths. Null when this clone can't read the commit. */
  async #tree(repo: string, commit: string, paths: readonly string[] = []): Promise<Tree | null> {
    if (!SHA.test(commit)) return null;
    const { code, out } = await this.#git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit, ...(paths.length === 0 ? [] : ["--", ...paths])]);
    if (code !== 0) return null;
    const tree = new Map<string, Entry>();
    for (const record of out.toString("utf8").split("\0")) {
      const tab = record.indexOf("\t");
      const [mode = "", , blob = ""] = record.slice(0, tab).split(" ");
      if (tab > 0 && SHA.test(blob)) tree.set(record.slice(tab + 1), { mode, blob });
    }
    return tree;
  }

  #changes(repo: string, base: string, tip: string) {
    return this.#git(repo, ["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", base, tip, "--"]).then(({ code, out }) => (code === 0 ? parseChanges(out.toString("utf8")) : null));
  }

  /** The size of each blob this clone has. One that a partial clone left out has none, and nothing is fetched. */
  async #sizes(repo: string, entries: readonly Entry[]): Promise<ReadonlyMap<string, number>> {
    const blobs = new Set(entries.filter((entry) => entry.mode.startsWith("100")).map((entry) => entry.blob));
    if (blobs.size === 0) return new Map();
    const { code, out, err } = await this.#git(repo, ["cat-file", "--batch-check"], { stdin: [...blobs, ""].join("\n") });
    if (code !== 0) throw new SourceError(`Git couldn't read the files: ${err.trim().split("\n")[0] || "it stopped early"}.`);
    return new Map(out.toString("latin1").split("\n").flatMap((record) => {
      const [blob = "", type, size] = record.split(" ");
      return type === "blob" ? [[blob, Number(size)] as const] : [];
    }));
  }

  /** Reads many blobs with few processes and hands each its bytes, or null for one git couldn't print. */
  async #blobs<T>(repo: string, wanted: readonly (readonly [blob: string, size: number, of: T])[], take: (of: T, content: Buffer | null) => Promise<void>): Promise<void> {
    for (let from = 0; from < wanted.length; ) {
      let to = from;
      let bytes = 0;
      while (to < wanted.length && to - from < BATCH_FILES && (to === from || bytes + wanted[to]![1] <= BATCH_BYTES)) bytes += wanted[to++]![1];
      const batch = wanted.slice(from, to);
      const { code, out, err } = await this.#git(repo, ["cat-file", "--batch"], { stdin: `${batch.map(([blob]) => blob).join("\n")}\n` });
      if (code !== 0) throw new SourceError(`Git couldn't read the files: ${err.trim().split("\n")[0] || "it stopped early"}.`);
      const read: (readonly [T, Buffer | null])[] = [];
      let at = 0;
      for (const [blob, , of] of batch) {
        const end = out.indexOf(10, at);
        const [name, type, size] = out.toString("latin1", at, end < 0 ? at : end).split(" ");
        if (name !== blob) throw new SourceError("Git answered for another file than the one it was asked for.");
        if (type !== "blob") {
          read.push([of, null]);
          at = end + 1;
          continue;
        }
        read.push([of, out.subarray(end + 1, end + 1 + Number(size))]);
        at = end + 2 + Number(size);
      }
      await each(read, ([of, content]) => take(of, content));
      from = to;
    }
  }

  /** The files at the tip that hold the name of one asked about or changed, which is where its callers are. */
  async #callers(repo: string, tip: string, words: readonly string[]): Promise<ReadonlySet<string>> {
    if (words.length === 0) return new Set();
    const { code, out } = await this.#git(repo, ["grep", "-l", "-z", "-F", "-I", "--full-name", ...words.flatMap((word) => ["-e", word]), tip, "--"], { ms: 20_000 });
    return new Set(code === 0 ? out.toString("utf8").split("\0").flatMap((hit) => (hit.startsWith(`${tip}:`) ? [hit.slice(tip.length + 1)] : [])) : []);
  }

  /** The diff of these files in this order, up to the limit, and the files whose part didn't fit. */
  async #diff(repo: string, base: string, tip: string, changes: readonly { readonly path: string; readonly from: string | null }[]): Promise<{ readonly bytes: Buffer; readonly cut: readonly string[] }> {
    const cut: string[] = changes.slice(DIFFED_MAX).map((change) => change.path);
    const parts: Buffer[] = [];
    let left = this.#limits.diff;
    const batches: (typeof changes)[] = [];
    for (let from = 0, shown = changes.slice(0, DIFFED_MAX); from < shown.length; ) {
      let to = from;
      // A command line is 32,767 characters at most on Windows.
      for (let length = 0; to < shown.length && (to === from || length < 16_000); to += 1) length += shown[to]!.path.length + (shown[to]!.from?.length ?? 0) + 6;
      batches.push(shown.slice(from, to));
      from = to;
    }
    for (const batch of batches) {
      const paths = batch.flatMap(({ path, from }) => (from === null ? [path] : [from, path]));
      const { code, out } = left <= 0 ? { code: null, out: Buffer.alloc(0) } : await this.#git(repo, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-M", base, tip, "--", ...paths], { max: 64 * 1024 * 1024 });
      if (code !== 0) {
        cut.push(...batch.map((change) => change.path));
        continue;
      }
      // No line of a patch starts this way but the one that opens a file's part.
      const text = out.toString("latin1");
      const opens = [...text.matchAll(/^diff --git .*$/gm)];
      const names = new Map(batch.map(({ path, from }) => [Buffer.from(`diff --git a/${from ?? path} b/${path}`).toString("latin1"), path]));
      for (const [i, open] of opens.entries()) {
        const part = text.slice(open.index, opens[i + 1]?.index ?? text.length);
        // A file too large to copy was never read, so its part is checked by itself, without the mark before each line.
        if (part.length <= left && !holdsKey(Buffer.from(part.replace(/^[ +-]/gm, ""), "latin1"))) {
          parts.push(Buffer.from(part, "latin1"));
          left -= part.length;
        } else cut.push(names.get(open[0]) ?? "a file whose name git had to quote");
      }
    }
    return { bytes: Buffer.concat(parts), cut };
  }

  // ---- keeping house ----

  /**
   * Clears what a crash left half made, copies nobody asked for in a while, and the oldest past the number kept. One
   * asked for in the last hours stays whatever the number, since a session may still be reading it. A copy that was
   * cleared is made again at the same path when a conversation goes on.
   */
  async sweep(): Promise<void> {
    const now = this.#now().getTime();
    const usedAt = async (key: string): Promise<number> => (await stat(join(this.#dir, key, "manifest.json")).catch(missing))?.mtimeMs ?? 0;
    const copies: { readonly key: string; readonly used: number }[] = [];
    for (const entry of (await readdir(this.#dir, { withFileTypes: true }).catch(missing)) ?? []) {
      const at = join(this.#dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(STAGING)) {
        const made = await lstat(at).catch(missing);
        if (made !== null && now - made.mtimeMs > 60 * 60 * 1000) await rm(at, { recursive: true, force: true });
      } else if (/^[0-9a-f]{32}$/.test(entry.name)) {
        copies.push({ key: entry.name, used: await usedAt(entry.name) });
      }
    }
    copies.sort((a, b) => b.used - a.used);
    for (const [i, { key, used }] of copies.entries()) {
      const idle = now - used;
      if (idle < IN_USE_MS || (i < this.#limits.copies && idle < this.#limits.days * 24 * 60 * 60 * 1000)) continue;
      await this.#inTurn(key, async () => {
        // It may have been asked for while the others were cleared.
        if ((await usedAt(key)) !== used) return;
        this.#known.delete(key);
        await rm(join(this.#dir, key), { recursive: true, force: true });
      });
    }
  }

  /** Stops what is under way and waits for it to clean up after itself. The copies stay for the next time. */
  async close(): Promise<void> {
    this.#stop.abort();
    await Promise.all(this.#lanes.values());
  }
}

/** Words the user can be shown. Any other failure is of this machine, and is logged. */
class SourceError extends Error {}

/** Writes files that can't be there already, and counts them. The disk itself says when two names are one. */
class Writer {
  files = 0;
  bytes = 0;
  readonly #folders = new Set<string>();

  /** `ours` is a file of the app's own, which is written whatever it holds. */
  async put(file: string, content: Buffer, ours = false): Promise<Put> {
    if (!ours && content.includes(0)) return "binary";
    if (!ours && holdsKey(content)) return "secret";
    const folder = dirname(file);
    try {
      if (!this.#folders.has(folder)) {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        this.#folders.add(folder);
      }
      // `wx` follows no link and writes over nothing.
      await writeFile(file, content, { flag: "wx", mode: 0o400 });
    } catch (e) {
      const code = codeOf(e);
      // An addition that a crash kept out of the manifest is already there, whole or not, so its bytes decide.
      if (code === "EEXIST" && (await lstat(file)).isFile() && (await readFile(file)).equals(content)) return "in";
      if (["EEXIST", "ENOTDIR", "EISDIR"].includes(code)) return "clash";
      if (["ENAMETOOLONG", "EINVAL", "EILSEQ", "ENOENT"].includes(code)) return "name";
      throw e;
    }
    this.files += 1;
    this.bytes += content.length;
    return "in";
  }
}

const line = (text: string): string => (/^[^\p{Cc}\u2028\u2029"]*$/u.test(text) ? text : JSON.stringify(text));

/** Where a file goes: the tip's at its own path, another commit's under that commit, and one an assistant would obey aside. */
function placeOf(extras: string, path: string, commit: string | null): string {
  const inert = actsOnReader(path) ? `${path}.txt` : path;
  return commit !== null ? join(extras, short(commit), inert) : inert === path ? path : join(extras, "set-aside", inert);
}

const differing = (from: Tree, to: Tree): string[] => {
  const same = (a: Entry | undefined, b: Entry | undefined): boolean => a?.blob === b?.blob && a?.mode === b?.mode;
  return [...new Set([...from.keys(), ...to.keys()])].filter((path) => !same(from.get(path), to.get(path)));
};

/** The other commits a question touches, the newest named first. The two under review are in the copy already. */
const earlierOf = ({ base, tip, earlier }: SourceRequest): SourceRequest["earlier"] => {
  const merged = new Map<string, Set<string>>();
  for (const { commit, paths } of earlier) {
    if (commit === base || commit === tip || !SHA.test(commit)) continue;
    const had = merged.get(commit) ?? new Set();
    for (const path of paths) if (path !== "" && !path.includes("\0")) had.add(path);
    merged.set(commit, had);
  }
  return [...merged].slice(0, EARLIER_MAX).map(([commit, paths]) => ({ commit, paths: [...paths].slice(0, EARLIER_PATHS) }));
};

/** How many files are under a folder, and their bytes. */
async function measure(root: string): Promise<{ files: number; bytes: number }> {
  const total = { files: 0, bytes: 0 };
  const folders = [root];
  while (folders.length > 0) {
    const folder = folders.pop()!;
    const entries = (await readdir(folder, { withFileTypes: true }).catch(missing)) ?? [];
    folders.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name)));
    await each(entries.filter((entry) => entry.isFile()), async (entry) => {
      const { size } = await lstat(join(folder, entry.name));
      total.bytes += size;
      total.files += 1;
    });
  }
  return total;
}
