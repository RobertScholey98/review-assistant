import { execFile, type ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import type { PinState, Release } from "../storage/pinRows";
import { reason, type ReviewId } from "../types";
import type { ReviewContext } from "./context";

/** How long one attempt on a repository may take, all its git calls together. A decision's answer waits for it. */
const LIMIT_MS = 10_000;
const TOO_LONG = `git took longer than ${LIMIT_MS / 1000} seconds`;
/** A listing of every pin in a repository is about 110 bytes a pin. */
const MAX_BUFFER = 64 * 1024 * 1024;
/** How many linked worktrees have their settings read at once. */
const WORKTREES_AT_ONCE = 8;

/**
 * What ties git to one repository, in upper case. A host that a git hook started has these set for that hook's
 * repository, and with them a pin would be written there. The list is `GIT_REPOSITORY_ENV` of src/server/hostClient.ts,
 * which core can't import, with the quarantine folder a hook also gets. Two of them are set below instead.
 * `GIT_CONFIG` names the one file `git config` reads, and the user's hooks and remotes aren't in it.
 */
const REPOSITORY_ENV: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
  "GIT_SHALLOW_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_CONFIG",
]);

/** The variable that holds `false` for git to read as a hook's `enabled`. */
const HOOK_ENABLED = "REVDOC_HOOK_ENABLED";

/**
 * `code` is null when git didn't finish: it ran too long, was stopped or couldn't be started. `why` is git's first
 * error line or what stopped it, in one line. Git can exit 0 and still have one.
 */
type Ran = { readonly code: number | null; readonly stdout: string; readonly why: string };

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? "";

/** Git's first error line, which a warning or a hint may come before. */
const errorLine = (stderr: string): string => /^(?:fatal|error): .*$/m.exec(stderr)?.[0].trim() ?? firstLine(stderr);

type Call = { readonly input?: string; readonly hooks?: readonly string[]; readonly timeout: number; readonly signal: AbortSignal };

/**
 * One git call on a git folder, with no shell. The user's hooks in a hooks folder don't run and no reflog is written.
 * A hook set in git's configuration runs in spite of `core.hooksPath`, so a call that writes names each in `hooks` and
 * switches it off. Git reads `--config-env` after every setting the environment carries, and splits it at the last
 * `=`, so a hook's name may hold one. An empty graft file stands in for the user's, and git's hint that graft files
 * are on their way out would hide its errors.
 */
function run(gitDir: string, args: readonly string[], { input = "", hooks = [], timeout, signal }: Call): Promise<Ran> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_ENV.has(name.toUpperCase())));
  let child!: ChildProcess;
  const answer = new Promise<Ran>((done) => {
    child = execFile(
      "git",
      [`--git-dir=${gitDir}`, "-c", `core.hooksPath=${devNull}`, "-c", "core.logAllRefUpdates=false", "-c", "advice.graftFileDeprecated=false", ...hooks.map((name) => `--config-env=hook.${name}.enabled=${HOOK_ENABLED}`), ...args],
      {
        timeout,
        signal,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        encoding: "utf8",
        env: { ...env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: devNull, [HOOK_ENABLED]: "false" },
      },
      (error, stdout, stderr) => {
        if (error === null) return done({ code: 0, stdout, why: errorLine(stderr) });
        if (typeof error.code === "number") return done({ code: error.code, stdout, why: errorLine(stderr) || `git exited with ${error.code}` });
        const why = error.code != null ? `git didn't finish: ${firstLine(error.message)}` : error.killed === true ? TOO_LONG : `git was stopped by ${error.signal}`;
        done({ code: null, stdout, why });
      },
    );
  });
  // Git may fail before it has read what it was sent.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(input);
  // Node answers for a call it stops before git has gone, and nothing may follow a git that could still write.
  return new Promise<void>((gone) => child.once("close", () => gone())).then(() => answer);
}

/**
 * One attempt on a repository. Its git calls share one time limit and stop when the service closes. `gitDir` is a
 * linked worktree's own folder when its settings are read. Every other call is on the folder all worktrees share.
 */
type Attempt = {
  readonly repoGit: string;
  run(args: readonly string[], options?: { readonly input?: string; readonly hooks?: readonly string[]; readonly gitDir?: string }): Promise<Ran>;
};

const refOf = (id: ReviewId, sha: string): string => `refs/revdoc/${id}/${sha}`;

