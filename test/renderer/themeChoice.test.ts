import { describe, expect, it } from "vitest";
import { solidColours } from "../../src/core/design";
import { applyPrefs, DEFAULT_SETTINGS, NO_PREFS, prefRows, readPrefs, uiPrefsPatch, type AppSettings, type UiPrefs } from "../../src/core/prefs";
import { parseThemeFile, ThemeFileError, windowColours } from "../../src/core/appearance/reviewTheme";
import { chosenTheme, nativeThemeSource, selectedPair, savedThemes } from "../../src/core/appearance/themeChoice";
import { library, assign, createTheme, uniqueTheme, removeTheme } from "../../src/renderer/appearance/library";
import { syntaxCss } from "../../src/renderer/appearance/applyReviewTheme";
import { readThemeFile, themeJson, THEME_FILE_MAX_BYTES } from "../../src/renderer/appearance/themeSettings";

const NIGHT = { name: "Night", appearance: "dark", canvas: "#101418", accent: "#ff9d4d" };
const night = parseThemeFile(NIGHT);
const settings = (over: Partial<AppSettings>): AppSettings => ({ ...DEFAULT_SETTINGS, ...over });
const file = (text: string) => new Blob([text]);
/** What the next launch reads of a patch, through the route's schema and the stored rows. */
const stored = (patch: unknown): UiPrefs => readPrefs(prefRows(uiPrefsPatch.parse(patch)).map(([key, value]) => ({ key, json: JSON.stringify(value) })));

it("stores the review sidebar mode independently of the review's docked state", () => {
  for (const sidebarMode of ["overlay", "docked"]) {
    const prefs = stored({ settings: { sidebarMode } });
    expect(prefs.settings.sidebarMode).toBe(sidebarMode);
  }
  expect(uiPrefsPatch.safeParse({ settings: { sidebarMode: "other" } }).success).toBe(false);
});

describe("the colours Settings holds", () => {
  it("are revdoc's own until the user picks others, whatever light or dark they chose before", () => {
    const before = readPrefs([{ key: "setting.theme", json: '"dark"' }]).settings;
    expect(before).toMatchObject({ theme: "dark", palette: "review", customTheme: null });
    expect(chosenTheme(before)).toBeNull();
    expect(nativeThemeSource(before)).toBe("dark");
    expect(windowColours(chosenTheme(before), "dark")).toEqual(solidColours("dark"));
  });

  it("name a theme for every palette offered, and the imported one only once there is one", () => {
    const ids = library(DEFAULT_SETTINGS).map(p => p.id);
    expect(ids).toEqual(["review", "blueprint", "t3-code", "t3-chat", "grove", "ocean", "ember", "iris"]);
    for (const palette of ids.slice(1)) expect(chosenTheme(stored({ settings: { palette } }).settings)?.id).toBe(palette);
    expect(library(settings({ customTheme: night })).at(-1)).toMatchObject({ id: "saved:night", label: "Night", saved: true });
  });

  it("pairs Blueprint with the neutral default without displacing a saved theme of the same id", () => {
    const custom = { ...night, id: "blueprint" };
    const pair = { light: "review", dark: "blueprint" };
    const { settings } = stored({ settings: { themePair: pair, savedThemes: [custom] } });
    expect(selectedPair(settings)).toEqual(pair);
    expect(windowColours(chosenTheme(settings, "light"), "light")).toMatchObject({ app: "#f3f4f5", accent: "#212326" });
    expect(windowColours(chosenTheme(settings, "dark"), "dark")).toMatchObject({ app: "#101927", card: "#152133", accent: "#80bbff" });
    expect(chosenTheme({ ...settings, themePair: { ...pair, dark: "saved:blueprint" } }, "dark")).toEqual(custom);
  });

  it("come back after a restart, and a reset drops them and keeps light or dark", async () => {
    const imported = await readThemeFile(file(JSON.stringify(NIGHT)));
    const kept = stored({ settings: { theme: "light", palette: "custom", customTheme: imported } });
    expect(chosenTheme(kept.settings)).toEqual(night);
    const reset = applyPrefs(kept, { settings: { palette: "review", customTheme: null } });
    expect(reset.settings).toEqual(settings({ theme: "light" }));
  });

  it("stand back to revdoc's when the stored theme can't be read", () => {
    const rows = [
      { key: "setting.palette", json: '"custom"' },
      { key: "setting.customTheme", json: JSON.stringify({ ...night, colors: { canvas: "#fff" } }) },
    ];
    expect(chosenTheme(readPrefs(rows).settings)).toBeNull();
    expect(readPrefs([{ key: "setting.palette", json: '"gone"' }]).settings).toEqual(NO_PREFS.settings);
  });

  it.each([
    ["css", { ...night, css: "body{}" }],
    ["a colour that is CSS", { ...night, colors: { ...night.colors, canvas: "red;} body{" } }],
    ["a colour role missing", { ...night, colors: { canvas: "#ffffff" } }],
    ["an unknown role", { ...night, colors: { ...night.colors, extra: "#ffffff" } }],
    ["a name past 48 characters", { ...night, label: "n".repeat(49) }],
  ])("are refused by the server with %s", (_, customTheme) => {
    expect(uiPrefsPatch.safeParse({ settings: { customTheme } }).success).toBe(false);
  });
});

