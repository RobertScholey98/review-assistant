import { localSignature } from "../server/authoring";
import { agent } from "../core/http/agent";
import type { RequestFor } from "../core/http/route";
import { connectHost, hostClosing, hostDevices, hostHealth, openDesktop, stopHost } from "../server/hostClient";
import type { Capability } from "../core/devices/protocol";
import type { DeviceCommand, DevicesView } from "../core/devices/types";
import { deviceStatusLines, pairingLines } from "./deviceLines";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { REPLY_OUTCOMES } from "../core/coordination/types";
import { HANDOFF_CONTEXT_MAX_BYTES } from "../core/handoff";
import { readArtifact } from "../core/importArtifact";
import { reviewHome, configureLaunch, readApi, type ApiInfo } from "../server/appData";
import { asksForJson, parseCommandArgs, type ArgsSpec, type Flags, type Parsed } from "./args";
import { commitLines, contextLines, failureLines, hostStartLines, hostStatusLines, hostStopLines, issueLine, plural, replyLines, type HostRunning, type HostStatus, type HostStop } from "./lines";
import {
  imageType,
  parseChainN,
  parseItemId,
  parseReviewId,
  parseThreadId,
  type BlobHash,
  type Failure,
  type ImportedVerdict,
  type ItemId,
  type Result,
  type ReviewId,
  type PublicationBasis,
  type ThreadId,
  type WireFile,
  type WireFiles,
} from "../core/types";
import { BASIS_FILE, isImagePath, manifestReview, MANIFEST_FILE, ownedByPull } from "../core/workingCopy";

const MAX_FILES = 5000;
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);
const UPLOADS_AT_ONCE = 4;

const EXIT = { ok: 0, rejected: 1, usage: 2, unavailable: 3 } as const;

const USAGE = `usage:
  review handoff  --title <t> --base <ref> --tip <ref> [--project <path>] [--context-file <file|->]
  review new      --title <t> --base <ref> --tip <ref> [--project <path>]
  review list     [--project <path>]
  review context  <review> [--item <id>] [--thread <id>]
  review pull     <review> [--item <id>]... [--out <dir>]
  review validate <review> [--from <dir>] [--thread <id>]
  review commit   <review> [--from <dir>] [--thread <id>] [--note <text>]
  review remove   <review> <item>... [--from <dir>] [--thread <id>]
  review reply    <review> <chain> [--thread <id>] [--assignment <number>] [--outcome changed|unchanged|question] -- <text>
  review import   <guide.html> --project <path> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
  review host     <status|start|stop> [--force]
  review device   <status|on|off|pair|cancel> | <allow|deny> <code> | revoke <phone> [--read-only] [--no-direct]
Use review handoff to start an independent writer. --context-file - reads stdin.
review new creates an empty review outside an agent session. It cannot attach an external author.
Every command takes --json. --project defaults to this folder. --out and --from default to .review/<review>.
Writer commands use the session ID supplied by revdoc in $T3CODE_THREAD_ID.
The host is revdoc running in the background with no window. Any command starts it.
review host stop refuses while a writer, generation or test run is active, unless --force is given.
review device is phone access: pair shows a code for the revdoc app to scan, allow takes the six digits the phone then shows.
--read-only pairs a phone that can read and decide nothing. --no-direct pairs one that can decide and can't direct the writer.`;

type Output = { readonly result: Result<unknown>; readonly lines: readonly string[]; readonly exit?: number };

const usage = (message: string): Failure => ({ code: "usage", message });
const failed = (error: Failure): Output => ({ result: { ok: false, error }, lines: [] });

// ---- reaching the host ----

let connected: ApiInfo | null = null;

/** The server that serves the home. `start` false only looks for one, and answers `not_found` when none is running. */
async function connect(start = true): Promise<ApiInfo | Failure> {
  if (connected !== null) return connected;
  // A CLI can also be a stand-alone bundle. Its packaged location is dist/cli/main.js.
  try {
    configureLaunch(process.env, new URL("../../runtime/preview", import.meta.url));
  } catch (e) {
    return { code: "unavailable", message: (e as Error).message };
  }
  const api = await connectHost({ start });
  return "code" in api ? api : (connected = api);
}

/**
 * Opens the desktop window after a command that made a review, when no window is open to show it. The host runs with
 * no window, so a review made from a terminal would otherwise have nobody looking at it. The window attaches only to a
 * host, so it is opened only on a server whose api.json says it is one. A server that a program runs inside itself
 * counts its windows as a host does and reports none, and a window opened on it could show only the message about an
 * older app. An older app has a window of its own, and REVIEW_APP=headless asks for no window at all. The review
 * already exists by now, so a window that fails to open changes nothing the command says.
 */
async function openWindowIfNoneOpen(): Promise<void> {
  if (process.env.REVIEW_APP === "headless") return;
  try {
    const api = await connect();
    if ("code" in api) return;
    const answer = await hostHealth(api);
    if (api.host === true && answer?.clients === 0) openDesktop(reviewHome(), process.env);
  } catch {}
}

