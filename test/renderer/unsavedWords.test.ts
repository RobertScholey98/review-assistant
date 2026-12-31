import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/core/prefs";
import { parseThemeFile } from "../../src/core/appearance/reviewTheme";
import { copyPalette, createTheme, library } from "../../src/renderer/appearance/library";
import { unsavedTheme } from "../../src/renderer/appearance/ThemeEditor";

// What the app asks about before it closes over the theme editor: only something the user made and hasn't saved.
describe("a theme open in the editor", () => {
  const blank = createTheme(DEFAULT_SETTINGS);
  const saved = parseThemeFile({ name: "Night", appearance: "dark", canvas: "#101418", accent: "#ff9d4d" });

  it("is nothing to lose while it is the blank that Create theme opens", () => {
    // The editor is given one blank and makes another to compare with.
    const opened = createTheme(DEFAULT_SETTINGS);
    expect(unsavedTheme(opened, opened, blank)).toBe(false);
    const named = { ...opened, label: "Plum" };
    expect(unsavedTheme(named, opened, blank)).toBe(true);
    expect(unsavedTheme({ ...named, label: "" }, opened, blank)).toBe(false);
  });

  it("is a copy the user asked for from the moment it opens", () => {
    for (const palette of library(DEFAULT_SETTINGS)) {
      const copy = copyPalette(palette, palette.label + " copy");
      expect(unsavedTheme(copy, copy, blank), palette.id).toBe(true);
    }
  });

  it("counts a saved theme only while it differs from what is saved", () => {
    expect(saved.id).not.toBe("");
    expect(unsavedTheme(saved, saved, blank)).toBe(false);
    // Typing a letter and taking it out again copies the theme without changing it.
    expect(unsavedTheme({ ...saved, label: saved.label }, saved, blank)).toBe(false);
    expect(unsavedTheme({ ...saved, colors: { ...saved.colors, accent: "#00aa88" } }, saved, blank)).toBe(true);
    const styled = { ...saved, css: ":root { --radius-md: 8px; }" };
    expect(unsavedTheme(styled, saved, blank)).toBe(true);
    expect(unsavedTheme({ ...styled, css: "" }, saved, blank)).toBe(false);
    expect(unsavedTheme({ ...styled, css: "" }, styled, blank)).toBe(true);
  });
});
