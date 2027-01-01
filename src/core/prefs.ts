import { insightSchema, type Insight } from "./reading";
import { EFFORT, MODEL, providerChoice, writerKey, type WriterModel, type ProviderModels } from "./bridge/models";
import { z } from "zod";
import type { ThemePair } from "./appearance/themeChoice";
import { themeColorToHex } from "./appearance/t3/themeColors";
import { MOBILE_THEME_IDS, THEME_COLOR_ROLES, type ThemeDefinition } from "./appearance/t3/themePalettes";
import { FOLD_SECTIONS, type FoldId } from "./types";

/**
 * How the user left the window, and what they chose in Settings. The window's origin changes with each launch's port, so its
 * own storage forgets these; the server keeps them, one row per preference.
 */
export type UiPrefs = {
  /** Pane widths in px; null is the pane's own default. */
  readonly panes: { readonly sidebar: number | null; readonly viewer: number | null };
  /** Layout and line wrapping for the code viewer and its editor. */
  readonly diff: DiffPrefs;
  /** The rows of Also on file the user has open, in page order. A row they open on one item is open on every item. */
  readonly folds: readonly FoldId[];
  /** Whether the sidebar lists a review's items by its reading order, and J, K and Next unreviewed follow it. A review with no reading order ignores it. */
  readonly inOrder: boolean;
  readonly settings: AppSettings;
};

export type DiffPrefs = { readonly layout: "file" | "split" | "unified"; readonly wrap: boolean };
export const DEFAULT_DIFF: DiffPrefs = { layout: "file", wrap: true };

/** `system` follows the OS. */
export type ThemeChoice = "system" | "light" | "dark";
const builtInPalettes = ["review", "blueprint", ...MOBILE_THEME_IDS] as const;
/** The original single-palette preference, read until a light/dark pair is chosen. */
export const PALETTES = [...builtInPalettes, "custom"] as const;
export type PaletteChoice = (typeof PALETTES)[number];
/** System alerts for a thread that couldn't start, raised while the window is in the background. */
export type NotifyChoice = "off" | "silent" | "sound";

const provider = z.enum(["codex", "claudeAgent"]);
const modelDefault = z.strictObject({ model: z.string().regex(MODEL), effort: z.string().regex(EFFORT) });
const modelChoice = modelDefault.extend({ provider });
export const MODEL_GUIDANCE_LIMIT = 4000;
export const writerSettings = {
  allowedWriters: z.array(modelChoice).min(1).max(100)
    .refine(rows => new Set(rows.map(writerKey)).size === rows.length, "Choose each model and reasoning level once.").nullable(),
  modelGuidance: z.string().max(MODEL_GUIDANCE_LIMIT),
};
const savedModel = z.strictObject({ provider, model: modelDefault.shape.model });
const writingModel = savedModel.extend({ effort: modelDefault.shape.effort.optional() });
type SavedModel = z.infer<typeof savedModel>;
export const modelDefaultKey = { codex: "codexDefault", claudeAgent: "claudeDefault" } as const;

/** Pinned choices survive catalogue changes, including a model or level being retired. */
export function preferredModel(settings: AppSettings | undefined, id: SavedModel["provider"], list?: ProviderModels) {
  const pinned = settings?.[modelDefaultKey[id]];
  return pinned ? { provider: id, ...pinned } : providerChoice(id, list);
}

export type AppSettings = {
  readonly sidebarMode?: "docked" | "overlay";
  readonly coverageSection?: boolean;
  readonly furtherLearning?: boolean;
  readonly insights?: readonly Insight[];
  readonly theme: ThemeChoice;
  readonly textSize?: "standard" | "medium" | "large";
  readonly favoriteModels?: readonly SavedModel[];
  readonly defaultProvider?: "auto" | SavedModel["provider"];
  readonly codexDefault?: z.infer<typeof modelDefault> | null;
  /** Unconfigured means only the review writer. Otherwise each entry is an exact model and reasoning level. */
  readonly allowedWriters?: readonly WriterModel[] | null;
  /** Optional selection preferences, shared only with the review orchestrator. */
  readonly modelGuidance?: string;
  readonly orchestratorModel?: WriterModel | null;
  readonly claudeDefault?: z.infer<typeof modelDefault> | null;
  /** A pinned model or the review provider's default. Older builds stored just the provider. */
  readonly textProvider?: "review" | z.infer<typeof writingModel> | SavedModel["provider"];
  readonly palette: PaletteChoice;
  /** The original single import, migrated on the first library edit. */
  readonly customTheme: ThemeDefinition | null;
  readonly savedThemes?: readonly ThemeDefinition[];
  readonly themePair?: ThemePair;
  readonly notifications: NotifyChoice;
  /** Download a newer release as soon as a check finds one. Off, a check only says there is one. */
  readonly autoUpdate: boolean;
};

