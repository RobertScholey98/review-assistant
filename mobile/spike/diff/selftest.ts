/**
 * A check that the highlighter gives the same output on every JavaScript engine. Node runs it through
 * scripts/check-spike-syntax.mjs and the app runs it under Hermes; the two lists of digests must be equal. A grammar
 * that leans on a regular expression feature Hermes lacks shows up here as a different digest or as a failure.
 * This module imports nothing from React Native.
 */
import { common } from "lowlight";
import { diffRows, type DiffFixture } from "./rows.ts";
import { diffTokens, syntax } from "./syntax.ts";

/**
 * One passage for every grammar. No grammar reads all of it as its own language, and that does not matter: each one
 * still runs its keyword tables and regular expressions over strings, comments, numbers, a regular expression, a
 * template string and text outside ASCII.
 */
export const SAMPLE = [
  "#!/usr/bin/env node",
  // The text outside ASCII is written as escapes, so the passage cannot depend on how a tool reads this file.
  "// Line comment: na\u00efve caf\u00e9, \u65e5\u672c\u8a9e, \ud83d\ude80 beyond the basic plane, and a tab\there.",
  "/* A block comment",
  "   over two lines */",
  "import { readFile } from 'node:fs/promises';",
  "export default async function main(argv: string[] = []): Promise<number> {",
  "  const count = 0x1F + 42 - 3.14e-2 + 1_000n;",
  '  let name = "double \\"quoted\\" string" + \'single\';',
  "  const pattern = /^(?:[a-z]+|\\d{2,})\\/(?<rest>.*?)$/giu;",
  "  const text = `template ${name.toUpperCase()} and ${count + 1}",
  "  second line of the template`;",
  "  if (!pattern.test(text) && argv.length >= 2) return null ?? undefined;",
  "  for (const [key, value] of Object.entries({ a: true, b: false })) console.log(key, value);",
  "  class Point<T> extends Base implements Shape { #x = 1; static of(): Point<number> { return new Point(); } }",
  "  return await readFile(argv[0]!, 'utf8').then((s) => s.length);",
  "}",
  "# A hash comment, as in Python, Ruby, YAML and shell",
  "def greet(name: str = 'world') -> None:",
  '    print(f"Hello, {name}!")  # trailing',
  "SELECT id, name FROM users WHERE age >= 21 AND name LIKE 'A%'; -- SQL comment",
  '<div class="box" data-id=\'7\'><!-- markup --><a href="https://example.com/?q=1&amp;r=2">link</a></div>',
  ".box > a:hover { color: #ff00aa; margin: 0 auto 1.5em; }",
  '{ "key": [1, 2.5, true, null, "v\u00e4rde"] }',
  "## Heading with *emphasis*, `code` and a [link](https://example.com)",
  "fn main() { let v: Vec<u8> = vec![1, 2, 3]; println!(\"{:?}\", v); }",
  "key: value # yaml",
  "@decorator(option = 1)",
  "$variable = <<<EOT",
  "heredoc \u00fc",
  "EOT;",
  "",
].join("\n");
const SAMPLE_LINES = SAMPLE.split("\n");

/** How many of each change's rows are tokenised. Enough to cross several hunks without making the payload large. */
export const CHANGE_ROWS = 300;

