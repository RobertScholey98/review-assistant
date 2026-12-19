// What the verify scripts and the demo seed share: a temp home, the built CLI, a headless server whose UI token is
// read from its stdout, the window's routes as a client, git in a temp repo, pictures made without a dependency, and
// the window's steps' waits, sizes and selections.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

// resolve() drops the trailing separator, which would otherwise escape the closing quote on a Windows command line.
export const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const cliPath = join(root, "bin", "review.mjs");

export function requireBuilt(...paths) {
  requireBuiltIn(root, ...paths);
}

/** The same check for another checkout, whose build a walk can run. */
export function requireBuiltIn(app, ...paths) {
  for (const path of paths) {
    if (!existsSync(join(app, path))) {
      console.error(`${app === root ? path : join(app, path)} is missing; run npm run build${app === root ? "" : ` in ${app}`} first`);
      process.exit(1);
    }
  }
}

/** A temp folder with symlinks and Windows short names resolved, so it compares equal to what git prints. */
export const tempDir = (prefix) => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));

export function removeQuietly(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // A file Windows still holds is left for the OS to clear.
  }
}

/** The environment every process of a run shares: its own home, the fake T3, and no thread of the caller's. */
export function runEnv(home, statePath, extra = {}) {
  const { T3CODE_THREAD_ID: _thread, T3CODE_CLI_PATH: _cli, ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
  return { ...env, REVIEW_HOME: home, REVIEW_APP: "headless", REVIEW_RUNTIME: "fixture", REVIEW_FAKE_T3_STATE: statePath, ...extra };
}

/** Runs the built `review` CLI, of this checkout or of the checkout `options.app`. */
export function cli(env, args, options = {}) {
  const app = options.app ?? root;
  const bin = app === root && env.REVIEW_RUNTIME === "fixture" ? join(root, "dist/legacy/cli/main.js") : join(app, "bin/review.mjs");
  const out = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", bin, ...args], { env, cwd: options.cwd ?? root, encoding: "utf8" });
  return { code: out.status, stdout: out.stdout ?? "", stderr: out.stderr ?? "" };
}

/** The CLI with --json, parsed. */
export function cliJson(env, args, options) {
  const out = cli(env, [...args, "--json"], options);
  try {
    return { code: out.code, result: JSON.parse(out.stdout) };
  } catch {
    throw new Error(`review ${args.join(" ")} printed no JSON (exit ${out.code}): ${out.stdout}${out.stderr}`);
  }
}

/**
 * Starts the headless server and resolves once it prints its UI URL, which is the only place the UI token appears. `app`
 * is the checkout whose built server runs, so a walk can run against another commit's build.
 */
export function startHeadless(env, app = root) {
  return new Promise((done, reject) => {
    const dist = app === root && env.REVIEW_RUNTIME === "fixture" ? "dist/legacy" : "dist";
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(app, dist, "server", "headless.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => reject(new Error(`the headless server printed no URL within 20 s: ${out}${err}`)), 20_000);
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.stdout.setEncoding("utf8").on("data", (d) => {
      out += d;
      const url = /http:\/\/127\.0\.0\.1:(\d+)\/#ui=(\S+)/.exec(out);
      if (url === null) return;
      clearTimeout(timer);
      done({
        url: url[0],
        origin: `http://127.0.0.1:${url[1]}`,
        uiToken: url[2],
        child,
        stop: () =>
          new Promise((stopped) => {
            if (child.exitCode !== null) return stopped();
            child.once("exit", () => stopped());
            child.kill();
          }),
      });
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the headless server exited with ${code}: ${err}`));
    });
  });
}

/** The window's routes, called the way the window calls them. */
export function uiClient(server) {
  const headers = { authorization: `Bearer ${server.uiToken}`, "content-type": "application/json" };
  const call = async (method, path, body) => {
    const res = await fetch(`${server.origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await res.json();
    if (!result.ok) throw new Error(`${method} ${path}: ${result.error.code}: ${result.error.message}`);
    return result.data;
  };
  return {
    call,
    reviews: () => call("GET", "/v1/ui/reviews"),
    view: (id) => call("GET", `/v1/ui/reviews/${id}`),
    item: (id, item) => call("GET", `/v1/ui/reviews/${id}/items/${item}`),
    act: (id, action) => call("POST", `/v1/ui/reviews/${id}/actions`, action),
    /** The user's start of a dive from a selection, which answers `{ dive }`, the new dive's number. */
    startDive: (id, from) => call("POST", `/v1/ui/reviews/${id}/dives`, from),
    /** The user's start of a comment chain, which answers `{ chain }`, the new chain's number. */
    startChain: (id, from) => call("POST", `/v1/ui/reviews/${id}/chains`, from),
    /** The user's start of a comment chain with an Ask, which answers `{ chain }`, the new chain's number. */
    startAsk: (id, from) => call("POST", `/v1/ui/reviews/${id}/asks`, from),
    /** The user's Discuss in T3 with words and no chain yet, which answers `{ chain }`, the new chain's number. */
    startDiscuss: (id, from) => call("POST", `/v1/ui/reviews/${id}/discuss`, from),
    /** Asks git now, then polls until `check(view)` holds. */
    async until(id, check, what, timeoutMs = 20_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const view = await call("POST", `/v1/ui/reviews/${id}/actions`, { kind: "check" });
        if (check(view)) return view;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 150));
      }
    },
  };
}

// ---- threads an earlier version started ----

/** What an earlier version titled a thread about the whole review, by its purpose. */
const PURPOSE_TITLE = { generate: "Write the review", cover: "Cover new changes", tighten: "Tighten the review", general: "Review", rounds: "Make the requested changes" };

/** Why an old thread's start failed: the app closed while T3 had yet to answer, as an earlier version recorded it. */
export const OLD_START_ERROR = "Review Assistant closed before it could confirm the session started. Check Activity before retrying.";

/**
 * Stores a thread as an earlier version started it from the overview, an item or Update all, which nothing in the
 * window starts now. Its row goes into the running server's database as a start that failed, which Retry starts by the
 * path every thread takes. `title` is the title that version gave it. Answers with the thread's number.
 */
export function storeOldThread(home, id, { scope, title, message, mode, settles = false }) {
  const db = new DatabaseSync(join(home, "review.db"));
  try {
    // The fixture and the headless app write through separate connections.
    // Wait for the server's current poll, then reserve the next number and insert in one transaction.
    db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
    const n = (db.prepare("SELECT MAX(n) AS n FROM thread WHERE review_id = ?").get(id)?.n ?? 0) + 1;
    const branch = mode === "worktree" ? `review/${id}/${scope.kind === "item" ? scope.item : scope.purpose}-${n}` : null;
    const at = new Date().toISOString();
    db.prepare(
      `INSERT INTO thread(review_id, n, item_id, purpose, title, message, mode, branch, state, error, settles, created_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'start_failed', ?, ?, ?, ?)`,
    ).run(id, n, scope.kind === "item" ? scope.item : null, scope.kind === "review" ? scope.purpose : null, title, message.trim(), mode, branch, OLD_START_ERROR, settles ? 1 : 0, at, at);
    db.exec("COMMIT");
    return n;
  } finally {
    db.close();
  }
}

/** `storeOldThread`, titled as that version titled it, then started with the window's Retry. Answers with the view once Retry is asked for. */
export async function oldThread(home, ui, id, thread) {
  const view = await ui.view(id);
  const { scope } = thread;
  const title = scope.kind === "item" ? view.items.find((i) => i.id === scope.item).title.replaceAll("`", "") : `${PURPOSE_TITLE[scope.purpose]}: ${view.review.title}`;
  const n = storeOldThread(home, id, { ...thread, title });
  return ui.act(id, { kind: "retry_start", thread: n });
}

// ---- git ----

export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function write(cwd, path, content) {
  const file = join(cwd, ...path.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

export function commit(cwd, message) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

/** An empty repo on `main` whose commits need no global identity and never sign. */
export function initRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Demo");
  git(dir, "config", "user.email", "demo@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
  return dir;
}

/** Commits `edit`'s changes on `branch` through a throwaway worktree, as an agent in a T3 worktree would. */
export function commitOnBranch(repo, branch, message, edit) {
  const parent = tempDir("review-tree-");
  const tree = join(parent, "tree");
  git(repo, "worktree", "add", "-q", tree, branch);
  try {
    edit(tree);
    return commit(tree, message);
  } finally {
    git(repo, "worktree", "remove", "--force", tree);
    removeQuietly(parent);
  }
}

// ---- pictures ----

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/**
 * A PNG drawn from flat rectangles: `background` then each `{ x, y, w, h, fill }` in order. Enough to mock a screen
 * with a header, cards and buttons, so a before and after differ in a way a reader can see.
 */
export function mockPng(width, height, background, rects) {
  const pixels = Buffer.alloc(width * height * 3);
  const paint = (x0, y0, w, h, hex) => {
    const [r, g, b] = rgb(hex);
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x += 1) pixels.set([r, g, b], (y * width + x) * 3);
    }
  };
  paint(0, 0, width, height, background);
  for (const rect of rects) paint(rect.x, rect.y, rect.w, rect.h, rect.fill);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) pixels.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

// ---- the window ----

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A window this wide, with the sidebar open, leaves room for the margin right of the page. */
export const MARGIN_WIDTH = 2000;
export const windowSize = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
export const resizeWindow = (app, width) => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, BrowserWindow.getAllWindows()[0].getSize()[1]), width);

/** Waits until `read()` gives `want`, and fails with what it gave last. */
export async function reads(read, want, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await read().catch(() => null);
    if (JSON.stringify(got) === JSON.stringify(want)) return;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    await sleep(100);
  }
}

/** Selects `words` in the open item's summary, scrolled to the middle of the view, and waits for the pill it raises. */
export async function selectInSummary(page, words) {
  await selectIn(page, "[data-item-summary]", words);
}

/** Selects `words` inside the first element `scope` matches on the item page, and waits for the button a selection gets. */
export async function selectIn(page, scope, words) {
  await page.evaluate(
    ([scope, words]) => {
      const holder = document.querySelector(`[data-item-page] ${scope}`);
      if (holder === null) throw new Error(`the item page has no ${scope}`);
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.data.indexOf(words);
        if (at === -1) continue;
        node.parentElement.scrollIntoView({ block: "center" });
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return;
      }
      throw new Error(`${scope} has no "${words}"`);
    },
    [scope, words],
  );
  await page.locator("[data-dive-pill]").waitFor({ timeout: 5000 });
}