export const DEFAULT_SETTINGS: AppSettings = { theme: "system", palette: "review", customTheme: null, notifications: "sound", autoUpdate: true };

export type UiPrefsPatch = {
  /** Compare against what the editor saw so an old window cannot resurrect a forgotten entry. */
  readonly previousInsights?: readonly Insight[];
  readonly panes?: { readonly sidebar?: number; readonly viewer?: number };
  readonly diff?: DiffPrefs;
  /** Replaces the list of open folds. */
  readonly folds?: readonly FoldId[];
  readonly inOrder?: boolean;
  readonly settings?: Partial<AppSettings>;
};

export const NO_PREFS: UiPrefs = {
  panes: { sidebar: null, viewer: null },
  diff: DEFAULT_DIFF,
  folds: [],
  inOrder: false,
  settings: DEFAULT_SETTINGS,
};

const width = z.number().int().min(120).max(2400);
const diff: z.ZodType<DiffPrefs> = z.strictObject({ layout: z.enum(["file", "split", "unified"]), wrap: z.boolean() });
/** The folds among `ids` that the app knows, each once and in page order. */
const knownFolds = (ids: readonly unknown[]): FoldId[] => FOLD_SECTIONS.filter((id) => ids.includes(id));

const themeColour = z.string().max(96).refine((v) => themeColorToHex(v) !== null, "must be a literal CSS color");
const themeColours = z.record(z.enum(THEME_COLOR_ROLES), themeColour);
/** Legacy imports contain colours alone. Library entries can also carry syntax rules and custom CSS. */
const customTheme = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  label: z.string().trim().min(1).max(48),
  appearance: z.enum(["light", "dark"]),
  colors: themeColours,
  variants: z.partialRecord(z.enum(["light", "dark"]), themeColours).optional(),
});

/** Match T3 Code’s per-theme CSS limit in UTF-16 code units. */
export const MAX_THEME_CSS = 100_000;
const syntaxStyle = z.strictObject({
  color: themeColour.optional(),
  font_style: z.enum(["normal", "italic"]).optional(),
  font_weight: z.union([z.literal(400), z.literal(700)]).optional(),
});
export const themeExtras = z.strictObject({
  css: z.string().max(MAX_THEME_CSS).optional(),
  syntax: z.partialRecord(z.enum(["light", "dark"]), z.record(z.string().max(96), syntaxStyle)).optional(),
});
const savedTheme = customTheme.extend(themeExtras.shape);

const themeKey = z.union([z.enum(builtInPalettes), z.string().regex(/^saved:[a-z0-9][a-z0-9-]{0,47}$/)]);

/** One schema per setting, so each stored row reads back on its own and a bad one costs only itself. */
const SETTING = {
  sidebarMode: z.enum(["docked", "overlay"]),
  coverageSection: z.boolean(),
  furtherLearning: z.boolean(),
  insights: z.array(insightSchema).max(200),
  theme: z.enum(["system", "light", "dark"]),
  textSize: z.enum(["standard", "medium", "large"]),
  favoriteModels: z.array(savedModel).max(100),
  defaultProvider: z.union([z.literal("auto"), provider]),
  codexDefault: modelDefault.nullable(),
  claudeDefault: modelDefault.nullable(),
  orchestratorModel: modelChoice.nullable(),
  ...writerSettings,
  textProvider: z.union([z.enum(["review", "codex", "claudeAgent"]), writingModel]),
  palette: z.enum(PALETTES),
  customTheme: customTheme.nullable(),
  themePair: z.strictObject({ light: themeKey, dark: themeKey }),
  savedThemes: z.array(savedTheme).refine(themes => new Set(themes.map(t => t.id)).size === themes.length, "Duplicate theme id."),
  notifications: z.enum(["off", "silent", "sound"]),
  autoUpdate: z.boolean(),
} satisfies { [K in keyof AppSettings]: z.ZodType<AppSettings[K]> };
const isSetting = (name: string): name is keyof AppSettings => Object.hasOwn(SETTING, name);

