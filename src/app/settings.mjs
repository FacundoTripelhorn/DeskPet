/**
 * DeskPet's preferences: what they can be, their defaults, and how a saved record or a
 * renderer request is checked. Pure data and validation, no Node or Electron, so the
 * panel can share the same names.
 */

import { ShortcutAction, isAcceleratorText } from "../desktop/accelerator.mjs";

/** The saved settings file under Electron's `userData`. */
export const SETTINGS_FILE = "settings.json";
/** The settings format DeskPet writes. Version 2 added saved shortcuts, version 3 walking. */
export const SETTINGS_VERSION = 3;
/** The first format, without shortcuts. It is still read, and written as the current one. */
const SETTINGS_VERSION_WITHOUT_SHORTCUTS = 1;
/** The format with shortcuts but before walking. It is still read, and written as the current one. */
const SETTINGS_VERSION_WITHOUT_WALKING = 2;

/** The person's theme choice. System follows Windows. */
export const Theme = Object.freeze({
  SYSTEM: "system",
  DAY: "day",
  NIGHT: "night",
});

/** Electron's `nativeTheme.themeSource` for each theme choice. */
export const THEME_SOURCE = Object.freeze({
  [Theme.SYSTEM]: "system",
  [Theme.DAY]: "light",
  [Theme.NIGHT]: "dark",
});

/** How long a Reply ready preview stays beside Dinosaurio, in seconds. */
export const PREVIEW_SECONDS = Object.freeze([5, 8, 15]);
const DEFAULT_PREVIEW_SECONDS = 8;

/** The settings fields the renderer may change, each defined once. */
export const SettingKey = Object.freeze({
  THEME: "theme",
  DESKTOP_PREVIEWS: "desktopPreviews",
  PREVIEW_SECONDS: "previewSeconds",
  /** Dinosaurio may take a short walk along the bottom of the screen while nothing is happening. */
  PET_WALKS: "petWalks",
});

/** Why a settings change applies only until DeskPet closes. */
export const SettingsNotice = Object.freeze({
  /** The saved file could not be read, so it is kept as it is and never overwritten. */
  KEPT_FILE: "kept-file",
  /** The last change could not be written. */
  SAVE_FAILED: "save-failed",
});

/**
 * @typedef {typeof Theme[keyof typeof Theme]} ThemeName
 * @typedef {import("../desktop/shortcut-registry.mjs").SavedShortcuts} SavedShortcuts
 * @typedef {{ theme: ThemeName, desktopPreviews: boolean, previewSeconds: number, petWalks: boolean, shortcuts: SavedShortcuts }} Settings
 * @typedef {Settings & { version: typeof SETTINGS_VERSION }} SettingsRecord
 */

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = Object.freeze({
  theme: Theme.SYSTEM,
  desktopPreviews: true,
  previewSeconds: DEFAULT_PREVIEW_SECONDS,
  petWalks: true,
  shortcuts: Object.freeze({}),
});

/** @type {Set<unknown>} */
const THEMES = new Set(Object.values(Theme));
/** @type {Set<string>} */
const KEYS = new Set(Object.values(SettingKey));

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);

/** @type {Record<string, (value: unknown) => boolean>} */
const VALID = {
  [SettingKey.THEME]: (value) => THEMES.has(value),
  [SettingKey.DESKTOP_PREVIEWS]: (value) => typeof value === "boolean",
  [SettingKey.PREVIEW_SECONDS]: (value) => typeof value === "number" && PREVIEW_SECONDS.includes(value),
  [SettingKey.PET_WALKS]: (value) => typeof value === "boolean",
};

/** The settings each older format already had; a later one takes its default when read. */
const OLDER_KEYS = [SettingKey.THEME, SettingKey.DESKTOP_PREVIEWS, SettingKey.PREVIEW_SECONDS];
/** @type {Set<unknown>} */
const READABLE_VERSIONS = new Set([SETTINGS_VERSION, SETTINGS_VERSION_WITHOUT_WALKING, SETTINGS_VERSION_WITHOUT_SHORTCUTS]);

/** @type {Set<string>} */
const SHORTCUT_ACTIONS = new Set(Object.values(ShortcutAction));

/**
 * Saved shortcuts: a known action to a chord, or to null for off. Only the shape is checked
 * here; main checks each chord again before registering it.
 * @param {unknown} value
 * @returns {SavedShortcuts | null}
 */
function parseShortcuts(value) {
  if (!isObject(value)) return null;
  /** @type {Record<string, string | null>} */
  const shortcuts = {};
  for (const [action, chord] of Object.entries(value)) {
    if (!SHORTCUT_ACTIONS.has(action)) return null;
    if (chord !== null && !isAcceleratorText(chord)) return null;
    shortcuts[action] = chord;
  }
  return shortcuts;
}

/**
 * Validates a saved settings file. Anything unexpected, including a newer version, returns
 * null: the caller keeps the defaults and leaves the file alone. Only the fields DeskPet
 * writes are read, so a hand-edited file cannot add settings.
 * @param {unknown} value
 * @returns {SettingsRecord | null}
 */
export function parseSettingsRecord(value) {
  if (!isObject(value)) return null;
  if (!READABLE_VERSIONS.has(value.version)) return null;
  for (const key of value.version === SETTINGS_VERSION ? KEYS : OLDER_KEYS) {
    if (!VALID[key](value[key])) return null;
  }
  const shortcuts = value.version === SETTINGS_VERSION_WITHOUT_SHORTCUTS ? {} : parseShortcuts(value.shortcuts);
  if (!shortcuts) return null;
  return {
    version: SETTINGS_VERSION,
    theme: /** @type {ThemeName} */ (value.theme),
    desktopPreviews: /** @type {boolean} */ (value.desktopPreviews),
    previewSeconds: /** @type {number} */ (value.previewSeconds),
    petWalks: value.version === SETTINGS_VERSION ? /** @type {boolean} */ (value.petWalks) : DEFAULT_SETTINGS.petWalks,
    shortcuts,
  };
}

/**
 * Checks a change the panel asks for: an object with one or more known settings and
 * nothing else, each with an allowed value. Throws on anything else.
 * @param {unknown} payload Untrusted renderer input.
 * @returns {Partial<Omit<Settings, "shortcuts">>}
 */
export function validateSettingsPatch(payload) {
  if (!isObject(payload)) throw new Error("Settings payload must be an object.");
  const keys = Object.keys(payload);
  if (keys.length === 0) throw new Error("Settings payload names no setting.");
  /** @type {Record<string, unknown>} */
  const patch = {};
  for (const key of keys) {
    if (!KEYS.has(key)) throw new Error("Settings payload names an unknown setting.");
    if (!VALID[key](payload[key])) throw new Error("Settings payload has an invalid value.");
    patch[key] = payload[key];
  }
  return /** @type {Partial<Omit<Settings, "shortcuts">>} */ (patch);
}
