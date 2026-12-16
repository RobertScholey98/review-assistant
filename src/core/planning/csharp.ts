/**
 * What a C# or Razor file uses, as far as its text alone can say. `using` names a namespace and no file, so a use is a
 * type's name in code that can see the type's namespace. It is found by pattern: an extension method, a type only `var`
 * or a generated file mentions, and a namespace a project file imports are all missed.
 */
import { posix } from "node:path";

export const CSHARP = /\.(?:cs|razor|cshtml)$/i;
const RAZOR = /\.(?:razor|cshtml)$/i;
/** Files whose `using` lines hold for every file in their folder and below. */
const SHARED_USINGS = /(?:^|\/)(?:_Imports\.razor|_ViewImports\.cshtml|[^/]*Usings\.cs)$/;

const NOISE = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\$*"""[\s\S]*?(?:"""|$)|(?:\$@|@\$?)"(?:""|[^"])*"|\$?"(?:\\.|[^"\\\n])*"|'(?:\\.[^'\n]*|[^'\\\n])'/g;
const NAMESPACE = /\bnamespace\s+([\w.]+)/g;
const USING = /(?:^|;)[ \t]*(?:global[ \t]+)?using[ \t]+(static[ \t]+)?(?:[A-Za-z_]\w*[ \t]*=[ \t]*)?([A-Za-z_][\w.]*)[ \t]*(?=[;<])/gm;
const RAZOR_USING = /^[ \t]*@using[ \t]+(?:static[ \t]+)?([A-Za-z_][\w.]*)/gm;
const TYPE = /\b(?:class|interface|struct|enum|record(?:\s+(?:class|struct))?|delegate\s+[\w<>[\],.? ]{1,200}?)\s+([A-Z_]\w*)/g;
const NAME = /(?:([\w>\]?])(\s+))?(?<![\w.])([A-Z]\w*)(?=(\s*=(?![=>]))?)/g;
/** Words a type can follow. After any other word, or after a type's own `>`, `]` or `?`, a name is the one being declared. */
const BEFORE_TYPE = new Set("new return is as in out ref public private protected internal static readonly sealed abstract override virtual async await case throw typeof where params this partial extern unsafe volatile required const event operator implicit explicit else not and or when default model inject inherits implements attribute".split(" "));

export type CSharpFile = {
  readonly usings: ReadonlySet<string>;
  /** Types it declares, by name, with each namespace it declares one in. */
  readonly types: ReadonlyMap<string, ReadonlySet<string>>;
  readonly namespaces: ReadonlySet<string>;
  /** Names that stand where a type can. */
  readonly names: ReadonlySet<string>;
  /** Razor components it renders, by tag. */
  readonly tags: ReadonlySet<string>;
};

/** The parts of a Razor file that are C#: its directives and its `@code`. The rest is markup, where a word is only a word. */
function razorCode(text: string): string {
  const plain = text.replace(/@\*[\s\S]*?(?:\*@|$)|<!--[\s\S]*?(?:-->|$)/g, "");
  const directives = [...plain.matchAll(/^[ \t]*@((?:model|inject|inherits|implements|attribute)[ \t]+[^\n]+)/gm)].map((m) => m[1] ?? "");
  const block = /@(?:code|functions)\s*\{/.exec(plain);
  return [...directives, block === null ? "" : plain.slice(block.index + block[0].length)].join("\n");
}

export function readCSharp(path: string, text: string): CSharpFile {
  const razor = RAZOR.test(path);
  const code = (razor ? razorCode(text) : text).replace(NOISE, " ");
  const usings = new Set<string>();
  for (const [, isStatic, name = ""] of razor ? [] : code.matchAll(USING)) usings.add(name).add(isStatic ? name.replace(/\.\w+$/, "") : name);
  if (razor) for (const [, name = ""] of text.matchAll(RAZOR_USING)) usings.add(name);

  const spaces = [...code.matchAll(NAMESPACE)].map((m) => ({ at: m.index, name: m[1] ?? "" }));
  const types = new Map<string, Set<string>>();
  for (const found of code.matchAll(TYPE)) {
    const name = found[1] ?? "";
    (types.get(name) ?? types.set(name, new Set()).get(name)!).add(spaces.findLast((space) => space.at < found.index)?.name ?? "");
  }
  const names = new Set<string>();
  for (const found of code.matchAll(NAME)) {
    const [, before, gap, name = "", assigned] = found;
    if (assigned !== undefined) continue;
    if (before !== undefined && gap !== undefined) {
      const word = /\w/.test(before) ? (/\w+$/.exec(code.slice(Math.max(0, found.index - 40), found.index + 1))?.[0] ?? "") : before;
      // `Order Save(` on the next line of a statement is rare, and a line's first word is a type or a call.
      if (!gap.includes("\n") && !BEFORE_TYPE.has(word)) continue;
    }
    names.add(name);
  }
  const tags = new Set(razor ? [...text.matchAll(/<([A-Z]\w*)/g)].map((m) => m[1] ?? "") : []);
  return { usings, types, namespaces: new Set(spaces.map((space) => space.name)), names, tags };
}

const stem = (path: string): string => posix.basename(path).replace(/\..*$/, "");

/**
 * Files outside the change worth reading to know what the changed ones use: those named after a type that `least` of them
 * mention, and those whose `using` lines reach them. At most `max`, the most mentioned first.
 */
export function companions(texts: ReadonlyMap<string, string>, paths: Iterable<string>, least: number, max: number): string[] {
  const mentions = new Map<string, number>();
  for (const [path, text] of texts) {
    if (!CSHARP.test(path)) continue;
    const { names, tags, types } = readCSharp(path, text);
    for (const name of new Set([...names, ...tags])) if (!types.has(name)) mentions.set(name, (mentions.get(name) ?? 0) + 1);
  }
  if (mentions.size === 0) return [];
  const count = (path: string): number => (SHARED_USINGS.test(path) ? Infinity : (mentions.get(stem(path)) ?? 0));
  return [...paths]
    .filter((path) => CSHARP.test(path) && !texts.has(path) && count(path) >= least)
    .sort((a, b) => Number(count(b) > count(a)) - Number(count(b) < count(a)) || (a < b ? -1 : 1))
    .slice(0, max);
}

/**
 * Each file whose types other files use, with the files among `users` that use them. A name counts when one file alone
 * could be meant. A type declared in parts belongs to the part named after it.
 */
export function csharpUses(texts: ReadonlyMap<string, string>, users: ReadonlySet<string>): Map<string, Set<string>> {
  const files = new Map([...texts].filter(([path]) => CSHARP.test(path)).map(([path, text]) => [path, readCSharp(path, text)] as const));
  const declared = new Map<string, { readonly path: string; readonly spaces: ReadonlySet<string> }[]>();
  const add = (name: string, path: string, spaces: ReadonlySet<string>): void => {
    (declared.get(name) ?? declared.set(name, []).get(name)!).push({ path, spaces });
  };
  for (const [path, file] of files) for (const [name, spaces] of file.types) add(name, path, spaces);
  const components = new Map<string, string[]>();
  for (const path of files.keys()) if (path.endsWith(".razor")) (components.get(stem(path)) ?? components.set(stem(path), []).get(stem(path))!).push(path);
  const reaching = [...files].filter(([path]) => SHARED_USINGS.test(path)).map(([path, file]) => ({ folder: `${posix.dirname(path)}/`.replace(/^\.\/$/, ""), usings: file.usings }));

  const uses = new Map<string, Set<string>>();
  const use = (target: string, user: string): void => {
    if (target !== user) (uses.get(target) ?? uses.set(target, new Set()).get(target)!).add(user);
  };
  for (const path of users) {
    const file = files.get(path);
    if (file === undefined) continue;
    const seen = new Set(["", ...file.usings, ...reaching.filter((at) => path.startsWith(at.folder)).flatMap((at) => [...at.usings])]);
    for (const space of file.namespaces) for (let at = space; at !== ""; at = at.includes(".") ? at.slice(0, at.lastIndexOf(".")) : "") seen.add(at);
    for (const name of file.names) {
      if (file.types.has(name)) continue;
      const fits = [...(declared.get(name) ?? []), ...(declared.get(`${name}Attribute`) ?? [])].filter((each) => [...each.spaces].some((space) => seen.has(space)));
      const own = fits.length > 1 ? fits.filter((each) => stem(each.path) === name && new Set(fits.flatMap((fit) => [...fit.spaces])).size === 1) : fits;
      if (own.length === 1 && own[0] !== undefined) use(own[0].path, path);
    }
    for (const tag of file.tags) {
      const fits = components.get(tag) ?? [];
      if (fits.length === 1 && fits[0] !== undefined) use(fits[0], path);
    }
  }
  return uses;
}

const MEMBER = /\bpublic\s+(?:(?:static|virtual|override|abstract|sealed|async|readonly|new|partial|required|extern|const|event)\s+)*[A-Za-z_][\w.]*(?:<[^;{}()]*>)?[?[\],]*\s+([A-Z]\w*)\s*(?=[({;=]|<)/g;
/** The public names code elsewhere could rely on: types, and the members that say they are public. */
export function publicNames(path: string, text: string): Set<string> {
  const code = text.replace(NOISE, " ");
  return new Set([...readCSharp(path, text).types.keys(), ...[...code.matchAll(MEMBER)].map((m) => m[1] ?? "")]);
}
