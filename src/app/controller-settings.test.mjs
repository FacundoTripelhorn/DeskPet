import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController } from "./controller.mjs";
import { DEFAULT_SETTINGS, PREVIEW_SECONDS, SETTINGS_FILE, SETTINGS_VERSION, SettingsNotice, THEME_SOURCE, Theme } from "./settings.mjs";
import { SettingsStore } from "./settings-store.mjs";

const MS_PER_SECOND = 1000;
const SHORT_SECONDS = PREVIEW_SECONDS[0];
const SAVED = Object.freeze({ version: SETTINGS_VERSION, theme: Theme.NIGHT, desktopPreviews: false, previewSeconds: SHORT_SECONDS, petWalks: false, shortcuts: {} });
const CORRUPT_TEXT = "{not json";

function setup({ fileText = /** @type {string | null} */ (null), fs = undefined } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "deskpet-prefs-")), SETTINGS_FILE);
  if (fileText !== null) writeFileSync(file, fileText);
  const themes = /** @type {string[]} */ ([]);
  const controller = new DeskPetController({
    resolveLaunch: () => ({ command: "agent", args: [] }),
    settingsStore: new SettingsStore({ file, fs }),
    applyTheme: (source) => themes.push(source),
  });
  return { controller, file, themes };
}

test("with no saved file, the defaults apply and System theme is set once", async () => {
  const { controller, themes } = setup();
  await controller.loadSettings();
  const { shortcuts: _shortcuts, ...defaults } = DEFAULT_SETTINGS;
  assert.deepEqual(controller.snapshot().settings, { ...defaults, notice: null });
  assert.deepEqual(themes, [THEME_SOURCE[Theme.SYSTEM]]);
});

test("saved settings apply at start: theme, previews and their duration", async () => {
  const { controller, themes } = setup({ fileText: JSON.stringify(SAVED) });
  await controller.loadSettings();
  const { version: _version, shortcuts: _shortcuts, ...saved } = SAVED;
  assert.deepEqual(controller.snapshot().settings, { ...saved, notice: null });
  assert.deepEqual(themes, [THEME_SOURCE[Theme.NIGHT]]);
  assert.equal(controller.prefs.previewMs, SHORT_SECONDS * MS_PER_SECOND);
});

test("a change applies at once, sets the theme only when it changed, and is saved", async () => {
  const { controller, file, themes } = setup();
  await controller.loadSettings();
  const day = await controller.updateSettings({ theme: Theme.DAY });
  assert.equal(day.settings.theme, Theme.DAY);
  await controller.updateSettings({ previewSeconds: SHORT_SECONDS });
  assert.deepEqual(themes, [THEME_SOURCE[Theme.SYSTEM], THEME_SOURCE[Theme.DAY]]);
  assert.equal(controller.prefs.previewMs, SHORT_SECONDS * MS_PER_SECOND);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    version: SETTINGS_VERSION, theme: Theme.DAY, desktopPreviews: true, previewSeconds: SHORT_SECONDS, petWalks: true, shortcuts: {},
  });
  await controller.updateSettings({ theme: Theme.SYSTEM });
  assert.equal(themes.at(-1), THEME_SOURCE[Theme.SYSTEM], "choosing System again follows Windows");
});

test("a settings file that cannot be read is kept, never overwritten, and the panel says so", async () => {
  const { controller, file, themes } = setup({ fileText: CORRUPT_TEXT });
  await controller.loadSettings();
  assert.equal(controller.snapshot().settings.notice, SettingsNotice.KEPT_FILE);
  assert.deepEqual(themes, [THEME_SOURCE[Theme.SYSTEM]]);
  const changed = await controller.updateSettings({ theme: Theme.NIGHT });
  assert.equal(changed.settings.theme, Theme.NIGHT, "the change still applies for this run");
  assert.equal(readFileSync(file, "utf8"), CORRUPT_TEXT);
});

test("a failed save keeps the change for this run and says it was not saved", async () => {
  const failing = {
    stat: async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); },
    readFile: async () => "",
    mkdir: async () => undefined,
    writeFile: async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); },
    rename: async () => undefined,
  };
  const { controller } = setup({ fs: failing });
  await controller.loadSettings();
  const after = await controller.updateSettings({ desktopPreviews: false });
  assert.equal(after.settings.desktopPreviews, false);
  assert.equal(after.settings.notice, SettingsNotice.SAVE_FAILED);
});

test("turning previews off drops a showing preview but changes nothing about unread replies", async () => {
  const { controller } = setup();
  await controller.loadSettings();
  controller.speechPreview = { messageId: "reply-1", text: "Done", conversationId: null };
  const unreadBefore = controller.snapshot().unread;
  const after = await controller.updateSettings({ desktopPreviews: false });
  assert.equal(after.speechPreview, null);
  assert.deepEqual(after.unread, unreadBefore);
});

test("an invalid change is refused before anything applies", async () => {
  const { controller, themes } = setup();
  await controller.loadSettings();
  await assert.rejects(() => controller.updateSettings({ theme: Theme.DAY, extra: true }), /unknown setting/);
  assert.equal(controller.snapshot().settings.theme, Theme.SYSTEM);
  assert.equal(themes.length, 1);
});

test("Quit waits for a settings change that is still being written", async () => {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  let written = false;
  const slow = {
    stat: async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); },
    readFile: async () => "",
    mkdir: async () => undefined,
    writeFile: async () => { await gate; written = true; },
    rename: async () => undefined,
  };
  const { controller } = setup({ fs: slow });
  await controller.loadSettings();
  const change = controller.updateSettings({ theme: Theme.DAY });
  let quit = false;
  const quitting = controller.shutdown().then(() => { quit = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quit, false, "Quit is still waiting for the write");
  release();
  await quitting;
  await change;
  assert.equal(written, true);
});
