import { parse, type ParseError } from "jsonc-parser";
import { MAX_THEME_CSS, themeExtras } from "../../core/prefs";
import { parseThemeFile, ThemeFileError, type ThemeDefinition } from "../../core/appearance/reviewTheme";
import { isVsCodeThemeFile, parseVsCodeThemeFile } from "./vscodeThemeImport";

/** Far more than a T3 theme with its own css takes, and little enough to read at once. */
export const THEME_FILE_MAX_BYTES = 256 * 1024;

/** Custom CSS needs explicit confirmation before the library applies it. */
export async function readThemeFile(file: Blob, includeStyles = false): Promise<ThemeDefinition> {
  if (file.size > THEME_FILE_MAX_BYTES) throw new ThemeFileError(`A theme file can be at most ${THEME_FILE_MAX_BYTES / 1024} KB.`);
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new ThemeFileError("This file couldn't be read.");
  }
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !text.trim()) throw new ThemeFileError("This theme file isn't valid JSON.");
  if (isVsCodeThemeFile(value)) return parseVsCodeThemeFile(value);
  const theme = parseThemeFile(value);
  if (!includeStyles) return theme;
  const extras = themeExtras.safeParse({ css: value.css, syntax: value.syntax });
  if (!extras.success) throw new ThemeFileError(`Invalid syntax colours or CSS. CSS can have up to ${MAX_THEME_CSS.toLocaleString()} characters.`);
  return { ...theme, ...extras.data };
}

/** The file format shared with T3 uses "name" on disk and "label" in memory. */
export function themeJson(theme: ThemeDefinition): string {
  const { id, label: name, appearance, colors, variants, syntax, css } = theme;
  return JSON.stringify({ version: 1, id, name, appearance, colors, variants, syntax, css }, null, 2) + "\n";
}
