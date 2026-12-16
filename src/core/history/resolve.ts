/** Which file of one commit an import names, as TypeScript and the common bundlers resolve it. */
import { posix } from "node:path";
import type { Module } from "./imports";
import { SOURCE } from "./imports";
import type { Sources } from "./sources";

/** Why a scan can't claim to be complete, in words the window can show. */
export const NOTES = {
  unreadable: "Some source files could not be read.",
  computed: "Some imports are only decided when the code runs.",
  missing: "Some local imports name files that aren’t in the repository.",
  alias: "Some path aliases could not be resolved.",
  workspace: "Some workspace packages could not be matched to their source.",
  limit: "The review is too large to check every import.",
} as const;
export type Note = keyof typeof NOTES;
/** A path of null with no note is a package from outside the repo. */
export type Resolved = { readonly path: string | null; readonly note?: Note };

const SUFFIXES = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts", ".vue", ".svelte", ".json", ".d.ts", ".d.mts", ".d.cts"];
/** TypeScript writes the extension its output will have. */
const COMPILED: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".d.ts"], ".jsx": [".tsx", ".d.ts"], ".mjs": [".mts", ".d.mts"], ".cjs": [".cts", ".d.cts"],
};
const MAX_PACKAGES = 400;

type Json = Readonly<Record<string, unknown>>;
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((s): s is string => typeof s === "string");

type Alias = { readonly pattern: string; readonly targets: readonly string[]; readonly dir: string };
type Config = { readonly aliases: readonly Alias[] | null; readonly base: string | null };
type Package = { readonly dir: string; readonly json: Json };

/** What a `*` stands for, or null when the text doesn't match. */
function star(pattern: string, text: string): string | null {
  const at = pattern.indexOf("*");
  if (at < 0) return pattern === text ? "" : null;
  const [head, tail] = [pattern.slice(0, at), pattern.slice(at + 1)];
  return text.length >= head.length + tail.length && text.startsWith(head) && text.endsWith(tail) ? text.slice(head.length, text.length - tail.length) : null;
}

/** An exact pattern wins, then the one with the longest text before its `*`. */
function best<T>(entries: readonly (readonly [string, T])[], text: string): { readonly value: T; readonly rest: string; readonly pattern: string } | null {
  const found = entries.flatMap(([pattern, value]) => {
    const rest = star(pattern, text);
    return rest === null ? [] : [{ pattern, value, rest, rank: pattern.includes("*") ? pattern.indexOf("*") : Infinity }];
  });
  return found.sort((a, b) => b.rank - a.rank)[0] ?? null;
}

export class Tree {
  readonly blobs: ReadonlyMap<string, string>;
  readonly #sources: Sources;
  readonly #configs = new Map<string, Promise<Config | null>>();
  readonly #answers = new Map<string, Promise<Resolved>>();
  #packages: Promise<ReadonlyMap<string, Package>> | null = null;
  constructor(blobs: ReadonlyMap<string, string>, sources: Sources) {
    this.blobs = blobs;
    this.#sources = sources;
  }

  /** Null for a file that isn't source or can't be read. */
  async module(path: string): Promise<Module | null> {
    const sha = this.blobs.get(path);
    return sha && SOURCE.test(path) ? this.#sources.module(path, sha) : null;
  }