/** What serves the home, as `review host` reports it. It names each field, so the agent token that `api` carries never reaches the output. */
async function hostStatus(home: string, api: ApiInfo): Promise<HostRunning> {
  const answer = await hostHealth(api);
  return {
    running: true,
    home,
    host: api.host === true,
    pid: api.pid,
    port: api.port,
    version: api.version,
    build: answer?.build ?? api.build ?? null,
    clients: answer?.clients ?? null,
    startedAt: api.startedAt,
  };
}

/**
 * The host that is closing on the home, or null when none is. It is asked only once nothing has answered as the home's
 * server. A host that was told to stop refuses every request while it closes, so to a caller that only asks for its
 * health it looks the same as no host. It still holds the home until its process has gone, and no other host can
 * serve the home before then. Calling the home free would be wrong, so the host is named.
 */
async function closingHost(home: string): Promise<ApiInfo | null> {
  const api = readApi(home);
  return api !== null && (await hostClosing(api)) ? api : null;
}

function writeHeaders(path: string, body: unknown): Result<Record<string, string>> {
  const token = process.env.REVIEW_WRITER_TOKEN;
  if (!token && process.env.REVIEW_MANAGED)
    return { ok: false, error: { code: "invalid_action", message: "No writer grant for this run. Check Work." } };
  try {
    return { ok: true, data: { "x-review-grant": token || localSignature(reviewHome(), path, body) } };
  } catch {
    return { ok: false, error: { code: "invalid_action", message: "Local authoring is unavailable. Check the review home and use the bundled CLI." } };
  }
}

/**
 * Why `review host stop` and `review host start` are closed to a writer, as the failure to print, or null outside a
 * writer's session. revdoc gives a writer's session REVIEW_MANAGED, and REVIEW_WRITER_TOKEN where its run has a grant.
 * Either one, set to anything but nothing, marks the session as a writer's.
 *
 * Every other command that changes something goes through writeHeaders, which holds a writer to what its run was
 * granted. A stop does not. It is signed with the home's key and not with the run's grant, so the server cannot tell a
 * writer's stop from the user's, and nothing else would hold a writer to its own run: one writer could stop the host
 * under every review and every other writer. When the host runs is for the person running revdoc to decide, so start
 * is closed along with stop.
 *
 * This keeps a writer that follows its instructions from stopping everyone's work by accident or by a careless
 * command. It is not a wall. The home's key is a file that any program on the machine can read, so a program that means
 * to stop the host can sign a shutdown itself.
 */
function closedToWriter(action: "start revdoc's host" | "stop revdoc's host" | "read or change phone access"): Failure | null {
  if (!process.env.REVIEW_MANAGED && !process.env.REVIEW_WRITER_TOKEN) return null;
  return { code: "invalid_action", message: `A writer can't ${action}. Only the person running revdoc can.` };
}

async function call<T>({ method, path, body }: RequestFor<"agent", T>): Promise<Result<T>> {
  const api = await connect();
  if ("code" in api) return { ok: false, error: api };
  const grant = method === "POST" && path !== agent.missing.template ? writeHeaders(path, body) : null;
  if (grant && !grant.ok) return grant;
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${api.agentToken}`, "content-type": "application/json", ...grant?.data },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as Result<T>;
  } catch (e) {
    return { ok: false, error: { code: "unavailable", message: `couldn't reach revdoc: ${(e as Error).message}` } };
  }
}

// ---- images ----

type Image = { readonly bytes: Buffer; readonly mime: string };
const hashOf = (bytes: Buffer): BlobHash => createHash("sha256").update(bytes).digest("hex") as BlobHash;

async function inTurns<T>(items: readonly T[], run: (item: T) => Promise<Failure | null>): Promise<Failure | null> {
  let next = 0;
  let failure: Failure | null = null;
  await Promise.all(
    Array.from({ length: Math.min(UPLOADS_AT_ONCE, items.length) }, async () => {
      while (next < items.length && failure === null) failure = (await run(items[next++] as T)) ?? failure;
    }),
  );
  return failure;
}

/** Sends the images the server doesn't hold yet. An image is named by its hash, so one already there is never sent again. */
async function upload(images: ReadonlyMap<BlobHash, Image>, review?: ReviewId): Promise<Failure | null> {
  if (images.size === 0) return null;
  const asked = await call(agent.missing({ hashes: [...images.keys()] }));
  if (!asked.ok) return asked.error;
  const api = await connect();
  if ("code" in api) return api;
  return inTurns(asked.data.missing, async (hash) => {
    const image = images.get(hash);
    if (image === undefined) return null;
    const { path, method } = agent.upload(hash);
    const grant = writeHeaders(path, image.bytes);
    if (!grant.ok) return grant.error;
    try {
      const res = await fetch(`http://127.0.0.1:${api.port}${path}`, {
        method,
        headers: { authorization: `Bearer ${api.agentToken}`, "content-type": image.mime, ...grant.data, ...(review && { "x-review-id": review }) },
        body: new Uint8Array(image.bytes),
      });
      const result = (await res.json()) as Result<unknown>;
      return result.ok ? null : result.error;
    } catch (e) {
      return { code: "unavailable", message: `couldn't upload an image: ${(e as Error).message}` };
    }
  });
}

