import { diffRows } from "../diff";
import type { InspectionDiff } from "./model";

/** Full context includes every surviving line, with its new-side number. Never read the working tree here. */
export function sourceLines({ text, plain }: Pick<InspectionDiff, "text" | "plain">): string[] {
  if (plain) return plain.text ? plain.text.replace(/\n$/, "").split("\n").map(stripCR) : [];
  if (!text) return [];
  return diffRows(text).filter((row) => row.new !== null).map((row) => stripCR(row.text));
}

const stripCR = (line: string) => line.endsWith("\r") ? line.slice(0, -1) : line;

/** Cycle through matching lines in the entire file, including those outside the rendered window. */
export function findLine(lines: readonly string[], query: string, line: number, by: -1 | 1, previousColumn?: number) {
  const term = query.toLowerCase();
  if (!term) return;
  if (previousColumn !== undefined) {
    const current = lines[line - 1]!.toLowerCase();
    const column = by > 0 ? current.indexOf(term, previousColumn + term.length)
      : previousColumn ? current.lastIndexOf(term, previousColumn - 1) : -1;
    if (column >= 0) return { line, column };
  }
  for (let i = 1; i <= lines.length; i++) {
    const index = (line - 1 + by * i + lines.length) % lines.length;
    const content = lines[index]!.toLowerCase();
    const column = by > 0 ? content.indexOf(term) : content.lastIndexOf(term);
    if (column >= 0) return { line: index + 1, column };
  }
}
