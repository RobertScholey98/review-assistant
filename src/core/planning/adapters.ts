/**
 * Pull requests as GitHub's and Azure DevOps' own command line tools give them. The tools hold the sign-in, so this file
 * never sees a credential, and it only asks, for a repository a local remote already names. `read` is one `pr view` or
 * `pr show`, asked again for less when gh refuses a field. `context` is at most one further question to GitHub and three
 * to Azure, and loses only its own part when one of them fails.
 */
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";
import { fail, ok, type Result } from "../types";
import { inside } from "./repository";
import type { HostTool, PullRequestDetails, PullRequestLocator, RunHostTool, SourceAdapter, SourceCheck, SourceComment, SourceVerdict, ThreadState } from "./types";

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

type Help = { readonly name: string; readonly install: string; readonly signIn: string; /** What an exit code of this tool's own means. */ readonly codes: Readonly<Record<number, string>> };
type Unanswered = { readonly kind: "missing" } | { readonly kind: "timeout" } | { readonly kind: "not-json" } | { readonly kind: "refused"; readonly code: number | null };
type Asked = { readonly kind: "json"; readonly data: unknown } | Unanswered;

/** What the tool printed as JSON, or why there is none. Its own error text is left out, since it can repeat a header or a URL. */
async function ask(run: RunHostTool, tool: HostTool, args: readonly string[]): Promise<Asked> {
  const ran = await run(tool, args);
  if (ran.kind !== "ran") return ran;
  if (ran.code !== 0) return { kind: "refused", code: ran.code };
  try {
    return { kind: "json", data: JSON.parse(ran.stdout) as unknown };
  } catch {
    return { kind: "not-json" };
  }
}

function explain(asked: Unanswered, pr: PullRequestLocator, help: Help) {
  const local = "or check out the branch and compare it with its base instead";
  if (asked.kind === "missing") return fail("unavailable", `Reading this pull request needs ${help.name}, which isn't installed. ${help.install}, ${local}.`);
  if (asked.kind === "timeout") return fail("unavailable", `${help.name} didn't answer in time. Try again, ${local}.`);
  if (asked.kind === "not-json") return fail("unavailable", `${help.name} gave an answer that isn't JSON for pull request ${pr.number}. Update it and try again, ${local}.`);
  const known = asked.code === null ? undefined : help.codes[asked.code];
  return fail("unavailable", `${help.name} couldn't read pull request ${pr.number} of ${pr.repository}. ${known ?? `Run \`${help.signIn}\` in a terminal and check that your account can open it`}, ${local}.`);
}

/** The answer to a question that may go unanswered, or null. */
async function learn<T>(run: RunHostTool, tool: HostTool, args: readonly string[], shape: z.ZodType<T>): Promise<T | null> {
  const asked = await ask(run, tool, args);
  const parsed = asked.kind === "json" ? shape.safeParse(asked.data) : null;
  return parsed?.success === true ? parsed.data : null;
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
/** A link another service gave, or null when it isn't one a browser should open. */
const webUrl = (raw: string | null | undefined): string | null => (raw !== null && raw !== undefined && /^https?:\/\/[^\s\u0000-\u001f]+$/i.test(raw) ? raw : null);

const branchOf = (ref: string): string => ref.replace(/^refs\/heads\//, "");

// ---- GitHub ----

const GITHUB: Help = { name: "the GitHub CLI", install: "Install `gh` and run `gh auth login`", signIn: "gh auth status", codes: { 4: "No account is signed in. Run `gh auth login`" } };
const GITHUB_NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const GITHUB_FIELDS = "number,url,title,body,state,isDraft,author,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository";
const GITHUB_WORDS = "closingIssuesReferences,comments,reviews";
const GITHUB_EXTRAS = `statusCheckRollup,${GITHUB_WORDS}`;
/** `pr view` gives neither the comments left on lines nor what a linked issue says. Every value reaches it as a variable. */
const GITHUB_THREADS = 50;
const GITHUB_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
closingIssuesReferences(first:10){nodes{number title body url state}}
reviewThreads(last:${GITHUB_THREADS}){totalCount nodes{id isResolved isOutdated path line comments(first:20){totalCount nodes{author{login} body url createdAt}}}}}}}`;

const login = z.object({ login: z.string() }).nullish();
const words = z.array(z.object({ author: login, body: z.string().nullish(), url: z.string().nullish(), createdAt: z.string().nullish(), submittedAt: z.string().nullish(), isMinimized: z.boolean().nullish(), state: z.string().nullish(), commit: z.object({ oid: z.string() }).nullish() }));
type Words = z.infer<typeof words>;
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
  closingIssuesReferences: z.array(z.object({ number: z.number(), title: z.string().nullish(), url: z.string().nullish() })).nullish(),
  statusCheckRollup: z.array(z.record(z.string(), z.unknown())).nullish(),
  comments: words.nullish(),
  reviews: words.nullish(),
});
const githubContext = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        closingIssuesReferences: z.object({ nodes: z.array(z.object({ number: z.number(), title: z.string(), body: z.string().nullish(), url: z.string(), state: z.string().nullish() })) }).nullish(),
        reviewThreads: z.object({
          totalCount: z.number(),
          nodes: z.array(z.object({ id: z.string(), isResolved: z.boolean(), isOutdated: z.boolean().default(false), path: z.string(), line: z.number().nullish(), comments: z.object({ totalCount: z.number(), nodes: words }) })),
        }),
      }),
    }),
  }),
});