/** FNV-1a over the string's UTF-16 code units, as eight hexadecimal digits. `Math.imul` keeps it in 32 bits on every engine. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

type Node = ReturnType<typeof syntax.highlight>["children"][number];

// The tree is written out by hand so the digest cannot depend on the order an engine lists an object's keys in.
function serialise(nodes: readonly Node[], out: string[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1;
    if (node.type === "element") {
      const classes = node.properties.className;
      out.push("<", Array.isArray(classes) ? classes.join(".") : "", ">");
      count += serialise(node.children as Node[], out);
      out.push("</>");
    } else if (node.type === "text") {
      out.push(JSON.stringify(node.value));
    } else {
      out.push("?", node.type);
    }
  }
  return count;
}

export type LanguageResult = { readonly name: string; readonly digest: string; readonly nodes: number; readonly ms: number };
export type ChangeResult = { readonly path: string; readonly rows: number; readonly tokens: number; readonly digest: string; readonly ms: number };
export type Failure = { readonly where: string; readonly message: string };
export type SelfTest = {
  readonly languages: LanguageResult[];
  readonly changes: ChangeResult[];
  readonly failures: Failure[];
  readonly ms: number;
};

const now = (): number => globalThis.performance.now();
const round = (value: number): number => Math.round(value * 100) / 100;

export function runSelfTest(fixture: DiffFixture | null): SelfTest {
  const started = now();
  const languages: LanguageResult[] = [];
  const changes: ChangeResult[] = [];
  const failures: Failure[] = [];

  for (const name of Object.keys(common).sort()) {
    const from = now();
    try {
      const out: string[] = [];
      let nodes = serialise(syntax.highlight(name, SAMPLE).children, out);
      // Many grammars read an early line as the start of a string or comment that never ends, and colour nothing
      // after it. Each line is therefore also highlighted alone, so every grammar meets every line.
      for (const line of SAMPLE_LINES) {
        out.push("\n");
        nodes += serialise(syntax.highlight(name, line).children, out);
      }
      languages.push({ name, digest: fnv1a(out.join("")), nodes, ms: round(now() - from) });
    } catch (error) {
      failures.push({ where: `language ${name}`, message: String(error instanceof Error ? error.message : error).slice(0, 300) });
    }
  }

  for (const change of fixture?.changes ?? []) {
    const from = now();
    try {
      const rows = diffRows(change.diff).slice(0, CHANGE_ROWS);
      const tokens = diffTokens(change.path, rows);
      const out: string[] = [];
      let count = 0;
      rows.forEach((row, i) => {
        const line = tokens.get(row);
        if (!line) return;
        out.push(String(i), ":");
        for (const token of line) {
          count += 1;
          out.push(String(token.start), "-", String(token.end), token.tone, ";");
        }
        out.push("|");
      });
      changes.push({ path: change.path, rows: rows.length, tokens: count, digest: fnv1a(out.join("")), ms: round(now() - from) });
    } catch (error) {
      failures.push({ where: `change ${change.path}`, message: String(error instanceof Error ? error.message : error).slice(0, 300) });
    }
  }

  return { languages, changes, failures, ms: round(now() - started) };
}

/** One digest over all the others, short enough to compare by eye between the phone's screen and the terminal. */
export function combinedDigest(result: Pick<SelfTest, "languages" | "changes">): string {
  const parts = [...result.languages.map((entry) => `${entry.name}=${entry.digest}`), ...result.changes.map((entry) => `${entry.path}=${entry.digest}`)];
  return fnv1a(parts.sort().join(","));
}

export type Comparison = { readonly same: boolean; readonly differing: string[]; readonly missing: string[] };

/** Compare one engine's result with the reference. Timings are left out: only digests and failures count. */
export function compareSelfTests(reference: SelfTest, other: Pick<SelfTest, "languages" | "changes" | "failures">): Comparison {
  const differing: string[] = [];
  const missing: string[] = [];
  const theirLanguages = new Map(other.languages.map((entry) => [entry.name, entry.digest]));
  for (const entry of reference.languages) {
    const theirs = theirLanguages.get(entry.name);
    if (theirs === undefined) missing.push(`language ${entry.name}`);
    else if (theirs !== entry.digest) differing.push(`language ${entry.name}`);
  }
  const theirChanges = new Map(other.changes.map((entry) => [entry.path, entry.digest]));
  for (const entry of reference.changes) {
    const theirs = theirChanges.get(entry.path);
    if (theirs === undefined) missing.push(`change ${entry.path}`);
    else if (theirs !== entry.digest) differing.push(`change ${entry.path}`);
  }
  for (const failure of other.failures) differing.push(`${failure.where} failed: ${failure.message}`);
  return { same: differing.length === 0 && missing.length === 0, differing, missing };
}
