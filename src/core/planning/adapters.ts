/**
 * Pull requests as GitHub's and Azure DevOps' own command line tools give them. The tools hold the sign-in, so this file
 * never sees a credential, and it only asks: one `pr view` or `pr show`, for a repository a local remote already names.
 */
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";
import { fail, ok, type Result } from "../types";
import { inside } from "./repository";
import type { HostTool, PullRequestDetails, PullRequestLocator, RunHostTool, SourceAdapter, SourceCheck } from "./types";

// ---- the host's tools ----

const TOOL_TIMEOUT_MS = 45_000;

/**
 * Runs `gh` or `az` from where the user installed it. A copy inside a repository is never run, nor is one a relative
 * PATH entry would find, and the same folders are hidden from whatever the tool starts itself. It runs in the home
 * folder, so no file of the repository's configures it. An Azure CLI on Windows is a script, which needs a shell, so it
 * reads as missing there.
 */
export function hostToolRunner(repositories: readonly string[]): RunHostTool {
  const real = (path: string): string => {
    try {
      return realpathSync.native(path);
    } catch {
      return path;
    }
  };
  const avoid = repositories.map(real);
  const trusted = (path: string): boolean => isAbsolute(path) && !avoid.some((root) => inside(root, real(path)));
  return (tool, args) =>
    new Promise((done) => {
      const folders = (process.env.PATH ?? "").split(delimiter).filter((folder) => folder !== "" && trusted(folder));
      const file = folders.map((folder) => join(folder, process.platform === "win32" ? `${tool}.exe` : tool)).find((path) => existsSync(path) && trusted(path));
      if (file === undefined) return done({ kind: "missing" });
      // GH_REPO, GH_HOST and GH_DEBUG would change what is asked, where, or what is printed.
      const { GH_REPO: _repo, GH_HOST: _host, GH_DEBUG: _debug, ...inherited } = process.env;
      const env = {
        ...inherited,
        PATH: folders.join(delimiter),
        NO_COLOR: "1",
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
        AZURE_CORE_COLLECT_TELEMETRY: "no",
        AZURE_CORE_NO_COLOR: "yes",
        AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no",
      };
      const child = execFile(file, [...args], { cwd: homedir(), env, timeout: TOOL_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
        if (error === null) return done({ kind: "ran", code: 0, stdout });
        if (error.killed === true) return done({ kind: "timeout" });
        done(error.code === "ENOENT" ? { kind: "missing" } : { kind: "ran", code: typeof error.code === "number" ? error.code : null, stdout: "" });
      });
      child.stdin?.end();
    });
}

/** What the tool printed as JSON, or why there is none. Its own error text is left out, since it can repeat a header or a URL. */
async function ask(run: RunHostTool, tool: HostTool, args: readonly string[], pr: PullRequestLocator, help: { name: string; install: string; signIn: string }): Promise<Result<unknown>> {
  const ran = await run(tool, args);
  const local = "or check out the branch and compare it with its base instead";
  if (ran.kind === "missing") return fail("unavailable", `Reading this pull request needs ${help.name}, which isn't installed. ${help.install}, ${local}.`);
  if (ran.kind === "timeout") return fail("unavailable", `${help.name} didn't answer in time. Try again, ${local}.`);
  if (ran.code !== 0) return fail("unavailable", `${help.name} couldn't read pull request ${pr.number} of ${pr.repository}. Run \`${help.signIn}\` in a terminal and check that your account can open it, ${local}.`);
  try {
    return ok(JSON.parse(ran.stdout));
  } catch {
    return fail("unavailable", `${help.name} gave an answer that isn't JSON for pull request ${pr.number}. Update it and try again, ${local}.`);
  }
}

const unreadable = (pr: PullRequestLocator) => fail("unavailable", `The answer for pull request ${pr.number} of ${pr.repository} lacks its branches or its commits, so the comparison can't be checked. Compare two local branches instead.`);

// ---- URLs ----

