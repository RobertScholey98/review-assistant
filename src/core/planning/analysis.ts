/**
 * What the changed files say about the change before anyone has reviewed it: the code they share, an order to read them
 * in, and the questions git can raise and can't answer. Pure: it is given paths and text, and reads no repository.
 *
 * Imports are found by pattern in JavaScript, TypeScript, Vue, Svelte, Astro and Python. A file in any other language
 * still gets a chapter, from its path.
 */
import { posix } from "node:path";
import type { FileChange } from "../types";
import type { PlanChapter, PlanClaim, PlanFact, PlanQuestion, SharedDependency } from "./types";

const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const PYTHON = /\.py$/;
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|cs|fs|vb|php|scala|dart|c|cc|cpp|h|hpp|m|mm|ex|exs|razor|cshtml|xaml|sql)$/i;
const TEST = /(?:^|\/)(?:__tests__|tests?|specs?|e2e|[^/]+\.Tests?)\/|[._-](?:test|spec|e2e)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|Tests?\.(?:cs|java|kt|swift)$/;
const DOCS = /\.(?:mdx?|rst|adoc)$|(?:^|\/)docs?\//i;
const BUILD = /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|Dockerfile|Makefile|Gemfile(?:\.lock)?|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|requirements[^/]*\.txt|poetry\.lock|pyproject\.toml|azure-pipelines[^/]*\.ya?ml|\.(?:gitignore|gitattributes|npmrc|editorconfig|nvmrc))$|\.(?:config|rc)\.[^/]+$|(?:^|\/)tsconfig[^/]*\.json$|^\.(?:github|azuredevops|husky|circleci|vscode)\/|\.(?:csproj|sln|props|targets|gradle|lock)$/;

export const canImport = (path: string): boolean => SCRIPT.test(path) || PYTHON.test(path);

/** Code used by this many changed files is worth explaining once. */
const SHARED_BY = 3;
const SHARED_MAX = 12;
const CHAPTER_MAX = 40;
const QUESTIONS_MAX = 4;
const PATHS_SHOWN = 12;
const MOVES_MAX = 6;

type Kind = "code" | "tests" | "build" | "docs";
const kindOf = (path: string): Kind => (TEST.test(path) ? "tests" : BUILD.test(path) ? "build" : DOCS.test(path) ? "docs" : "code");

const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const withoutExt = (path: string): string => path.replace(/\.[^./]+$/, "");
/** What a file is called wherever it sits: its folder's name for an index file, and no test suffix. */
function stemOf(path: string): string {
  const name = posix.basename(path).replace(/^test_/, "").replace(/[._-](?:test|spec|e2e|stories|module)(?=\.)/, "");
  const stem = name.replace(/\..*$/, "");
  return /^(?:index|__init__|main|mod)$/.test(stem) ? posix.basename(posix.dirname(path)) : stem;
}
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const listed = (names: readonly string[], max = 3): string =>
  names.length > max ? `${names.slice(0, max).join(", ")} and ${names.length - max} more` : names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

function groupBy<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) (groups.get(key(value)) ?? groups.set(key(value), []).get(key(value))!).push(value);
  return groups;
}

// ---- imports ----

const SCRIPT_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;
const PYTHON_IMPORT = /^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import\b|import[ \t]+([\w.]+))/gm;

export function specifiers(path: string, text: string): string[] {
  const found = PYTHON.test(path) ? [...text.matchAll(PYTHON_IMPORT)].map((m) => m[1] ?? m[2] ?? "") : [...text.matchAll(SCRIPT_IMPORT)].map((m) => m[1] ?? "");
  return [...new Set(found)];
}

/** Finds the file a specifier names among the files a commit has. An alias counts only when one file fits it. */
export class Resolver {
  readonly #paths: ReadonlySet<string>;
  readonly #stems = new Map<string, string[]>();

