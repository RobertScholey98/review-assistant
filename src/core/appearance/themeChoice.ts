/** Resolve the same palette in the renderer, detached panes and Electron's native frame. */
import type { AppSettings, ThemeChoice } from "../prefs";
import { onlyAppearance, REVIEW_THEMES, type ThemeAppearance, type ThemeDefinition } from "./reviewTheme";
import { getThemeColorsForAppearance } from "./t3/themePalettes";

export type AppearanceSettings = Pick<AppSettings, "theme" | "palette" | "customTheme" | "themePair" | "savedThemes">;
export type ThemePair = Readonly<Record<ThemeAppearance, string>>;

export function savedThemes(settings: AppearanceSettings): readonly ThemeDefinition[] {
  return settings.savedThemes ?? (settings.customTheme ? [settings.customTheme] : []);
}

/** Prefix imported ids so that a file named review.json cannot replace the default palette. */
export const savedId = (theme: ThemeDefinition) => "saved:" + theme.id;

export function selectedPair(settings: AppearanceSettings): ThemePair {
  if (settings.themePair) {
    return {
      light: chosenTheme(settings, "light") ? settings.themePair.light : "review",
      dark: chosenTheme(settings, "dark") ? settings.themePair.dark : "review",
    };
  }
  const theme = chosenTheme(settings);
  const id = theme === null ? "review" : settings.palette === "custom" ? savedId(theme) : theme.id;
  return {
    light: theme && onlyAppearance(theme) === "dark" ? "review" : id,
    dark: theme && onlyAppearance(theme) === "light" ? "review" : id,
  };
}

export function chosenTheme(settings: AppearanceSettings, mode?: ThemeAppearance): ThemeDefinition | null {
  const { palette, customTheme, themePair } = settings;
  if (!themePair) {
    if (palette === "custom") return customTheme;
    return REVIEW_THEMES.find(theme => theme.id === palette) ?? null;
  }
  const appearance = mode ?? (settings.theme === "dark" ? "dark" : "light");
  const id = themePair[appearance];
  const theme = id.startsWith("saved:")
    ? savedThemes(settings).find(theme => savedId(theme) === id)
    : REVIEW_THEMES.find(theme => theme.id === id);
  return theme && getThemeColorsForAppearance(theme, appearance) ? theme : null;
}

/** Preserve the forced appearance of a single-mode import from before the theme library. */
export function nativeThemeSource(settings: AppearanceSettings): ThemeChoice {
  if (settings.themePair) return settings.theme;
  const theme = chosenTheme(settings);
  return (theme && onlyAppearance(theme)) ?? settings.theme;
}
