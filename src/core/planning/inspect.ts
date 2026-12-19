/**
 * Inspects a comparison before a review of it exists. It reads the chosen repository and, for a pull request, asks the
 * provider's own tool. Nothing is fetched, checked out, written or published, and no model is called.
 */
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Git, type Repo, type Worktree } from "../git";
import { plainLines } from "../handoff";
import { fail, ok, REF_PATTERN, type Failure, type FileChange, type Result } from "../types";
import { ADAPTERS } from "./adapters";
import { analyse, canRead, goneFrom, humanise, leftBehind, listed, SHARED_BY, type AnalysisInput } from "./analysis";
import { companions } from "./csharp";
import { hostToolRunner } from "./hostTool";
import { GitReadError, PlanningGit, SHA, type CommitWords } from "./repository";
import type { Plan, PlanCheckout, PlanClaim, PlanInput, PlanNote, PlanOptions, PlanRef, PlanSource, PullRequestDetails, PullRequestLocator, SourceAdapter, SourceComment } from "./types";

const TITLE_MAX = 120;
/** Unchanged C# files read for the types they declare. */
const COMPANIONS_MAX = 300;
/** Unchanged files read for what they still use of something the change removed. With more to read, nothing is said of it. */
const OUTSIDE_MAX = 1500;
const COMMITS_READ = 200;
const COMMITS_QUOTED = 20;
const CLAIM_MAX = { description: 8000, commit: 600, conversation: 800, "linked-work": 2000 } as const;
const COMMENTS_QUOTED = 40;
/** A long thread is quoted as what it began with and how it ended. */
const THREAD_QUOTED = 5;

const git = new Git();
const read = new PlanningGit();

const short = (sha: string): string => sha.slice(0, 12);
const named = (name: string): string => JSON.stringify(name);
type Failed = { readonly ok: false; readonly error: Failure };

/** A name as part of a command the user can paste, or null when a shell would read more than a name in it. */
const pasteable = (name: string): string | null => (REF_PATTERN.test(name) ? name : null);

type Scope = {
  readonly path: string;
  readonly repo: Repo;
  readonly branches: ReadonlyMap<string, string>;
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
  readonly worktrees: readonly Worktree[];
};
type Sides = { readonly base: PlanRef; readonly tip: PlanRef; readonly source: PlanSource; readonly title: string | null; readonly claims: readonly PlanClaim[]; readonly notes: readonly PlanNote[] };

export async function inspectPlan(input: PlanInput, options: PlanOptions = {}): Promise<Result<Plan>> {
  try {
    const scope = await scopeOf(input.path);
    if (!scope.ok) return scope;
    const sides = input.url === undefined || input.url.trim() === "" ? await localSides(scope.data, input) : await pullRequestSides(scope.data, input, options);
    return sides.ok ? await planOf(scope.data, sides.data) : sides;
  } catch (e) {
    if (e instanceof GitReadError) return fail("git_unavailable", e.message);
    throw e;
  }
}

/** Inspects again and answers with the plan as it is now, or says the comparison moved since `token` was given out. */
export async function confirmPlan(input: PlanInput, token: string, options: PlanOptions = {}): Promise<Result<Plan>> {
  const plan = await inspectPlan(input, options);
  if (!plan.ok || plan.data.token === token) return plan;
  const [base, tip] = token.split(".");
  const moved = [base === plan.data.base.sha ? null : `the base is now ${short(plan.data.base.sha)}`, tip === plan.data.tip.sha ? null : `the tip is now ${short(plan.data.tip.sha)}`].filter((m) => m !== null);
  return fail("invalid_action", `The comparison changed since you planned it: ${moved.length === 0 ? "a branch moved or was renamed, or the pull request has another target" : moved.join(" and ")}. Inspect it again before you start the review.`);
}

// ---- where ----