  constructor(paths: Iterable<string>) {
    this.#paths = new Set(paths);
    for (const path of this.#paths) {
      if (!canImport(path)) continue;
      const full = withoutExt(path).replace(/\/(?:index|__init__)$/, "");
      const name = posix.basename(full);
      (this.#stems.get(name) ?? this.#stems.set(name, []).get(name)!).push(path);
    }
  }

  resolve(from: string, specifier: string): string | null {
    const clean = specifier.replace(/[?#].*$/, "") || specifier;
    if (PYTHON.test(from)) {
      const dots = /^\.*/.exec(clean)?.[0].length ?? 0;
      const rest = clean.slice(dots).replaceAll(".", "/");
      if (dots === 0) return rest.includes("/") ? this.#bySuffix(rest) : null;
      return this.#file(posix.join(posix.dirname(from), "../".repeat(dots - 1), rest));
    }
    if (clean.startsWith(".")) return this.#file(posix.join(posix.dirname(from), clean));
    // `@/a/b`, `~/a/b`, `#a/b` and `@app/a/b`: the first part stands for a folder only the build's config knows.
    const alias = /^(?:[@~#][^/]*)\/(.+)$/.exec(clean);
    const rest = alias?.[1] ?? clean;
    return rest.includes("/") || alias !== null ? this.#bySuffix(rest) : null;
  }

  #file(path: string): string | null {
    const bare = path.replace(/\/$/, "");
    if (this.#paths.has(bare)) return bare;
    const stem = /\.[cm]?jsx?$/.test(bare) ? withoutExt(bare) : bare;
    for (const base of [stem, `${bare}/index`, `${bare}/__init__`]) {
      for (const ext of ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "d.ts", "vue", "svelte", "astro", "py"]) if (this.#paths.has(`${base}.${ext}`)) return `${base}.${ext}`;
    }
    return null;
  }

  #bySuffix(rest: string): string | null {
    const wanted = (canImport(rest) ? withoutExt(rest) : rest).replace(/\/index$/, "");
    const fits = (this.#stems.get(posix.basename(wanted)) ?? []).filter((path) => {
      const full = withoutExt(path).replace(/\/(?:index|__init__)$/, "");
      return full === wanted || full.endsWith(`/${wanted}`);
    });
    return fits.length === 1 ? (fits[0] ?? null) : null;
  }
}

const EXPORTED = /\bexport\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_LIST = /\bexport\s+(?:type\s+)?\{([^}]*)\}/g;
function exportsOf(text: string): Set<string> {
  const names = new Set([...text.matchAll(EXPORTED)].map((m) => m[1] ?? ""));
  for (const [, body = ""] of text.matchAll(EXPORT_LIST)) for (const part of body.split(",")) names.add(part.trim().split(/\s+as\s+/).at(-1)?.replace(/^type\s+/, "") ?? "");
  names.delete("");
  return names;
}

// ---- the analysis ----

export type AnalysisInput = {
  readonly files: readonly FileChange[];
  readonly baseSha: string;
  readonly tipSha: string;
  /** Every path at each side, and the text of the changed files there that could be read. */
  readonly before: { readonly paths: Iterable<string>; readonly texts: ReadonlyMap<string, string> };
  readonly after: { readonly paths: Iterable<string>; readonly texts: ReadonlyMap<string, string> };
  readonly claims: readonly PlanClaim[];
};
export type Analysis = { readonly facts: readonly PlanFact[]; readonly shared: readonly SharedDependency[]; readonly chapters: readonly PlanChapter[]; readonly questions: readonly PlanQuestion[] };

/** Each file that changed code imports, with the changed files that import it. */
function importers(side: AnalysisInput["before"]): Map<string, Set<string>> {
  const resolver = new Resolver(side.paths);
  const found = new Map<string, Set<string>>();
  for (const [path, text] of side.texts) {
    if (!canImport(path)) continue;
    for (const specifier of specifiers(path, text)) {
      const target = resolver.resolve(path, specifier);
      if (target !== null && target !== path) (found.get(target) ?? found.set(target, new Set()).get(target)!).add(path);
    }
  }
  return found;
}

export function analyse(input: AnalysisInput): Analysis {
  const { files, claims } = input;
  const before = importers(input.before);
  const after = importers(input.after);
  const change = new Map(files.map((file) => [file.path, file]));
  /** A renamed consumer goes by its new path on both sides. */
  const now = new Map(files.flatMap((file) => (file.from === null ? [] : [[file.from, file.path] as const])));
  const users = (side: ReadonlyMap<string, ReadonlySet<string>>, path: string): string[] => [...new Set([...(side.get(path) ?? [])].map((p) => now.get(p) ?? p))].filter((p) => kindOf(p) === "code").sort(byPath);

  const shared: SharedDependency[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (kindOf(path) !== "code") continue;
    const file = change.get(path);
    const removed = file?.status === "deleted";
    const consumers = users(removed ? before : after, path);
    if (consumers.length < SHARED_BY) continue;
    shared.push({ path, state: removed ? "removed" : file === undefined ? "existing" : file.status === "added" ? "introduced" : "modified", consumers });
  }
  // What the change itself did comes before what it only relies on.
  shared.sort((a, b) => Number(a.state === "existing") - Number(b.state === "existing") || b.consumers.length - a.consumers.length || byPath(a.path, b.path));
  shared.splice(SHARED_MAX);

  const evidence = (sha: string, paths: readonly string[]): PlanFact["evidence"] => ({ sha, paths: paths.slice(0, PATHS_SHOWN), total: paths.length });
  const facts: PlanFact[] = [];
  const statuses = (["modified", "added", "deleted", "renamed"] as const).flatMap((status) => {
    const n = files.filter((file) => file.status === status).length;
    return n === 0 ? [] : [`${n} ${status}`];
  });
  facts.push({ id: "files", text: `${plural(files.length, "file")} ${files.length === 1 ? "changes" : "change"}: ${statuses.join(", ")}.`, evidence: evidence(input.tipSha, files.map((f) => f.path)) });
  for (const { path, state, consumers } of shared) {
    const said = { introduced: "is new here", modified: "changes here", existing: "doesn't change", removed: "is deleted" }[state];
    const text = state === "removed" ? `${path} ${said}. ${consumers.length} of the changed files imported it before.` : `${path} ${said}, and ${consumers.length} of the changed files import it.`;
    facts.push({ id: `shared:${path}`, text, evidence: evidence(state === "removed" ? input.baseSha : input.tipSha, consumers) });
  }
  /** Files that moved off something shared, which is what a migration looks like from outside. */
  const moves: PlanFact[] = [];
  for (const path of before.keys()) {
    const still = new Set(users(after, path));
    const left = users(before, path).filter((user) => !still.has(user) && input.after.texts.has(user));
    if (left.length < SHARED_BY || kindOf(path) !== "code") continue;
    const onto = shared.filter((dep) => dep.path !== path && dep.state !== "removed" && left.filter((user) => dep.consumers.includes(user) && !users(before, dep.path).includes(user)).length * 2 > left.length);
    moves.push({ id: `left:${path}`, text: `${plural(left.length, "changed file")} no longer ${left.length === 1 ? "imports" : "import"} ${path}${onto.length === 0 ? "" : `, and most now import ${listed(onto.map((dep) => dep.path))}`}.`, evidence: evidence(input.tipSha, left) });
  }
  facts.push(...moves.sort((a, b) => b.evidence.total - a.evidence.total).slice(0, MOVES_MAX));
  const tests = files.filter((file) => kindOf(file.path) === "tests" && file.status !== "deleted").map((file) => file.path);
  if (files.some((file) => kindOf(file.path) === "code")) {
    facts.push({ id: "tests", text: tests.length === 0 ? "No test file changes." : `${plural(tests.length, "test file")} ${tests.length === 1 ? "changes" : "change"}. Nothing here says they ran.`, evidence: evidence(input.tipSha, tests) });
  }
  const binary = files.filter((file) => file.binary).map((file) => file.path);
  if (binary.length > 0) facts.push({ id: "binary", text: `${plural(binary.length, "changed file")} ${binary.length === 1 ? "is" : "are"} binary, so no diff shows what changed.`, evidence: evidence(input.tipSha, binary) });

  return { facts, shared, chapters: chaptersOf(files, shared), questions: questionsOf(input, shared, before, after) };
}

// ---- questions ----

/** Whether someone's words name a file, by its path or by a name of its own that isn't an everyday word. */
const namedIn = (claims: readonly PlanClaim[], path: string): boolean => {
  const stem = stemOf(path);
  const distinct = stem.length >= 5 && /[A-Z0-9_-]/.test(stem.slice(1));
  return claims.some(({ text }) => text.includes(path) || (distinct && new RegExp(`(?<![\\w-])${stem.replace(/[$^*+?.()|[\]{}\\]/g, "\\$&")}(?![\\w-])`, "i").test(text)));
};

function questionsOf(input: AnalysisInput, shared: readonly SharedDependency[], before: ReadonlyMap<string, ReadonlySet<string>>, after: ReadonlyMap<string, ReadonlySet<string>>): PlanQuestion[] {
  const { files, claims } = input;
  const code = files.filter((file) => kindOf(file.path) === "code");
  const open = (paths: readonly string[]): string[] => paths.filter((path) => !namedIn(claims, path));
  const questions: PlanQuestion[] = [];
  const asked = new Set<string>();
  const ask = (question: PlanQuestion): void => {
    const key = question.paths.join("\0");
    if (asked.has(key)) return;
    asked.add(key);
    questions.push(question);
  };

  // A few files left out of a pattern their neighbours all follow.
  for (const dep of shared) {
    if (dep.state === "removed" || dep.consumers.length < 5) continue;
    const moved = dep.consumers.filter((path) => !before.get(dep.path)?.has(path)).length;
    if (dep.state === "existing" && moved * 2 < dep.consumers.length) continue;
    const root = commonFolder(dep.consumers);
    const shape = (path: string): string => `${path.split("/").length}|${posix.extname(path)}`;
    const shapes = new Set(dep.consumers.map(shape));
    const names = new Set(dep.consumers.map((path) => posix.basename(path)));
    const peers = code.filter((file) => file.path !== dep.path && file.status !== "deleted" && input.after.texts.has(file.path) && file.path.startsWith(root) && shapes.has(shape(file.path)) && (names.size > dep.consumers.length / 5 || names.has(posix.basename(file.path))));
    const without = peers.map((file) => file.path).filter((path) => !dep.consumers.includes(path) && !shared.some((other) => other.path === path));
    if (without.length === 0 || without.length > Math.max(3, peers.length / 10)) continue;
    const left = open(without);
    if (left.length === 0) continue;
    ask({
      id: `exception:${dep.path}`,
      text: `${listed(left)} ${left.length === 1 ? "doesn't" : "don't"} use ${dep.path}. Is that intended?`,
      why: `${dep.consumers.length} of ${peers.length} changed files like ${left.length === 1 ? "it" : "them"} import ${dep.path}.`,
      paths: left,
      options: ["Intended", "Missed", "Not sure"],
    });
  }

  // Names a shared file stops exporting.
  for (const dep of shared) {
    if (dep.state !== "modified") continue;
    const from = files.find((file) => file.path === dep.path)?.from ?? dep.path;
    const [old, current] = [input.before.texts.get(from), input.after.texts.get(dep.path)];
    // `export *` passes on names this can't see, so nothing is said of a file that has one.
    if (old === undefined || current === undefined || /\bexport\s*\*/.test(old + current)) continue;
    const gone = [...exportsOf(old)].filter((name) => !exportsOf(current).has(name) && !claims.some((claim) => claim.text.includes(name)));
    if (gone.length === 0) continue;
    ask({ id: `exports:${dep.path}`, text: `${dep.path} no longer exports ${listed(gone)}. Must anything outside this change still work with ${gone.length === 1 ? "it" : "them"}?`, why: `The names are there at ${input.baseSha.slice(0, 8)} and not at ${input.tipSha.slice(0, 8)}, and ${dep.consumers.length} changed files import this file.`, paths: [dep.path], options: ["Yes, keep old callers working", "No, every caller is updated", "Not sure"] });
  }

  // Code that went, with nothing of its name in its place.
  const kept = new Set(code.filter((file) => file.status !== "deleted").map((file) => stemOf(file.path).toLowerCase()));
  const replaced = new Set(shared.filter((dep) => dep.state === "removed").map((dep) => dep.path));
  const gone = open(code.filter((file) => file.status === "deleted" && CODE.test(file.path) && !replaced.has(file.path) && !kept.has(stemOf(file.path).toLowerCase())).map((file) => file.path));
  if (gone.length > 0) ask({ id: "removed", text: `${listed(gone)} ${gone.length === 1 ? "is" : "are"} deleted. Is ${gone.length === 1 ? "its" : "their"} behaviour meant to go?`, why: "No file of the same name is added or kept by this change.", paths: gone, options: ["Yes, it goes", "It moved elsewhere", "Not sure"] });

  // A file or two with no tie to the rest.
  const linked = new Set<string>();
  const changed = new Set(files.flatMap((file) => (file.from === null ? [file.path] : [file.path, file.from])));
  for (const side of [before, after]) for (const [target, users] of side) if (changed.has(target)) for (const user of users) linked.add(target).add(user);
  const usesShared = new Set(shared.flatMap((dep) => dep.consumers));
  const areas = groupBy(code, (file) => posix.dirname(file.path).split("/").slice(0, 2).join("/"));
  const apart = open([...areas.values()].filter((area) => area.length <= 2).flat().map((file) => file.path).filter((path) => canImport(path) && !linked.has(path) && !usesShared.has(path) && !gone.includes(path)));
  if (code.length >= 10 && apart.length > 0 && apart.length <= 3) ask({ id: "unrelated", text: `${listed(apart)} ${apart.length === 1 ? "has" : "have"} no link to the rest of the change. Does ${apart.length === 1 ? "it" : "each"} belong in this review?`, why: `No import joins ${apart.length === 1 ? "it" : "them"} to another changed file, and nothing written about the change names ${apart.length === 1 ? "it" : "them"}.`, paths: apart, options: ["Yes, it belongs", "No, it slipped in", "Not sure"] });

  return questions.slice(0, QUESTIONS_MAX);
}

// ---- chapters ----

/** The folder every path is under, ending in a slash, or empty for the root. */
function commonFolder(paths: readonly string[]): string {
  let folder = paths.length === 0 ? "" : `${posix.dirname(paths[0] ?? "")}/`;
  if (folder === "./") return "";
  for (const path of paths) while (folder !== "" && !path.startsWith(folder)) folder = folder.slice(0, folder.lastIndexOf("/", folder.length - 2) + 1);
  return folder;
}

/** A folder or a branch as a heading: `src/order-history/` reads "Order history". */
export function humanise(name: string): string {
  const said = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_.\s]+/g, " ").trim().toLowerCase();
  return said === "" ? "" : said[0]!.toUpperCase() + said.slice(1);
}
function folderTitle(folder: string): string {
  const parts = folder.split("/").filter((part) => part !== "");
  const name = parts.findLast((part) => !/^(?:src|lib|app|source|packages|apps)$/i.test(part)) ?? parts.at(-1);
  return name === undefined ? "The change" : humanise(name);
}

