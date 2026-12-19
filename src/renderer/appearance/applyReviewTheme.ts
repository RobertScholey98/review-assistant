import { reviewThemeCss, type ThemeDefinition } from "./reviewTheme";

// Apart from reviewTheme.ts, which the main process reads too and which so touches no DOM.
let sheet: CSSStyleSheet | null = null;
let css = "";
const painters = new Set<() => void>();

/** What the window is painted in now, beyond the stylesheets. A sheet made here can't be given to another window, only its text. */
export const themeCss = (): string => css;
export const onThemeChange = (paint: () => void): (() => void) => {
  painters.add(paint);
  return () => { painters.delete(paint); };
};

/** Paints every window in a theme, or in Review Assistant's own colours for null. Calling it again replaces the last one. */
export function applyReviewTheme(theme: ThemeDefinition | null): void {
  // An adopted sheet comes after every sheet in the document, so it wins over design.css at the same specificity.
  if (sheet === null) {
    if (theme === null) return;
    sheet = new CSSStyleSheet();
    document.adoptedStyleSheets.push(sheet);
  }
  css = theme === null ? "" : reviewThemeCss(theme);
  sheet.replaceSync(css);
  for (const paint of painters) paint();
}
