import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { readArtifact } from "../core/importArtifact";
import { installedExecutable } from "../core/installedApp";
import { diveSpotText, MODE_LABEL } from "../core/machines";
import { logFile, reviewHome, readApi, type ApiInfo } from "../server/appData";
import {
  imageType,
  parseItemId,
  parseReviewId,
  parseThreadId,
  SECTION_HEADING,
  type AgentContext,
  type AgentDive,
  type AgentItem,
  type AskResult,
  type BlobHash,
  type CommitResult,
  type DiveReadIn,
  type DiveResult,
  type Failure,
  type FileChange,
  type ImportedVerdict,
  type ImportResult,
  type Issue,
  type ItemId,
  type NewReviewResult,
  type PullResult,
  type Result,
  type ReviewId,
  type ReviewListing,
  type ThreadId,
  type WireFile,
  type WireFiles,
} from "../core/types";
import { isImagePath, manifestReview, MANIFEST_FILE, ownedByPull } from "../core/workingCopy";

const MAX_FILES = 5000;
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);
const START_TIMEOUT_MS = 20_000;
const HEALTH_TIMEOUT_MS = 1500;
const UPLOADS_AT_ONCE = 4;

const EXIT = { ok: 0, rejected: 1, usage: 2, unavailable: 3 } as const;

const USAGE = `usage:
  review new      --title <t> --base <ref> --tip <ref> [--thread <id>] [--project <path>]
  review list     [--project <path>]
  review context  <review> [--item <id>] [--thread <id>]
  review pull     <review> [--item <id>]... [--out <dir>]
  review validate <review> [--from <dir>] [--thread <id>]
  review commit   <review> [--from <dir>] [--thread <id>] [--note <text>]
  review remove   <review> <item>... [--thread <id>]
  review ask      <review> <question> [--option <text>]... [--thread <id>]
  review dive     <review> --from <dive.json> [--thread <id>]
  review import   <guide.html> --project <path> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
Every command takes --json. --thread defaults to $T3CODE_THREAD_ID; --out and --from default to .review/<review>;
--project defaults to this folder. review dive's --from names one file and has no default.`;

type Output = { readonly result: Result<unknown>; readonly lines: readonly string[]; readonly exit?: number };

const usage = (message: string): Failure => ({ code: "usage", message });
const failed = (error: Failure): Output => ({ result: { ok: false, error }, lines: [] });

const repoRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---- reaching the app ----

async function healthy(api: ApiInfo): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const body = (await res.json()) as { ok?: boolean; data?: { pid?: number } };
    return body.ok === true && body.data?.pid === api.pid;
  } catch {
    return false;
  }
}

/** The window's executable and arguments. Only this loads the electron package, whose first load can download its binary. */
function app(root: string): [string, string[]] {
  // An installed app ships no electron package, so the CLI starts the installer's executable, which needs no folder.
  const found = installedExecutable(root);
  if (found !== null && existsSync(found)) return [found, []];
  const electron = process.versions.electron !== undefined ? process.execPath : (createRequire(join(root, "package.json"))("electron") as string);
  return [electron, [root]];
}

function launch(home: string): void {
  const root = repoRoot();
  const log = openSync(logFile(home), "a");
  const headless = process.env.REVIEW_APP === "headless";
  const [command, args] = headless ? [process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "dist", "server", "headless.js")]] : app(root);
  // An agent running inside an Electron host such as T3 can inherit this, which would make electron run as plain node.
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  // stdout carries the UI URL with its token, which must never reach disk; only stderr is logged.
  spawn(command, args, { detached: true, stdio: ["ignore", "ignore", log], windowsHide: headless, env }).unref();
  closeSync(log);
}

function rmQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {}
}

let connected: ApiInfo | null = null;