async function download(hash: BlobHash): Promise<Buffer | Failure> {
  const api = await connect();
  if ("code" in api) return api;
  try {
    const { path, method } = agent.download(hash);
    const res = await fetch(`http://127.0.0.1:${api.port}${path}`, { method, headers: { authorization: `Bearer ${api.agentToken}` } });
    if (!res.ok) return { code: "not_found", message: `the review has no image ${hash}` };
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    return { code: "unavailable", message: `couldn't download an image: ${(e as Error).message}` };
  }
}

// ---- the working copy on disk ----

type Copy = { readonly files: Record<string, WireFile>; readonly images: Map<BlobHash, Image> };

function readCopy(root: string): Result<Copy> {
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { ok: false, error: usage(`there is no working copy at ${root}; run review pull <review> first`) };
  }
  const files: Record<string, WireFile> = {};
  const images = new Map<BlobHash, Image>();
  let textBytes = 0;
  const walk = (dir: string): Failure | null => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        const failure = walk(path);
        if (failure !== null) return failure;
      } else if (entry.isFile()) {
        const name = relative(root, path).split(sep).join("/");
        if (name === BASIS_FILE) continue;
        const mime = imageType(name);
        if (mime !== null) {
          const bytes = readFileSync(path);
          const hash = hashOf(bytes);
          images.set(hash, { bytes, mime });
          files[name] = { blob: hash };
        } else {
          const text = readFileSync(path, "utf8");
          textBytes += Buffer.byteLength(text);
          files[name] = { text };
        }
        if (Object.keys(files).length > MAX_FILES) return usage(`${root} has more than ${MAX_FILES} files; a working copy holds only a review's items`);
        if (textBytes > MAX_TEXT_BYTES) return usage(`${root} holds more than ${MAX_TEXT_BYTES / 1024 / 1024} MB of text; a working copy holds only a review's items`);
      }
    }
    return null;
  };
  const failure = walk(root);
  return failure === null ? { ok: true, data: { files, images } } : { ok: false, error: failure };
}

function pruneEmptyDirs(dir: string, root: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !SKIPPED_DIRS.has(entry.name)) pruneEmptyDirs(join(dir, entry.name), root);
  }
  if (dir !== root && readdirSync(dir).length === 0) rmdirSync(dir);
}

/** Replaces what pull owns in `root` with `files`. A directory that holds something else is refused, never emptied. */
async function writePull(root: string, review: ReviewId, files: WireFiles, basis: PublicationBasis): Promise<Failure | null> {
  // No network waits after checking for unsaved edits. A failed download must
  // leave the previous working copy, including all its attachments, intact.
  const images = new Map<BlobHash, Buffer>();
  for (const body of Object.values(files)) {
    if ("text" in body || images.has(body.blob)) continue;
    const bytes = await download(body.blob);
    if (!Buffer.isBuffer(bytes)) return bytes;
    if (hashOf(bytes) !== body.blob) return usage("The downloaded image does not match its content hash. Pull again.");
    images.set(body.blob, bytes);
  }
  if (existsSync(root)) {
    const existing = readCopy(root);
    const paths = existing.ok ? Object.keys(existing.data.files) : [];
    const manifest = existing.ok ? existing.data.files[MANIFEST_FILE] : undefined;
    const holds = manifestReview(manifest !== undefined && "text" in manifest ? manifest.text : undefined);
    if (!existing.ok || (paths.length > 0 && holds !== review)) {
      return usage(`${root} is not empty and isn't a working copy of ${review}; pass --out with another directory`);
    }
    if (paths.length && existing.ok && metadata(root)?.snapshot !== snapshot(existing.data.files))
      return usage(`Keep your local changes in ${root}. Run review pull ${review} --out <new-folder>, compare and reapply your edits, then review commit ${review} --from <new-folder>.`);
    for (const path of paths.filter(ownedByPull)) unlinkSync(join(root, ...path.split("/")));
    pruneEmptyDirs(root, root);
  }
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "text" in body ? body.text : images.get(body.blob)!, { flag: "wx" });
  }
  saveBasis(root, basis, snapshot(files));
  return null;
}

function snapshot(files: WireFiles) {
  return createHash("sha256").update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest("hex");
}

function metadata(root: string): { basis: PublicationBasis; snapshot: string; refresh?: boolean } | null {
  try { return JSON.parse(readFileSync(join(root, BASIS_FILE), "utf8")); }
  catch { return null; }
}

