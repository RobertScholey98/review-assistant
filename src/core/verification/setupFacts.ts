/** What a repository's own files say of how it starts, read here so a model needn't hunt for it. Names and scripts only, and never an .env file. */
import { lstatSync, readdirSync, readFileSync, realpathSync, type Dirent } from "node:fs";
import { join, sep } from "node:path";
import { previewTarget } from "./projects";
import type { FolderFacts, PackageFacts, SetupFacts } from "./suggest";

const FILE_MAX_BYTES = 1024 * 1024;
const ENTRIES_MAX = 2000;
const FOLDERS_MAX = 30;
const FILES_MAX = 20;
const SCRIPTS_MAX = { root: 40, folder: 12 };
const WORKSPACES_MAX = 20;
const T3_MAX = 10;

const LOCKFILES = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "deno.lock",
  "Gemfile.lock", "poetry.lock", "uv.lock", "Pipfile.lock", "go.sum", "Cargo.lock", "composer.lock", "mix.lock",
]);
const CONFIGS = new Set([
  "angular.json", "nx.json", "turbo.json", "lerna.json", "rush.json", "deno.json", "deno.jsonc", "pnpm-workspace.yaml", "index.html",
  "Procfile", "Procfile.dev", "Dockerfile", "Makefile", "justfile", "Taskfile.yml", "Tiltfile",
  "manage.py", "app.py", "main.py", "wsgi.py", "pyproject.toml", "requirements.txt", "Pipfile",
  "Gemfile", "config.ru", "go.mod", "Cargo.toml", "composer.json", "artisan", "mix.exs", "pom.xml", "build.gradle", "build.gradle.kts",
  ".nvmrc", ".node-version", ".tool-versions", "mise.toml",
]);
const CONFIG = /^(?:vite|next|nuxt|astro|svelte|remix|react-router|angular|webpack|rspack|rsbuild|rollup|parcel|gatsby|gatsby-config|vue|craco|app|expo|snowpack|eleventy|\.eleventy|docusaurus|nodemon|ecosystem)(?:\.config)?\.(?:[cm]?[jt]s|json)$/;
const COMPOSE = /^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/;
const SKIPPED = new Set(["node_modules", "vendor", "dist", "build", "out", "target", "coverage", "tmp", "temp", "venv", "__pycache__"]);

const text = (value: unknown, max: number): string => typeof value === "string" ? value.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, max) : "";
const record = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

function entries(folder: string): Dirent[] {
  try { return readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).slice(0, ENTRIES_MAX); } catch { return []; }
}

/** A regular file of ordinary size, or null. A link could lead out of the repository. */
function contents(file: string): string | null {
  try {
    const info = lstatSync(file);
    return info.isFile() && info.size <= FILE_MAX_BYTES ? readFileSync(file, "utf8").replace(/^\uFEFF/, "") : null;
  } catch { return null; }
}

function json(file: string): Record<string, unknown> | null {
  const source = contents(file);
  if (source === null) return null;
  try { return record(JSON.parse(source)); } catch { return null; }
}

function packageFacts(manifest: Record<string, unknown>, max: number): PackageFacts {
  const name = text(manifest.name, 100);
  const packageManager = text(manifest.packageManager, 60);
  const scripts = Object.entries(record(manifest.scripts)).flatMap(([id, command]) => {
    const script = [text(id, 60), text(command, 300)] as const;
    return script[0] && script[1] ? [script] : [];
  });
  return {
    ...(name && { name }), ...(packageManager && { packageManager }),
    dependencies: Object.keys(record(manifest.dependencies)).length + Object.keys(record(manifest.devDependencies)).length,
    scripts: Object.fromEntries(scripts.slice(0, max)),
  };
}

const configs = (found: readonly Dirent[]) =>
  found.filter(e => e.isFile() && (CONFIGS.has(e.name) || CONFIG.test(e.name) || COMPOSE.test(e.name))).map(e => e.name).slice(0, FILES_MAX);

