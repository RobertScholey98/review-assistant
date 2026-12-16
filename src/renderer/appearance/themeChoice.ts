/** What the appearance settings come to, read the same way by the window and by the main process. */
import type { AppSettings, PaletteChoice, ThemeChoice } from "../../core/prefs";
import { onlyAppearance, parseThemeFileText, REVIEW_THEMES, ThemeFileError, type ThemeDefinition } from "./reviewTheme";

export type AppearanceSettings = Pick<AppSettings, "theme" | "palette" | "customTheme">;

/** The theme to draw in, or null for Review Assistant's own colours, which also stand in for an imported theme that is gone. */
export function chosenTheme({ palette, customTheme }: AppearanceSettings): ThemeDefinition | null {
  if (palette === "custom") return customTheme;
  return REVIEW_THEMES.find((theme) => theme.id === palette) ?? null;
}

/** What the native theme follows: the user's choice, unless the theme has only one appearance. */
export function nativeThemeSource(settings: AppearanceSettings): ThemeChoice {
  const theme = chosenTheme(settings);
  return (theme && onlyAppearance(theme)) ?? settings.theme;
}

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
