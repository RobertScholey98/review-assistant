/**
 * T3 themes as Review Assistant's own colour tokens. A theme replaces the solid tokens in design.css and nothing else:
 * the derived ones (hover, selected, the subtle fills) are var() mixes there, so they follow by themselves.
 */
import { mixOklab, solidColours } from "../../core/design";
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

/** The themes that come with the app, beside Review Assistant's own colours, which are no theme at all (null). */
export const REVIEW_THEMES: readonly ThemeDefinition[] = [T3_CODE_THEME, ...BUILT_IN_THEMES];

/** Every token a theme sets. The elevations and the shade stay Review Assistant's, for the appearance shown. */
export type ReviewThemeToken =
  | "app" | "canvas" | "card" | "raised" | "muted"
  | "fg" | "fg-muted" | "border" | "border-strong" | "ring"
  | "inverse" | "inverse-fg" | "accent" | "accent-fg"
  | "success" | "warning" | "danger" | "info";

/** Each token as #rrggbb, which Electron's title bar overlay and core/design's contrast functions also take. */
export type ReviewThemeColours = Readonly<Record<ReviewThemeToken, string>>;

/** WCAG 2 AA, for text and for the focus ring. */
const TEXT = 4.5;
const RING = 3;

/**
 * One T3 palette as Review Assistant's tokens. T3 gives its sidebar and its chat their own text colours, where Review
 * Assistant writes one `fg` on every surface. So a surface on the other side of light and dark from the canvas, such as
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
  const ink = (colour: string, tint: number) => {
    let solved = readableThemeColorOn(colour, surfaces, TEXT);
    // The tint moves with the colour, so a few rounds settle both.
    for (let round = 0; round < 4; round += 1) solved = readableThemeColorOn(solved, [...surfaces, mixOklab(solved, tint, card)], TEXT);
    return solved;
  };

  const accent = ink(solid("accent"), 0.1);
  const fg = readableThemeColorOn(solid("text"), [...surfaces, muted, mixOklab(accent, 0.2, card)], TEXT);
  const own = solidColours(dark ? "dark" : "light");
  return {
    app,
    canvas,
    card,
    raised,
    muted,
    fg,
    "fg-muted": readableThemeColorOn(solid("textMuted"), [...surfaces, muted, mixOklab(accent, 0.1, card)], TEXT),
    border: solid("border"),
    "border-strong": solid("input"),
    ring: readableThemeColorOn(solid("focus"), surfaces, RING),
    inverse: fg,
    "inverse-fg": canvas,
    accent,
    "accent-fg": readableThemeColorOn(solid("accentForeground"), [accent], TEXT),
    // T3 has no role for success or for plain information, so these keep Review Assistant's hues.
    success: ink(own["success"]!, 0.12),
    info: ink(own["info"]!, 0.12),
    warning: ink(solid("warningForeground"), 0.12),
    danger: ink(solid("errorForeground"), 0.12),
  };
}

/** The one appearance a theme has, for the native theme to follow, or null when it has both and the user's choice holds. */
export function onlyAppearance(theme: ThemeDefinition): ThemeAppearance | null {
  const other = theme.appearance === "light" ? "dark" : "light";
  return getThemeColorsForAppearance(theme, other) === null ? theme.appearance : null;
}

/** CSS that puts a theme over design.css, light and dark switching on the same media query. It holds only colours computed here. */
export function reviewThemeCss(theme: ThemeDefinition): string {
  const only = onlyAppearance(theme);
  const block = (appearance: ThemeAppearance) => {
    const tokens = { ...solidColours(appearance), ...reviewThemeColours(getThemeColorsForAppearance(theme, appearance) ?? theme.colors) };
    const lines = Object.entries(tokens).map(([name, value]) => `  --${name}: ${value};`);
    return [":root {", ...lines, `  color-scheme: ${appearance};`, "}"].join("\n");
  };
  if (only !== null) return `${block(only)}\n`;
  return `${block("light")}\n@media (prefers-color-scheme: dark) {\n${block("dark")}\n}\n`;
}

let sheet: CSSStyleSheet | null = null;

/** Paints the window in a theme, or in Review Assistant's own colours for null. Calling it again replaces the last one. */
export function applyReviewTheme(theme: ThemeDefinition | null): void {
  // An adopted sheet comes after every sheet in the document, so it wins over design.css at the same specificity.
  if (sheet === null) {
    if (theme === null) return;
    sheet = new CSSStyleSheet();
    document.adoptedStyleSheets.push(sheet);
  }
  sheet.replaceSync(theme === null ? "" : reviewThemeCss(theme));
}