type Area = { readonly folder: string; readonly title: string; readonly files: readonly string[] };

/** Splits a folder's files by its own folders, then in path order, until each part can be read in a sitting. */
function areasOf(paths: readonly string[], top: boolean): Area[] {
  const folder = commonFolder(paths);
  if (paths.length <= (top ? 12 : CHAPTER_MAX)) return [{ folder, title: folderTitle(folder), files: paths }];
  const next = (path: string): string => (path.includes("/", folder.length) ? path.slice(folder.length, path.indexOf("/", folder.length)) : "");
  const groups = groupBy(paths, next);
  const own = [...groups].filter(([name, group]) => name !== "" && group.length >= (top ? 4 : 8));
  if (own.length === 0 && paths.length <= CHAPTER_MAX) return [{ folder, title: folderTitle(folder), files: paths }];
  const rest = paths.filter((path) => !own.some(([name]) => name === next(path)));
  const batches = Array.from({ length: Math.ceil(rest.length / CHAPTER_MAX) }, (_, i) => rest.slice(i * CHAPTER_MAX, (i + 1) * CHAPTER_MAX));
  return [
    ...own.flatMap(([, group]) => areasOf(group, false)),
    ...batches.map((files): Area => {
      const name = (path: string | undefined): string => (path === undefined ? "" : next(path) || withoutExt(path.slice(folder.length)));
      const title = folderTitle(folder);
      if (batches.length > 1) return { folder, title: `${title}: ${name(files[0])} to ${name(files.at(-1))}`, files };
      return { folder, title: own.length === 0 ? title : `Other changes in ${folder === "" ? "the repository" : folder}`, files };
    }),
  ];
}