async function scopeOf(raw: string): Promise<Result<Scope>> {
  const path = resolve(raw);
  if (raw.trim() === "" || !existsSync(path) || !statSync(path).isDirectory()) return fail("not_found", `There is no folder at ${named(raw)}. Choose a local checkout of the repository.`);
  const [repo, top] = [await git.repoOf(path), await read.topLevel(path)];
  if (repo === null) return fail("not_found", `${named(path)} is not inside a git repository.`);
  if (top === null) return fail("usage", `${named(path)} is a repository with no files checked out. Choose one of its worktrees.`);
  const [branches, remotes, worktrees] = await Promise.all([read.branches(path), read.remotes(path), git.worktrees(repo.root)]);
  return ok({ path: resolve(top), repo, branches, remotes, worktrees });
}

// ---- local refs ----

async function localSides(scope: Scope, input: PlanInput): Promise<Result<Sides>> {
  const tipName = input.tip?.trim() || (await read.currentBranch(scope.path));
  if (tipName === null) return fail("usage", "This checkout is on a detached HEAD. Choose a local branch to review, or give a commit's full id.");
  const baseName = input.base?.trim() || ["main", "master"].find((name) => scope.branches.has(name));
  if (baseName === undefined) return fail("usage", "This repository has no local main or master. Choose the branch this work merges into.");
  const base = await localRef(scope, baseName);
  if (!base.ok) return base;
  const tip = await localRef(scope, tipName);
  if (!tip.ok) return tip;
  return ok({ base: base.data, tip: tip.data, source: { kind: "local" }, title: null, claims: [], notes: tip.data.kind === "branch" ? [] : [{ code: "commit_comparison", text: `The tip is the commit ${short(tip.data.sha)}, so the review won't follow later commits.` }] });
}

