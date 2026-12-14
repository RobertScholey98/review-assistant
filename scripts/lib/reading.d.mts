export type Char = { ch: string; top: number; height: number };
export type Text = { top: number; bottom: number; px: number; words: number };
export type Block = { id: string; heading: string; y: number; inside: string | null };
export type Rule = "lead" | "line" | "why" | "sizes" | "sideways";
export type Measures = {
  blocks: Block[];
  view: { height: number };
  firstParagraph: { lines: number[] } | null;
  why?: { lines: number[] } | null;
  sizes: Record<string, number>;
  sideways: boolean;
};

export const LEAD: readonly string[];
export const LINE: { readonly min: number; readonly max: number };
export const MAX_SIZES: number;
export const RULES: readonly Rule[];
export function linesOf(chars: readonly Char[]): string[];
export function screenOf(texts: readonly Text[], view: { top: number; bottom: number }): { words: number; sizes: Record<string, number> };
export function afterTitle(blocks: readonly Block[]): Block[];
export function rulesOf(m: Measures, names: readonly Rule[]): { rule: Rule; holds: boolean; says: string }[];
export function median(values: readonly number[]): number;