function saveBasis(root: string, basis: PublicationBasis, snapshot: string, refresh?: boolean) {
  const tmp = join(root, BASIS_FILE + "." + process.pid);
  writeFileSync(tmp, JSON.stringify({ basis, snapshot, refresh }), { flag: "wx" });
  renameSync(tmp, join(root, BASIS_FILE));
}

// ---- commands ----

type Command = ArgsSpec & {
  /** What the command takes, for the usage error, and how many. */
  readonly positionals: { readonly names: string; readonly min: number; readonly max: number };
  readonly run: (args: Parsed) => Promise<Output>;
};

const str = (flags: Flags, name: string): string | undefined => {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
};

/** A standalone publication uses a local signature. An ambient T3 session
 * is not a revdoc writer. Keep explicit --thread subject to server checks. */
function threadFrom(flags: Flags, publication = false): ThreadId | null | Failure {
  const local = publication && !process.env.REVIEW_MANAGED && !process.env.REVIEW_WRITER_TOKEN;
  const raw = str(flags, "thread") ?? (local ? undefined : process.env.T3CODE_THREAD_ID);
  if (raw === undefined || raw === "") return null;
  return parseThreadId(raw) ?? usage(`"${raw}" is not a T3 thread id`);
}

const reviewFrom = (raw: string | undefined): ReviewId | Failure => parseReviewId(raw ?? "") ?? usage(`"${raw}" is not a review id (r_…)`);
const isFailure = (v: unknown): v is Failure => typeof v === "object" && v !== null && "code" in v && "message" in v;
const copyDir = (flags: Flags, name: string, review: ReviewId) => resolve(str(flags, name) ?? join(".review", review));
const projectDir = (flags: Flags) => resolve(str(flags, "project") ?? ".");

const threadOption = { thread: { type: "string" } } as const;

async function sendCopy(command: "validate" | "commit", { flags, positionals }: Parsed): Promise<Output> {
  const review = reviewFrom(positionals[0]);
  if (isFailure(review)) return failed(review);
  const thread = threadFrom(flags, true);
  if (isFailure(thread)) return failed(thread);
  const root = copyDir(flags, "from", review);
  const saved = metadata(root);
  if (saved?.refresh) return failed(usage("An item was removed. Pull again before publishing from this folder. Keep any edits in a separate draft."));
  const basis = saved?.basis;
  if (!basis) return failed(usage(`This copy has no basis. Keep your edits and run review pull ${review} --out <new-folder>.`));
  const copy = readCopy(root);
  if (!copy.ok) return { result: copy, lines: [] };
  const uploaded = await upload(copy.data.images, review);
  if (uploaded !== null) return failed(uploaded);
  const result = await call(agent[command](review, { thread, basis, files: copy.data.files, note: str(flags, "note") ?? null }));
  if (result.ok && command === "commit" && metadata(root)?.basis?.nonce === basis.nonce) saveBasis(root, result.data.basis, snapshot(copy.data.files));
  return { result, lines: result.ok ? commitLines(result.data, command === "commit") : [] };
}

/** `--verdicts`: `{ "<item-id>": { "state": "approved" | "changes" | "none", "note": "…" } }`, as the guide stored them. */
function readVerdicts(file: string): ImportedVerdict[] | Failure {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return usage(`couldn't read ${file} as JSON: ${(e as Error).message}`);
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return usage(`${file} must be an object keyed by item id`);
  const verdicts: ImportedVerdict[] = [];
  for (const [key, value] of Object.entries(json)) {
    const item = parseItemId(key);
    const v = (value ?? {}) as { state?: unknown; note?: unknown };
    if (item === null) return usage(`${file}: "${key}" is not an item id`);
    const state = v.state === "approved" || v.state === "changes" ? v.state : "none";
    verdicts.push({ item, state, note: typeof v.note === "string" ? v.note : "" });
  }
  return verdicts;
}

/** Takes the images a guide names but doesn't have out of an item, so the rest of it still imports. */
function withoutImages(itemJson: string, missing: ReadonlySet<string>): string {
  const item = JSON.parse(itemJson) as {
    shots?: { before?: string | null; after?: string | null }[];
    arch?: { before?: { kind?: string; light?: string; dark?: string | null } | null; after?: { kind?: string; light?: string; dark?: string | null } | null } | null;
  };
  for (const shot of item.shots ?? []) {
    if (typeof shot.before === "string" && missing.has(shot.before)) shot.before = null;
    if (typeof shot.after === "string" && missing.has(shot.after)) shot.after = null;
  }
  item.shots = (item.shots ?? []).filter((s) => s.before != null || s.after != null);
  if (item.arch != null) {
    for (const side of ["before", "after"] as const) {
      const s = item.arch[side];
      if (s == null || s.kind !== "svg") continue;
      if (typeof s.light === "string" && missing.has(s.light)) item.arch[side] = null;
      else if (typeof s.dark === "string" && missing.has(s.dark)) s.dark = null;
    }
  }
  return JSON.stringify(item, null, 2) + "\n";
}