async function connect(): Promise<ApiInfo | Failure> {
  if (connected !== null) return connected;
  const home = reviewHome();
  const current = readApi(home);
  if (current !== null && (await healthy(current))) return (connected = current);

  try {
    mkdirSync(home, { recursive: true });
  } catch (e) {
    return { code: "unavailable", message: `couldn't create ${home}: ${(e as Error).message}` };
  }
  const lock = join(home, "start.lock");
  let owner = false;
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    owner = true;
  } catch {
    // Another CLI is starting the app. A lock older than the start timeout is left over from a crash.
    // A lock that vanished meanwhile means its owner finished starting, so waiting below finds the app.
    const held = statSync(lock, { throwIfNoEntry: false });
    if (held !== undefined && Date.now() - held.mtimeMs > START_TIMEOUT_MS) {
      writeFileSync(lock, String(process.pid));
      owner = true;
    }
  }
  try {
    if (owner) launch(home);
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const api = readApi(home);
      if (api !== null && api.pid !== current?.pid && (await healthy(api))) return (connected = api);
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally {
    if (owner) rmQuietly(lock);
  }
  return { code: "unavailable", message: `Review Assistant didn't start within ${START_TIMEOUT_MS / 1000} s; see ${logFile(home)}` };
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<Result<T>> {
  const api = await connect();
  if ("code" in api) return { ok: false, error: api };
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${api.agentToken}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as Result<T>;
  } catch (e) {
    return { ok: false, error: { code: "unavailable", message: `couldn't reach Review Assistant: ${(e as Error).message}` } };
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
async function upload(images: ReadonlyMap<BlobHash, Image>): Promise<Failure | null> {
  if (images.size === 0) return null;
  const asked = await call<{ missing: BlobHash[] }>("POST", "/v1/agent/blobs/missing", { hashes: [...images.keys()] });
  if (!asked.ok) return asked.error;
  const api = await connect();
  if ("code" in api) return api;
  return inTurns(asked.data.missing, async (hash) => {
    const image = images.get(hash);
    if (image === undefined) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${api.port}/v1/agent/blobs/${hash}`, {
        method: "POST",
        headers: { authorization: `Bearer ${api.agentToken}`, "content-type": image.mime },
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
    const res = await fetch(`http://127.0.0.1:${api.port}/v1/agent/blobs/${hash}`, { headers: { authorization: `Bearer ${api.agentToken}` } });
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
async function writePull(root: string, review: ReviewId, files: WireFiles): Promise<Failure | null> {
  if (existsSync(root)) {
    const existing = readCopy(root);
    const paths = existing.ok ? Object.keys(existing.data.files) : [];
    const manifest = existing.ok ? existing.data.files[MANIFEST_FILE] : undefined;
    const holds = manifestReview(manifest !== undefined && "text" in manifest ? manifest.text : undefined);
    if (!existing.ok || (paths.length > 0 && holds !== review)) {
      return usage(`${root} is not empty and isn't a working copy of ${review}; pass --out with another directory`);
    }
    for (const path of paths.filter(ownedByPull)) unlinkSync(join(root, ...path.split("/")));
    pruneEmptyDirs(root, root);
  }
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    if ("text" in body) writeFileSync(file, body.text);
    else {
      const bytes = await download(body.blob);
      if (!Buffer.isBuffer(bytes)) return bytes;
      writeFileSync(file, bytes);
    }
  }
  return null;
}

// ---- text output ----

function issueLine(i: Issue): string {
  const where = i.file === null ? "review" : `${i.file}${i.pointer === null || i.pointer === "" ? "" : `#${i.pointer}`}`;
  return `${where}: ${i.severity} ${i.code}: ${i.message}`;
}

function failureLines(error: Failure): string[] {
  const head = `error ${error.code}: ${error.message}`;
  return error.code === "validation_failed" ? [...error.issues.map(issueLine), head] : [head];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const changeText = (change: FileChange | null): string =>
  change === null ? "not in the diff" : change.binary ? `binary (${change.status})` : `+${change.added} -${change.removed} (${change.status}${change.from === null ? "" : ` from ${change.from}`})`;

const FRESHNESS_TEXT = {
  current: "its words match the code",
  pending: "its words describe a thread's branch that isn't in the tip yet",
  behind: "the code has moved since its words were written",
  unknown: "git can't say whether its words match the code",
} as const;

function commitLines(r: CommitResult, wrote: boolean): string[] {
  const parts = [
    ...(r.created.length > 0 ? [`${wrote ? "created" : "would create"} ${r.created.join(", ")}`] : []),
    ...(r.changed.length > 0 ? [`${wrote ? "rewrote" : "would rewrite"} ${r.changed.join(", ")}`] : []),
    ...(r.chapters ? [wrote ? "chapters updated" : "chapters would change"] : []),
    ...(r.path ? [wrote ? "reading order updated" : "reading order would change"] : []),
    ...(r.unchanged > 0 ? [`${plural(r.unchanged, "item")} unchanged`] : []),
  ];
  const nothing = r.created.length === 0 && r.changed.length === 0 && !r.chapters && !r.path;
  return [...r.warnings.map(issueLine), nothing ? `${wrote ? "nothing changed" : "ok: nothing would change"}${r.unchanged > 0 ? `; ${plural(r.unchanged, "item")} unchanged` : ""}` : `${wrote ? "" : "ok: "}${parts.join(" · ")}`];
}

/** What `review ask` says. The user reads the question in the app, so the agent's turn ends here. */
function askLines(r: AskResult, options: number): string[] {
  return [
    r.repeated ? `question ${r.question} is already waiting on the user` : `asked question ${r.question} with ${options === 0 ? "no options" : plural(options, "option")}`,
    "The user sees it in Review Assistant. End your turn now. Their answer is your next message.",
  ];
}

/** What `review dive` says. A warning never blocks a landing, so the agent is told how to clear one. */
function diveLines(r: DiveResult): string[] {
  const landed =
    r.landed === "new"
      ? `landed dive ${r.dive} "${r.topic}" under ${SECTION_HEADING[r.section]} of ${r.item}`
      : r.landed === "replaced"
        ? `replaced dive ${r.dive} "${r.topic}"`
        : `dive ${r.dive} is already landed with these words`;
  return [...r.warnings.map(issueLine), landed, r.warnings.length > 0 ? "To clear a warning, fix the dive's file and run this again. Then settle this T3 thread and stop." : "Settle this T3 thread now, then stop."];
}

/** Whether the review has a reading order, and the items no group of it names. */
function readingOrderLines(path: AgentContext["path"]): string[] {
  if (path === null) return ["reading order: none yet"];
  return [`reading order: ${plural(path.groups.length, "group")}`, ...(path.unplaced.length === 0 ? [] : [`  not placed: ${path.unplaced.join(", ")}`])];
}

const itemLines = (item: AgentItem): string[] => [
  `item ${item.id} "${item.title}" · chapter ${item.chapter} · ${FRESHNESS_TEXT[item.freshness]}`,
  ...item.files.map((f) => `  ${f.path}  ${changeText(f.change)}`),
];

/** Where a dive's agent reads the tip. T3 runs its thread in the project's folder, which may have another branch out. */
function readInLine(readIn: DiveReadIn, tip: string): string {
  switch (readIn.kind) {
    case "checkout":
      return `Read in ${readIn.path}, which has ${tip} out. Change no file.`;
    case "git":
      return `No checkout has ${tip} out. Read files as the tip has them with \`git show ${readIn.tipSha}:<path>\` and \`git grep <pattern> ${readIn.tipSha}\`. Change no file.`;
    case "unknown":
      // A reason is a sentence of its own, so the full stop it ends with is not written twice.
      return `Git can't read the repository now: ${readIn.reason.replace(/\.$/, "")}. Run review context again before you read code. Change no file.`;
  }
}

/** What an open dive's agent does next. It depends on what the dive holds already, and the first case that fits decides. */
function diveClosing(dive: AgentDive): string[] {
  if (dive.question !== null) return [`Question ${dive.question.number} is waiting on the user, so end your turn. Their answer is your next message.`];
  if (dive.heard) return ["The user has answered. Ask again only if their words still leave two readings. Then read the code, write the dive's file, land it, and settle this T3 thread."];
  if (dive.previous !== null) return ["The user asked for this dive again, so ask nothing first. Read the code, write the dive's file, land it, and settle this T3 thread."];
  return ["Ask the user what they want to know before you read code, then end your turn. Their answer is your next message.", "When you can answer, write the dive's file, land it, and settle this T3 thread."];
}

/** A dive's block, which stands where a thread's line stands. A dive that is over is one line. */
function diveBlock(c: AgentContext, dive: AgentDive): string[] {
  // A removed item takes its dives with it, so a dive of one has nothing to write whatever state it is in.
  const itemGone = c.review.settledAt === null && c.item === null ? ["  This dive's item was removed from the review, so there is nothing to write.", "  Say so in your reply."] : [];
  if (dive.state === "dropped") return [`dive ${dive.n} · dropped. Settle this T3 thread and stop.`, ...itemGone];
  if (dive.state === "landed") return [`dive ${dive.n} · landed as "${dive.topic ?? ""}". Settle this T3 thread and stop.`, ...itemGone];
  const question = dive.question;
  return [
    `dive ${dive.n} · item ${dive.item} · under ${dive.sectionHeading}`,
    `  ${readInLine(dive.readIn, c.review.tip)}`,
    dive.diff === null ? "  user selected:" : `  user selected, in ${diveSpotText(dive.diff)}:`,
    ...dive.quote.split(/\r?\n/).map((line) => `    > ${line}`),
    ...(dive.chain.length === 0 ? [] : ["  nested in:", ...dive.chain.map((above) => `    dive ${above.n} "${above.content.topic}": ${above.content.answer}`)]),
    ...(dive.previous === null ? [] : [`  asked before as dive ${dive.previous.n} "${dive.previous.topic}": ${dive.previous.answer}`]),
    ...(itemGone.length > 0 ? itemGone : dive.sectionText.length === 0 ? ["  the section has no words now"] : ["  the section says:", ...dive.sectionText.map((line) => `    - ${line}`)]),
    question === null
      ? "  no question is waiting on the user"
      : `  question ${question.number} is waiting on the user: ${JSON.stringify(question.text)}${question.options.length === 0 ? "" : ` (${question.options.join(" | ")})`}`,
  ];
}

function contextLines(c: AgentContext): string[] {
  const { review, thread, item, dive } = c;
  const git = c.git.kind === "ok" ? `base ${review.base} (${c.git.baseSha.slice(0, 8)}) · tip ${review.tip} (${c.git.tipSha.slice(0, 8)})` : `base ${review.base} · tip ${review.tip}`;
  const scope = thread === null ? null : thread.scope.kind === "item" ? `item ${thread.scope.item}` : thread.scope.purpose === "general" ? "the whole review" : thread.scope.purpose;
  const threadLine = thread === null ? "thread: this thread is not one the review knows" : `thread ${thread.n} · ${scope}${thread.settles ? " · settles itself" : ""}${thread.closed ? " · closed" : ""}`;
  // A settled review is frozen. Git is not read for it and it takes no commit, so there is no diff to show and nothing to run next.
  if (review.settledAt !== null) {
    return [
      `review ${review.id} "${review.title}" · base ${review.base} · tip ${review.tip} · settled`,
      `repo: ${c.repoPath}`,
      ...(dive === null ? [threadLine] : diveBlock(c, dive)),
      "",
      "The user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.",
      // A caller the review has no thread for may be the user's own long-running thread, which a settle must not put away.
      // A dive's thread is the review's own.
      thread === null && dive === null
        ? "There is nothing to do in it. Tell the user it is settled, and stop. Don't settle this T3 thread, which is not the review's to settle."
        : "There is nothing to do but settle this T3 thread and stop.",
    ];
  }
  // A dive's thread writes no item, so it is shown its dive and its item and none of the review's lists.
  if (dive !== null) {
    return [
      `review ${review.id} "${review.title}" · ${git}`,
      `repo: ${c.repoPath}`,
      ...diveBlock(c, dive),
      ...(dive.state !== "open" || item === null
        ? []
        : [
            ...itemLines(item),
            "",
            ...diveClosing(dive),
            "next:",
            ...c.next.map((n) => `  ${n}`),
          ]),
    ];
  }
  // The thread's own item was removed after it started, so it has no item to show and nothing to commit.
  const itemGone = thread !== null && thread.scope.kind === "item" && item === null;
  const where =
    thread === null
      ? []
      : thread.mode === "worktree" && thread.branch !== null
        ? [`  ${MODE_LABEL.worktree}: you are on branch ${thread.branch}, in a worktree made from ${review.tip}.`, `  Commit your work on that branch. Don't merge it into ${review.tip} unless the user asks.`]
        : thread.message === null
          ? []
          : c.tipCheckout === null
            ? [`  ${MODE_LABEL.tip}: commit on ${review.tip}. No checkout has it out; add a worktree for it with git worktree add and work there, so the project folder keeps its branch.`]
            : [`  ${MODE_LABEL.tip}: work in ${c.tipCheckout}, which has ${review.tip} out. Commit there.`];
  const closed = itemGone
    ? ["  The item this thread was started for is no longer in the review, so there is nothing to rewrite.", "  Say so in your reply."]
    : thread === null || !thread.closed
      ? []
      : [
          `  This thread is closed. The user closed it, or its item was approved or removed, or its review was settled.${thread.mode === "worktree" ? " An item you commit from its branch reads as behind the code. That is expected, and committing again changes nothing." : ""}`,
          "  Finish what you were asked, and say in your reply that the thread was closed.",
        ];
  const whatToDo =
    thread?.scope.kind === "review" && thread.scope.purpose === "generate"
      ? ["Write the review: its chapters in review.json and one folder per item. Commit a chapter at a time, so the user sees it fill in."]
      : thread?.scope.kind === "review" && thread.scope.purpose === "cover"
        ? ["Cover the uncovered files below: add each to the item it belongs to, or write a new item for it."]
        : thread?.scope.kind === "review" && thread.scope.purpose === "tighten"
          ? [
              `Tighten the review: rewrite each item review validate warns about, leaving its files as they are. ${c.path === null ? "Then write the reading order in review.json's path." : "Keep the reading order, and add each item it leaves out to a group."} Change no code.`,
            ]
          : item !== null && thread?.settles === true
            ? [
                "Update all started this thread to bring the item's words up to the tip's code. Change no code.",
                "Pull the item, read its files as the tip has them now, rewrite what no longer holds and commit it. Commit it unchanged when its words still hold: that says so, and either commit closes this thread.",
                "The user won't read this thread. Once the commit lands, settle this T3 thread and stop.",
              ]
          : item !== null
            ? ["When your change is committed in git, pull the item, bring its words up to date with the code and commit it.", "Committing it unchanged says its words still hold for the code as it is now."]
            : [];
  const byChapter = c.chapters.map((ch) => `  ${ch.n} ${ch.title} (${plural(c.items.filter((i) => i.chapter === ch.n).length, "item")})`);
  const stale = c.items.filter((i) => i.freshness === "behind");
  return [
    `review ${review.id} "${review.title}" · ${git}`,
    `repo: ${c.repoPath}`,
    ...(c.git.kind === "ok" ? [] : [`git: unavailable: ${c.git.reason}`]),
    threadLine,
    ...(thread === null ? [] : [...(thread.message === null || thread.message === "" ? [] : [`  user: ${JSON.stringify(thread.message)}`]), ...closed, ...where]),
    ...(item === null ? [] : itemLines(item)),
    `chapters:${c.chapters.length === 0 ? " none yet" : ""}`,
    ...byChapter,
    ...(item === null ? [`items:${c.items.length === 0 ? " none yet" : ""}`, ...c.items.map((i) => `  ${i.id}  ${JSON.stringify(i.title)}${i.freshness === "behind" ? "  (behind the code)" : ""}`)] : stale.length === 0 ? [] : [`items behind the code: ${stale.map((i) => i.id).join(", ")}`]),
    ...readingOrderLines(c.path),
    `uncovered files: ${c.uncovered.length === 0 ? "none" : c.uncovered.length}`,
    ...c.uncovered.slice(0, 60).map((p) => `  ${p}`),
    ...(c.uncovered.length > 60 ? [`  and ${c.uncovered.length - 60} more`] : []),
    ...(itemGone ? [] : ["", ...whatToDo, "next:", ...c.next.map((n) => `  ${n}`)]),
  ];
}

// ---- commands ----

type Flags = { readonly [name: string]: string | boolean | readonly string[] | undefined };
type Parsed = { readonly flags: Flags; readonly positionals: readonly string[] };
type Command = {
  readonly options: NonNullable<ParseArgsConfig["options"]>;
  /** The flags whose next argument is their text, whatever it starts with. */
  readonly verbatim?: readonly string[];
  /** What the command takes, for the usage error, and how many. */
  readonly positionals: { readonly names: string; readonly min: number; readonly max: number };
  readonly run: (args: Parsed) => Promise<Output>;
};

const str = (flags: Flags, name: string): string | undefined => {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
};

/** Every value of a flag that may be given more than once. */
const strs = (flags: Flags, name: string): readonly string[] => {
  const v = flags[name];
  return v === undefined || typeof v === "string" || typeof v === "boolean" ? [] : v;
};

/** --thread, else the thread the agent is in. Null outside T3, where a write is credited to no thread. */
function threadFrom(flags: Flags): ThreadId | null | Failure {
  const raw = str(flags, "thread") ?? process.env.T3CODE_THREAD_ID;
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
  const thread = threadFrom(flags);
  if (isFailure(thread)) return failed(thread);
  const copy = readCopy(copyDir(flags, "from", review));
  if (!copy.ok) return { result: copy, lines: [] };
  const uploaded = await upload(copy.data.images);
  if (uploaded !== null) return failed(uploaded);
  const result = await call<CommitResult>("POST", `/v1/agent/reviews/${review}/${command}`, { thread, files: copy.data.files, note: str(flags, "note") ?? null });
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

const COMMANDS: Record<string, Command> = {
  new: {
    options: { title: { type: "string" }, base: { type: "string" }, tip: { type: "string" }, project: { type: "string" }, ...threadOption },
    positionals: { names: "", min: 0, max: 0 },
    async run({ flags }) {
      const [title, base, tip] = [str(flags, "title"), str(flags, "base"), str(flags, "tip")];
      if (title === undefined || title.trim() === "" || base === undefined || tip === undefined) return failed(usage("review new needs --title <t>, --base <ref> and --tip <ref>"));
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const result = await call<NewReviewResult>("POST", "/v1/agent/reviews", { title, base, tip, thread, path: projectDir(flags) });
      if (!result.ok) return { result, lines: [] };
      const { review } = result.data;
      return {
        result,
        lines: [review.id, `created "${review.title}": ${review.tip} against ${review.base}${result.data.thread === null ? "" : `, with this thread as thread ${result.data.thread}`}`, `next: review context ${review.id}`],
      };
    },
  },
  list: {
    options: { project: { type: "string" } },
    positionals: { names: "", min: 0, max: 0 },
    async run({ flags }) {
      const result = await call<ReviewListing[]>("GET", `/v1/agent/reviews?${new URLSearchParams({ path: projectDir(flags) }).toString()}`);
      return {
        result,
        lines: !result.ok
          ? []
          : result.data.length === 0
            ? ["no reviews in this project; make one with review new"]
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
      const query = new URLSearchParams();
      if (thread !== null) query.set("thread", thread);
      const item = str(flags, "item");
      if (item !== undefined) query.set("item", item);
      const result = await call<AgentContext>("GET", `/v1/agent/reviews/${review}/context?${query.toString()}`);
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
      const query = new URLSearchParams(items.map((i): [string, string] => ["item", i]));
      const result = await call<PullResult>("GET", `/v1/agent/reviews/${review}/pull?${query.toString()}`);
      if (!result.ok) return { result, lines: [] };
      const dir = copyDir(flags, "out", review);
      const refused = await writePull(dir, review, result.data.files);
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
    options: threadOption,
    positionals: { names: "<review> <item>...", min: 2, max: 500 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const items: ItemId[] = [];
      for (const raw of positionals.slice(1)) {
        const item = parseItemId(raw);
        if (item === null) return failed(usage(`"${raw}" is not an item id`));
        items.push(item);
      }
      const result = await call<{ removed: ItemId[] }>("POST", `/v1/agent/reviews/${review}/remove`, { thread, items });
      return { result, lines: result.ok ? [`removed ${result.data.removed.join(", ")}`] : [] };
    },
  },
  ask: {
    options: { option: { type: "string", multiple: true }, ...threadOption },
    // An option is drawn from the user's selection, which may be about a flag.
    verbatim: ["option"],
    positionals: { names: "<review> <question>", min: 2, max: 2 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const result = await call<AskResult>("POST", `/v1/agent/reviews/${review}/ask`, { thread, question: positionals[1] ?? "", options: strs(flags, "option") });
      return { result, lines: result.ok ? askLines(result.data, strs(flags, "option").length) : [] };
    },
  },
  dive: {
    options: { from: { type: "string" }, ...threadOption },
    positionals: { names: "<review>", min: 1, max: 1 },
    async run({ flags, positionals }) {
      const review = reviewFrom(positionals[0]);
      if (isFailure(review)) return failed(review);
      const thread = threadFrom(flags);
      if (isFailure(thread)) return failed(thread);
      const from = str(flags, "from");
      if (from === undefined) return failed(usage("review dive needs --from <dive.json>, the file that holds the dive"));
      const file = resolve(from);
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch (e) {
        return failed(usage(`couldn't read ${file}: ${e instanceof Error ? e.message : String(e)}`));
      }
      const result = await call<DiveResult>("POST", `/v1/agent/reviews/${review}/dive`, { thread, text });
      return { result, lines: result.ok ? diveLines(result.data) : [] };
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
      const result = await call<ImportResult>("POST", "/v1/agent/import", {
        path: projectDir(flags),
        title: str(flags, "title") ?? guide.title,
        base: str(flags, "base") ?? guide.baseSha,
        tip: str(flags, "tip") ?? guide.tipSha,
        describedAt: guide.tipSha,
        files,
        verdicts,
      });
      if (!result.ok) return { result, lines: [] };
      const r = result.data;
      return {
        result,
        lines: [
          ...guide.warnings.map((w) => `guide: warning: ${w}`),
          ...(lost.length > 0 ? [`guide: warning: imported without ${plural(lost.length, "missing image")}`] : []),
          ...r.warnings.map(issueLine),
          r.review.id,
          `imported "${r.review.title}": ${plural(r.items, "item")}, ${plural(images.size, "image")}, ${r.approved} approved, ${plural(r.drafts, "note")} kept as drafts`,
        ],
      };
    },
  },
};

const exitFor = (result: Result<unknown>): number =>
  result.ok ? EXIT.ok : result.error.code === "usage" ? EXIT.usage : result.error.code === "unavailable" ? EXIT.unavailable : EXIT.rejected;

/**
 * Joins each of `flags` and the argument after it into `--flag=<text>`. parseArgs takes a value that starts with a dash
 * in that form alone, and refuses it as ambiguous when the two stand apart.
 */
function joined(args: readonly string[], flags: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const text = args[i + 1];
    if (text !== undefined && flags.some((flag) => arg === `--${flag}`)) {
      out.push(`${arg}=${text}`);
      i += 1;
    } else out.push(arg);
  }
  return out;
}

async function main(argv: readonly string[]): Promise<number> {
  const name = argv[0] ?? "";
  const command = COMMANDS[name];
  // The join comes before anything reads a flag, so an option whose text is `--json` asks for no JSON.
  const rest = command?.verbatim === undefined ? argv.slice(1) : joined(argv.slice(1), command.verbatim);
  const wantsJson = rest.includes("--json");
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

  let parsed: Parsed;
  try {
    const { values, positionals } = parseArgs({ args: [...rest], options: { ...command.options, json: { type: "boolean" } }, allowPositionals: true, strict: true });
    parsed = { flags: values as Flags, positionals };
  } catch (e) {
    return print(failed(usage(`${(e as Error).message}\n${USAGE}`)));
  }
  const count = parsed.positionals.length;
  if (count < command.positionals.min || count > command.positionals.max) {
    return print(failed(usage(`review ${name} takes ${command.positionals.names === "" ? "no arguments" : command.positionals.names}, got ${count}`)));
  }
  return print(await command.run(parsed));
}

process.exitCode = await main(process.argv.slice(2));