  async #json(path: string): Promise<Json | null> {
    const sha = this.blobs.get(path);
    const value = sha ? await this.#sources.json(sha) : null;
    return isJson(value) ? value : null;
  }

  /** The file, then the file with an extension, then a folder's index. */
  file(path: string): string | null {
    const clean = posix.normalize(path).replace(/\/$/, "");
    if (clean.startsWith("../")) return null;
    // `.`, `..` and a trailing slash only ever name a folder.
    if (!/(?:^|\/)\.{0,2}$/.test(path) && clean !== ".") {
      if (this.blobs.has(clean)) return clean;
      for (const suffix of SUFFIXES) if (this.blobs.has(clean + suffix)) return clean + suffix;
      const extension = posix.extname(clean);
      for (const suffix of COMPILED[extension] ?? []) {
        const written = clean.slice(0, -extension.length) + suffix;
        if (this.blobs.has(written)) return written;
      }
    }
    const index = clean === "." ? "index" : clean + "/index";
    for (const suffix of SUFFIXES) if (this.blobs.has(index + suffix)) return index + suffix;
    return null;
  }

  resolve(from: string, specifier: string): Promise<Resolved> {
    const key = posix.dirname(from) + "\0" + specifier;
    let answer = this.#answers.get(key);
    if (!answer) this.#answers.set(key, answer = this.#find(posix.dirname(from), specifier));
    return answer;
  }

  async #find(dir: string, written: string): Promise<Resolved> {
    // Bundlers take a query such as ?raw. A leading # names a package import, so only a later one is a fragment.
    const specifier = written.replace(/(?<=.)[?#].*$/, "");
    if (/^\.\.?(?:\/|$)/.test(specifier)) {
      const path = this.file(dir + "/" + specifier);
      return path === null ? { path, note: "missing" } : { path };
    }
    if (/^(?:\/|[a-z][a-z\d+.-]+:)/i.test(specifier)) return { path: null };
    const config = await this.#config(dir);
    const alias = best((config?.aliases ?? []).map((a) => [a.pattern, a] as const), specifier);
    for (const target of alias?.value.targets ?? []) {
      const path = this.file(posix.join(alias!.value.dir, target.replace("*", () => alias!.rest)));
      if (path !== null) return { path };
    }
    if (config?.base != null) {
      const path = this.file(posix.join(config.base, specifier));
      if (path !== null) return { path };
    }
    if (specifier.startsWith("#")) {
      const own = await this.#nearest(dir);
      const found = own && isJson(own.json.imports) ? this.#entry(own, own.json.imports, specifier) : null;
      return found ?? { path: null, note: "alias" };
    }
    const name = /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? specifier;
    const local = (await this.#workspace()).get(name);
    if (local) return this.#package(local, specifier.slice(name.length));
    // A catch-all pattern also matches real packages. Anything narrower was meant for this repo.
    const meant = alias && !alias.pattern.startsWith("*");
    return { path: null, ...(meant || /^(?:[@~]\/|[~$])/.test(specifier) ? { note: "alias" as const } : {}) };
  }

  /** One target of an `exports` or `imports` map. Conditions that lead to different files can't be told apart here. */
  #entry(from: Package, map: Json, key: string): Resolved | null {
    const found = best(Object.entries(map), key);
    if (!found) return null;
    const leaves: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === "string") leaves.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (isJson(value)) Object.values(value).forEach(collect);
    };
    collect(found.value);
    const local = leaves.filter((leaf) => leaf.startsWith("./"));
    if (leaves.length && !local.length) return { path: null };
    const paths = new Set(local.flatMap((leaf) => this.file(posix.join(from.dir, leaf.replaceAll("*", () => found.rest))) ?? []));
    const code = [...paths].filter((path) => !/\.d\.[cm]?ts$/.test(path));
    const all = code.length ? code : [...paths];
    return { path: all[0] ?? null, ...(all.length === 1 ? {} : { note: "workspace" as const }) };
  }

  #package(local: Package, rest: string): Resolved {
    const { exports } = local.json;
    if (exports !== undefined && exports !== null) {
      const map = isJson(exports) && Object.keys(exports).some((k) => k.startsWith(".")) ? exports : { ".": exports };
      return this.#entry(local, map, "." + rest) ?? { path: null, note: "workspace" };
    }
    const entries = rest ? ["." + rest] : [...strings(local.json.module), ...strings(local.json.main), "./index"];
    for (const entry of entries) {
      const path = this.file(posix.join(local.dir, entry));
      if (path !== null) return { path };
    }
    return { path: null, note: "workspace" };
  }

  async #nearest(dir: string): Promise<Package | null> {
    for (let at = dir; ; at = posix.dirname(at)) {
      const json = await this.#json(posix.join(at, "package.json"));
      if (json) return { dir: at, json };
      if (at === ".") return null;
    }
  }

  /** Every package of the repo by its name. A single package can only import itself this way. */
  #workspace(): Promise<ReadonlyMap<string, Package>> {
    return this.#packages ??= (async () => {
      const paths = [...this.blobs.keys()].filter((p) => /(?:^|\/)package\.json$/.test(p) && !/(?:^|\/)node_modules\//.test(p))
        .sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1)).slice(0, MAX_PACKAGES);
      const found = new Map<string, Package>();
      for (const [i, json] of (await Promise.all(paths.map((path) => this.#json(path)))).entries()) {
        if (typeof json?.name === "string" && !found.has(json.name)) found.set(json.name, { dir: posix.dirname(paths[i]!), json });
      }
      return found;
    })();
  }

  /** The nearest tsconfig or jsconfig, as the editor would pick it. */
  #config(dir: string): Promise<Config | null> {
    let found = this.#configs.get(dir);
    if (!found) this.#configs.set(dir, found = (async () => {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const path = posix.join(dir, name);
        if (!this.blobs.has(path)) continue;
        const config = await this.#read(path, dir, new Set());
        if (config.aliases || config.base !== null) return config;
        // A solution file holds no options. Its projects do.
        const references = (await this.#json(path))?.references;
        for (const reference of Array.isArray(references) ? references.slice(0, 20) : []) {
          if (!isJson(reference) || typeof reference.path !== "string") continue;
          const at = posix.join(dir, reference.path);
          const project = this.blobs.has(at) ? at : posix.join(at, "tsconfig.json");
          const inner = await this.#read(project, posix.dirname(project), new Set());
          if (inner.aliases || inner.base !== null) return inner;
        }
        return config;
      }
      return dir === "." ? null : this.#config(posix.dirname(dir));
    })());
    return found;
  }

  async #read(path: string, root: string, seen: Set<string>): Promise<Config> {
    const json = seen.has(path) || seen.size > 12 ? null : await this.#json(path);
    seen.add(path);
    if (!json) return { aliases: null, base: null };
    const dir = posix.dirname(path);
    let base: string | null = null;
    let aliases: readonly Alias[] | null = null;
    for (const parent of strings(json.extends)) {
      if (!parent.startsWith(".")) continue; // A preset from a package holds no paths of this repo.
      const at = posix.join(dir, parent);
      const inherited = await this.#read(this.blobs.has(at) ? at : at + ".json", root, seen);
      base = inherited.base ?? base;
      aliases = inherited.aliases ?? aliases;
    }
    const options = isJson(json.compilerOptions) ? json.compilerOptions : {};
    const place = (value: string) => value.replace("${configDir}", root === "." ? "." : root);
    if (typeof options.baseUrl === "string") base = options.baseUrl.startsWith("${") ? place(options.baseUrl) : posix.join(dir, options.baseUrl);
    if (isJson(options.paths)) {
      const from = base ?? dir;
      aliases = Object.entries(options.paths).map(([pattern, targets]) => {
        const listed = strings(targets);
        return { pattern, targets: listed.map(place), dir: listed.some((t) => t.startsWith("${")) ? "." : from };
      });
    }
    return { aliases, base };
  }
}