function githubCheck(raw: Record<string, unknown>): SourceCheck {
  const text = (key: string): string => (typeof raw[key] === "string" ? raw[key] : "");
  const said = text("conclusion") || text("state") || text("status");
  const state = said === "SUCCESS" ? "passed" : /^(?:FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE)$/.test(said) ? "failed" : /^(?:PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED)$/.test(said) ? "pending" : "other";
  const name = text("name") || text("context") || "unnamed check";
  const workflow = text("workflowName");
  return { name: workflow === "" || workflow === name ? name : `${workflow} / ${name}`, state, url: webUrl(text("detailsUrl") || text("targetUrl")) };
}
/** A check that was run again is listed once for each run, and only its last run says how it stands. */
function githubChecks(raw: readonly Record<string, unknown>[]): SourceCheck[] {
  const last = new Map<string, { readonly check: SourceCheck; readonly started: string }>();
  for (const each of raw) {
    const check = githubCheck(each);
    const started = typeof each.startedAt === "string" ? each.startedAt : "";
    const before = last.get(check.name);
    if (before === undefined || started >= before.started) last.set(check.name, { check, started });
  }
  return [...last.values()].map((each) => each.check);
}

/** Each reviewer's last decision. A comment leaves an earlier one standing, and a dismissal removes it. */
function githubVerdicts(reviews: Words, tip: string): SourceVerdict[] {
  const last = new Map<string, SourceVerdict>();
  for (const review of reviews) {
    const who = review.author?.login;
    if (who === undefined) continue;
    if (review.state === "DISMISSED") last.delete(who);
    if (review.state !== "APPROVED" && review.state !== "CHANGES_REQUESTED") continue;
    last.set(who, { who, verdict: review.state === "APPROVED" ? "approved" : "changes-requested", current: review.commit ? review.commit.oid === tip : null });
  }
  return [...last.values()];
}

