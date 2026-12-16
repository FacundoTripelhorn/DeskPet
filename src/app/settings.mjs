/**
 * DeskPet's preferences: what they can be, their defaults, and how a saved record or a
 * renderer request is checked. Pure data and validation, no Node or Electron, so the
 * panel can share the same names.
 */

/** The saved settings file under Electron's `userData`. */
export const SETTINGS_FILE = "settings.json";
/** The only settings format DeskPet writes and reads. */
export const SETTINGS_VERSION = 1;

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
 * @typedef {{ theme: ThemeName, desktopPreviews: boolean, previewSeconds: number }} Settings
 * @typedef {Settings & { version: typeof SETTINGS_VERSION }} SettingsRecord
 */

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = Object.freeze({
  theme: Theme.SYSTEM,
  desktopPreviews: true,
  previewSeconds: DEFAULT_PREVIEW_SECONDS,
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
};

/**
 * Validates a saved settings file. Anything unexpected, including a newer version, returns
 * null: the caller keeps the defaults and leaves the file alone. Only the fields DeskPet
 * writes are read, so a hand-edited file cannot add settings.
 * @param {unknown} value
 * @returns {SettingsRecord | null}
 */
export function parseSettingsRecord(value) {
  if (!isObject(value) || value.version !== SETTINGS_VERSION) return null;
  for (const key of KEYS) {
    if (!VALID[key](value[key])) return null;
  }
  return {
    version: SETTINGS_VERSION,
    theme: /** @type {ThemeName} */ (value.theme),
    desktopPreviews: /** @type {boolean} */ (value.desktopPreviews),
    previewSeconds: /** @type {number} */ (value.previewSeconds),
  };
}

/**
 * Checks a change the panel asks for: an object with one or more known settings and
 * nothing else, each with an allowed value. Throws on anything else.
 * @param {unknown} payload Untrusted renderer input.
 * @returns {Partial<Settings>}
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
  return /** @type {Partial<Settings>} */ (patch);
}
