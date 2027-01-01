/**
 * T3 themes as revdoc's own colour tokens. A theme replaces the solid tokens in design.css and nothing else:
 * the derived ones (hover, selected, the subtle fills) are var() mixes there, so they follow by themselves.
 */
import { mixOklab, solidColours } from "../design";
import { isDarkThemeColor, opaqueThemeColor, readableThemeColorOn } from "./t3/themeColors";
import {
  BUILT_IN_THEMES,
  getThemeColorsForAppearance,
  MOBILE_DEFAULT_THEME_ID,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from "./t3/themePalettes";

export { parseThemeFile, parseThemeFileText, ThemeFileError } from "./t3/themeFile";
export type { ThemeAppearance, ThemeDefinition } from "./t3/themePalettes";

const T3_CODE_THEME: ThemeDefinition = {
  id: MOBILE_DEFAULT_THEME_ID,
  label: "T3 Code",
  appearance: "light",
  colors: T3_CODE_LIGHT_THEME_COLORS,
  variants: { dark: T3_CODE_DARK_THEME_COLORS },
};

/** Blueprint uses the same portable roles as imported palettes. */
const BLUEPRINT: ThemeDefinition = {
  id: "blueprint",
  label: "Blueprint",
  appearance: "light",
  colors: {
    ...T3_CODE_LIGHT_THEME_COLORS,
    sidebar: "#e9eff8", canvas: "#f0f5fd", surface: "#f7faff", surfaceOverlay: "#ffffff",
    text: "#10243e", textMuted: "#516986", border: "#cdd9ec", input: "#b4c6dd", focus: "#215cb3",
    accent: "#215fca", accentForeground: "#ffffff", accentSurface: "#e1ebfc",
    warningForeground: "#935404", errorForeground: "#b23146",
  },
  variants: {
    dark: {
      ...T3_CODE_DARK_THEME_COLORS,
      sidebar: "#101927", canvas: "#121e2e", surface: "#152133", surfaceOverlay: "#1c2c42",
      text: "#e1edff", textMuted: "#94aac6", border: "#2a3d57", input: "#3e5876", focus: "#87bfff",
      accent: "#80bbff", accentForeground: "#061b33", accentSurface: "#203550",
      warningForeground: "#edb96c", errorForeground: "#ff9aa6",
    },
  },
};

/** The themes that come with the app, beside revdoc's own colours, which are no theme at all (null). */
export const REVIEW_THEMES: readonly ThemeDefinition[] = [BLUEPRINT, T3_CODE_THEME, ...BUILT_IN_THEMES];

/** Every token a theme sets. The elevations and the shade stay revdoc's, for the appearance shown. */
export type ReviewThemeToken =
  | "app" | "canvas" | "card" | "raised" | "muted"
  | "fg" | "fg-muted" | "border" | "border-strong" | "ring"
  | "inverse" | "inverse-fg" | "navigation" | "accent" | "accent-fg"
  | "success" | "warning" | "danger" | "info";

/** Each token as #rrggbb, which Electron's title bar overlay and core/design's contrast functions also take. */
export type ReviewThemeColours = Readonly<Record<ReviewThemeToken, string>>;

/** WCAG 2 AA, for text and for the focus ring. */
const TEXT = 4.5;
const RING = 3;

/**
 * One T3 palette as revdoc's tokens. T3 gives its sidebar and its chat their own text colours, where revdoc
 * writes one `fg` on every surface. So a surface on the other side of light and dark from the canvas, such as
 * a dark sidebar beside a light editor, takes the canvas colour, and each text colour moves in lightness only as far as
 * it must to read on them all.
 */
export function reviewThemeColours(colors: ThemeColors): ReviewThemeColours {
  const canvas = opaqueThemeColor(colors.canvas, "#ffffff");
  const dark = isDarkThemeColor(canvas);
  const solid = (role: ThemeColorRole) => opaqueThemeColor(colors[role], canvas);
  const surface = (role: ThemeColorRole) => (isDarkThemeColor(solid(role)) === dark ? solid(role) : canvas);

  const app = surface("sidebar");
  const card = surface("surface");
  const raised = surface("surfaceOverlay");
  const muted = surface("accentSurface");
  const surfaces = [canvas, app, card, raised] as const;

  /** A colour used as text, and as text on its own tint: the status fills, the accent washes in styles.css. */
  const ink = (colour: string, backgrounds: readonly [string, ...string[]]) => {
    let solved = readableThemeColorOn(colour, backgrounds, TEXT);
    // The tint moves with the colour, so a few rounds settle both.
    for (let round = 0; round < 4; round += 1) solved = readableThemeColorOn(solved, [...backgrounds, mixOklab(solved, 0.12, card)], TEXT);
    return solved;
  };

  const accent = ink(solid("accent"), surfaces);
  // The same solid selection as styles.css, including a model's check and secondary label.
  const rows = [...surfaces, mixOklab(accent, 0.12, card)] as const;
  const fg = readableThemeColorOn(solid("text"), [...rows, muted, mixOklab(accent, 0.2, card)], TEXT);
  const own = solidColours(dark ? "dark" : "light");
  return {
    app,
    canvas,
    card,
    raised,
    muted,
    fg,
    "fg-muted": readableThemeColorOn(solid("textMuted"), [...rows, muted], TEXT),
    border: solid("border"),
    "border-strong": solid("input"),
    ring: readableThemeColorOn(solid("focus"), rows, RING),
    inverse: fg,
    "inverse-fg": canvas,
    navigation: accent,
    accent,
    "accent-fg": readableThemeColorOn(solid("accentForeground"), [accent], TEXT),
    // T3 has no role for success or for plain information, so these keep revdoc's hues.
    success: ink(own["success"]!, rows),
    info: ink(own["info"]!, rows),
    warning: ink(solid("warningForeground"), rows),
    danger: ink(solid("errorForeground"), rows),
  };
}

/** The one appearance a theme has, for the native theme to follow, or null when it has both and the user's choice holds. */
export function onlyAppearance(theme: ThemeDefinition): ThemeAppearance | null {
  const other = theme.appearance === "light" ? "dark" : "light";
  return getThemeColorsForAppearance(theme, other) === null ? theme.appearance : null;
}

/** Every solid token for one appearance, in a theme or in revdoc's own colours for null. */
export function windowColours(theme: ThemeDefinition | null, appearance: ThemeAppearance): Readonly<Record<string, string>> {
  const own = solidColours(appearance);
  return theme === null ? own : { ...own, ...reviewThemeColours(getThemeColorsForAppearance(theme, appearance) ?? theme.colors) };
}

/** CSS that puts a theme over design.css, light and dark switching on the same media query. It holds only colours computed here. */
export function reviewThemeCss(theme: ThemeDefinition): string {
  return pairedThemeCss(theme, theme, onlyAppearance(theme) ?? "system");
}

export function pairedThemeCss(light: ThemeDefinition | null, dark: ThemeDefinition | null, mode: ThemeAppearance | "system"): string {
  const block = (appearance: ThemeAppearance) => {
    const lines = Object.entries(windowColours(appearance === "light" ? light : dark, appearance)).map(([name, value]) => `  --${name}: ${value};`);
    return [":root {", ...lines, `  color-scheme: ${appearance};`, "}"].join("\n");
  };
  if (mode !== "system") return `${block(mode)}\n`;
  return `${block("light")}\n@media (prefers-color-scheme: dark) {\n${block("dark")}\n}\n`;
}