const githubComments = (said: Words, author: string | null, rest: Partial<SourceComment> = {}): SourceComment[] =>
  said.flatMap((c) => (!c.body?.trim() ? [] : [{ who: c.author?.login ?? null, text: c.body, url: webUrl(c.url), time: c.createdAt ?? c.submittedAt ?? null, ...(author !== null && c.author?.login === author ? { byAuthor: true } : {}), ...(c.isMinimized === true ? { state: "resolved" as const } : {}), ...rest }]));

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
    const view = (fields: string) => ask(run, "gh", ["pr", "view", pr.url, "--json", fields]);
    let answer = await view(`${GITHUB_FIELDS},${GITHUB_EXTRAS}`);
    // A token that can't read checks, or an older gh without one of these fields, refuses the whole question. Being
    // signed out or too slow would only happen again.
    for (const fields of [`${GITHUB_FIELDS},${GITHUB_WORDS}`, GITHUB_FIELDS]) if (answer.kind === "refused" && GITHUB.codes[answer.code ?? 0] === undefined) answer = await view(fields);
    if (answer.kind !== "json") return explain(answer, pr, GITHUB);
    const parsed = githubShape.safeParse(answer.data);
    const named = parsed.success ? github.parse(parsed.data.url) : null;
    if (!parsed.success || named === null) return unreadable(pr);
    const d = parsed.data;
    const author = d.author?.login ?? null;
    const said = [...(d.reviews ?? []), ...(d.comments ?? [])];
    return ok({
      repository: named.repository,
      number: d.number,
      title: d.title,
      description: d.body ?? "",
      state: d.state === "OPEN" ? (d.isDraft ? "draft" : "open") : d.state === "MERGED" ? "merged" : "closed",
      author,
      base: { branch: d.baseRefName, sha: d.baseRefOid },
      tip: { branch: d.headRefName, sha: d.headRefOid },
      fork: d.isCrossRepository,
      linkedWork: (d.closingIssuesReferences ?? []).map((i) => ({ id: `#${i.number}`, title: i.title ?? null, url: webUrl(i.url) })),
      checks: d.statusCheckRollup ? githubChecks(d.statusCheckRollup) : null,
      conversations: !d.comments && !d.reviews ? null : githubComments(said, author),
      ...(d.reviews ? { verdicts: githubVerdicts(d.reviews, d.headRefOid) } : {}),
    });
  },
  async context(pr, details, run) {
    const [owner = "", name = ""] = pr.repository.split("/");
    const found = await learn(run, "gh", ["api", "graphql", "--hostname", "github.com", "-f", `query=${GITHUB_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr.number}`], githubContext);
    if (found === null) return { ...details, unread: [...(details.linkedWork.some((work) => work.title === null) ? ["linked issues' titles"] : []), ...(details.conversations === null ? [] : ["comments on lines"])] };
    const { reviewThreads, closingIssuesReferences } = found.data.repository.pullRequest;
    const onLines = reviewThreads.nodes.flatMap(({ id, isResolved, isOutdated, path, line, comments }) => {
      const state: ThreadState = isResolved ? "resolved" : isOutdated ? "outdated" : "open";
      return githubComments(comments.nodes, details.author, { threadId: id, state, at: { path, line: line ?? null } });
    });
    const more = reviewThreads.totalCount - reviewThreads.nodes.length + reviewThreads.nodes.reduce((n, thread) => n + Math.max(0, thread.comments.totalCount - thread.comments.nodes.length), 0);
    const issues = new Map(closingIssuesReferences?.nodes.map((issue) => [webUrl(issue.url), issue]));
    return {
      ...details,
      linkedWork: details.linkedWork.map((work) => {
        const issue = work.url === null ? undefined : issues.get(work.url);
        return issue === undefined ? work : { ...work, title: issue.title, state: issue.state?.toLowerCase() ?? null, description: issue.body ?? null };
      }),
      conversations: [...(details.conversations ?? []), ...onLines],
      ...(details.conversations === null ? { unread: ["comments outside its code"] } : {}),
      ...(more > 0 ? { moreComments: more } : {}),
    };
  },
  tipRefspec: (pr) => `pull/${pr.number}/head`,
};

// ---- Azure DevOps ----

const AZURE: Help = { name: "the Azure CLI", install: "Install `az` with its azure-devops extension and run `az login`", signIn: "az login", codes: { 2: "Its azure-devops extension may be missing. Run `az extension add --name azure-devops`" } };
const azureName = z.object({ id: z.string().nullish(), displayName: z.string() });
const ORGANIZATION = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const azureShape = z.object({
  pullRequestId: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  status: z.string(),
  isDraft: z.boolean().nullish(),
  createdBy: azureName.nullish(),
  reviewers: z.array(azureName.extend({ vote: z.number().nullish(), isContainer: z.boolean().nullish() })).nullish(),
  sourceRefName: z.string(),
  targetRefName: z.string(),
  lastMergeSourceCommit: z.object({ commitId: z.string() }).nullish(),
  lastMergeTargetCommit: z.object({ commitId: z.string() }).nullish(),
  repository: z.object({ id: z.string().nullish(), name: z.string(), project: z.object({ id: z.string().nullish(), name: z.string() }) }),
  forkSource: z.unknown().optional(),
  workItemRefs: z.array(z.object({ id: z.union([z.string(), z.number()]), url: z.string().nullish() })).nullish(),
});

/** A list as `az` prints it, or as Azure's own API wraps it. */
const listOf = <T extends z.ZodType>(each: T) => z.union([z.array(each), z.object({ value: z.array(each) }).transform((answer) => answer.value)]);