describe("the native theme", () => {
  it("follows light, dark or system for a theme with both, and the theme's own for one with a single appearance", () => {
    for (const theme of ["system", "light", "dark"] as const) {
      expect(nativeThemeSource(settings({ theme, palette: "ocean" }))).toBe(theme);
      expect(nativeThemeSource(settings({ theme, palette: "custom", customTheme: night }))).toBe("dark");
      // An imported theme that isn't the one chosen changes nothing.
      expect(nativeThemeSource(settings({ theme, customTheme: night }))).toBe(theme);
    }
  });
});

describe("a theme file the user picks", () => {
  it("keeps its colours and nothing else", async () => {
    const theme = await readThemeFile(file(JSON.stringify({ ...NIGHT, css: "body { display: none }", syntax: {}, managed: true })));
    expect(Object.keys(theme).sort()).toEqual(["appearance", "colors", "id", "label"]);
  });

  it("is stored and drawn when a colour is far outside what a screen shows", async () => {
    const customTheme = await readThemeFile(file(JSON.stringify({ name: "Far", appearance: "dark", colors: { canvas: "oklch(0.5 1e300 20)", accent: "oklab(2 -1e300 1e300)" } })));
    expect(stored({ settings: { customTheme } }).settings.customTheme).toEqual(customTheme);
    const { app, canvas, accent, fg } = windowColours(customTheme, "dark");
    for (const colour of [app, canvas, accent, fg]) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each([
    ["is too large", " ".repeat(THEME_FILE_MAX_BYTES + 1), "at most 256 KB"],
    ["isn't JSON", "body {}", "valid JSON"],
  ])("is refused when it %s", async (_, text, why) => {
    const read = readThemeFile(file(text));
    await expect(read).rejects.toThrow(ThemeFileError);
    await expect(read).rejects.toThrow(why);
  });
});

describe("the theme library", () => {
  it("keeps a legacy import and assigns only supported modes", () => {
    const before = settings({ palette: "custom", customTheme: night });
    expect(selectedPair(before)).toEqual({ light: "review", dark: "saved:night" });
    const choices = library(before);
    const ocean = choices.find(p => p.id === "ocean")!;
    const both = assign(selectedPair(before), ocean);
    expect(both).toEqual({ light: "ocean", dark: "ocean" });
    const themePair = assign(both, choices.at(-1)!);
    const after = stored({ settings: { ...before, themePair } }).settings;
    expect(nativeThemeSource(after)).toBe("system");
    expect(chosenTheme(after, "dark")).toEqual(night);
    expect(chosenTheme(after, "light")?.id).toBe("ocean");
    expect(createTheme(after).variants?.dark).toEqual(night.colors);
  });

  it("keeps both sides on disk, resets only the deleted side and handles missing entries", () => {
    const another = uniqueTheme(night, [night]);
    expect(another).toMatchObject({ id: "night-2", label: "Night 2" });
    const themePair = { light: "grove", dark: "saved:night" };
    const before = stored({ settings: { themePair, savedThemes: [night, another] } }).settings;
    expect(chosenTheme(before, "dark")).toEqual(night);
    expect(chosenTheme(before, "light")?.id).toBe("grove");
    const after = stored({ settings: removeTheme(before, night) }).settings;
    expect(selectedPair(after)).toEqual({ light: "grove", dark: "review" });
    expect(savedThemes(after)).toEqual([another]);
    expect(chosenTheme({ ...after, themePair }, "dark")).toBeNull();
    for (const invalid of [{ savedThemes: [night, night] }, { themePair: { light: "missing", dark: "review" } },
      { savedThemes: [{ ...night, syntax: { dark: { keyword: { color: "red;}" } } } }] }]) {
      expect(uiPrefsPatch.safeParse({ settings: invalid }).success).toBe(false);
    }
  });

  it("exports T3 JSON with variants, optional CSS and syntax", async () => {
    const theme = uniqueTheme({ ...createTheme(DEFAULT_SETTINGS), label: "Plum",
      css: ".dark { --radius-md: 8px; }", syntax: { dark: { keyword: { color: "#dd00aa" } } } }, []);
    const json = file(themeJson(theme));
    expect((await readThemeFile(json)).css).toBeUndefined();
    const imported = await readThemeFile(json, true);
    const kept = stored({ settings: { savedThemes: [imported] } }).settings.savedThemes![0]!;
    expect(kept.css).toBe(theme.css);
    expect(kept.syntax).toEqual(theme.syntax);
    for (const mode of ["light", "dark"] as const) {
      expect(windowColours(kept, mode)).toEqual(windowColours(theme, mode));
    }
  });

  it("reads standalone VS Code JSONC with syntax and rejects unresolved includes", async () => {
    const theme = await readThemeFile(file(`{
      // Standalone workbench theme
      "name": "winter-night",
      "colors": { "editor.background": "#101418", "sideBar.background": "#121518", },
      "tokenColors": [{ "scope": "keyword.control", "settings": { "foreground": "#ff5522", "fontStyle": "italic bold" } }]
    }`));
    expect(theme).toMatchObject({ id: "winter-night", label: "Winter Night", appearance: "dark" });
    expect(windowColours(theme, "dark")).toMatchObject({ canvas: "#101418", app: "#121518" });
    expect(syntaxCss(theme, "dark")).toContain('[data-syntax="keyword"]{color:#ff5522;font-style:italic;font-weight:700}');
    expect(syntaxCss(theme, "light")).toBe("");
    await expect(readThemeFile(file('{"include":"base.json","tokenColors":[]}'))).rejects.toThrow("editor.background");
  });
});
