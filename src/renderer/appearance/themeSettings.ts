import type { PaletteChoice } from "../../core/prefs";
import { parseThemeFileText, REVIEW_THEMES, ThemeFileError, type ThemeDefinition } from "../../core/appearance/reviewTheme";

/** The palettes Settings offers, by name. The imported one is there only once there is one. */
export function paletteNames(imported: ThemeDefinition | null): Partial<Record<PaletteChoice, string>> {
  return {
    review: "Review Assistant",
    ...Object.fromEntries(REVIEW_THEMES.map((theme) => [theme.id, theme.label])),
    ...(imported === null ? {} : { custom: `${imported.label} (imported)` }),
  };
}

/** Far more than a T3 theme with its own css takes, and little enough to read at once. */
export const THEME_FILE_MAX_BYTES = 256 * 1024;

/** The theme in a file the user picked, as its name and colours. Throws a ThemeFileError that says why not. */
export async function readThemeFile(file: Blob): Promise<ThemeDefinition> {
  if (file.size > THEME_FILE_MAX_BYTES) throw new ThemeFileError(`A theme file can be at most ${THEME_FILE_MAX_BYTES / 1024} KB.`);
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new ThemeFileError("This file couldn't be read.");
  }
  return parseThemeFileText(text);
}