/** The refs under a prefix by name: the commit each points to, or an empty string for a symbolic one. */
type Listed = { readonly refs: ReadonlyMap<string, string> } | { readonly refs: null; readonly why: string };

async function list(at: Attempt, prefix: string): Promise<Listed> {
  const ran = await at.run(["for-each-ref", "--format=%(refname) %(objectname) %(symref)", prefix]);
  if (ran.code !== 0) return { refs: null, why: `git couldn't list the repository's refs: ${ran.why}` };
  const refs = new Map<string, string>();
  for (const line of ran.stdout.split("\n")) {
    const [name = "", sha = "", symbolic = ""] = line.split(" ");
    if (name !== "") refs.set(name, symbolic === "" ? sha : "");
  }
  return { refs };
}

/**
 * What git reads in one folder: the hooks set in its configuration by name, the push settings, whether a remote is a
 * mirror, and whether a linked worktree may read other settings than the folder they share.
 */
type Configured = { readonly hooks: readonly string[]; readonly pushes: readonly string[]; readonly mirror: boolean; readonly perWorktree: boolean };
type Unreadable = { readonly hooks: null; readonly why: string; readonly finished: boolean };

async function configured(at: Attempt, gitDir?: string): Promise<Configured | Unreadable> {
  const ran = await at.run(["config", "--null", "--get-regexp", "^(hook\\..*\\.event|remote\\..*\\.(mirror|push)|extensions\\.worktreeconfig|includeif\\..*\\.path)$"], { gitDir });
  // Exit 1 says that nothing is set.
  if (ran.code !== 0 && ran.code !== 1) return { hooks: null, why: `git couldn't read the repository's settings: ${ran.why}`, finished: ran.code !== null };
  const hooks = new Set<string>();
  const pushes: string[] = [];
  let mirror = false;
  let perWorktree = false;
  for (const entry of ran.stdout.split("\0")) {
    if (entry === "") continue;
    // A key with no value is printed with no newline, and git reads it as true.
    const cut = entry.indexOf("\n");
    const key = cut === -1 ? entry : entry.slice(0, cut);
    const value = cut === -1 ? null : entry.slice(cut + 1);
    if (key.startsWith("hook.")) hooks.add(key.slice("hook.".length, -".event".length));
    else if (!key.startsWith("remote.")) perWorktree = true;
    else if (key.endsWith(".push")) pushes.push(value ?? "");
    else if (value === null || !/^(?:false|no|off|0|)$/i.test(value)) mirror = true;
  }
  return { hooks: [...hooks], pushes, mirror, perWorktree };
}

/** The hooks to switch off, the push settings of every worktree, and why the repository gets no pins, if it gets none. */
type Settings = { readonly hooks: readonly string[]; readonly pushes: readonly string[]; readonly none: string | null } | Unreadable;

async function settings(at: Attempt): Promise<Settings> {
  const common = await configured(at);
  if (common.hooks === null) return common;
  const read: Configured[] = [common];
  // A linked worktree with a settings file of its own, or with an include that depends on its folder or its branch,
  // pushes by settings the shared folder doesn't show. So each is asked as that worktree reads them.
  if (common.perWorktree) {
    const folders = (await readdir(join(at.repoGit, "worktrees")).catch(() => [])).map((name) => join(at.repoGit, "worktrees", name));
    for (let n = 0; n < folders.length; n += WORKTREES_AT_ONCE) {
      for (const set of await Promise.all(folders.slice(n, n + WORKTREES_AT_ONCE).map((folder) => configured(at, folder)))) {
        if (set.hooks !== null) read.push(set);
        // Git can't push from a worktree whose settings it can't read, or that was removed in the meantime.
        else if (!set.finished) return set;
      }
    }
  }
  const alternates = await readFile(join(at.repoGit, "objects", "info", "alternates"), "utf8").catch(() => "");
  const borrows = alternates.split(/\r?\n/).some((line) => line.trim() !== "" && !line.startsWith("#"));
  const none = read.some((one) => one.mirror) ? "the repository has a mirror remote, and a push to it would publish the pins"
    : borrows ? "the repository borrows objects from another one, which can delete what a pin needs" : null;
  return { hooks: common.hooks, pushes: read.flatMap((one) => one.pushes), none };
}