/** Whether a folder is really in the repository. A pattern can name a link that leads out of it. */
function inside(root: string, path: string): boolean {
  try { return (realpathSync(join(root, path)) + sep).startsWith(realpathSync(root) + sep); } catch { return false; }
}

function folderFacts(root: string, path: string): FolderFacts | null {
  if (!inside(root, path)) return null;
  const folder = join(root, path);
  const found = entries(folder);
  const files = configs(found);
  const manifest = found.some(e => e.isFile() && e.name === "package.json") ? json(join(folder, "package.json")) : null;
  return files.length || manifest ? { path: path.slice(0, 200), files, ...(manifest && { package: packageFacts(manifest, SCRIPTS_MAX.folder) }) } : null;
}

/** The patterns a workspace lists its packages with. pnpm keeps them in a small YAML list, of which only plain entries are read. */
function workspacesOf(root: string, manifest: Record<string, unknown> | null): string[] {
  const declared = manifest?.workspaces;
  const listed = Array.isArray(declared) ? declared : record(declared).packages;
  const rows: unknown[] = Array.isArray(listed) ? listed : [];
  let within = false;
  for (const line of contents(join(root, "pnpm-workspace.yaml"))?.split(/\r?\n/) ?? []) {
    if (/^\S/.test(line) && !line.startsWith("-")) within = /^packages\s*:/.test(line);
    const entry = within ? /^\s*-\s*["']?([^"'#]+?)["']?\s*(?:#.*)?$/.exec(line)?.[1] : undefined;
    if (entry) rows.push(entry);
  }
  return [...new Set(rows.map(r => text(r, 100)).filter(Boolean))].slice(0, WORKSPACES_MAX);
}

const visible = (found: readonly Dirent[]) => found.filter(e => e.isDirectory() && !e.name.startsWith(".") && !SKIPPED.has(e.name)).map(e => e.name);

/** The folders a pattern such as apps/* or packages/web names. Deeper patterns are only listed. */
function matched(root: string, pattern: string): string[] {
  const parts = pattern.replace(/^\.\//, "").replace(/\/$/, "").split("/");
  if (parts.length > 3 || parts.some((part, i) => part === "" || part.startsWith(".") || part.startsWith("!") || (part.includes("*") && (part !== "*" || i !== parts.length - 1)))) return [];
  if (parts.at(-1) !== "*") return [parts.join("/")];
  const parent = parts.slice(0, -1).join("/");
  if (!inside(root, parent)) return [];
  return visible(entries(join(root, parent))).map(name => parent ? parent + "/" + name : name);
}

function previewScripts(root: string): NonNullable<SetupFacts["t3"]> {
  const scripts = json(join(root, "t3.json"))?.scripts;
  return (Array.isArray(scripts) ? scripts : []).flatMap(row => {
    const script = record(row);
    const previewUrl = text(script.previewUrl, 300);
    const command = text(script.command, 300);
    return command && previewUrl && previewTarget(previewUrl) && !script.runOnSettle && !script.runOnWorktreeCreate ? [{ name: text(script.name, 100), command, previewUrl }] : [];
  }).slice(0, T3_MAX);
}

/** It reads only, and leaves out what it can't read. */
export function readSetupFacts(root: string): SetupFacts {
  const found = entries(root);
  const manifest = json(join(root, "package.json"));
  const workspaces = workspacesOf(root, manifest);
  const t3 = previewScripts(root);
  const paths = [...new Set([...workspaces.flatMap(pattern => matched(root, pattern)), ...visible(found)])].slice(0, 200);
  const folders: FolderFacts[] = [];
  for (const path of paths) {
    if (folders.length >= FOLDERS_MAX) break;
    const facts = folderFacts(root, path);
    if (facts) folders.push(facts);
  }
  return {
    lockfiles: found.filter(e => e.isFile() && LOCKFILES.has(e.name)).map(e => e.name),
    files: configs(found),
    ...(manifest && { package: packageFacts(manifest, SCRIPTS_MAX.root) }),
    ...(t3.length && { t3 }),
    ...(workspaces.length && { workspaces }),
    folders: folders.sort((a, b) => a.path < b.path ? -1 : 1),
  };
}
