import { z } from "zod";
import { FOLD_SECTIONS, type FoldId, type ThreadMode } from "./types";

/**
 * How the user left the window, and what they chose in Settings. The window's origin changes with each launch's port, so its
 * own storage forgets these; the server keeps them, one row per preference.
 */
export type UiPrefs = {
  /** Pane widths in px; null is the pane's own default. */
  readonly panes: { readonly sidebar: number | null; readonly viewer: number | null };
  /** How a file's diff is laid out, and whether a unified diff wraps. */
  readonly diff: DiffPrefs;
  /** The mode the thread composer starts on: the user's last choice. */
  readonly threadMode: ThreadMode;
  /** The folds of an item page the user has open, in page order. A fold they open on one item is open on every item. */
  readonly folds: readonly FoldId[];
  /** Whether the sidebar lists a review's items by its reading order, and J, K and Next unreviewed follow it. A review with no reading order ignores it. */
  readonly inOrder: boolean;
  readonly settings: AppSettings;
};

export type DiffPrefs = { readonly layout: "split" | "unified"; readonly wrap: boolean };
export const DEFAULT_DIFF: DiffPrefs = { layout: "split", wrap: false };

/** `system` follows the OS. */
export type ThemeChoice = "system" | "light" | "dark";
/** System alerts for a thread that couldn't start, raised while the window is in the background. */
export type NotifyChoice = "off" | "silent" | "sound";

/**
 * The choices Settings holds. The main process acts on `theme`, `autoUpdate` and `skillUpdate`, since it owns the
 * native theme, the updater and the skill copy; the window acts on the rest.
 */
export type AppSettings = {
  readonly theme: ThemeChoice;
  readonly notifications: NotifyChoice;
  /** Download a newer release as soon as a check finds one. Off, a check only says there is one. */
  readonly autoUpdate: boolean;
  /** Copy the bundled /use-review skill to ~/.claude each time the app starts. */
  readonly skillUpdate: boolean;
};

export const DEFAULT_SETTINGS: AppSettings = { theme: "system", notifications: "sound", autoUpdate: true, skillUpdate: true };

export type UiPrefsPatch = {
  readonly panes?: { readonly sidebar?: number; readonly viewer?: number };
  readonly diff?: DiffPrefs;
  readonly threadMode?: ThreadMode;
  /** Replaces the list of open folds. */
  readonly folds?: readonly FoldId[];
  readonly inOrder?: boolean;
  readonly settings?: Partial<AppSettings>;
};

export const NO_PREFS: UiPrefs = {
  panes: { sidebar: null, viewer: null },
  diff: DEFAULT_DIFF,
  threadMode: "worktree",
  folds: [],
  inOrder: false,
  settings: DEFAULT_SETTINGS,
};

const width = z.number().int().min(120).max(2400);
const diff: z.ZodType<DiffPrefs> = z.strictObject({ layout: z.enum(["split", "unified"]), wrap: z.boolean() });
const threadMode = z.enum(["worktree", "tip"]);
/** The folds among `ids` that the app knows, each once and in page order. */
const knownFolds = (ids: readonly unknown[]): FoldId[] => FOLD_SECTIONS.filter((id) => ids.includes(id));

/** One schema per setting, so each stored row reads back on its own and a bad one costs only itself. */
const SETTING = {
  theme: z.enum(["system", "light", "dark"]),
  notifications: z.enum(["off", "silent", "sound"]),
  autoUpdate: z.boolean(),
  skillUpdate: z.boolean(),
} satisfies { [K in keyof AppSettings]: z.ZodType<AppSettings[K]> };
const isSetting = (name: string): name is keyof AppSettings => Object.hasOwn(SETTING, name);

export const uiPrefsPatch: z.ZodType<UiPrefsPatch> = z.strictObject({
  panes: z.strictObject({ sidebar: width.optional(), viewer: width.optional() }).optional(),
  diff: diff.optional(),
  threadMode: threadMode.optional(),
  folds: z.array(z.enum(FOLD_SECTIONS)).optional(),
  inOrder: z.boolean().optional(),
  settings: z.strictObject(SETTING).partial().optional(),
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
  if (patch.threadMode !== undefined) rows.push(["thread.mode", patch.threadMode]);
  if (patch.folds !== undefined) rows.push(["folds", knownFolds(patch.folds)]);
  if (patch.inOrder !== undefined) rows.push(["inOrder", patch.inOrder]);
  for (const [name, value] of namedSettings(patch.settings)) rows.push([`setting.${name}`, value]);
  return rows;
}

/** The stored rows read back. A row an older or newer build wrote in another shape is skipped, not trusted. */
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
    } else if (key === "thread.mode") {
      const m = threadMode.safeParse(value);
      if (m.success) prefs = { ...prefs, threadMode: m.data };
    } else if (key === "folds") {
      // An id another build stored and this one doesn't know is dropped, and the rest of the list stands.
      if (Array.isArray(value)) prefs = { ...prefs, folds: knownFolds(value) };
    } else if (key === "inOrder") {
      if (typeof value === "boolean") prefs = { ...prefs, inOrder: value };
    } else if (key.startsWith("setting.")) {
      const name = key.slice(8);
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
    threadMode: patch.threadMode ?? prefs.threadMode,
    folds: patch.folds === undefined ? prefs.folds : knownFolds(patch.folds),
    inOrder: patch.inOrder ?? prefs.inOrder,
    settings: { ...prefs.settings, ...Object.fromEntries(namedSettings(patch.settings)) },
  };
}