/** An https URL with no credentials, port or odd path in it, as its host and decoded path segments. */
function httpsParts(raw: string): { host: string; parts: string[] } | null {
  let url: URL;
  let parts: string[];
  try {
    url = new URL(raw.trim());
    parts = url.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || parts.some((part) => /[\u0000-\u001f\u007f\\/]/.test(part) || part === "." || part === "..")) return null;
  return { host: url.hostname, parts };
}
/** `user@host:path`, or the same as an ssh:// URL. A host alias from ssh's own config reads as another host. */
function sshParts(raw: string): { host: string; parts: string[] } | null {
  const found = /^(?:ssh:\/\/)?(?:[^@/\s]+@)([^:/\s]+)(?::\d+(?=\/))?[:/]+(.+)$/.exec(raw.trim());
  return found === null ? null : { host: (found[1] ?? "").toLowerCase(), parts: (found[2] ?? "").split("/").filter((part) => part !== "").map(safeDecode) };
}
function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
const pullNumber = (raw: string | undefined): number | null => (raw !== undefined && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null);
const hasUser = (raw: string): boolean => /^https:\/\/[^/]*@/i.test(raw.trim());
const withoutGit = (name: string): string => name.replace(/\.git$/i, "");
const branchOf = (ref: string): string => ref.replace(/^refs\/heads\//, "");

// ---- GitHub ----

const GITHUB = { name: "the GitHub CLI", install: "Install `gh` and run `gh auth login`", signIn: "gh auth status" };
const GITHUB_NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const GITHUB_FIELDS = "number,url,title,body,state,isDraft,author,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository";
const GITHUB_EXTRAS = "closingIssuesReferences,statusCheckRollup,comments,reviews";

const login = z.object({ login: z.string() }).nullish();
const words = z.array(z.object({ author: login, body: z.string().default(""), url: z.string().optional() }));
const githubShape = z.object({
  number: z.number(),
  url: z.string(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean().default(false),
  author: login,
  baseRefName: z.string(),
  baseRefOid: z.string(),
  headRefName: z.string(),
  headRefOid: z.string(),
  isCrossRepository: z.boolean().default(false),
  closingIssuesReferences: z.array(z.object({ number: z.number(), title: z.string().optional(), url: z.string().optional() })).nullish(),
  statusCheckRollup: z.array(z.record(z.string(), z.unknown())).nullish(),
  comments: words.optional(),
  reviews: words.optional(),
});

function githubCheck(raw: Record<string, unknown>): SourceCheck {
  const text = (key: string): string => (typeof raw[key] === "string" ? raw[key] : "");
  const said = text("conclusion") || text("state") || text("status");
  const state = said === "SUCCESS" ? "passed" : /^(?:FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE)$/.test(said) ? "failed" : /^(?:PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED)$/.test(said) ? "pending" : "other";
  return { name: text("name") || text("context") || "unnamed check", state, url: text("detailsUrl") || text("targetUrl") || null };
}

export const github: SourceAdapter = {
  provider: "github",
  parse(url) {
    const at = httpsParts(url);
    if (at === null || hasUser(url) || !/^(?:www\.)?github\.com$/.test(at.host)) return null;
    const [owner = "", name = "", kind, n] = at.parts;
    const number = pullNumber(n);
    if (kind !== "pull" || number === null || !GITHUB_NAME.test(owner) || !GITHUB_NAME.test(name)) return null;
    return { provider: "github", url: `https://github.com/${owner}/${name}/pull/${number}`, repository: `${owner}/${name}`, number };
  },
  repositoryOf(remote) {
    const at = httpsParts(remote) ?? sshParts(remote);
    if (at === null || !/^(?:www\.|ssh\.)?github\.com$/.test(at.host) || at.parts.length !== 2) return null;
    return `${at.parts[0]}/${withoutGit(at.parts[1] ?? "")}`;
  },
  async read(pr, run) {
    const view = (fields: string) => ask(run, "gh", ["pr", "view", pr.url, "--json", fields], pr, GITHUB);
    let answer = await view(`${GITHUB_FIELDS},${GITHUB_EXTRAS}`);
    // A token that can't read checks, or an older gh without one of these fields, refuses the whole question.
    if (!answer.ok) answer = await view(GITHUB_FIELDS);
    if (!answer.ok) return answer;
    const parsed = githubShape.safeParse(answer.data);
    const named = parsed.success ? github.parse(parsed.data.url) : null;
    if (!parsed.success || named === null) return unreadable(pr);
    const d = parsed.data;
    const said = d.comments === undefined && d.reviews === undefined ? null : [...(d.reviews ?? []), ...(d.comments ?? [])];
    return ok({
      repository: named.repository,
      number: d.number,
      title: d.title,
      description: d.body ?? "",
      state: d.state === "OPEN" ? (d.isDraft ? "draft" : "open") : d.state === "MERGED" ? "merged" : "closed",
      author: d.author?.login ?? null,
      base: { branch: d.baseRefName, sha: d.baseRefOid },
      tip: { branch: d.headRefName, sha: d.headRefOid },
      fork: d.isCrossRepository,
      linkedWork: (d.closingIssuesReferences ?? []).map((i) => ({ id: `#${i.number}`, title: i.title ?? null, url: i.url ?? null })),
      checks: d.statusCheckRollup === undefined || d.statusCheckRollup === null ? null : d.statusCheckRollup.map(githubCheck),
      conversations: said === null ? null : said.filter((c) => c.body.trim() !== "").map((c) => ({ who: c.author?.login ?? null, text: c.body, url: c.url ?? null })),
    });
  },
  tipRefspec: (pr) => `pull/${pr.number}/head`,
};

// ---- Azure DevOps ----

const AZURE = { name: "the Azure CLI", install: "Install `az` with its azure-devops extension and run `az login`", signIn: "az login" };
const ORGANIZATION = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const azureShape = z.object({
  pullRequestId: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  status: z.string(),
  isDraft: z.boolean().nullish(),
  createdBy: z.object({ displayName: z.string() }).nullish(),
  sourceRefName: z.string(),
  targetRefName: z.string(),
  lastMergeSourceCommit: z.object({ commitId: z.string() }),
  lastMergeTargetCommit: z.object({ commitId: z.string() }),
  repository: z.object({ name: z.string(), project: z.object({ name: z.string() }) }),
  forkSource: z.unknown().optional(),
  workItemRefs: z.array(z.object({ id: z.union([z.string(), z.number()]), url: z.string().nullish() })).nullish(),
});

/** `organization/project/repository`, from the path of either kind of host. `_git` right after the organization is the project's own repository. */
function azureRepository(host: string, parts: readonly string[]): { repository: string; organization: string; rest: readonly string[] } | null {
  const legacy = /^([^.]+)\.visualstudio\.com$/.exec(host)?.[1];
  const path = legacy === undefined ? parts : [legacy, ...parts.filter((part, i) => i > 0 || part.toLowerCase() !== "defaultcollection")];
  if (legacy === undefined && host !== "dev.azure.com") return null;
  const at = path.indexOf("_git");
  const [organization = "", project] = path;
  const name = path[at + 1];
  if ((at !== 1 && at !== 2) || name === undefined || !ORGANIZATION.test(organization)) return null;
  return { organization, repository: `${organization}/${at === 1 ? name : project}/${name}`, rest: path.slice(at + 2) };
}

export const azureDevOps: SourceAdapter = {
  provider: "azure-devops",
  parse(url) {
    const at = httpsParts(url);
    const found = at === null || hasUser(url) ? null : azureRepository(at.host, at.parts);
    const number = pullNumber(found?.rest[1]);
    if (found === null || found.rest[0]?.toLowerCase() !== "pullrequest" || number === null) return null;
    const [, project = "", name = ""] = found.repository.split("/");
    return { provider: "azure-devops", url: `https://dev.azure.com/${found.organization}/${encodeURIComponent(project)}/_git/${encodeURIComponent(name)}/pullrequest/${number}`, repository: found.repository, number };
  },
  repositoryOf(remote) {
    const https = httpsParts(remote);
    if (https !== null) {
      const found = azureRepository(https.host, https.parts);
      return found === null || found.rest.length > 0 ? null : found.repository;
    }
    const ssh = sshParts(remote);
    if (ssh === null || !/^(?:ssh\.dev\.azure|vs-ssh\.visualstudio)\.com$/.test(ssh.host) || ssh.parts.length !== 4 || ssh.parts[0] !== "v3") return null;
    return ssh.parts.slice(1).join("/");
  },
  async read(pr, run) {
    const [organization = "", project = ""] = pr.repository.split("/");
    // `--detect false` keeps az from reading the organization, or anything else, out of a repository's config.
    const answer = await ask(run, "az", ["repos", "pr", "show", "--id", String(pr.number), "--organization", `https://dev.azure.com/${organization}`, "--detect", "false", "--output", "json"], pr, AZURE);
    if (!answer.ok) return answer;
    const parsed = azureShape.safeParse(answer.data);
    if (!parsed.success) return unreadable(pr);
    const d = parsed.data;
    const details: PullRequestDetails = {
      // Azure numbers pull requests across an organization, so the answer says which repository this one is in.
      repository: `${organization}/${d.repository.project.name}/${d.repository.name}`,
      number: d.pullRequestId,
      title: d.title,
      description: d.description ?? "",
      state: d.status === "completed" ? "merged" : d.status === "abandoned" ? "closed" : d.isDraft === true ? "draft" : "open",
      author: d.createdBy?.displayName ?? null,
      base: { branch: branchOf(d.targetRefName), sha: d.lastMergeTargetCommit.commitId },
      tip: { branch: branchOf(d.sourceRefName), sha: d.lastMergeSourceCommit.commitId },
      fork: d.forkSource !== undefined && d.forkSource !== null,
      linkedWork: (d.workItemRefs ?? []).map((w) => ({ id: String(w.id), title: null, url: `https://dev.azure.com/${organization}/${encodeURIComponent(project)}/_workitems/edit/${encodeURIComponent(String(w.id))}` })),
      checks: null,
      conversations: null,
    };
    return ok(details);
  },
  // Azure has no ref for a pull request's own tip, only for its test merge, so a fork's branch has to be fetched by hand.
  tipRefspec: (_pr, details) => (details.fork ? null : details.tip.branch),
};

export const ADAPTERS: readonly SourceAdapter[] = [github, azureDevOps];