/** What `--context-file` names, or stdin for `-`. It stops reading once the text is over the limit. */
async function readContext(file: string): Promise<string | Failure> {
  const from = file === "-" ? "stdin" : resolve(file);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of file === "-" ? process.stdin : createReadStream(from)) {
      chunks.push(chunk as Buffer);
      size += (chunk as Buffer).length;
      if (size > HANDOFF_CONTEXT_MAX_BYTES) return usage(`${from} holds more than ${HANDOFF_CONTEXT_MAX_BYTES} bytes; a handoff's context is a summary of the change`);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch (e) {
    return usage(`couldn't read the context from ${from} as UTF-8 text: ${(e as Error).message}`);
  }
}

const COMMANDS: Record<string, Command> = {
  new: {
    options: { title: { type: "string" }, base: { type: "string" }, tip: { type: "string" }, project: { type: "string" }, ...threadOption },
    positionals: { names: "", min: 0, max: 0 },
    async run({ flags }) {
      const [title, base, tip] = [str(flags, "title"), str(flags, "base"), str(flags, "tip")];
      if (title === undefined || title.trim() === "" || base === undefined || tip === undefined) return failed(usage("review new needs --title <t>, --base <ref> and --tip <ref>"));
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const result = await call(agent.newReview({ title, base, tip, thread, path: projectDir(flags) }));
      if (!result.ok) return { result, lines: [] };
      await openWindowIfNoneOpen();
      const { review } = result.data;
      return {
        result,
        lines: [review.id, `created "${review.title}": ${review.tip} against ${review.base}${result.data.thread === null ? "" : `, with this thread as thread ${result.data.thread}`}`, `next: review context ${review.id}`],
      };
    },
  },
  handoff: {
    // It takes no --thread and never reads $T3CODE_THREAD_ID: the author is a new thread, not the caller's.
    options: { title: { type: "string" }, base: { type: "string" }, tip: { type: "string" }, project: { type: "string" }, "context-file": { type: "string" } },
    positionals: { names: "", min: 0, max: 0 },
    async run({ flags }) {
      const [title, base, tip] = [str(flags, "title"), str(flags, "base"), str(flags, "tip")];
      if (title === undefined || title.trim() === "" || base === undefined || tip === undefined) return failed(usage("review handoff needs --title <t>, --base <ref> and --tip <ref>"));
      const file = str(flags, "context-file");
      const context = file === undefined ? "" : await readContext(file);
      if (isFailure(context)) return failed(context);
      const result = await call(agent.handoff({ title, base, tip, path: projectDir(flags), context }));
      if (result.ok) await openWindowIfNoneOpen();
      return {
        result,
        lines: result.ok
          ? [result.data.review, `handed off "${title.trim()}": ${tip} against ${base}`, "An independent writer is starting. Follow its progress in revdoc."]
          : [],
      };
    },
  },
  list: {
    options: { project: { type: "string" } },
    positionals: { names: "", min: 0, max: 0 },
    async run({ flags }) {
      const result = await call(agent.list({ path: projectDir(flags) }));
      return {
        result,
        lines: !result.ok
          ? []
          : result.data.length === 0
            ? ["no reviews in this project. Start one with review handoff"]
            : result.data.map(
                (r) =>
                  `${r.id}  "${r.title}"  ${r.tip} against ${r.base}  ${r.tally.approved} of ${plural(r.tally.total, "item")} approved${r.threads.open > 0 ? `  ${plural(r.threads.open, "open thread")}` : ""}${r.settledAt === null ? "" : "  (settled)"}`,
              ),
      };
    },
  },
  context: {
    options: { item: { type: "string" }, ...threadOption },
    positionals: { names: "<review>", min: 1, max: 1 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const result = await call(agent.context(review, { thread: thread ?? undefined, item: str(flags, "item") }));
      return { result, lines: result.ok ? contextLines(result.data) : [] };
    },
  },
  pull: {
    options: { item: { type: "string", multiple: true }, out: { type: "string" } },
    positionals: { names: "<review>", min: 1, max: 1 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const items = Array.isArray(flags.item) ? (flags.item as readonly string[]) : [];
      const result = await call(agent.pull(review, { item: items }));
      if (!result.ok) return { result, lines: [] };
      const dir = copyDir(flags, "out", review);
      const refused = await writePull(dir, review, result.data.files, result.data.basis);
      if (refused !== null) return failed(refused);
      const pulled = result.data.items;
      const what = pulled.length === 0 ? `an empty working copy of ${review}` : items.length === 0 ? `all ${plural(pulled.length, "item")} of ${review}` : `${pulled.join(", ")} of ${review}`;
      return { result: { ok: true, data: { dir, items: pulled } }, lines: [`wrote ${what} to ${dir}`, `the format is in ${join(dir, "GUIDE.md")}`] };
    },
  },
  validate: {
    options: { from: { type: "string" }, note: { type: "string" }, ...threadOption },
    positionals: { names: "<review>", min: 1, max: 1 },
    run: (args) => sendCopy("validate", args),
  },
  commit: {
    options: { from: { type: "string" }, note: { type: "string" }, ...threadOption },
    positionals: { names: "<review>", min: 1, max: 1 },
    run: (args) => sendCopy("commit", args),
  },
  remove: {
    options: { ...threadOption, from: { type: "string" } },
    positionals: { names: "<review> <item>...", min: 2, max: 500 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const thread = threadFrom(flags, true);
      if (isFailure(thread)) return failed(thread);
      const items: ItemId[] = [];
      for (const raw of positionals.slice(1)) {
        const item = parseItemId(raw);
        if (item === null) return failed(usage(`"${raw}" is not an item id`));
        items.push(item);
      }
      const root = copyDir(flags, "from", review);
      const saved = metadata(root);
      const basis = saved?.basis;
      if (!basis) return failed(usage("Pull the items into a fresh folder before removing them. Use --from to select the folder."));
      const result = await call(agent.remove(review, { thread, items, basis }));
      if (result.ok && metadata(root)?.basis?.nonce === basis.nonce) saveBasis(root, result.data.basis, saved.snapshot, true);
      return { result, lines: result.ok ? [`removed ${result.data.removed.join(", ")}. Pull again before committing from this folder.`] : [] };
    },
  },
  reply: {
    options: { ...threadOption, assignment: { type: "string" }, outcome: { type: "string" }, report:{type:"string"} },
    // A reply often opens with a list, so its text comes after `--`, which ends the options.
    unknownOption: "review reply reads a reply that starts with a dash as an option. Put -- before the reply: review reply <review> <chain> [--thread <id>] -- <text>",
    positionals: { names: "<review> <chain> <text>", min: 3, max: 3 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const chain = parseChainN(Number(positionals[1]));
      if (chain === null) return failed(usage(`"${positionals[1]}" is not a chain's number`));
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const n = str(flags, "assignment");
      if (n !== undefined && (!/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n)))) {
        return failed(usage("--assignment needs the positive number from the writer's assignment."));
      }
      const requestedOutcome = str(flags, "outcome");
      const outcome = REPLY_OUTCOMES.find(option => option === requestedOutcome);
      if (requestedOutcome !== undefined && outcome === undefined) {
        return failed(usage("--outcome must be changed, unchanged or question."));
      }
      const report=str(flags,"report");
      if(report!==undefined && (n===undefined || outcome)) return failed(usage("--report needs --assignment and replaces --outcome. Supply the JSON directly."));
      const result = await call(agent.reply(review, {report,
        thread, chain, text: positionals[2] ?? "", assignment: n === undefined ? undefined : Number(n), outcome,
      }));
      return { result, lines: result.ok ? replyLines(result.data, review) : [] };
    },
  },
  import: {
    options: {
      project: { type: "string" },
      base: { type: "string" },
      tip: { type: "string" },
      title: { type: "string" },
      verdicts: { type: "string" },
      "allow-missing-images": { type: "boolean" },
    },
    positionals: { names: "<guide.html>", min: 1, max: 1 },
    async run({ flags, positionals }) {
      const file = resolve(positionals[0] ?? "");
      if (str(flags, "project") === undefined) return failed(usage("review import needs --project <path>, a folder in the repo the guide reviews"));
      let html: string;
      try {
        html = readFileSync(file, "utf8");
      } catch (e) {
        return failed(usage(`couldn't read ${file}: ${(e as Error).message}`));
      }
      let guide: ReturnType<typeof readArtifact>;
      try {
        guide = readArtifact(html);
      } catch (e) {
        return failed(usage(`${file} is not a review guide the app can read: ${(e as Error).message}`));
      }
      const verdictsFile = str(flags, "verdicts");
      const verdicts = verdictsFile === undefined ? [] : readVerdicts(resolve(verdictsFile));
      if (isFailure(verdicts)) return failed(verdicts);

      const images = new Map<BlobHash, Image>();
      const files: Record<string, WireFile> = {};
      /** Missing image names, by the item folder that names them. */
      const missing = new Map<string, Set<string>>();
      const lost: string[] = [];
      for (const [path, body] of Object.entries(guide.files)) {
        if ("text" in body) {
          files[path] = { text: body.text };
          continue;
        }
        const mime = imageType(path);
        let bytes: Buffer | null = null;
        if ("svg" in body) bytes = Buffer.from(body.svg, "utf8");
        else {
          try {
            bytes = readFileSync(join(dirname(file), ...body.asset.split("/")));
          } catch {
            bytes = null;
          }
        }
        if (bytes === null || mime === null || !isImagePath(path)) {
          const [, folder = "", name = ""] = /^items\/([^/]+)\/([^/]+)$/.exec(path) ?? [];
          (missing.get(folder) ?? missing.set(folder, new Set()).get(folder)!).add(name);
          lost.push("asset" in body ? body.asset : path);
          continue;
        }
        const hash = hashOf(bytes);
        images.set(hash, { bytes, mime });
        files[path] = { blob: hash };
      }
      if (lost.length > 0 && flags["allow-missing-images"] !== true) {
        return failed(
          usage(
            `${plural(lost.length, "image")} the guide names ${lost.length === 1 ? "is" : "are"} not beside it: ${lost.slice(0, 8).join(", ")}${lost.length > 8 ? ` and ${lost.length - 8} more` : ""}. Put the guide's files next to ${file}, or pass --allow-missing-images to import without them.`,
          ),
        );
      }
      for (const [folder, names] of missing) {
        const path = `items/${folder}/item.json`;
        const body = files[path];
        if (body !== undefined && "text" in body) files[path] = { text: withoutImages(body.text, names) };
      }
      const uploaded = await upload(images);
      if (uploaded !== null) return failed(uploaded);
      const result = await call(agent.importReview({
        path: projectDir(flags),
        title: str(flags, "title") ?? guide.title,
        base: str(flags, "base") ?? guide.baseSha,
        tip: str(flags, "tip") ?? guide.tipSha,
        describedAt: guide.tipSha,
        files,
        verdicts,
      }));
      if (!result.ok) return { result, lines: [] };
      const r = result.data;
      return {
        result,
        lines: [
          ...guide.warnings.map((w) => `guide: warning: ${w}`),
          ...(lost.length > 0 ? [`guide: warning: imported without ${plural(lost.length, "missing image")}`] : []),
          ...r.warnings.map(issueLine),
          r.review.id,
          `imported "${r.review.title}": ${plural(r.items, "item")}, ${plural(images.size, "image")}, ${r.approved} approved, ${plural(r.requests, "request")} in the open round, ${plural(r.comments, "comment")} kept`,
        ],
      };
    },
  },
  host: {
    options: { force: { type: "boolean" } },
    positionals: { names: "<status|start|stop>", min: 1, max: 1 },
    async run({ flags, positionals }) {
      const action = positionals[0];
      if (action !== "status" && action !== "start" && action !== "stop") return failed(usage(`review host takes status, start or stop, not "${action}"`));
      const force = flags.force === true;
      if (force && action !== "stop") return failed(usage("--force only applies to review host stop"));
      // A writer is refused before the command looks for a host, so it asks no server anything, starts nothing and signs nothing.
      const closed = action === "status" ? null : closedToWriter(`${action} revdoc's host`);
      if (closed !== null) return failed(closed);
      // Every action looks before it starts anything, so status and stop never start a host only to report or stop it.
      const found = await connect(false);
      if ("code" in found && found.code !== "not_found") return failed(found);
      const api = "code" in found ? null : found;
      const home = reviewHome();
      // A start needs no look for a closing host, because connecting waits for one to go before it starts another.
      const closing = api === null && action !== "start" ? await closingHost(home) : null;
      if (action === "stop") {
        // The caller wants to know that the host has gone, so one that is already closing is waited for like one that
        // was just told to stop, and stopHost asks it nothing. Nothing to stop is a success, so stopping twice is harmless.
        const target = api ?? closing;
        const stopped = target === null ? null : await stopHost(home, target, { force });
        if (stopped !== null && !stopped.ok) {
          const { error } = stopped;
          return failed(error.code === "invalid_action" && !force ? { ...error, message: `${error.message} Run review host stop --force to stop it anyway.` } : error);
        }
        const data: HostStop = target === null ? { stopped: false, pid: null } : { stopped: true, pid: target.pid };
        return { result: { ok: true, data }, lines: hostStopLines(data) };
      }
      if (action === "start") {
        const now = api ?? (await connect());
        if ("code" in now) return failed(now);
        const status = { ...(await hostStatus(home, now)), started: api === null };
        return { result: { ok: true, data: status }, lines: hostStartLines(status) };
      }
      const status: HostStatus = api !== null ? await hostStatus(home, api) : closing !== null ? { running: false, closing: true, home, pid: closing.pid } : { running: false, home };
      return { result: { ok: true, data: status }, lines: hostStatusLines(status) };
    },
  },
};