/** A local branch, or a commit by its full id. Anything else names something that can move or differ from place to place. */
async function localRef(scope: Scope, name: string): Promise<Result<PlanRef>> {
  const { path, branches, remotes } = scope;
  if (SHA.test(name)) {
    return (await read.commit(path, name)) === name ? ok({ ref: name, sha: name, kind: "commit" }) : fail("not_found", `This clone doesn't have the commit ${short(name)}. Fetch the branch that holds it, then try again.`);
  }
  const sha = branches.get(name);
  if (sha !== undefined) return (await branchRef(scope, name, sha)) ?? fail("usage", `The branch name ${named(name)} also names a tag or holds characters Review Assistant can't follow. Use the commit's full id, ${sha}, or rename the branch.`);

  if (/^(?:[A-Z]+_)?HEAD$/i.test(name)) return fail("usage", `${named(name)} names a different commit in each checkout. Choose the branch by its name.`);
  const tracked = await read.commit(path, `refs/remotes/${name}`);
  const remote = remotes.find((r) => name.startsWith(`${r.name}/`));
  if (tracked !== null && remote !== undefined) {
    const branch = name.slice(remote.name.length + 1);
    if (branches.has(branch)) return fail("usage", `${named(name)} is your last fetch of a remote branch. Choose the local branch ${named(branch)}, or use the commit's full id, ${tracked}.`);
    return fail("usage", `${named(name)} is your last fetch of a remote branch, and has no local one. ${pasteable(branch) && pasteable(name) ? `Run \`git branch ${branch} ${name}\` and choose ${named(branch)}` : "Make a local branch of it"}, or use the commit's full id, ${tracked}.`);
  }
  const other = REF_PATTERN.test(name) ? await read.commit(path, name) : null;
  if (other !== null) return fail("usage", `${named(name)} isn't a local branch. Use the full id of the commit it names now, ${other}, or choose a branch.`);
  for (const r of remotes) {
    if ((await read.commit(path, `refs/remotes/${r.name}/${name}`)) !== null && pasteable(name) && pasteable(r.name)) return fail("not_found", `There is no local branch ${named(name)}. Your last fetch of ${r.name} has one: run \`git branch ${name} ${r.name}/${name}\`, then try again.`);
  }
  const from = remotes[0]?.name;
  return fail("not_found", `There is no local branch ${named(name)}.${from !== undefined && pasteable(from) && pasteable(name) ? ` If it is on ${from}, run \`git fetch ${from} ${name}:${name}\`, then try again.` : ""} Review Assistant fetches nothing by itself.`);
}

/** A local branch the app can follow by name, or null when the name would reach git as something else. */
async function branchRef(scope: Scope, name: string, sha: string): Promise<Result<PlanRef> | null> {
  // The app gives git the bare name later, and git takes a tag of that name first.
  return REF_PATTERN.test(name) && (await read.commit(scope.path, name)) === sha ? ok({ ref: name, sha, kind: "branch" }) : null;
}

// ---- pull requests ----

async function pullRequestSides(scope: Scope, input: PlanInput, options: PlanOptions): Promise<Result<Sides>> {
  if (input.base?.trim() || input.tip?.trim()) return fail("usage", "A pull request gives its own base and tip. Give its URL, or two refs, and not both.");
  const url = input.url ?? "";
  const found = (options.adapters ?? ADAPTERS).flatMap((adapter) => {
    const pr = adapter.parse(url);
    return pr === null ? [] : [{ adapter, pr }];
  })[0];
  if (found === undefined) return fail("usage", "Give the URL of a pull request on github.com, dev.azure.com or visualstudio.com, with no user name in it. For any other host, check out the branch and compare it with its base.");
  const { adapter, pr } = found;

  // The remotes are checked first, so a URL for some other repository never reaches a signed-in tool.
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const identities = scope.remotes.map((remote) => ({ name: remote.name, repository: adapter.repositoryOf(remote.url) }));
  const remote = identities.find((r) => r.repository !== null && same(r.repository, pr.repository));
  if (remote === undefined) {
    const known = identities.flatMap((r) => (r.repository === null ? [] : [`${r.name} is ${r.repository}`]));
    return fail("usage", `This checkout isn't a clone of ${pr.repository}${known.length === 0 ? ": none of its remotes names a repository there" : `: ${known.join(", ")}`}. Choose a local clone of ${pr.repository}.`);
  }
  const run = options.runTool ?? hostToolRunner([scope.repo.root, scope.repo.gitDir, scope.path, ...scope.worktrees.map((tree) => tree.path)], options.installs);
  const details = await adapter.read(pr, run);
  if (!details.ok) return details;
  const first = details.data;
  if (!same(first.repository, pr.repository) || first.number !== pr.number) return fail("unavailable", `The answer was for pull request ${first.number} of ${first.repository}, not ${pr.number} of ${pr.repository}. Check the URL.`);
  if (!SHA.test(first.base.sha) || !SHA.test(first.tip.sha)) return fail("unavailable", `The answer for pull request ${pr.number} gives no full commit ids, so the comparison can't be checked.`);

  const missing = await missingCommits(scope, adapter, pr, first, remote.name);
  if (missing !== null) return missing;
  // Only now is it worth asking the provider for more. Whatever comes back, the comparison is the one just checked.
  const more = (await adapter.context?.(pr, first, run)) ?? first;
  const d: PullRequestDetails = { ...more, repository: first.repository, number: first.number, base: first.base, tip: first.tip };
  const base = await followed(scope, [d.base.branch], d.base.sha);
  const tip = await followed(scope, [d.tip.branch, `pr-${pr.number}`, (await read.currentBranch(scope.path)) ?? ""], d.tip.sha);

  const notes: PlanNote[] = [];
  if (tip.kind === "commit") notes.push({ code: "commit_comparison", text: `No local branch is at the pull request's tip, so the review stays at commit ${short(tip.sha)} and won't follow later pushes.` });
  for (const side of [d.base, d.tip]) {
    const local = scope.branches.get(side.branch);
    if (local !== undefined && local !== side.sha) notes.push({ code: "local_branch_differs", text: `Your local ${named(side.branch)} is at ${short(local)}. The pull request has it at ${short(side.sha)}, which is what is compared.` });
  }
  if (d.state === "merged" || d.state === "closed") notes.push({ code: "pull_request_not_open", text: `The pull request is ${d.state}.` });
  const lacking = [...(d.unread ?? []), d.checks === null ? "checks" : null, d.conversations === null ? "conversations" : null].filter((part) => part !== null);
  if (lacking.length > 0) notes.push({ code: "source_incomplete", text: `The pull request's ${listed(lacking, lacking.length)} couldn't be read. Look at them on its page.` });
  const comments = d.conversations === null ? null : quotable(d.conversations);
  const said = comments === null ? null : comments.length + (d.moreComments ?? 0);
  const quoted = quotedComments(comments ?? []);
  if (said !== null && quoted.length < said) notes.push({ code: "source_incomplete", text: `${quoted.length} of the pull request's ${said} comments are quoted here, with its author's answers and open threads first. Read the rest on its page.` });

  const claims: PlanClaim[] = [
    ...claim("description", d.author, d.description, pr.url),
    ...d.linkedWork.flatMap((work) => (work.title === null ? [] : claim("linked-work", null, [`${work.id} ${work.title}${work.kind || work.state ? ` (${[work.kind, work.state].filter(Boolean).join(", ")})` : ""}`, work.description ?? ""].join("\n"), work.url))),
    ...quoted.flatMap((c) => claim("conversation", c.who, c.text, c.url).map((words) => ({ ...words, ...(c.at ? { at: c.at } : {}), ...(c.state ? { thread: c.state } : {}), ...(c.byAuthor ? { byAuthor: true } : {}) }))),
  ];
  return ok({
    base,
    tip,
    title: d.title,
    claims,
    notes,
    source: { kind: "pull-request", provider: pr.provider, url: pr.url, number: pr.number, repository: pr.repository, remote: remote.name, state: d.state, author: d.author, baseBranch: d.base.branch, tipBranch: d.tip.branch, fork: d.fork, linkedWork: d.linkedWork.map(({ description: _said, ...work }) => work), checks: d.checks, conversations: said, ...(d.verdicts === undefined || d.verdicts.length === 0 ? {} : { verdicts: d.verdicts }) },
  });
}