/** Whether the source side of a push setting names `ref` or is a pattern that takes it in, so that a plain `git push` would send it. */
function pushed(refspec: string, ref: string): boolean {
  const source = refspec.replace(/^\+/, "").split(":", 1)[0] ?? "";
  const star = source.indexOf("*");
  if (star === -1) return source === ref;
  return ref.length >= source.length - 1 && ref.startsWith(source.slice(0, star)) && ref.endsWith(source.slice(star + 1));
}

/** What git said when it failed, and whether that was about this one, asked alone. Otherwise it failed for all of them. */
type Failure = { readonly ran: Ran; readonly own: boolean };

/**
 * Asks git about all of `items` in one call. Only when that call finishes with a failure does it ask about each alone,
 * to find which it was. Before that it asks about none: a call that fails with nothing to do fails for the
 * repository's sake, and would fail the same way for each. A call that doesn't finish answers for every item not yet
 * asked about, since the next call would wait as long. Answers with each item git failed on.
 */
async function singly<T>(items: readonly T[], ask: (some: readonly T[]) => Promise<Ran>): Promise<Map<T, Failure>> {
  const all = (ran: Ran, own: boolean): Map<T, Failure> => new Map(items.map((item) => [item, { ran, own }]));
  const batch = await ask(items);
  if (batch.code === 0) return new Map();
  if (batch.code === null || items.length === 1) return all(batch, batch.code !== null);
  const none = await ask([]);
  if (none.code !== 0) return all(none, false);
  const failed = new Map<T, Failure>();
  for (const [n, item] of items.entries()) {
    const one = await ask([item]);
    if (one.code === 0) continue;
    for (const left of one.code === null ? items.slice(n) : [item]) failed.set(left, { ran: one, own: one.code !== null });
    if (one.code === null) break;
  }
  return failed;
}

/** What became of a commit, and why when it isn't kept: in revdoc's words, and in git's where git said something of this commit. */
type Outcome = { readonly state: Exclude<PinState, "wanted">; readonly why: string; readonly git?: string };

/** Makes sure each of a review's commits has its ref, and says what became of each. Git only: the caller stores it. */
async function pin(at: Attempt, id: ReviewId, shas: readonly string[]): Promise<Map<string, Outcome>> {
  const out = new Map<string, Outcome>();
  const fail = (some: readonly string[], why: string, git?: string): Map<string, Outcome> => {
    for (const sha of some) out.set(sha, { state: "failed", why, git });
    return out;
  };
  /** Stores what a listing shows of each commit, and answers with those that have no ref. */
  const absent = (some: readonly string[], refs: ReadonlyMap<string, string>): string[] =>
    some.filter((sha) => {
      const to = refs.get(refOf(id, sha));
      if (to === sha) out.set(sha, { state: "held", why: "" });
      // It may be a history rewritten on purpose, so the ref stays as it is.
      else if (to !== undefined) out.set(sha, { state: "gone", why: "another tool has pointed the ref at something else" });
      return to === undefined;
    });

  const before = await list(at, `refs/revdoc/${id}/`);
  if (before.refs === null) return fail(shas, before.why);
  const missing = absent(shas, before.refs);
  if (missing.length === 0) return out;

  const config = await settings(at);
  if (config.hooks === null) return fail(missing, config.why);
  if (config.none !== null) return fail(missing, config.none);
  const { hooks, pushes } = config;
  const kept = missing.filter((sha) => {
    const by = pushes.find((refspec) => pushed(refspec, refOf(id, sha)));
    if (by !== undefined) fail([sha], `the push setting "${by}" takes in the pin, and a push would publish it`);
    return by === undefined;
  });
  if (kept.length === 0) return out;

  // Git answers in the order asked. Only a commit under its full ID goes on: a ref to an annotated tag, or one named
  // by an ID that git lengthened, is not the pin its row describes. For a commit git can't read, it says `missing`
  // too and says why beside it, so only `missing` with nothing said is evidence that the commit has gone.
  const types = await at.run(["cat-file", "--batch-check=%(objectname) %(objecttype)"], { input: kept.map((sha) => `${sha}\n`).join("") });
  const lines = types.stdout.split("\n");
  const there = kept.filter((sha, n) => {
    const line = lines[n] ?? "";
    if (line === `${sha} commit`) return true;
    if (line === "") fail([sha], "git couldn't look for the commit", types.why);
    else if (line !== `${sha} missing`) fail([sha], "the repository has no commit under this full ID");
    else if (types.why !== "") fail([sha], "git couldn't read the commit", types.why);
    else out.set(sha, { state: "gone", why: "the repository no longer has the commit" });
    return false;
  });
  if (there.length === 0) return out;

  // Git accepts a ref to a commit whose tree, parent or file it has deleted, and the user's own gc then fails on it.
  // The commit graph can answer for a parent that is no longer there, so the walk reads the objects themselves.
  const damaged = await singly(there, (some) =>
    at.run(["-c", "core.commitGraph=false", "rev-list", "--objects", "--quiet", "--stdin", "--exclude-promisor-objects", "--not", "--all"], { input: some.map((sha) => `${sha}^{commit}\n`).join("") }));
  for (const [sha, { ran, own }] of damaged) fail([sha], own ? "the commit didn't pass git's check" : "git couldn't check the commit", ran.why);
  const whole = there.filter((sha) => !damaged.has(sha));
  if (whole.length === 0) return out;

  // `create` is refused when the ref exists, so a ref another tool wrote in the meantime is never moved.
  const refused = await singly(whole, (some) => at.run(["update-ref", "--no-deref", "--stdin"], { input: some.map((sha) => `create ${refOf(id, sha)} ${sha}\n`).join(""), hooks }));
  const after = await list(at, `refs/revdoc/${id}/`);
  if (after.refs === null) return fail(whole, after.why);
  for (const sha of absent(whole, after.refs)) {
    const failure = refused.get(sha);
    if (failure === undefined) fail([sha], "the ref was gone again straight after git wrote it");
    else fail([sha], "git couldn't write the ref", failure.ran.why);
  }
  return out;
}

