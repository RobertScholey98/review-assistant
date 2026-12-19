// Extracted from T3 Code, apps/web/src/themePalette.ts
// Source: https://github.com/pingdotgg/t3code at f85d80f8aef5ef4b7fc741dd0b34b1638911cafc
// Copyright (c) 2026 T3 Tools Inc. MIT License; see ./LICENSE.
//
// Changed here: errors are plain English ThemeFileErrors, and parseThemeFile also reads the files T3 publishes from its
// themes folder, which may leave out the version, the id, and, with a canvas and an accent, the colors. The css, syntax,
// collection and managed fields are left unread: css targets T3's own elements, and nothing here uses the rest.

import { createVividThemeColors, getDefaultThemeColors, toCanonicalThemeColor } from "./themeColors";
import {
  THEME_COLOR_ROLES,
  UNPUBLISHABLE_THEME_IDS,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from "./themePalettes";

export const THEME_FILE_VERSION = 1 as const;
const THEME_COLOR_ROLE_SET: ReadonlySet<string> = new Set(THEME_COLOR_ROLES);
type ThemeColorOverrides = Readonly<Partial<Record<ThemeColorRole, string>>>;

/** A theme file that can't be used. The message is written for the user. */
export class ThemeFileError extends Error {
  override readonly name = "ThemeFileError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isThemeAppearance(value: unknown): value is ThemeAppearance {
  return value === "light" || value === "dark";
}

function isThemeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,47})$/.test(value);
}

function isThemeLabel(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 48;
}

function normalizeThemeName(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}

function themeNameSlug(normalizedName: string): string {
  return normalizedName.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

const NON_LATIN_LETTER_OR_NUMBER = /(?![\p{Script=Latin}0-9])[\p{L}\p{N}]/u;

export function themeIdFromName(name: string): string {
  const label = normalizeThemeName(name);
  if (!label) return "custom-theme";
  const slug = themeNameSlug(label);
  if (slug && !NON_LATIN_LETTER_OR_NUMBER.test(label)) return slug.slice(0, 48);

  // The slug drops other scripts, so these names hash to stay apart. The slug's end survives the
  // length cut because numbered copies are told apart by it.
  let hash = 2_166_136_261;
  for (let index = 0; index < label.length; index += 1) {
    hash ^= label.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  const hashed = `theme-${(hash >>> 0).toString(36)}`;
  const tail = slug.slice(hashed.length + 1 - 48).replace(/^-+/, "");
  return tail ? `${hashed}-${tail}` : hashed;
}

function parseThemeColorOverrides(value: unknown): ThemeColorOverrides {
  if (!isRecord(value)) throw new ThemeFileError("Theme colors must be objects.");

  const overrides: Partial<Record<ThemeColorRole, string>> = {};
  for (const [role, color] of Object.entries(value)) {
    if (!THEME_COLOR_ROLE_SET.has(role)) {
      throw new ThemeFileError(`"${role}" is not a supported theme color role.`);
    }
    const normalized = toCanonicalThemeColor(color);
    if (!normalized) {
      throw new ThemeFileError(`The color for "${role}" must be a literal CSS color such as oklch(0.62 0.2 280).`);
    }
    overrides[role as ThemeColorRole] = normalized;
  }
  if (Object.keys(overrides).length === 0) {
    throw new ThemeFileError("Add at least one color role to the theme file.");
  }
  return overrides;
}

function parseThemeSeedColor(name: string, value: unknown): string {
  if (typeof value !== "string" || !toCanonicalThemeColor(value)) {
    throw new ThemeFileError(`The theme's "${name}" must be a literal CSS color.`);
  }
  return value;
}

/** A theme file's text, as the user picks or pastes it. `fileId` is as for `parseThemeFile`. */
export function parseThemeFileText(text: string, fileId?: string): ThemeDefinition {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ThemeFileError("This theme file isn't valid JSON.");
  }
  return parseThemeFile(value, fileId);
}

/** `fileId` names a theme with no id of its own: a published T3 theme's id is its file name without `.json`. */
export function parseThemeFile(value: unknown, fileId?: string): ThemeDefinition {
  if (!isRecord(value)) {
    throw new ThemeFileError("Theme files must contain a JSON object.");
  }
  if (value.version !== undefined && value.version !== THEME_FILE_VERSION) {
    throw new ThemeFileError(`This theme file uses an unsupported version. Expected ${THEME_FILE_VERSION}.`);
  }

  const name = value.name;
  const appearance = value.appearance;
  const rawColors = value.colors;
  if (!isThemeLabel(name))
    throw new ThemeFileError("Theme files need a name (48 characters or fewer).");
  if (!isThemeAppearance(appearance)) {
    throw new ThemeFileError('Theme files need an appearance of "light" or "dark".');
  }
  const seeded = value.canvas !== undefined && value.accent !== undefined;
  if (!isRecord(rawColors) && !(rawColors === undefined && seeded)) throw new ThemeFileError("Theme files need a colors object.");

  const id = value.id ?? fileId ?? themeIdFromName(name);
  if (!isThemeId(id)) {
    throw new ThemeFileError("Theme ids may only contain lowercase letters, numbers, and hyphens.");
  }
  if (UNPUBLISHABLE_THEME_IDS.has(id)) {
    throw new ThemeFileError(`The theme id "${id}" is reserved.`);
  }

  const overrides = rawColors === undefined ? {} : parseThemeColorOverrides(rawColors);
  const fallback = seeded
      ? createVividThemeColors(
          appearance,
          parseThemeSeedColor("canvas", value.canvas),
          parseThemeSeedColor("accent", value.accent),
        )
      : getDefaultThemeColors(appearance);
  const variants: Partial<Record<ThemeAppearance, ThemeColors>> = {};
  if (value.variants !== undefined) {
    if (!isRecord(value.variants))
      throw new ThemeFileError("Theme variants must be an object.");
    for (const [variantAppearance, variantColors] of Object.entries(value.variants)) {
      if (!isThemeAppearance(variantAppearance)) {
        throw new ThemeFileError('Theme variants may only be named "light" or "dark".');
      }
      if (variantAppearance === appearance) {
        throw new ThemeFileError(`Theme variants must not repeat the base appearance "${appearance}".`);
      }
      const variantFallback = getDefaultThemeColors(variantAppearance);
      variants[variantAppearance] = {
        ...variantFallback,
        ...parseThemeColorOverrides(variantColors),
      };
    }
  }

  return {
    id,
    label: name.trim(),
    appearance,
    colors: { ...fallback, ...overrides },
    ...(Object.keys(variants).length > 0 ? { variants } : {}),
  };
}
