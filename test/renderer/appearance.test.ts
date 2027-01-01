import { describe, expect, it } from "vitest";
import { contrast, mixOklab, solidColours } from "../../src/core/design";
import { onlyAppearance, parseThemeFile, parseThemeFileText, REVIEW_THEMES, reviewThemeColours, reviewThemeCss, ThemeFileError } from "../../src/core/appearance/reviewTheme";
import { themeColorToHex } from "../../src/core/appearance/t3/themeColors";
import { getThemeColorsForAppearance, type ThemeDefinition } from "../../src/core/appearance/t3/themePalettes";

const APPEARANCES = ["light", "dark"] as const;
const tokens = (theme: ThemeDefinition, appearance: "light" | "dark" = theme.appearance) => reviewThemeColours(getThemeColorsForAppearance(theme, appearance)!);

/** What the window needs of any theme: its words, controls and focus ring read on every surface they sit on. */
function expectReadable(theme: ThemeDefinition, appearance: "light" | "dark" = theme.appearance): void {
  const t = tokens(theme, appearance);
  const low: string[] = [];
  const check = (name: string, ink: string, on: string, least: number) => {
    const ratio = contrast(ink, on);
    if (ratio < least) low.push(`${theme.id} ${appearance} ${name}: ${ratio.toFixed(2)}`);
  };
  for (const surface of ["app", "canvas", "card", "raised"] as const) {
    for (const ink of ["fg", "fg-muted", "navigation", "accent", "success", "warning", "danger", "info"] as const) check(`${ink} on ${surface}`, t[ink], t[surface], 4.5);
    check(`ring on ${surface}`, t.ring, t[surface], 3);
  }
  check("fg on muted", t.fg, t.muted, 4.5);
  check("fg-muted on muted", t["fg-muted"], t.muted, 4.5);
  check("accent-fg on accent", t["accent-fg"], t.accent, 4.5);
  check("inverse-fg on inverse", t["inverse-fg"], t.inverse, 4.5);
  for (const status of ["success", "warning", "danger", "info"] as const) check(`${status} on its tint`, t[status], mixOklab(t[status], 0.12, t.card), 4.5);
  expect(low).toEqual([]);
}

describe("the themes that come with the app", () => {
  it("support light and dark and read on every surface", () => {
    expect(REVIEW_THEMES.map((theme) => theme.id)).toEqual(["blueprint", "t3-code", "t3-chat", "grove", "ocean", "ember", "iris"]);
    for (const theme of REVIEW_THEMES) {
      expect(onlyAppearance(theme)).toBeNull();
      for (const appearance of APPEARANCES) expectReadable(theme, appearance);
    }
  });

  it("keep T3's surfaces as they are", () => {
    const t3Code = REVIEW_THEMES.find(theme => theme.id === "t3-code")!;
    expect(tokens(t3Code, "light")).toMatchObject({ app: "#fafafa", canvas: "#fcfcfc", card: "#ffffff", fg: "#27272a", accent: "#1b4ed8" });
    expect(tokens(t3Code, "dark")).toMatchObject({ app: "#000000", canvas: "#0a0a0a", card: "#111111", fg: "#f5f5f5" });
  });
});

