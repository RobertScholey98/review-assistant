import { reviewThemeCss, type ThemeDefinition } from "./reviewTheme";

// Apart from reviewTheme.ts, which the main process reads too and which so touches no DOM.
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
