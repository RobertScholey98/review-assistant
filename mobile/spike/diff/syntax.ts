/**
 * Syntax colouring, ported from src/renderer/inspection/syntax.ts with the same aliases, tone map and limits, so the
 * phone colours a line exactly as the desktop does. The real app will share one file. This module imports nothing from
 * React Native, so Node can run it and compare its output with what Hermes gives.
 */
import { common, createLowlight } from "lowlight";
import type { DiffRow } from "./rows.ts";

export const syntax = createLowlight(common);
const aliases = new Map([
  ["vue", "xml"], ["svelte", "xml"], ["astro", "xml"], ["mdx", "markdown"], ["zsh", "bash"],
]);
const tones = new Map([
  ["keyword", "keyword"], ["meta", "keyword"], ["selector-tag", "keyword"], ["name", "keyword"],
  ["title", "name"], ["built_in", "name"], ["type", "name"], ["attr", "name"], ["attribute", "name"],
  ["string", "string"], ["regexp", "string"], ["symbol", "string"],
  ["number", "literal"], ["literal", "literal"], ["comment", "comment"], ["quote", "comment"],
]);
export type Tone = "keyword" | "name" | "string" | "literal" | "comment";
export type Token = { start: number; end: number; tone: string };

// Bound parser work as well as the number of spans React will mount. Minified code and
// generated files keep all their text and line numbers, even when colouring is skipped.
export const MAX_CHARS = 96 * 1024;
export const MAX_LINES = 2500;
const MAX_LINE = 2048;
const MAX_TOKENS = 12000;

/** Parse a whole passage so multi-line strings and comments keep their colour. Only
 * known styles and offsets leave this function. The renderer always slices the input. */
export function tokenize(path: string, lines: readonly string[]): Token[][] | undefined {
  const name = path.split("/").pop()?.toLowerCase();
  const suffix = name?.includes(".") ? name.split(".").pop() : name === "makefile" ? name : undefined;
  if (!suffix || !lines.length || lines.length > MAX_LINES) return;
  const language = aliases.get(suffix) ?? suffix;
  if (!syntax.registered(language)) return;
  let size = 0;
  for (const line of lines) {
    size += line.length + 1;
    if (size > MAX_CHARS || line.length > MAX_LINE) return;
  }

  const text = lines.join("\n");
  const result = lines.map((): Token[] => []);
  let line = 0;
  let column = 0;
  let offset = 0;
  let count = 0;
  function visit(nodes: ReturnType<typeof syntax.highlight>["children"], tone?: string): boolean {
    for (const node of nodes) {
      if (node.type === "element") {
        const classes = node.properties.className;
        const name = Array.isArray(classes) ? String(classes[0]).replace(/^hljs-/, "") : "";
        if (!visit(node.children, tones.get(name) ?? tone)) return false;
      } else if (node.type === "text") {
        if (!text.startsWith(node.value, offset)) return false;
        offset += node.value.length;
        for (const [i, part] of node.value.split("\n").entries()) {
          if (i) { line++; column = 0; }
          if (tone && part) {
            if (++count > MAX_TOKENS) return false;
            result[line]!.push({ start: column, end: column + part.length, tone });
          }
          column += part.length;
        }
      } else return false;
    }
    return true;
  }

  try {
    if (visit(syntax.highlight(language, text).children) && offset === text.length) return result;
  } catch {
    // A grammar failure must never prevent reading the source.
  }
}

/** Parse before and after separately. A removed delimiter must not colour the new code. */
export function diffTokens(path: string, rows: readonly DiffRow[]) {
  const result = new Map<DiffRow, Token[]>();
  if (!path || rows.length > MAX_LINES) return result;
  for (const side of ["old", "new"] as const) {
    const source = rows.filter((row) => row[side] !== null);
    const tokens = tokenize(path, source.map((row) => row.text));
    if (tokens) source.forEach((row, i) => result.set(row, tokens[i]!));
  }
  return result;
}