const quotable = (comments: readonly SourceComment[]): SourceComment[] => comments.filter((c) => visible(c.text).trim() !== "");

/**
 * The comments worth a plan's room when there are more than it takes. Threads are kept whole or cut in the middle, since
 * an answer says little without its question. A thread its author took part in, or one closed without a change, is where
 * a decision is explained, and an open one is still undecided. The rest are taken newest first, and all are given oldest
 * first.
 */
function quotedComments(comments: readonly SourceComment[]): SourceComment[] {
  const threads = new Map<string, SourceComment[]>();
  comments.forEach((comment, i) => {
    const key = comment.threadId === undefined ? `#${i}` : `t${comment.threadId}`;
    (threads.get(key) ?? threads.set(key, []).get(key)!).push(comment);
  });
  const began = (thread: readonly SourceComment[]): string => thread[0]?.time ?? "";
  const weight = (thread: readonly SourceComment[]): number => {
    const state = thread[0]?.state;
    return (thread.some((c) => c.byAuthor) ? 2 : 0) + (state === "wont-fix" || state === "by-design" || state === "open" ? 2 : state === "resolved" ? 0 : 1);
  };
  const ordered = [...threads.values()].sort((a, b) => (began(a) < began(b) ? -1 : began(a) > began(b) ? 1 : 0)).map((thread, at) => ({ thread, at }));
  const taken = new Set<number>();
  let room = COMMENTS_QUOTED;
  for (const { thread, at } of [...ordered].sort((a, b) => weight(b.thread) - weight(a.thread) || b.at - a.at)) {
    const size = Math.min(thread.length, THREAD_QUOTED);
    if (size > room) continue;
    room -= size;
    taken.add(at);
  }
  return ordered.flatMap(({ thread, at }) => (!taken.has(at) ? [] : thread.length <= THREAD_QUOTED ? thread : [thread[0]!, ...thread.slice(1 - THREAD_QUOTED)]));
}

