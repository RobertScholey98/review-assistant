/** Follow an explicit import into the review's immutable Git tree. No compiler, project plugins or checkout reads. */
import { parse } from "@babel/parser";
import type { Git } from "../git";
import { holdsKey, safeName, secretName } from "../learning/sourceRules";
import { sourcePlugins } from "./imports";
import { Tree } from "./resolve";
import { Sources } from "./sources";
import type { ImportIndex, ImportLocation, ImportName } from "./types";

const MAX_NAMES = 200;
const MAX_MODULES = 48;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_HOPS = 6;
const supported = (path: string) => /\.[cm]?[jt]sx?$/.test(path) && safeName(path) && !secretName(path);

type Binding = { name: string; from?: string } | { line: number };
type Name = { name: string } | { value: string };
const nameOf = (node: Name) => "name" in node ? node.name : node.value;

/** Null means a duplicate name, for example a TypeScript overload or merged declaration. */
function bind(map: Map<string, Binding | null>, name: string, target: Binding) {
  map.set(name, map.has(name) ? null : target);
}

function outline(path: string, source: string) {
  const imports: ImportName[] = [];
  const locals = new Map<string, Binding | null>();
  const exposed = new Map<string, Binding | null>();
  const stars: string[] = [];
  const body = parse(source, { sourceType: "unambiguous", plugins: sourcePlugins(path), attachComment: false }).program.body;
  for (const row of body) {
    if (row.type === "ImportDeclaration") {
      for (const part of row.specifiers) {
        const local = part.local.name;
        const imported = part.type === "ImportSpecifier" ? nameOf(part.imported)
          : part.type === "ImportDefaultSpecifier" ? "default" : "*";
        const from = row.source.value;
        imports.push({ local, imported, from, line: part.local.loc!.start.line });
        bind(locals, local, { name: imported, from });
      }
      continue;
    }
    if (row.type === "ExportAllDeclaration") {
      stars.push(row.source.value);
      continue;
    }
    if (row.type === "ExportDefaultDeclaration") {
      const value = row.declaration;
      if (value.type === "Identifier") bind(exposed, "default", { name: value.name });
      else bind(exposed, "default", { line: value.loc!.start.line });
    }
    const named = row.type === "ExportNamedDeclaration";
    if (named) {
      for (const part of row.specifiers) {
        if (part.type === "ExportSpecifier") {
          bind(exposed, nameOf(part.exported), { name: nameOf(part.local), from: row.source?.value });
        } else {
          exposed.set(nameOf(part.exported), null);
        }
      }
    }
    const decl = named || row.type === "ExportDefaultDeclaration" ? row.declaration : row;
    if (!decl) continue;
    const ids = decl.type === "VariableDeclaration" ? decl.declarations.map(d => d.id)
      : "id" in decl && decl.id ? [decl.id] : [];
    for (const id of ids) {
      if (id.type !== "Identifier") continue;
      bind(locals, id.name, { line: id.loc!.start.line });
      if (named) bind(exposed, id.name, { name: id.name });
    }
  }
  return { imports, locals, exposed, stars };
}

type Outline = ReturnType<typeof outline>;
const unknown = "No unique local declaration";
const outside = "Outside this project";
const unreadable = "Source unavailable";
const limit = "Import lookup limit reached";

export async function importIndex(git: Git, repo: string, revision: string, path: string): Promise<ImportIndex | null> {
  if (!supported(path)) return null;
  const { blobs, special } = await git.tree(repo, revision);
  const sources = new Sources(repo);
  const tree = new Tree(blobs, sources);
  const seen = new Map<string, Promise<Outline | null>>();
  let remaining = MAX_BYTES;
  let limited = false;
  function read(file: string): Promise<Outline | null> {
    const hit = seen.get(file);
    if (hit) return hit;
    const sha = blobs.get(file);
    if (!sha || special.has(file) || !supported(file)) return Promise.resolve(null);
    if (seen.size >= MAX_MODULES || remaining <= 0) {
      limited = true;
      return Promise.resolve(null);
    }
    const result = sources.text(sha).then(text => {
      if (text === null || holdsKey(Buffer.from(text))) return null;
      remaining -= Buffer.byteLength(text);
      if (remaining < 0) { limited = true; return null; }
      try { return outline(file, text); } catch { return null; }
    });
    seen.set(file, result);
    return result;
  }

  // Absent means the module has no such export. An unresolved competing star
  // must instead prevent a jump, even when its sibling has a matching name.
  type Match = ImportLocation | string | null;
  const start = await read(path);
  if (!start) return null;
  let budget = MAX_NAMES * (MAX_HOPS + 1);
  async function follow(from: string, specifier: string, name: string, via: string[]): Promise<Match> {
    if (name === "*" || !specifier || specifier.length > 900 || /[\u0000-\u001f\\]|(?<=.)[?#]/.test(specifier)) return unknown;
    if (via.length > MAX_HOPS || --budget < 0) { limited = true; return limit; }
    const resolved = await tree.resolve(from, specifier);
    const file = resolved.path;
    if (resolved.note) return unknown;
    if (!file) return outside;
    if (file === path || via.includes(file)) return unknown;
    const module = await read(file);
    if (!module) return limited ? limit : unreadable;
    let match = module.exposed.get(name);
    if (match === undefined) {
      if (name === "default" || !module.stars.length) return null;
      if (module.stars.length > MAX_MODULES) { limited = true; return limit; }
      const possible = await Promise.all(module.stars.map(next => follow(file, next, name, [...via, file])));
      const found = possible.filter(p => p !== null);
      return found.length > 1 ? unknown : found[0] ?? null;
    }
    if (match && "name" in match && !match.from) match = module.locals.get(match.name);
    if (!match) return unknown;
    if ("line" in match) return { path: file, line: match.line, via };
    return match.from ? follow(file, match.from, match.name, [...via, file]) : unknown;
  }

  const imports = await Promise.all(start.imports.slice(0, MAX_NAMES).map(async entry => {
    const found = await follow(path, entry.from, entry.imported, []);
    return typeof found === "string" || !found ? { ...entry, reason: found ?? unknown } : { ...entry, target: found };
  }));
  return { path, revision, imports, limited: limited || start.imports.length > MAX_NAMES };
}