function chaptersOf(files: readonly FileChange[], shared: readonly SharedDependency[]): PlanChapter[] {
  const paths = files.map((file) => file.path);
  const uses = (group: readonly string[]): string[] => {
    const inGroup = new Set(group);
    return shared.filter((dep) => !inGroup.has(dep.path) && dep.consumers.some((path) => inGroup.has(path))).map((dep) => dep.path);
  };
  // A change this small reads as one piece, and a heading over each file would only be in the way.
  if (paths.length <= 6) return [{ key: "all", kind: "area", title: folderTitle(commonFolder(paths)), why: "The change is small enough to read as one piece.", files: paths, uses: uses(paths) }];

  const of = (kind: Kind): string[] => paths.filter((path) => kindOf(path) === kind);
  const common = new Set(shared.filter((dep) => dep.state !== "existing").map((dep) => dep.path));
  const foundations = paths.filter((path) => common.has(path));
  const areas = areasOf(of("code").filter((path) => !common.has(path)), true).filter((area) => area.files.length > 0);

  // A test is read with the code it names. One that names none, or several, has a place of its own.
  const homes = [{ title: "shared", files: foundations }, ...areas].map((home) => ({ home, stems: new Set(home.files.map(stemOf)) }));
  const placed = new Map<(typeof homes)[number], string[]>();
  const loose: string[] = [];
  for (const test of of("tests")) {
    const fits = homes.filter(({ stems }) => stems.has(stemOf(test)));
    if (fits.length === 1 && fits[0] !== undefined) (placed.get(fits[0]) ?? placed.set(fits[0], []).get(fits[0])!).push(test);
    else loose.push(test);
  }
  const withTests = (at: number): string[] => {
    const home = homes[at];
    return home === undefined ? [] : [...home.home.files, ...(placed.get(home) ?? [])].sort(byPath);
  };

  const chapters: PlanChapter[] = [];
  const keys = new Set<string>();
  const add = (kind: PlanChapter["kind"], at: string, title: string, why: string, group: readonly string[]): void => {
    if (group.length === 0) return;
    let key = `${kind}:${at}`;
    for (let n = 2; keys.has(key); n += 1) key = `${kind}:${at}#${n}`;
    keys.add(key);
    // Two folders of the same name read apart only by where they are.
    const taken = chapters.some((chapter) => chapter.title === title);
    chapters.push({ key, kind, title: taken && at !== "" ? `${title} (${at})` : title, why, files: group, uses: uses(group) });
  };
  add("shared", "", "Shared code", "Other changed files import these, so reading them first explains the rest.", withTests(0));
  areas.forEach((area, i) => {
    const group = withTests(i + 1);
    const rests = uses(group);
    add("area", area.folder, area.title, `${plural(group.length, "file")}${area.folder === "" ? "" : ` under ${area.folder}`}${rests.length === 0 ? "" : `, resting on ${listed(rests)}`}.`, group);
  });
  add("tests", "", "Tests", "These tests don't belong to one area by name.", loose);
  add("build", "", "Build and tooling", "How the project is built and checked.", of("build"));
  add("docs", "", "Documentation", "What the project says about itself.", of("docs"));
  return chapters;
}
