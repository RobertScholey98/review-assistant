/** What the appearance settings come to, read the same way by the window and by the main process. */
import type { AppSettings, ThemeChoice } from "../prefs";
import { onlyAppearance, REVIEW_THEMES, type ThemeDefinition } from "./reviewTheme";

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