const azurePolicies = listOf(
  z.object({
    status: z.string().nullish(),
    configuration: z.object({
      isEnabled: z.boolean().nullish(),
      isDeleted: z.boolean().nullish(),
      type: z.object({ id: z.string(), displayName: z.string().nullish() }),
      settings: z.object({ displayName: z.string().nullish(), statusName: z.string().nullish() }).nullish(),
    }),
    context: z.object({ buildId: z.union([z.number(), z.string()]).nullish(), buildDefinitionName: z.string().nullish(), isExpired: z.boolean().nullish() }).nullish(),
  }),
);
/** The two kinds of policy something has to run for. The others count reviewers, comments and linked work, and none of those is a check. */
const AZURE_CHECKS = new Set(["0609b952-1397-4640-95ec-e00a01b2c241", "cbdc66da-9728-4af8-aada-9a5a32e4a226"]);

function azureChecks(policies: z.infer<typeof azurePolicies>, project: string): SourceCheck[] {
  return policies.flatMap(({ status, configuration: { isEnabled, isDeleted, type, settings }, context }) => {
    if (!AZURE_CHECKS.has(type.id.toLowerCase()) || isEnabled === false || isDeleted === true) return [];
    const name = settings?.displayName || context?.buildDefinitionName || settings?.statusName || type.displayName || "unnamed check";
    const expired = context?.isExpired === true && status === "approved";
    const state = expired ? "other" : status === "approved" ? "passed" : status === "rejected" || status === "broken" ? "failed" : status === "queued" || status === "running" ? "pending" : "other";
    const build = pullNumber(String(context?.buildId ?? ""));
    return [{ name: expired ? `${name} (expired)` : name, state, url: build === null ? null : `${project}/_build/results?buildId=${build}` }];
  });
}

const azureThreads = listOf(
  z.object({
    id: z.number(),
    status: z.string().nullish(),
    isDeleted: z.boolean().nullish(),
    threadContext: z.object({ filePath: z.string().nullish(), rightFileStart: z.object({ line: z.number() }).nullish(), leftFileStart: z.object({ line: z.number() }).nullish() }).nullish(),
    comments: z.array(z.object({ author: azureName.nullish(), content: z.string().nullish(), commentType: z.string().nullish(), publishedDate: z.string().nullish(), isDeleted: z.boolean().nullish() })).nullish(),
  }),
);
const AZURE_STATE: Readonly<Record<string, ThreadState>> = { active: "open", pending: "open", fixed: "resolved", closed: "resolved", wontFix: "wont-fix", byDesign: "by-design" };

function azureComments(threads: z.infer<typeof azureThreads>, pr: PullRequestLocator, author: string | undefined): SourceComment[] {
  return threads.flatMap(({ id, status, isDeleted, threadContext: at, comments }) => {
    const path = at?.filePath?.replace(/^\/+/, "");
    const state = AZURE_STATE[status ?? ""];
    // Azure writes its own events, such as a vote or a push, as comments of other types.
    const said = isDeleted === true ? [] : (comments ?? []).filter((c) => c.isDeleted !== true && (c.commentType ?? "text") === "text" && Boolean(c.content?.trim()));
    return said.map((c) => ({
      who: c.author?.displayName ?? null,
      text: c.content ?? "",
      url: `${pr.url}?discussionId=${id}`,
      time: c.publishedDate ?? null,
      threadId: String(id),
      ...(path ? { at: { path, line: at?.rightFileStart?.line ?? at?.leftFileStart?.line ?? null } } : {}),
      ...(state === undefined ? {} : { state }),
      ...(author !== undefined && c.author?.id === author ? { byAuthor: true } : {}),
    }));
  });
}