// ---- phones ----

const DEVICE_USAGE = "review device takes status, on, off, pair, cancel, allow <code>, deny <code> or revoke <phone>";

/** What one `review device` command asks of the host, or why it can't be asked. */
function deviceCommand(action: string | undefined, subject: string | undefined, flags: Flags): DeviceCommand | { readonly kind: "status" } | Failure {
  const limited = flags["read-only"] === true || flags["no-direct"] === true;
  if (limited && action !== "pair") return usage("--read-only and --no-direct only apply to review device pair");
  const alone = (command: DeviceCommand | { readonly kind: "status" }) => (subject === undefined ? command : usage(`review device ${action} takes nothing after it`));
  switch (action) {
    case "status":
      return alone({ kind: "status" });
    case "on":
      return alone({ kind: "enable" });
    case "off":
      return alone({ kind: "disable" });
    case "cancel":
      return alone({ kind: "cancel" });
    case "pair": {
      const capabilities: readonly Capability[] | undefined = flags["read-only"] === true ? ["read"] : flags["no-direct"] === true ? ["read", "review"] : undefined;
      return alone({ kind: "pair", ...(capabilities && { capabilities }) });
    }
    case "allow":
    case "deny":
      // The code is what the user read off the phone. The host pairs nothing on a code that is not the waiting phone's.
      return subject !== undefined && /^\d{6}$/.test(subject)
        ? { kind: "answer", allow: action === "allow", code: subject }
        : usage(`review device ${action} takes the six digits the phone shows`);
    case "revoke":
      return subject !== undefined ? { kind: "revoke", device: subject } : usage("review device revoke takes the phone's ID, which review device status lists");
    default:
      return usage(`${DEVICE_USAGE}, not "${action}"`);
  }
}