const commits = (n: number): string => `${n} commit${n === 1 ? "" : "s"}`;

/** Keeps the commits a review was read at, with refs under `refs/revdoc/<review>/`. See docs/v2/sync-records.md. */
export class ReviewPins {
  readonly #ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn" | "found">;
  /** The last `release`, which the next waits for, so that two never delete the same refs at once. */
  #releasing: Promise<void> = Promise.resolve();
  /** Aborted by `close`, which stops the git calls under way and lets no other start. */
  readonly #stop = new AbortController();
  readonly #running = new Set<Promise<Ran>>();

  constructor(ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn" | "found">) {
    this.#ctx = ctx;
  }

  #attempt(repoGit: string): Attempt {
    const until = Date.now() + LIMIT_MS;
    return {
      repoGit,
      run: (args, { gitDir = repoGit, ...call } = {}) => {
        const { signal } = this.#stop;
        const timeout = until - Date.now();
        if (signal.aborted || timeout <= 0) return Promise.resolve({ code: null, stdout: "", why: signal.aborted ? "revdoc is closing" : TOO_LONG });
        const ran = run(gitDir, args, { ...call, timeout, signal });
        this.#running.add(ran);
        return ran.finally(() => this.#running.delete(ran));
      },
    };
  }

  /**
   * Stops every git call under way and answers once each has exited. No git call starts after it, so nothing of this
   * service writes to a repository once the next may serve the same home.
   */
  close(): Promise<void> {
    this.#stop.abort();
    return Promise.all(this.#running).then(() => undefined);
  }

  /**
   * Writes the refs of a review's commits that have none yet, and stores what became of each. Called in the review's
   * turn, after the transaction that listed them. It never throws: a decision stands whether or not its commits are kept.
   */
  async hold(id: ReviewId): Promise<void> {
    try {
      if (this.#ctx.closed) return;
      const found = this.#ctx.found(id);
      // A commit that is gone is looked for again only once a decision or a publication wants it again.
      const rows = [...this.#ctx.store.pins.of(id)].filter(([, state]) => state !== "gone");
      if (found === null || rows.length === 0) return;
      const repoGit = found.project.repoGit;
      const out = await pin(this.#attempt(repoGit), id, rows.map(([sha]) => sha));
      // Closing the service closes the store at once.
      if (this.#ctx.closed) return;
      const changed = rows.flatMap(([sha, was]) => {
        const now = out.get(sha);
        return now === undefined || now.state === was ? [] : [{ sha, ...now }];
      });
      if (changed.length === 0) return;
      this.#ctx.store.transaction(() => {
        for (const { sha, state } of changed) this.#ctx.store.pins.set(id, sha, state);
      });
      // One clause for each reason, with what git said of the first commit it holds for.
      const said = new Map<string, { readonly n: number; readonly git: string }>();
      for (const { state, why, git = "" } of changed) {
        if (state === "held") continue;
        const clause = `of review ${id} ${state === "gone" ? "won't be pinned" : "couldn't be pinned"}: ${why}`;
        const before = said.get(clause);
        said.set(clause, { n: (before?.n ?? 0) + 1, git: before?.git ?? git });
      }
      if (said.size > 0) this.#ctx.log(`pins in ${repoGit}: ${[...said].map(([clause, { n, git }]) => `${commits(n)} ${clause}${git === "" ? "" : `: ${git}`}`).join("; ")}`);
    } catch (e) {
      if (!this.#ctx.closed) this.#ctx.log(`the pins of review ${id} weren't checked: ${reason(e)}`);
    }
  }

  /**
   * Removes the refs of deleted reviews that are still there, by the names stored for them and never by a listing,
   * since another home may own a ref beside them. Never throws.
   */
  release(): Promise<void> {
    this.#releasing = this.#releasing.then(() => this.#release()).catch((e: unknown) => {
      if (!this.#ctx.closed) this.#ctx.log(`the pins of deleted reviews weren't removed: ${reason(e)}`);
    });
    return this.#releasing;
  }

  async #release(): Promise<void> {
    if (this.#ctx.closed) return;
    const { store } = this.#ctx;
    const byRepository = new Map<string, Release[]>();
    for (const release of store.pins.releases()) byRepository.set(release.repoGit, [...(byRepository.get(release.repoGit) ?? []), release]);
    for (const [repoGit, reviews] of byRepository) {
      const at = this.#attempt(repoGit);
      const config = await configured(at);
      // Deleting a ref that isn't there succeeds, so a review whose pins were never written is cleared too. When git
      // refuses the lot, each review is asked for alone, so that one locked ref keeps only its own review's pins.
      const kept = new Map<Release, string>();
      if (config.hooks === null) for (const review of reviews) kept.set(review, config.why);
      else {
        const { hooks } = config;
        const refused = await singly(reviews, (some) =>
          at.run(["update-ref", "--no-deref", "--stdin"], { input: some.flatMap(({ review, shas }) => shas.map((sha) => `delete ${refOf(review, sha)}\n`)).join(""), hooks }));
        for (const [review, { ran }] of refused) kept.set(review, ran.why);
      }
      if (this.#ctx.closed) return;
      const removed = reviews.filter((review) => !kept.has(review));
      if (removed.length > 0) store.transaction(() => removed.forEach(({ review }) => store.pins.released(review)));
      const [why] = kept.values();
      if (why !== undefined) this.#ctx.log(`pins in ${repoGit}: the pins of ${kept.size} deleted review${kept.size === 1 ? "" : "s"} weren't removed, and the next start tries again: ${why}`);
    }
  }

  /** At start: finishes what the last run left, and writes again each ref that has gone since. Never throws. */
  async sweep(): Promise<void> {
    try {
      await this.release();
      if (this.#ctx.closed) return;
      const { store } = this.#ctx;
      for (const [repoGit, reviews] of store.pins.byRepository()) {
        const wanted = [...reviews].filter(([, pins]) => [...pins.values()].some((state) => state !== "gone"));
        if (wanted.length === 0) continue;
        // One listing answers for every review in the repository, and most need nothing more.
        const listed = await list(this.#attempt(repoGit), "refs/revdoc/");
        if (this.#ctx.closed) return;
        if (listed.refs === null) {
          const lost = wanted.flatMap(([id, pins]) => [...pins].flatMap(([sha, state]) => (state === "gone" || state === "failed" ? [] : [{ id, sha }])));
          if (lost.length === 0) continue;
          store.transaction(() => {
            for (const { id, sha } of lost) store.pins.set(id, sha, "failed");
          });
          const of = new Set(lost.map(({ id }) => id)).size;
          this.#ctx.log(`pins in ${repoGit}: ${commits(lost.length)} of ${of} review${of === 1 ? "" : "s"} couldn't be pinned: ${listed.why}`);
          continue;
        }
        for (const [id, pins] of wanted) {
          if ([...pins].every(([sha, state]) => state === "gone" || (state === "held" && listed.refs.get(refOf(id, sha)) === sha))) continue;
          await this.#ctx.inTurn(id, () => this.hold(id));
          if (this.#ctx.closed) return;
        }
      }
    } catch (e) {
      if (!this.#ctx.closed) this.#ctx.log(`the pins weren't checked at start: ${reason(e)}`);
    }
  }
}