/** What to fetch when this clone lacks either commit of the pull request, or null when it has both. */
async function missingCommits(scope: Scope, adapter: SourceAdapter, pr: PullRequestLocator, d: PullRequestDetails, remote: string): Promise<Failed | null> {
  const has = async (sha: string): Promise<boolean> => (await read.commit(scope.path, sha)) === sha;
  const [base, tip] = [await has(d.base.sha), await has(d.tip.sha)];
  if (base && tip) return null;
  const local = `pr-${pr.number}`;
  const source = tip ? null : adapter.tipRefspec(pr, d);
  const specs = [base ? null : d.base.branch, tip ? null : source === null ? "" : scope.branches.has(local) ? source : `${source}:${local}`].filter((spec) => spec !== null);
  const lacking = [base ? null : `the base ${short(d.base.sha)} on ${named(d.base.branch)}`, tip ? null : `the tip ${short(d.tip.sha)} on ${named(d.tip.branch)}`].filter((side) => side !== null);
  const runnable = pasteable(remote) !== null && specs.every((spec) => spec !== "" && spec.split(":").every((part) => pasteable(part) !== null));
  const known = scope.branches.get(d.tip.branch);
  return fail(
    "not_found",
    `This clone doesn't have ${lacking.join(" or ")}.${!tip && known !== undefined ? ` Your local ${named(d.tip.branch)} is at ${short(known)}.` : ""} ${runnable ? `Run \`git fetch ${remote} ${specs.join(" ")}\` in ${named(scope.path)}` : !tip && source === null && d.fork ? `The tip is in a fork, so fetch ${named(d.tip.branch)} from the fork itself` : "Fetch the pull request's branches"}, then try again. Review Assistant fetches nothing by itself.`,
  );
}

/** The first of `names` that is a local branch at exactly `sha`, or else the commit itself. */
async function followed(scope: Scope, names: readonly string[], sha: string): Promise<PlanRef> {
  for (const name of names) {
    const branch = scope.branches.get(name) === sha ? await branchRef(scope, name, sha) : null;
    if (branch?.ok === true) return branch.data;
  }
  return { ref: sha, sha, kind: "commit" };
}

/** Less the HTML comments a page hides, such as a template's hints. A reviewer reading that page never saw them. */
const visible = (raw: string): string => raw.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

function claim(from: PlanClaim["from"], who: string | null, raw: string, url: string | null): PlanClaim[] {
  const text = plainLines(from === "commit" ? raw : visible(raw)).join("\n");
  const max = CLAIM_MAX[from];
  return text === "" ? [] : [{ from, who, text: text.length > max ? text.slice(0, max).trimEnd() : text, url, truncated: text.length > max }];
}

// ---- the plan ----

async function planOf(scope: Scope, sides: Sides): Promise<Result<Plan>> {
  const { path, repo } = scope;
  const { base, tip } = sides;
  const mergeBase = await read.mergeBase(path, base.sha, tip.sha);
  if (mergeBase === null) return fail("git_unavailable", (await read.shallow(path)) ? "This clone is shallow and doesn't reach where the two sides part. Run `git fetch --unshallow`, then try again." : `${named(base.ref)} and ${named(tip.ref)} share no history.`);
  const files = await read.changes(path, mergeBase, tip.sha);
  if (files.length === 0) return fail("invalid_action", mergeBase === tip.sha ? `${named(base.ref)} already has everything on ${named(tip.ref)}, so there is nothing to review. Check that your work is committed and that the two sides are the right way round.` : `${named(tip.ref)} changes no file against ${named(base.ref)}, so there is nothing to review.`);

  const commits = await read.commits(path, mergeBase, tip.sha, COMMITS_READ);
  const claims = [...sides.claims, ...quotedCommits(commits).flatMap((c) => claim("commit", c.author, commitWords(c), null).map((words) => ({ ...words, sha: c.sha })))];
  const { analysis, unread } = await analysed(path, mergeBase, tip.sha, files, claims);

  const changed = new Set(files.flatMap((file) => (file.from === null ? [file.path] : [file.path, file.from])));
  const checkout = await checkoutAt(path, scope.worktrees, tip, changed);
  const holder = checkout.holdsTip ? null : scope.worktrees.find((tree) => holds(tree, tip) && existsSync(tree.path));
  const tipCheckout = checkout.holdsTip ? checkout : holder === undefined || holder === null ? null : await checkoutAt(holder.path, scope.worktrees, tip, changed);

  const notes = [...sides.notes];
  for (const at of tipCheckout === null || tipCheckout === checkout ? [checkout] : [checkout, tipCheckout]) if (!at.uncommitted.clean) notes.push({ code: "uncommitted", text: uncommittedText(at) });
  if (tipCheckout === null) notes.push({ code: "tip_not_checked_out", text: "No checkout has the tip out, so the writer gets a worktree of its own." });
  if (unread > 0) notes.push({ code: "partial_analysis", text: `${unread} of ${files.length} changed files ${unread === 1 ? "was" : "were"} too large or too many to read for what ${unread === 1 ? "it uses" : "they use"}, so shared code may be missing from the plan. Every changed file is still in a chapter.` });

  return ok({
    format: 1,
    token: tokenOf(repo, sides, mergeBase),
    title: titleOf(sides, commits),
    project: { name: repo.name, root: repo.root, path },
    base,
    tip,
    mergeBase,
    commits: await read.commitCount(path, mergeBase, tip.sha),
    totals: { files: files.length, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), binary: files.filter((f) => f.binary).length },
    files,
    checkout,
    tipCheckout,
    source: sides.source,
    ...analysis,
    claims,
    notes,
  });
}

/** Both commits in the open, so a refusal can say which one moved, then a hash over everything that makes the comparison. */
function tokenOf(repo: Repo, { base, tip, source }: Sides, mergeBase: string): string {
  const pr = source.kind === "local" ? null : [source.url, source.baseBranch, source.tipBranch];
  const hash = createHash("sha256").update(JSON.stringify([1, repo.gitDir, base.ref, base.kind, tip.ref, tip.kind, mergeBase, pr])).digest("hex");
  return `${base.sha}.${tip.sha}.${hash.slice(0, 32)}`;
}

function titleOf(sides: Sides, commits: readonly CommitWords[]): string {
  const { tip } = sides;
  const raw = sides.title ?? (tip.kind === "branch" ? humanise(tip.ref.split("/").at(-1) ?? "") : commits[0]?.subject) ?? "";
  const line = plainLines(raw).join(" ").trim() || `Review of ${tip.kind === "branch" ? tip.ref : short(tip.sha)}`;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

/** A commit's subject and body. Trailers name people and tools, and no reason. */
const reasonIn = ({ body }: CommitWords): string => body.split("\n").filter((line) => !/^[A-Z][A-Za-z-]+-[A-Za-z-]+: /.test(line)).join("\n").trim();
const commitWords = (commit: CommitWords): string => [commit.subject, reasonIn(commit)].filter((part) => part !== "").join("\n\n");
/** The newest commits, less the ones that only give a subject when others explain themselves. Newest first. */
function quotedCommits(commits: readonly CommitWords[]): readonly CommitWords[] {
  if (commits.length <= COMMITS_QUOTED) return commits;
  const taken = new Set([...commits.filter((c) => reasonIn(c) !== ""), ...commits].slice(0, COMMITS_QUOTED));
  for (const commit of commits) if (taken.size < COMMITS_QUOTED) taken.add(commit);
  return commits.filter((commit) => taken.has(commit));
}

async function analysed(path: string, from: string, to: string, files: readonly FileChange[], claims: readonly PlanClaim[]) {
  const [before, after] = await Promise.all([read.tree(path, from), read.tree(path, to)]);
  const blobs = (tree: ReadonlyMap<string, string>, names: readonly (string | null)[]) => names.flatMap((name) => (name === null || !canRead(name) || !tree.has(name) ? [] : [[name, tree.get(name)!] as const]));
  const old = blobs(before, files.map((file) => (file.status === "added" ? null : (file.from ?? file.path))));
  const current = blobs(after, files.map((file) => file.path));
  const { texts, partial } = await read.texts(path, [...current, ...old].map(([, blob]) => blob));
  const unread = new Set([...current, ...old].filter(([, blob]) => !texts.has(blob)).map(([name]) => name)).size;
  const textsOf = (side: typeof old) => new Map(side.flatMap(([name, blob]) => (texts.has(blob) ? [[name, texts.get(blob)!] as const] : [])));
  const side = async (tree: ReadonlyMap<string, string>, named_: typeof old) => {
    const paths = [...tree.keys()];
    const own = textsOf(named_);
    const near = companions(own, paths, SHARED_BY, COMPANIONS_MAX).map((name) => [name, tree.get(name)!] as const);
    const found = near.length === 0 ? new Map<string, string>() : (await read.texts(path, near.map(([, blob]) => blob))).texts;
    return { paths, texts: own, around: new Map(near.flatMap(([name, blob]) => (found.has(blob) ? [[name, found.get(blob)!] as const] : []))) };
  };
  const input: AnalysisInput = { files, baseSha: from, tipSha: to, claims, before: await side(before, old), after: await side(after, current), edits: await read.edits(path, from, to) };
  const { facts: [first, ...facts], ...analysis } = analyse(input);
  return { unread: partial ? unread : 0, analysis: { ...analysis, facts: [first!, ...(await stillUsed(path, after, input)), ...facts] } };
}

/** Where files the change leaves alone still use something it removed, which no diff shows. */
async function stillUsed(path: string, tree: ReadonlyMap<string, string>, input: AnalysisInput) {
  const { gone, words } = goneFrom(input);
  if (words.length === 0 || words.length > OUTSIDE_MAX) return [];
  const changed = new Set(input.files.map((file) => file.path));
  const near = (await read.holding(path, input.tipSha, words))?.filter((name) => canRead(name) && !changed.has(name) && tree.has(name)) ?? [];
  if (near.length === 0 || near.length > OUTSIDE_MAX) return [];
  const { texts } = await read.texts(path, near.map((name) => tree.get(name)!));
  return leftBehind(input, gone, new Map(near.flatMap((name) => (texts.has(tree.get(name)!) ? [[name, texts.get(tree.get(name)!)!] as const] : []))));
}

const holds = (at: { readonly branch: string | null; readonly head: string | null }, tip: PlanRef): boolean => (tip.kind === "branch" ? at.branch === tip.ref : at.head === tip.sha);
const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

async function checkoutAt(path: string, worktrees: readonly Worktree[], tip: PlanRef, changed: ReadonlySet<string>): Promise<PlanCheckout> {
  const tree = worktrees.find((w) => real(w.path) === real(path));
  const at = { branch: tree?.branch ?? null, head: tree?.head ?? null };
  const holdsTip = holds(at, tip);
  return { path, ...at, holdsTip, uncommitted: await read.uncommitted(path, holdsTip ? changed : new Set()) };
}

function uncommittedText({ path, holdsTip, uncommitted: u }: PlanCheckout): string {
  const parts = [u.staged > 0 ? `${u.staged} staged` : null, u.unstaged > 0 ? `${u.unstaged} unstaged` : null, u.conflicted > 0 ? `${u.conflicted} conflicted` : null, u.untracked > 0 ? `${u.untracked} untracked` : null].filter((p) => p !== null);
  const overlap = holdsTip && u.overlapping.length > 0 ? ` ${u.overlapping.length === 1 ? "One of them is" : `${u.overlapping.length} of them are`} also changed by the comparison, so the files on disk differ from what is reviewed.` : "";
  return `${named(path)} has uncommitted work (${parts.join(", ")}). The review leaves it out. Commit what it should include first.${overlap}`;
}