const azureWork = listOf(z.object({ id: z.union([z.number(), z.string()]), fields: z.record(z.string(), z.unknown()).nullish() }));
/** The text of a field Azure keeps as HTML. Only tags an editor writes are taken out, so `List<Order>` in plain text stays. */
function textOfHtml(html: string): string {
  const text = html
    .slice(0, 20_000)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/?(?:a|b|code|div|em|font|h[1-6]|i|img|ol|p|pre|span|strong|table|tbody|td|th|thead|tr|u|ul)\b[^>]*>/gi, "");
  const named: Readonly<Record<string, string>> = { "&nbsp;": " ", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
  return text.replace(/&(?:nbsp|lt|gt|quot|#39|amp);/g, (entity) => named[entity] ?? entity).replace(/\n{3,}/g, "\n\n").trim();
}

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
    const answer = await ask(run, "az", ["repos", "pr", "show", "--id", String(pr.number), "--organization", `https://dev.azure.com/${organization}`, "--detect", "false", "--output", "json"]);
    if (answer.kind !== "json") return explain(answer, pr, AZURE);
    const parsed = azureShape.safeParse(answer.data);
    if (!parsed.success) return unreadable(pr);
    const d = parsed.data;
    if (!d.lastMergeSourceCommit || !d.lastMergeTargetCommit) return fail("unavailable", `Azure DevOps hasn't worked out which commits pull request ${pr.number} of ${pr.repository} compares. Open it in a browser, wait for its merge check to finish and try again, or compare two local branches instead.`);
    const votes = (d.reviewers ?? []).flatMap((r): SourceVerdict[] => {
      const vote = r.vote ?? 0;
      // A group repeats the vote of whoever in it has voted.
      return vote === 0 || r.isContainer === true ? [] : [{ who: r.displayName, verdict: vote > 0 ? "approved" : vote <= -10 ? "changes-requested" : "waiting-for-author", current: null }];
    });
    const ids = { project: d.repository.project.id, repository: d.repository.id, author: d.createdBy?.id };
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
      linkedWork: (d.workItemRefs ?? []).filter((w) => pullNumber(String(w.id)) !== null).map((w) => ({ id: String(w.id), title: null, url: `https://dev.azure.com/${organization}/${encodeURIComponent(project)}/_workitems/edit/${encodeURIComponent(String(w.id))}` })),
      checks: null,
      conversations: null,
      ...(d.reviewers ? { verdicts: votes } : {}),
      ids: Object.fromEntries(Object.entries(ids).flatMap(([key, id]) => (id ? [[key, id] as const] : []))),
    };
    return ok(details);
  },
  async context(pr, details, run) {
    const [organization = "", project = "", name = ""] = pr.repository.split("/");
    const { ids = {} } = details;
    const common = ["--organization", `https://dev.azure.com/${organization}`, "--detect", "false", "--output", "json"];
    // `invoke` puts these in a URL as they are. An id is safe there, and a name may not be.
    const route = [`project=${ids.project ?? encodeURIComponent(project)}`, `repositoryId=${ids.repository ?? encodeURIComponent(name)}`, `pullRequestId=${pr.number}`];
    const [policies, threads, work] = await Promise.all([
      learn(run, "az", ["repos", "pr", "policy", "list", "--id", String(pr.number), ...common], azurePolicies),
      learn(run, "az", ["devops", "invoke", "--area", "git", "--resource", "pullRequestThreads", "--route-parameters", ...route, "--http-method", "GET", "--api-version", "7.1", ...common], azureThreads),
      details.linkedWork.length === 0 ? [] : learn(run, "az", ["repos", "pr", "work-item", "list", "--id", String(pr.number), ...common], azureWork),
    ]);
    const fields = new Map((work ?? []).map((item) => [String(item.id), item.fields ?? {}]));
    const linkedWork = details.linkedWork.map((item) => {
      const field = (key: string): string | null => {
        const value = fields.get(item.id)?.[key];
        return typeof value === "string" && value.trim() !== "" ? value : null;
      };
      const wanted = field("Microsoft.VSTS.Common.AcceptanceCriteria");
      const said = [field("System.Description") ?? field("Microsoft.VSTS.TCM.ReproSteps"), wanted === null ? null : `Acceptance criteria:\n${textOfHtml(wanted)}`].flatMap((part) => (part === null ? [] : [textOfHtml(part)]));
      return { ...item, title: field("System.Title"), kind: field("System.WorkItemType"), state: field("System.State"), description: said.length === 0 ? null : said.join("\n\n") };
    });
    return {
      ...details,
      linkedWork,
      checks: policies === null ? null : azureChecks(policies, `https://dev.azure.com/${organization}/${encodeURIComponent(project)}`),
      conversations: threads === null ? null : azureComments(threads, pr, ids.author),
      ...(linkedWork.some((item) => item.title === null) ? { unread: ["linked work items' titles"] } : {}),
    };
  },
  // Azure has no ref for a pull request's own tip, only for its test merge, so a fork's branch has to be fetched by hand.
  tipRefspec: (_pr, details) => (details.fork ? null : details.tip.branch),
};

export const ADAPTERS: readonly SourceAdapter[] = [github, azureDevOps];