describe("a theme file", () => {
  const file = { version: 1, id: "rosewood", name: " Rosewood ", appearance: "light", colors: { canvas: "#f8fbff", text: "#10243d" } };

  it("exported from T3 keeps its colours, with T3's defaults for the rest", () => {
    const theme = parseThemeFileText(JSON.stringify({ ...file, colors: { ...file.colors, accent: "oklch(0.523295 0.112292 158.089)" }, variants: { dark: { canvas: "#101827", text: "#eef5ff" } }, css: "body { color: red }" }));
    expect(theme).toMatchObject({ id: "rosewood", label: "Rosewood", appearance: "light" });
    expect(tokens(theme, "light")).toMatchObject({ canvas: "#f8fbff", fg: "#10243d" });
    expect(tokens(theme, "dark")).toMatchObject({ canvas: "#101827", fg: "#eef5ff" });
    expect(reviewThemeCss(theme)).not.toContain("red");
    for (const appearance of APPEARANCES) expectReadable(theme, appearance);
  });

  it("published from T3's themes folder makes its palette from a canvas and an accent, and takes its id from the file's name", () => {
    const theme = parseThemeFile({ name: "Night shift", appearance: "dark", canvas: "#101418", accent: "#ff9d4d" }, "night");
    expect(theme.id).toBe("night");
    expect(tokens(theme)).toMatchObject({ canvas: "#101418", accent: "#ff9d4d" });
    expectReadable(theme);
  });

  it.each([
    ["no JSON", "{", "valid JSON"],
    ["a list", "[]", "JSON object"],
    ["a later version", JSON.stringify({ ...file, version: 2 }), "unsupported version"],
    ["no name", JSON.stringify({ ...file, name: " " }), "need a name"],
    ["no appearance", JSON.stringify({ ...file, appearance: "system" }), "appearance"],
    ["no colours", JSON.stringify({ ...file, colors: undefined }), "colors object"],
    ["an unknown role", JSON.stringify({ ...file, colors: { canvass: "#fff" } }), '"canvass"'],
    ["CSS where a colour goes", JSON.stringify({ ...file, colors: { canvas: "red;} body{display:none" } }), '"canvas"'],
    ["a seed that is no colour", JSON.stringify({ ...file, canvas: "#fff", accent: "var(--x)" }), '"accent"'],
    ["its own appearance again as a variant", JSON.stringify({ ...file, variants: { light: { canvas: "#fff" } } }), "repeat"],
    ["a built-in theme's id", JSON.stringify({ ...file, id: "t3-code" }), "reserved"],
  ])("with %s is refused, and the message says why", (_, text, why) => {
    expect(() => parseThemeFileText(text)).toThrow(ThemeFileError);
    expect(() => parseThemeFileText(text)).toThrow(why);
  });
});

describe("a theme's colours", () => {
  const theme = (colors: Record<string, string>, appearance = "light") => parseThemeFile({ version: 1, name: "Sample", appearance, colors });

  it("stay readable when the theme's own are not", () => {
    expectReadable(theme({ canvas: "#ffffff", surface: "#ffffff", text: "#cccccc", textMuted: "#eeeeee", accent: "#ffe600", accentForeground: "#ffffff", focus: "#fafafa", errorForeground: "#ffaaaa" }));
    expectReadable(theme({ canvas: "#101010", surface: "#181818", text: "#222222", textMuted: "#111111", accent: "#200040", accentForeground: "#300050", focus: "#101010" }, "dark"));
  });

  it("put the canvas where a surface is on the other side of light and dark, since one text colour covers them all", () => {
    const mixed = theme({ canvas: "#ffffff", surface: "#ffffff", sidebar: "#1e1e2e", sidebarForeground: "#ffffff", text: "#222222" });
    expect(tokens(mixed).app).toBe("#ffffff");
    expectReadable(mixed);
  });

  it("are painted over the canvas when they are see-through", () => {
    expect(tokens(theme({ canvas: "#ffffff", border: "#00000080" })).border).toBe("#7f7f7f");
  });

  it.each([
    ["#abc", "#aabbcc"],
    ["rgb(255 128 0)", "#ff8000"],
    ["rgba(255, 128, 0, 1)", "#ff8000"],
    ["rgb(100% 0% none)", "#ff0000"],
    ["hsl(263 70% 58%)", "#8249df"],
    ["hsl(0.5turn, 100%, 50%)", "#00ffff"],
    ["oklch(62.8% 0.2577 29.23deg)", "#ff0000"],
    ["oklab(1 0 0)", "#ffffff"],
    ["#12345", null],
    ["rgb(1 2)", null],
    ["hsl(20% 1% 1%)", null],
    ["url(#x)", null],
  ])("read %s as %s", (css, hex) => {
    expect(themeColorToHex(css)).toBe(hex);
  });
});

describe("a theme's CSS", () => {
  it("switches light and dark on the media query design.css uses, and brings the shadows for each", () => {
    const [light, dark] = reviewThemeCss(REVIEW_THEMES.find(theme => theme.id === "t3-code")!).split("@media (prefers-color-scheme: dark)");
    for (const [css, appearance] of [[light, "light"], [dark, "dark"]] as const) {
      expect(css).toContain(`color-scheme: ${appearance};`);
      for (const name of Object.keys(solidColours(appearance))) expect(css).toContain(`--${name}: `);
      expect(css).toContain(`--elevation-md: ${solidColours(appearance)["elevation-md"]};`);
    }
  });

  it("holds one appearance whatever the system asks for, when the theme has only one", () => {
    const night = parseThemeFile({ name: "Night", appearance: "dark", canvas: "#101418", accent: "#ff9d4d" });
    expect(onlyAppearance(night)).toBe("dark");
    expect(reviewThemeCss(night)).not.toContain("@media");
    expect(reviewThemeCss(night)).toContain("color-scheme: dark;");
  });
});
