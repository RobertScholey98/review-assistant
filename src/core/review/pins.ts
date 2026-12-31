import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import type { PinState } from "../storage/pinRows";
import { reason, type ReviewId } from "../types";
import type { ReviewContext } from "./context";

const TIMEOUT_MS = 10_000;
/** A listing of every pin in a repository is about 110 bytes a pin. */
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * What ties git to one repository, in upper case. A host that a git hook started has these set for that hook's
 * repository, and with them a pin would be written there. The list is `GIT_REPOSITORY_ENV` of src/server/hostClient.ts,
 * which core can't import, with the quarantine folder a hook also gets. Two of them are set below instead.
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
]);

/** `code` is null when git didn't finish: it ran too long or couldn't be started. `why` says what went wrong, in one line. */
type Ran = { readonly code: number | null; readonly stdout: string; readonly why: string };

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? "";

/** Git's first error line, which a warning or a hint may come before. */
const errorLine = (stderr: string): string => /^(?:fatal|error): .*$/m.exec(stderr)?.[0].trim() ?? firstLine(stderr);

/**
 * One git call on a repository's common folder, with no shell. The user's hooks in a hooks folder don't run and no
 * reflog is written. A hook set in git's configuration runs in spite of `core.hooksPath`, so a call that writes names
 * each in `hooks` and switches it off, after whatever configuration the environment already carries. An empty graft
 * file stands in for the user's, and git's hint that graft files are on their way out would hide its errors.
 */
