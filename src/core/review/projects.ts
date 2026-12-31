import type { AgentRuntime } from "../agentRuntime";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Project, ProjectInput } from "../verification/projects";
import { readSetupFacts } from "../verification/setupFacts";
import { SetupRuns } from "../verification/setupRuns";
import type { SetupRun } from "../verification/suggest";
import { checkoutOf } from "../coordination/checkout";
import type { ProjectRow } from "../store";
import { fail, ok, REF_PATTERN, type ProjectId, type RepoInfo, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewSettings } from "./settings";

export const TITLE_MAX = 200;
export const projectIdOf = (gitDir: string): ProjectId => {
  const norm = (process.platform === "win32" ? resolve(gitDir).toLowerCase() : resolve(gitDir)).replaceAll("\\", "/");
  return `p_${createHash("sha256").update(norm).digest("hex").slice(0, 12)}` as ProjectId;
};

// Linked worktrees share a Git directory. Replacing the repository at its old path must not inherit access.
function directoryIdentity(gitDir: string): string | null {
  try {
    const stat = statSync(gitDir, { bigint: true });
    return stat.isDirectory() ? [stat.dev, stat.ino, stat.birthtimeNs].join(":") : null;
  } catch {
    return null;
  }
}

export const newReviewId = (): ReviewId => {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  return `r_${[...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join("")}` as ReviewId;
};

/** Registers repositories, validates review inputs and manages setup suggestions. */
export class ReviewProjects {
  readonly #ctx: ReviewContext;
  readonly #settings: ReviewSettings;
  /** The runs that suggest how a project starts. They belong to no review. */
  readonly #setups: SetupRuns;

  constructor(ctx: ReviewContext, settings: ReviewSettings, bridge: AgentRuntime) {
    this.#ctx = ctx;
    this.#settings = settings;
    this.#setups = new SetupRuns({ bridge, closed: () => ctx.closed, track: work => ctx.track(work), now: () => ctx.now().getTime() });
  }

  writerAccess(project: ProjectRow): "ask" | "auto" | "write" {
    const saved = this.#ctx.store.writerTrust(project.id);
    if (saved === undefined) return "auto";
    if (!saved) return "ask";
    const current = directoryIdentity(project.repoGit);
    if (current && saved === "auto:" + current) return "auto";
    return saved === current ? "write" : "ask";
  }

  projects(): Result<Project[]> {
    return ok(this.#ctx.store.projects().map(project => ({
      id: project.id, name: project.name, path: project.repoPath,
      environment: this.#ctx.store.environment(project.id), writerAccess: this.writerAccess(project),
    })));
  }

  async saveProject({ id, path, environment, writerAccess }: ProjectInput): Promise<Result<Project>> {
    const repo = existsSync(path) ? await this.#ctx.git.repoOf(path) : null;
    if (!repo) return fail("not_found", "Choose a folder inside a Git repository.");
    const key = projectIdOf(repo.gitDir);
    if (id && key !== id) return fail("invalid_action", "The repository at this path has changed. Reopen Projects.");
    if (!id && this.#ctx.store.project(key)) return fail("invalid_action", "This repository is already in Projects. Select it to edit its setup.");
    const project = { id: key, name: repo.name, repoGit: repo.gitDir, repoPath: repo.root };
    const unattended = writerAccess === "write" || writerAccess === "auto";
    const trust = unattended ? directoryIdentity(repo.gitDir) : null;
    if (unattended && !trust) return fail("invalid_action", "Could not verify this Git directory. Check the project folder.");
    this.#ctx.store.transaction(() => {
      this.#ctx.store.upsertProject(project, this.#ctx.at());
      this.#ctx.store.setPref("environment:" + key, environment);
      if (writerAccess !== undefined) this.#ctx.store.setPref("writerTrust:" + key, writerAccess === "auto" ? "auto:" + trust : trust);
    });
    for (const review of this.#ctx.store.reviews()) if (review.projectId === key) this.#ctx.changed(review.id);
    return ok({ id: key, name: repo.name, path: repo.root, environment, writerAccess: this.writerAccess(project) });
  }

  /** Asks a model, read-only in the repository's checkout, how the project starts. Nothing is saved and nothing runs. */
  async suggestSetup(path: string): Promise<Result<SetupRun>> {
    const agent = await this.#settings.setupModel();
    if (!agent.ok) return agent;
    const repo = existsSync(path) ? await this.#ctx.git.repoOf(path) : null;
    if (!repo) return fail("not_found", "Choose a folder inside a Git repository.");
    // A bare repository has no files of its own, so one of its worktrees is read.
    const folder = await checkoutOf(path).catch(async () => {
      for (const tree of await this.#ctx.git.worktrees(repo.root)) {
        const found = await checkoutOf(tree.path).catch(() => null);
        if (found) return found;
      }
      return null;
    });
    if (!folder) return fail("not_found", "This repository has no checkout to read.");
    if (this.#ctx.closed) return fail("unavailable", "revdoc is closing.");
    return ok(this.#setups.start(folder, agent.data, () => readSetupFacts(folder)));
  }

  readSetup(key: string): Promise<Result<SetupRun>> {
    return this.#setups.read(key);
  }

  cancelSetup(key: string): Result<null> {
    this.#setups.cancel(key);
    return ok(null);
  }

  /** Whether a setup suggestion is still at work. Its run goes to the runtime directly, so no session shows it. */
  suggesting(): boolean {
    return this.#setups.active();
  }

  async repo(path: string): Promise<Result<RepoInfo>> {
    const info = existsSync(path) ? await this.#ctx.git.info(path) : null;
    if (!info) return fail("not_found", `${path} is not inside a git repository`);
    const project = this.#ctx.store.projects().find(p => p.repoPath === info.root);
    return ok(project ? { ...info, writerAccess: this.writerAccess(project) } : info);
  }

  /** The checks every new review passes: a repo, a title, and two refs git can resolve. */
  async prepare(input: { path: string; title: string; base: string; tip: string }, strict: boolean): Promise<Result<{ project: ProjectRow; title: string }>> {
    const title = input.title.trim();
    if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
    for (const ref of [input.base, input.tip]) {
      if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
    }
    const repo = existsSync(input.path) ? await this.#ctx.git.repoOf(input.path) : null;
    if (repo === null) return fail("not_found", `${input.path} is not inside a git repository`);
    if (strict) {
      const state = await this.#ctx.git.state(repo.root, input.base, input.tip);
      if (state.kind !== "ok") return fail("git_unavailable", state.reason);
    }
    const project: ProjectRow = { id: projectIdOf(repo.gitDir), repoGit: repo.gitDir, repoPath: repo.root, name: repo.name };
    this.#ctx.store.upsertProject(project, this.#ctx.at());
    return ok({ project, title });
  }

  close() {
    return this.#setups.close();
  }
}