export const uiPrefsPatch: z.ZodType<UiPrefsPatch> = z.strictObject({
  panes: z.strictObject({ sidebar: width.optional(), viewer: width.optional() }).optional(),
  diff: diff.optional(),
  folds: z.array(z.enum(FOLD_SECTIONS)).optional(),
  inOrder: z.boolean().optional(),
  settings: z.strictObject(SETTING).partial().optional(),
  previousInsights: SETTING.insights.optional(),
});

/** The settings `patch` names, without the ones it leaves out. */
const namedSettings = (patch: Partial<AppSettings> | undefined): [keyof AppSettings, unknown][] =>
  Object.entries(patch ?? {}).filter(([name, value]) => isSetting(name) && value !== undefined) as [keyof AppSettings, unknown][];

/** One stored row per preference, so changing one never rewrites another. */
export function prefRows(patch: UiPrefsPatch): [key: string, value: unknown][] {
  const rows: [string, unknown][] = [];
  if (patch.panes?.sidebar !== undefined) rows.push(["pane.sidebar", patch.panes.sidebar]);
  if (patch.panes?.viewer !== undefined) rows.push(["pane.viewer", patch.panes.viewer]);
  if (patch.diff !== undefined) rows.push(["diff", patch.diff]);
  if (patch.folds !== undefined) rows.push(["folds", knownFolds(patch.folds)]);
  if (patch.inOrder !== undefined) rows.push(["inOrder", patch.inOrder]);
  for (const [name, value] of namedSettings(patch.settings)) rows.push([`setting.${name}`, value]);
  return rows;
}

/**
 * The stored rows read back. A row an older or newer build wrote in another shape is skipped, not trusted, and so is a
 * key this build doesn't know, such as the thread mode an earlier one kept.
 */
export function readPrefs(rows: readonly { readonly key: string; readonly json: string }[]): UiPrefs {
  let prefs: UiPrefs = NO_PREFS;
  for (const { key, json } of rows) {
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      continue;
    }
    if (key === "pane.sidebar" || key === "pane.viewer") {
      const w = width.safeParse(value);
      if (w.success) prefs = { ...prefs, panes: { ...prefs.panes, [key.slice(5)]: w.data } };
    } else if (key === "diff") {
      const d = diff.safeParse(value);
      if (d.success) prefs = { ...prefs, diff: d.data };
    } else if (key === "folds") {
      // An id another build stored and this one doesn't know is dropped, and the rest of the list stands.
      if (Array.isArray(value)) prefs = { ...prefs, folds: knownFolds(value) };
    } else if (key === "inOrder") {
      if (typeof value === "boolean") prefs = { ...prefs, inOrder: value };
    } else if (key.startsWith("setting.")) {
      const name = key.slice(8);
      if (name === "insights" && Array.isArray(value)) {
        const insights = value.slice(0, 200).flatMap(row => {
          const parsed = insightSchema.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        });
        prefs = { ...prefs, settings: { ...prefs.settings, insights } };
        continue;
      }
      const s = isSetting(name) ? SETTING[name].safeParse(value) : null;
      if (s?.success) prefs = { ...prefs, settings: { ...prefs.settings, [name]: s.data } };
    }
  }
  return prefs;
}

/** `prefs` with `patch` applied, as the server will store it, so the window needn't wait for the answer. */
export function applyPrefs(prefs: UiPrefs, patch: UiPrefsPatch): UiPrefs {
  return {
    panes: { ...prefs.panes, ...patch.panes },
    diff: patch.diff ?? prefs.diff,
    folds: patch.folds === undefined ? prefs.folds : knownFolds(patch.folds),
    inOrder: patch.inOrder ?? prefs.inOrder,
    settings: { ...prefs.settings, ...Object.fromEntries(namedSettings(patch.settings)) },
  };
}
