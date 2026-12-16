/**
 * The preferences and global shortcuts every visual fixture shows: default preferences, and
 * one shortcut of each kind (active default, turned off, taken by another app).
 */
import { DEFAULT_SETTINGS } from "../../../src/app/settings.mjs";
import { ShortcutAction, ShortcutProblem, ShortcutSource } from "../../../src/desktop/accelerator.mjs";
import { DEFAULT_QUICK_BUBBLE_SHORTCUT, DEFAULT_SUMMON_SHORTCUT } from "../../../src/desktop/shortcut.mjs";
import type { SettingsState, ShortcutsState } from "../../../src/renderer/types";

const { shortcuts: _saved, ...preferences } = DEFAULT_SETTINGS;

export const SETTINGS_FIXTURE: { settings: SettingsState; shortcuts: ShortcutsState } = {
  settings: { ...preferences, notice: null },
  shortcuts: {
    items: [
      { action: ShortcutAction.SUMMON, accelerator: DEFAULT_SUMMON_SHORTCUT, label: "Ctrl+Alt+Shift+D", source: ShortcutSource.DEFAULT, registered: true, problem: null, editable: true },
      { action: ShortcutAction.HISTORY, accelerator: null, label: "", source: ShortcutSource.SAVED, registered: false, problem: null, editable: true },
      { action: ShortcutAction.QUICK_BUBBLE, accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT, label: "Ctrl+Alt+Shift+B", source: ShortcutSource.DEFAULT, registered: false, problem: ShortcutProblem.UNAVAILABLE, editable: true },
    ],
    recording: false,
    notice: null,
  },
};