/**
 * Phone access as every command but `pair` prints it. The pairing link holds the secret that pairs a phone, and it is
 * printed once, by the command that asked for it, to the person who will scan it.
 */
function withoutLink(view: DevicesView): Omit<DevicesView, "pairing"> & { readonly pairing: Omit<NonNullable<DevicesView["pairing"]>, "link"> | null } {
  if (view.pairing === null) return { ...view, pairing: null };
  const { link: _secret, ...pairing } = view.pairing;
  return { ...view, pairing };
}

COMMANDS.device = {
  options: { "read-only": { type: "boolean" }, "no-direct": { type: "boolean" } },
  positionals: { names: "<status|on|off|pair|cancel|allow|deny|revoke> [<code>|<phone>]", min: 1, max: 2 },
  async run({ flags, positionals }) {
    const command = deviceCommand(positionals[0], positionals[1], flags);
    // An answer carries a `code` of its own, so a failure is told by its message.
    if ("message" in command) return failed(command);
    // Which phones may reach this computer is for the person running revdoc. A writer is refused before a host is looked for.
    const closed = closedToWriter("read or change phone access");
    if (closed !== null) return failed(closed);
    const api = await connect();
    if ("code" in api) return failed(api);
    const result = await hostDevices(reviewHome(), api, command);
    if (!result.ok) {
      const { error } = result;
      return failed(error.message === "Turn phone access on first." ? { ...error, message: "Phone access is off. Run review device on first." } : error);
    }
    const view = result.data;
    if (command.kind === "pair" && view.pairing !== null) {
      // A camera reads dark on light, whatever the terminal's colours are. Piped output gets the plain blocks.
      const colour = process.stdout.isTTY === true && !process.env.NO_COLOR;
      return { result: { ok: true, data: view }, lines: pairingLines(view.pairing, colour) };
    }
    const said = command.kind === "answer" ? [command.allow ? "Paired." : "Refused. The phone was not paired."]
      : command.kind === "revoke" ? ["Revoked. The phone's sessions have ended, and it can't sign in again."]
      : command.kind === "cancel" ? ["The pairing code is withdrawn."] : [];
    return { result: { ok: true, data: withoutLink(view) }, lines: [...said, ...deviceStatusLines(view)] };
  },
};

