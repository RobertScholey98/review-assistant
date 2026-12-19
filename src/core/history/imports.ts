/** What a source file imports and exports, as Babel parses it. Null when the file can't be parsed. */
import { parse, type ParserPlugin } from "@babel/parser";

/** A name as the target exports it, and as it is known to people reading this file. */
export type Name = readonly [imported: string, shown: string];
export type Use = {
  readonly specifier: string;
  /** Null when the whole module is used: a namespace, a side effect, `require` or `import()`. */
  readonly names: readonly Name[] | null;
  /** Erased at compile time, so it carries no run-time behaviour. */
  readonly type: boolean;
  readonly reexport: boolean;
};
/** A name this module passes on from another. `*` for `export * from`. A null `imported` is the whole module. */
export type Link = { readonly specifier: string; readonly exported: string; readonly imported: string | null };
export type Module = {
  readonly uses: readonly Use[];
  readonly links: readonly Link[];
  readonly values: ReadonlySet<string>;
  readonly types: ReadonlySet<string>;
  /** An import whose target is only known at run time. */
  readonly computed: boolean;
};

export const SOURCE = /\.(?:[mc]?[jt]sx?|vue|svelte)$/;

type Node = { readonly type: string; readonly [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const nodes = (value: unknown): Node[] => Array.isArray(value) ? value.filter(isNode) : [];
const nameOf = (value: unknown): string | null =>
  !isNode(value) ? null : value.type === "Identifier" ? String(value.name) : value.type === "StringLiteral" ? String(value.value) : null;
/** A literal string, including a template with nothing to fill in. */
function literal(value: unknown): string | null {
  if (!isNode(value)) return null;
  if (value.type === "StringLiteral") return String(value.value);
  if (value.type === "TSLiteralType") return literal(value.literal);
  if (value.type !== "TemplateLiteral" || nodes(value.expressions).length) return null;
  return (nodes(value.quasis)[0]?.value as { cooked?: string } | undefined)?.cooked ?? null;
}

export function sourcePlugins(path: string): ParserPlugin[] {
  if (/\.(?:tsx|vue|svelte)$/.test(path)) return ["typescript", "jsx", "decorators"];
  if (/ts$/.test(path)) return ["typescript", "decorators"];
  return ["flow", "jsx", "decorators"];
}

/** A component's code is in its script blocks. Its markup only uses what they import. */
function scripts(source: string): string {
  return [...source.matchAll(/<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>([^]*?)<\/script\s*>/gi)].map((m) => m[1]).join("\n;\n");
}

/** Each name a declaration binds, however deeply it is destructured. */
function bound(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  switch (pattern.type) {
    case "Identifier": return [String(pattern.name)];
    case "ObjectPattern": return nodes(pattern.properties).flatMap((p) => bound(p.type === "RestElement" ? p : p.value));
    case "ArrayPattern": return nodes(pattern.elements).flatMap(bound);
    case "AssignmentPattern": return bound(pattern.left);
    case "RestElement": return bound(pattern.argument);
    default: return [];
  }
}

const erased = (kind: unknown) => kind === "type" || kind === "typeof";
const TYPE_DECLARATION = /^(?:TSTypeAlias|TSInterface|TypeAlias|OpaqueType|Interface)/;

export function parseModule(path: string, source: string): Module | null {
  let body: Node[];
  try {
    const parsed = parse(/\.(?:vue|svelte)$/.test(path) ? scripts(source) : source, {
      sourceType: "unambiguous", plugins: sourcePlugins(path), errorRecovery: true, attachComment: false,
      allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowUndeclaredExports: true,
    });
    body = nodes(parsed.program.body);
  } catch {
    return null;
  }
  const uses: Use[] = [];
  const links: Link[] = [];
  const values = new Set<string>();
  const types = new Set<string>();
  /** What each top-level name was imported as, or whether it is only a type, for a later `export { name }`. */
  const imported = new Map<string, { readonly specifier: string; readonly name: string | null; readonly type: boolean }>();
  const localTypes = new Set<string>();
  const localValues = new Set<string>();
  const exported: { readonly local: string; readonly as: string; readonly type: boolean }[] = [];
  let computed = false;

  /** A mix of types and values counts by its values. Only a list made of nothing but types is erased. */
  function use(specifier: string, names: readonly { name: Name; type: boolean }[] | null, type: boolean, reexport: boolean) {
    const live = names?.filter((n) => !n.type);
    uses.push({
      specifier, reexport, type: type || (!!names?.length && !live?.length),
      names: names?.length ? (live?.length ? live : names).map((n) => n.name) : null,
    });
  }

  function declare(node: Node): void {
    const into = TYPE_DECLARATION.test(node.type) ? localTypes : localValues;
    if (node.type === "VariableDeclaration") for (const d of nodes(node.declarations)) for (const name of bound(d.id)) into.add(name);
    else { const name = nameOf(node.id); if (name !== null) into.add(name); }
  }

  for (const statement of body) {
    const specifier = literal(statement.source);
    const type = erased(statement.importKind ?? statement.exportKind);
    const specifiers = nodes(statement.specifiers);
    if (statement.type === "ImportDeclaration" && specifier !== null) {
      const named = specifiers.filter((s) => s.type !== "ImportNamespaceSpecifier").map((s) => {
        const local = nameOf(s.local) ?? "";
        const name = s.type === "ImportDefaultSpecifier" ? "default" : nameOf(s.imported) ?? local;
        return { name: [name, name === "default" ? local : name] as Name, local, type: type || erased(s.importKind) };
      });
      const whole = specifiers.find((s) => s.type === "ImportNamespaceSpecifier");
      use(specifier, whole ? null : named, type, false);
      for (const n of named) imported.set(n.local, { specifier, name: n.name[0], type: n.type });
      if (whole) imported.set(nameOf(whole.local) ?? "", { specifier, name: null, type });
    } else if (statement.type === "ExportAllDeclaration" && specifier !== null) {
      use(specifier, null, type, true);
      if (!type) links.push({ specifier, exported: "*", imported: null });
    } else if (statement.type === "ExportNamedDeclaration") {
      if (isNode(statement.declaration)) {
        const before = [localTypes.size, localValues.size];
        declare(statement.declaration);
        for (const name of [...localTypes].slice(before[0])) types.add(name);
        for (const name of [...localValues].slice(before[1])) values.add(name);
        // A name declared twice, as an overload or a merged namespace, is already in its set.
        const again = nameOf(statement.declaration.id);
        if (again !== null) (TYPE_DECLARATION.test(statement.declaration.type) ? types : values).add(again);
        continue;
      }
      const namespace = specifiers.find((s) => s.type === "ExportNamespaceSpecifier");
      const named = specifiers.filter((s) => s.type === "ExportSpecifier").map((s) => {
        const local = nameOf(s.local) ?? "";
        const as = nameOf(s.exported) ?? local;
        return { name: [local, as] as Name, type: type || erased(s.exportKind) };
      });
      if (specifier === null) {
        for (const n of named) exported.push({ local: n.name[0], as: n.name[1], type: n.type });
        continue;
      }
      use(specifier, namespace ? null : named, type, true);
      if (namespace) links.push({ specifier, exported: nameOf(namespace.exported) ?? "", imported: null });
      for (const n of named) {
        if (n.type) types.add(n.name[1]);
        else links.push({ specifier, exported: n.name[1], imported: n.name[0] });
      }
    } else if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (isNode(declaration) && declaration.type === "Identifier") exported.push({ local: String(declaration.name), as: "default", type: false });
      else (isNode(declaration) && TYPE_DECLARATION.test(declaration.type) ? types : values).add("default");
    } else declare(statement);
  }
  for (const e of exported) {
    const source = imported.get(e.local);
    if (e.type || source?.type || (localTypes.has(e.local) && !localValues.has(e.local))) types.add(e.as);
    else if (source) links.push({ specifier: source.specifier, exported: e.as, imported: source.name });
    else values.add(e.as);
  }

  // Everything else that names a module can sit at any depth.
  const called = (target: unknown) => {
    const specifier = literal(target);
    if (specifier === null) computed = true;
    else use(specifier, null, false, false);
  };
  const pending: unknown[] = [...body];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) { for (const child of node) pending.push(child); continue; }
    if (!isNode(node)) continue;
    if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      const callee = node.callee as Node;
      const target = nodes(node.arguments)[0];
      if (target && (callee.type === "Import" || nameOf(callee) === "require" ||
        (callee.type === "MemberExpression" && nameOf(callee.object) === "require" && nameOf(callee.property) === "resolve"))) called(target);
      // Vite expands import.meta.glob into imports that only exist once it has run.
      if (callee.type === "MemberExpression" && isNode(callee.object) && callee.object.type === "MetaProperty" && /^glob/.test(nameOf(callee.property) ?? "")) computed = true;
    } else if (node.type === "ImportExpression") called(node.source);
    else if (node.type === "TSImportType") {
      const specifier = literal(node.argument);
      if (specifier !== null) use(specifier, null, true, false);
    } else if (node.type === "TSExternalModuleReference") called(node.expression);
    for (const key in node) if (key !== "loc") pending.push(node[key]);
  }
  return { uses, links, values, types, computed };
}
