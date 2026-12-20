import { pairedThemeCss, type ThemeAppearance, type ThemeDefinition } from "../../core/appearance/reviewTheme";
import { themeColorToHex } from "../../core/appearance/t3/themeColors";
import type { ThemeChoice } from "../../core/prefs";
import { cleanThemeCss } from "./cleanThemeCss";

// Construct the stylesheet in the renderer that owns its document.
let sheet: CSSStyleSheet | null = null;
let css = "";
const painters = new Set<() => void>();

/** What the window is painted in now, beyond the stylesheets. A sheet made here can't be given to another window, only its text. */
export const themeCss = (): string => css;
export const onThemeChange = (paint: () => void): (() => void) => {
  painters.add(paint);
  return () => { painters.delete(paint); };
};

/** Paints every window with the same generated palette and checked custom rules. */
function applyReviewTheme(next: string): void {
  // An adopted sheet comes after every sheet in the document, so it wins over design.css at the same specificity.
  if (sheet === null) {
    if (!next) return;
    sheet = new CSSStyleSheet();
    document.adoptedStyleSheets.push(sheet);
  }
  if (css === next) return;
  css = next;
  sheet.replaceSync(css);
  for (const paint of painters) paint();
}

const tones = {
  keyword: ["keyword", "keyword.declaration"],
  name: ["function", "type", "variable", "property"],
  string: ["string", "string.regex"],
  literal: ["number", "boolean", "constant"],
  comment: ["comment"],
};

export function syntaxCss(theme: ThemeDefinition | null, mode: ThemeAppearance): string {
  const syntax = theme?.syntax?.[mode];
  if (!syntax) return "";
  return Object.entries(tones).map(([tone, scopes]) => {
    const style = scopes.map(scope => syntax[scope]).find(Boolean);
    if (!style) return "";
    const color = style.color && themeColorToHex(style.color);
    const declarations = [
      color && "color:" + color,
      style.font_style && "font-style:" + style.font_style,
      style.font_weight && "font-weight:" + style.font_weight,
    ].filter(Boolean);
    return '[data-syntax="' + tone + '"]{' + declarations.join(";") + '}';
  }).join("\n");
}

export function currentAppearance(mode: ThemeChoice): ThemeAppearance {
  if (mode !== "system") return mode;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function paintAppearance(light: ThemeDefinition | null, dark: ThemeDefinition | null, mode: ThemeChoice, pauseCss: boolean) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const palette = light || dark || mode !== "system" ? pairedThemeCss(light, dark, mode) : "";
  const paint = () => {
    const active = currentAppearance(mode);
    const theme = active === "dark" ? dark : light;
    document.documentElement.classList.toggle("dark", active === "dark");
    const custom = pauseCss ? "" : cleanThemeCss(theme?.css ?? "");
    applyReviewTheme(palette + syntaxCss(theme, active) + custom);
  };
  paint();
  if (mode !== "system") return;
  media.addEventListener("change", paint);
  return () => media.removeEventListener("change", paint);
}
