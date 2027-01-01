import { solidColours } from "../../core/design";
import { getDefaultThemeColors } from "../../core/appearance/t3/themeColors";
import { getThemeColorsForAppearance, UNPUBLISHABLE_THEME_IDS, type ThemeAppearance, type ThemeColors, type ThemeDefinition } from "../../core/appearance/t3/themePalettes";
import { themeIdFromName } from "../../core/appearance/t3/themeFile";
import { chosenTheme, savedId, savedThemes, selectedPair, type AppearanceSettings, type ThemePair } from "../../core/appearance/themeChoice";
import { REVIEW_THEMES } from "../../core/appearance/reviewTheme";

export const modes = ["light", "dark"] as const;
export type Palette = { id: string; label: string; theme: ThemeDefinition | null; saved: boolean };

export function library(settings: AppearanceSettings): Palette[] {
  return [
    { id: "review", label: "Redline", theme: null, saved: false },
    ...REVIEW_THEMES.map(theme => ({ id: theme.id, label: theme.label, theme, saved: false })),
    ...savedThemes(settings).map(theme => ({ id: savedId(theme), label: theme.label, theme, saved: true })),
  ];
}

export function assign(pair: ThemePair, palette: Palette, mode?: ThemeAppearance): ThemePair {
  const next = { ...pair };
  for (const side of modes) {
    if (mode && side !== mode) continue;
    if (!palette.theme || getThemeColorsForAppearance(palette.theme, side)) next[side] = palette.id;
  }
  return next;
}

export function removeTheme(settings: AppearanceSettings, target: ThemeDefinition) {
  const themePair = { ...selectedPair(settings) };
  for (const side of modes) if (themePair[side] === savedId(target)) themePair[side] = "review";
  return { themePair, savedThemes: savedThemes(settings).filter(t => t.id !== target.id), customTheme: null, palette: "review" as const };
}

/** A copy or repeated import gets its own name and id, even after truncation. */
export function uniqueTheme(theme: ThemeDefinition, saved: readonly ThemeDefinition[]): ThemeDefinition {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : " " + n;
    const label = theme.label.trim().slice(0, 48 - suffix.length).trimEnd() + suffix;
    const end = suffix.replace(" ", "-");
    const id = (theme.id || themeIdFromName(theme.label)).slice(0, 48 - end.length) + end;
    if (!UNPUBLISHABLE_THEME_IDS.has(id) && !saved.some(t => t.id === id || t.label.toLowerCase() === label.toLowerCase())) {
      return { ...theme, label, id };
    }
  }
}

function ownColors(mode: ThemeAppearance): ThemeColors {
  const t = solidColours(mode);
  return {
    ...getDefaultThemeColors(mode),
    canvas: t.canvas!, sidebar: t.app!, surface: t.card!, surfaceOverlay: t.raised!, accentSurface: t.muted!,
    text: t.fg!, textMuted: t["fg-muted"]!, border: t.border!, input: t["border-strong"]!, focus: t.ring!,
    accent: t.accent!, accentForeground: t["accent-fg"]!, warningForeground: t.warning!, errorForeground: t.danger!,
  };
}

export function copyPalette(palette: Palette, label: string): ThemeDefinition {
  const source = palette.theme;
  return source
    ? { id: "", label, appearance: source.appearance, colors: source.colors, variants: source.variants, css: source.css, syntax: source.syntax }
    : { id: "", label, appearance: "light", colors: ownColors("light"), variants: { dark: ownColors("dark") } };
}

/** Start with both displayed palettes, even when one came from a single-mode import. */
export function createTheme(settings: AppearanceSettings): ThemeDefinition {
  function colors(mode: ThemeAppearance) {
    const theme = chosenTheme(settings, mode);
    return (theme && getThemeColorsForAppearance(theme, mode)) ?? ownColors(mode);
  }
  return { id: "", label: "", appearance: "light", colors: colors("light"), variants: { dark: colors("dark") } };
}