function run(repoGit: string, args: readonly string[], input = "", hooks: readonly string[] = []): Promise<Ran> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_ENV.has(name.toUpperCase())));
  const count = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
  hooks.forEach((name, n) => {
    env[`GIT_CONFIG_KEY_${count + n}`] = `hook.${name}.enabled`;
    env[`GIT_CONFIG_VALUE_${count + n}`] = "false";
  });
  if (hooks.length > 0) env.GIT_CONFIG_COUNT = String(count + hooks.length);
  return new Promise((done) => {
    const child = execFile(
      "git",
      [`--git-dir=${repoGit}`, "-c", `core.hooksPath=${devNull}`, "-c", "core.logAllRefUpdates=false", "-c", "advice.graftFileDeprecated=false", ...args],
      {
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        encoding: "utf8",
        env: { ...env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: devNull },
      },
      (error, stdout, stderr) => {
        if (error === null) return done({ code: 0, stdout, why: "" });
        if (typeof error.code === "number") return done({ code: error.code, stdout, why: errorLine(stderr) || `git exited with ${error.code}` });
        const why = error.code != null ? `git didn't finish: ${firstLine(error.message)}`
          : error.killed === true ? `git took longer than ${TIMEOUT_MS / 1000} seconds` : `git was stopped by ${error.signal}`;
        done({ code: null, stdout, why });
      },
    );
    // Git may fail before it has read what it was sent.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

const refOf = (id: ReviewId, sha: string): string => `refs/revdoc/${id}/${sha}`;

/** The refs under a prefix by name: the commit each points to, or an empty string for a symbolic one. */
type Listed = { readonly refs: ReadonlyMap<string, string> } | { readonly refs: null; readonly why: string };

async function list(repoGit: string, prefix: string): Promise<Listed> {
  const ran = await run(repoGit, ["for-each-ref", "--format=%(refname) %(objectname) %(symref)", prefix]);
  if (ran.code !== 0) return { refs: null, why: `git couldn't list the repository's refs: ${ran.why}` };
  const refs = new Map<string, string>();
  for (const line of ran.stdout.split("\n")) {
    const [name = "", sha = "", symbolic = ""] = line.split(" ");
    if (name !== "") refs.set(name, symbolic === "" ? sha : "");
  }
  return { refs };
}

/** The hooks set in git's configuration by name, and why the repository gets no pins, if it gets none. */
type Settings = { readonly hooks: readonly string[]; readonly pushes: readonly string[]; readonly none: string | null } | { readonly hooks: null; readonly why: string };

async function settings(repoGit: string): Promise<Settings> {
  const ran = await run(repoGit, ["config", "--null", "--get-regexp", "^(hook\\..*\\.event|remote\\..*\\.(mirror|push))$"]);
  // Exit 1 says that nothing is set.
  if (ran.code !== 0 && ran.code !== 1) return { hooks: null, why: `git couldn't read the repository's settings: ${ran.why}` };
  const hooks = new Set<string>();
  const pushes: string[] = [];
  let mirror = false;
  for (const entry of ran.stdout.split("\0")) {
    if (entry === "") continue;
    // A key with no value is printed with no newline, and git reads it as true.
    const cut = entry.indexOf("\n");
    const key = cut === -1 ? entry : entry.slice(0, cut);
    const value = cut === -1 ? null : entry.slice(cut + 1);
    if (key.startsWith("hook.")) hooks.add(key.slice("hook.".length, -".event".length));
    else if (key.endsWith(".push")) pushes.push(value ?? "");
    else if (value === null || !/^(?:false|no|off|0|)$/i.test(value)) mirror = true;
  }
  const alternates = await readFile(join(repoGit, "objects", "info", "alternates"), "utf8").catch(() => "");
  const borrows = alternates.split(/\r?\n/).some((line) => line.trim() !== "" && !line.startsWith("#"));
  const none = mirror ? "the repository has a mirror remote, and a push to it would publish the pins"
    : borrows ? "the repository borrows objects from another one, which can delete what a pin needs" : null;
  return { hooks: [...hooks], pushes, none };
}

/** Whether the source side of a push setting is a pattern that takes in `ref`, so that a plain `git push` would send it. */
function pushed(refspec: string, ref: string): boolean {
  const source = refspec.replace(/^\+/, "").split(":", 1)[0] ?? "";
  const star = source.indexOf("*");
  return star !== -1 && ref.length >= source.length - 1 && ref.startsWith(source.slice(0, star)) && ref.endsWith(source.slice(star + 1));
}

/**
 * Asks git about all of `shas` in one call. Only when that call finishes with a failure does it ask about each alone,
 * to find which it was. A call that doesn't finish answers for every commit not yet asked about, since the next call
 * would wait as long. Answers with each commit git failed on.
 */
async function singly(shas: readonly string[], ask: (some: readonly string[]) => Promise<Ran>): Promise<Map<string, Ran>> {
  const failed = new Map<string, Ran>();
  const batch = await ask(shas);
  if (batch.code === 0) return failed;
  if (batch.code === null || shas.length === 1) return new Map(shas.map((sha) => [sha, batch]));
  for (const [n, sha] of shas.entries()) {
    const one = await ask([sha]);
    if (one.code === 0) continue;
    for (const left of one.code === null ? shas.slice(n) : [sha]) failed.set(left, one);
    if (one.code === null) break;
  }
  return failed;
}

/** What became of a commit, and why when it isn't kept: in revdoc's words, and in git's where git said something of this commit. */
type Outcome = { readonly state: Exclude<PinState, "wanted">; readonly why: string; readonly git?: string };

/** Makes sure each of a review's commits has its ref, and says what became of each. Git only: the caller stores it. */
async function pin(repoGit: string, id: ReviewId, shas: readonly string[]): Promise<Map<string, Outcome>> {
  const out = new Map<string, Outcome>();
  const fail = (some: readonly string[], why: string, git?: string): Map<string, Outcome> => {
    for (const sha of some) out.set(sha, { state: "failed", why, git });
    return out;
  };
  /** Stores what a listing shows of each commit, and answers with those that have no ref. */
  const absent = (some: readonly string[], refs: ReadonlyMap<string, string>): string[] =>
    some.filter((sha) => {
      const at = refs.get(refOf(id, sha));
      if (at === sha) out.set(sha, { state: "held", why: "" });
      // It may be a history rewritten on purpose, so the ref stays as it is.
      else if (at !== undefined) out.set(sha, { state: "gone", why: "another tool has pointed the ref at something else" });
      return at === undefined;
    });

  const before = await list(repoGit, `refs/revdoc/${id}/`);
  if (before.refs === null) return fail(shas, before.why);
  const missing = absent(shas, before.refs);
  if (missing.length === 0) return out;

  const config = await settings(repoGit);
  if (config.hooks === null) return fail(missing, config.why);
  if (config.none !== null) return fail(missing, config.none);
  const { hooks, pushes } = config;
  const kept = missing.filter((sha) => {
    const by = pushes.find((refspec) => pushed(refspec, refOf(id, sha)));
    if (by !== undefined) fail([sha], `the push setting "${by}" takes in the pin, and a push would publish it`);
    return by === undefined;
  });
  if (kept.length === 0) return out;

  // Only git saying so is evidence that a commit is missing. Whatever else goes wrong here, the walk below finds.
  const types = await run(repoGit, ["cat-file", "--batch-check=%(objecttype)"], kept.map((sha) => `${sha}\n`).join(""));
  if (types.code === null) return fail(kept, "git couldn't look for the commits", types.why);
  const lost = new Set(types.stdout.split("\n").flatMap((line) => (line.endsWith(" missing") ? [line.slice(0, -" missing".length)] : [])));
  const there = kept.filter((sha) => !lost.has(sha));
  for (const sha of kept) if (lost.has(sha)) out.set(sha, { state: "gone", why: "the repository no longer has the commit" });
  if (there.length === 0) return out;

  // Git accepts a ref to a commit whose tree, parent or file it has deleted, and the user's own gc then fails on it.
  // The commit graph can answer for a parent that is no longer there, so the walk reads the objects themselves.
  const damaged = await singly(there, (some) =>
    run(repoGit, ["-c", "core.commitGraph=false", "rev-list", "--objects", "--quiet", "--stdin", "--exclude-promisor-objects", "--not", "--all"], some.map((sha) => `${sha}^{commit}\n`).join("")));
  for (const [sha, ran] of damaged) fail([sha], ran.code === null ? "git couldn't check the commit" : "the commit didn't pass git's check", ran.why);
  const whole = there.filter((sha) => !damaged.has(sha));
  if (whole.length === 0) return out;

  // `create` is refused when the ref exists, so a ref another tool wrote in the meantime is never moved.
  const refused = await singly(whole, (some) => run(repoGit, ["update-ref", "--no-deref", "--stdin"], some.map((sha) => `create ${refOf(id, sha)} ${sha}\n`).join(""), hooks));
  const after = await list(repoGit, `refs/revdoc/${id}/`);
  if (after.refs === null) return fail(whole, after.why);
  for (const sha of absent(whole, after.refs)) {
    const ran = refused.get(sha);
    if (ran === undefined) fail([sha], "the ref was gone again straight after git wrote it");
    else fail([sha], "git couldn't write the ref", ran.why);
  }
  return out;
}

const commits = (n: number): string => `${n} commit${n === 1 ? "" : "s"}`;

/** Keeps the commits a review was read at, with refs under `refs/revdoc/<review>/`. See docs/v2/sync-records.md. */
export class ReviewPins {
  readonly #ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn" | "found">;
  /** The last `release`, which the next waits for, so that two never delete the same refs at once. */
  #releasing: Promise<void> = Promise.resolve();

  constructor(ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn" | "found">) {
    this.#ctx = ctx;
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
      const out = await pin(repoGit, id, rows.map(([sha]) => sha));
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
    const byRepository = new Map<string, { review: ReviewId; shas: readonly string[] }[]>();
    for (const { review, repoGit, shas } of store.pins.releases()) byRepository.set(repoGit, [...(byRepository.get(repoGit) ?? []), { review, shas }]);
    for (const [repoGit, reviews] of byRepository) {
      const config = await settings(repoGit);
      // Deleting a ref that isn't there succeeds, so a review whose pins were never written is cleared too.
      const lines = reviews.flatMap(({ review, shas }) => shas.map((sha) => `delete ${refOf(review, sha)}\n`)).join("");
      const removed = config.hooks === null ? { code: null, why: config.why } : await run(repoGit, ["update-ref", "--no-deref", "--stdin"], lines, config.hooks);
      if (this.#ctx.closed) return;
      if (removed.code === 0) store.transaction(() => reviews.forEach(({ review }) => store.pins.released(review)));
      else this.#ctx.log(`pins in ${repoGit}: the pins of ${reviews.length} deleted review${reviews.length === 1 ? "" : "s"} weren't removed, and the next start tries again: ${removed.why}`);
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
        const listed = await list(repoGit, "refs/revdoc/");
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