const exitFor = (result: Result<unknown>): number =>
  result.ok ? EXIT.ok : result.error.code === "usage" ? EXIT.usage : result.error.code === "unavailable" ? EXIT.unavailable : EXIT.rejected;

/** Runs one `review` command and answers its exit code. main.ts is the entry; a test calls this in its own process. */
export async function runCli(argv: readonly string[]): Promise<number> {
  // One run keeps one connection. A test that runs several commands starts each from none.
  connected = null;
  const name = argv[0] ?? "";
  const command = COMMANDS[name];
  const wantsJson = asksForJson(argv.slice(1), command?.verbatim);
  const print = (output: Output): number => {
    if (wantsJson) process.stdout.write(JSON.stringify(output.result) + "\n");
    else if (output.result.ok) process.stdout.write(output.lines.map((l) => l + "\n").join(""));
    else process.stderr.write(failureLines(output.result.error).map((l) => l + "\n").join(""));
    return output.exit ?? exitFor(output.result);
  };

  if (name === "" || name === "--help" || name === "help") {
    process.stdout.write(USAGE + "\n");
    return name === "" ? EXIT.usage : EXIT.ok;
  }
  if (command === undefined) return print(failed(usage(`unknown command "${name}"\n${USAGE}`)));

  const parsed = parseCommandArgs(argv.slice(1), command);
  if (typeof parsed === "string") return print(failed(usage(`${parsed}\n${USAGE}`)));
  const count = parsed.positionals.length;
  if (count < command.positionals.min || count > command.positionals.max) {
    return print(failed(usage(`review ${name} takes ${command.positionals.names === "" ? "no arguments" : command.positionals.names}, got ${count}`)));
  }
  return print(await command.run(parsed));
}
