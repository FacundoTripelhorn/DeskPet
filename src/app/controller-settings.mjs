import { LoadStatus } from "./json-record-store.mjs";
import { DEFAULT_SETTINGS, SETTINGS_VERSION, SettingsNotice, THEME_SOURCE, validateSettingsPatch } from "./settings.mjs";
import { clearSpeechPreview } from "./controller-surfaces.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";

const MS_PER_SECOND = 1000;

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./settings.mjs").Settings} Settings
 * @typedef {import("./settings-store.mjs").SettingsStore} SettingsStore
 * @typedef {(themeSource: string) => void} ApplyTheme
 * @typedef {typeof SettingsNotice[keyof typeof SettingsNotice]} Notice
 * @typedef {{
 *   settings: Settings,
 *   previewMs: number,
 *   previewOverrideMs: number | null,
 *   store: SettingsStore | null,
 *   applyTheme: ApplyTheme,
 *   writable: boolean,
 *   notice: Notice | null,
 *   shortcuts: import("../desktop/shortcut-registry.mjs").ShortcutRegistry | null,
 *   shortcutNotice: { action: string, problem: string } | null,
 * }} Prefs
 */

/**
 * The controller's preferences before anything is loaded. `previewMs` in the options is a
 * test override of the chosen preview duration; `desktopPreviews: false` starts with them off.
 * @param {{
 *   desktopPreviews?: boolean,
 *   previewMs?: number,
 *   settingsStore?: SettingsStore | null,
 *   applyTheme?: ApplyTheme,
 *   shortcutRegistry?: import("../desktop/shortcut-registry.mjs").ShortcutRegistry | null,
 * }} options
 * @returns {Prefs}
 */
export function createPrefs(options) {
  const settings = { ...DEFAULT_SETTINGS, desktopPreviews: options.desktopPreviews !== false };
  const previewOverrideMs = typeof options.previewMs === "number" ? options.previewMs : null;
  return {
    settings,
    previewOverrideMs,
    previewMs: previewOverrideMs ?? settings.previewSeconds * MS_PER_SECOND,
    store: options.settingsStore ?? null,
    applyTheme: typeof options.applyTheme === "function" ? options.applyTheme : () => {},
    writable: true,
    notice: null,
    shortcuts: options.shortcutRegistry ?? null,
    shortcutNotice: null,
  };
}

/**
 * @param {Prefs} prefs
 * @param {Partial<Settings>} patch
 */
function apply(prefs, patch) {
  prefs.settings = { ...prefs.settings, ...patch };
  prefs.previewMs = prefs.previewOverrideMs ?? prefs.settings.previewSeconds * MS_PER_SECOND;
}

/** @param {Prefs} prefs */
const applyTheme = (prefs) => prefs.applyTheme(THEME_SOURCE[prefs.settings.theme]);

/**
 * Reads the saved settings once at start and applies them. A file that cannot be read
 * leaves the defaults in place and is kept: later changes are not written over it.
 * @param {Controller} controller
 */
export async function loadSettings(controller) {
  const prefs = controller.prefs;
  if (prefs.store) {
    const { status, record } = await prefs.store.load();
    if (record) {
      const { theme, desktopPreviews, previewSeconds, petWalks, shortcuts } = record;
      apply(prefs, { theme, desktopPreviews, previewSeconds, petWalks, shortcuts });
    }
    prefs.writable = status === LoadStatus.OK || status === LoadStatus.MISSING;
    if (!prefs.writable) prefs.notice = SettingsNotice.KEPT_FILE;
  }
  applyTheme(prefs);
  if (!controller.closed) controller.publish();
}

/**
 * Applies a validated change at once, in every window, then saves it. A failed save keeps
 * the change for this run and says so in the snapshot.
 * @param {Controller} controller
 * @param {unknown} payload Untrusted renderer input.
 */
export async function updateSettings(controller, payload) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const patch = validateSettingsPatch(payload);
  const prefs = controller.prefs;
  const themeChanged = patch.theme !== undefined && patch.theme !== prefs.settings.theme;
  apply(prefs, patch);
  if (!prefs.settings.desktopPreviews) clearSpeechPreview(controller);
  if (themeChanged) applyTheme(prefs);
  controller.publish();
  await save(controller);
  return controller.snapshot();
}

/**
 * Saves the current settings. A failed write keeps them for this run and says so.
 * @param {Controller} controller
 */
export async function save(controller) {
  const prefs = controller.prefs;
  if (!prefs.store || !prefs.writable) return;
  const saved = await prefs.store.save({ version: SETTINGS_VERSION, ...prefs.settings });
  const notice = saved ? null : SettingsNotice.SAVE_FAILED;
  if (notice === prefs.notice) return;
  prefs.notice = notice;
  if (!controller.closed) controller.publish();
}

/**
 * The settings part of the snapshot.
 * @param {Controller} controller
 */
export function settingsSnapshot(controller) {
  const { shortcuts: _saved, ...settings } = controller.prefs.settings;
  return { ...settings, notice: controller.prefs.notice };
}
