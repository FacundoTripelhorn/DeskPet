import assert from "node:assert/strict";
import test from "node:test";
import { ShortcutAction } from "../desktop/accelerator.mjs";
import {
  DEFAULT_SETTINGS,
  PREVIEW_SECONDS,
  SETTINGS_VERSION,
  SettingKey,
  THEME_SOURCE,
  Theme,
  parseSettingsRecord,
  validateSettingsPatch,
} from "./settings.mjs";

const SAVED = Object.freeze({ version: SETTINGS_VERSION, theme: Theme.NIGHT, desktopPreviews: false, previewSeconds: PREVIEW_SECONDS[0], shortcuts: { [ShortcutAction.SUMMON]: "CommandOrControl+Alt+K", [ShortcutAction.HISTORY]: null } });
const PREVIOUS_VERSION = 1;
const UNLISTED_SECONDS = 9;
const NEWER_VERSION = SETTINGS_VERSION + 1;

test("the defaults follow Windows, show previews, and keep the eight-second preview", () => {
  assert.deepEqual(DEFAULT_SETTINGS, { theme: Theme.SYSTEM, desktopPreviews: true, previewSeconds: 8, shortcuts: {} });
  assert.ok(PREVIEW_SECONDS.includes(DEFAULT_SETTINGS.previewSeconds));
});

test("every theme maps to one Electron theme source", () => {
  assert.deepEqual(THEME_SOURCE, { [Theme.SYSTEM]: "system", [Theme.DAY]: "light", [Theme.NIGHT]: "dark" });
});

test("a saved record is read only when every field is valid", () => {
  assert.deepEqual(parseSettingsRecord(SAVED), SAVED);
  assert.deepEqual(parseSettingsRecord({ ...SAVED, extra: "ignored" }), SAVED, "unknown fields are dropped");
  const { shortcuts: _shortcuts, ...previous } = SAVED;
  assert.deepEqual(parseSettingsRecord({ ...previous, version: PREVIOUS_VERSION }), { ...SAVED, shortcuts: {} }, "a file from before shortcuts still loads");
  for (const bad of [
    null,
    [],
    "settings",
    { ...SAVED, version: NEWER_VERSION },
    { ...SAVED, theme: "sepia" },
    { ...SAVED, desktopPreviews: "yes" },
    { ...SAVED, previewSeconds: UNLISTED_SECONDS },
    { version: SETTINGS_VERSION, theme: Theme.DAY },
    { ...SAVED, shortcuts: { quit: "CommandOrControl+Q" } },
    { ...SAVED, shortcuts: { [ShortcutAction.SUMMON]: 5 } },
    { ...SAVED, shortcuts: { [ShortcutAction.SUMMON]: "Ctrl + Alt" } },
    { ...SAVED, shortcuts: null },
  ]) {
    assert.equal(parseSettingsRecord(bad), null);
  }
});

test("a change from the panel names known settings with allowed values, and nothing else", () => {
  assert.deepEqual(validateSettingsPatch({ [SettingKey.THEME]: Theme.DAY }), { theme: Theme.DAY });
  assert.deepEqual(
    validateSettingsPatch({ desktopPreviews: false, previewSeconds: PREVIEW_SECONDS[2] }),
    { desktopPreviews: false, previewSeconds: PREVIEW_SECONDS[2] },
  );
  assert.throws(() => validateSettingsPatch(null), /must be an object/);
  assert.throws(() => validateSettingsPatch([]), /must be an object/);
  assert.throws(() => validateSettingsPatch({}), /names no setting/);
  assert.throws(() => validateSettingsPatch({ theme: Theme.DAY, path: "C:\\" }), /unknown setting/);
  assert.throws(() => validateSettingsPatch({ version: SETTINGS_VERSION }), /unknown setting/);
  assert.throws(() => validateSettingsPatch({ theme: "light" }), /invalid value/, "Electron's names are not theme choices");
  assert.throws(() => validateSettingsPatch({ previewSeconds: UNLISTED_SECONDS }), /invalid value/);
  assert.throws(() => validateSettingsPatch({ previewSeconds: "8" }), /invalid value/);
});
