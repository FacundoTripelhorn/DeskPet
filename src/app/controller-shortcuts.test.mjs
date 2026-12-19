import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Platform, ShortcutAction, ShortcutChange, ShortcutProblem, ShortcutSource } from "../desktop/accelerator.mjs";
import { ShortcutRegistry } from "../desktop/shortcut-registry.mjs";
import { DEFAULT_SUMMON_SHORTCUT } from "../desktop/shortcut.mjs";
import { DeskPetController } from "./controller.mjs";
import { IpcAction, dispatchIpc } from "./ipc.mjs";
import { SETTINGS_FILE, SETTINGS_VERSION, Theme } from "./settings.mjs";
import { SettingsStore } from "./settings-store.mjs";

const NEW_CHORD = "CommandOrControl+Alt+K";
const PRESS_K = Object.freeze({ code: "KeyK", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false });
const PRESS_COPY = Object.freeze({ code: "KeyC", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
const PREVIOUS_VERSION = 1;

function setup({ fileText = /** @type {string | null} */ (null), setTimer = /** @type {((fn: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined} */ (undefined) } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "deskpet-shortcuts-")), SETTINGS_FILE);
  if (fileText !== null) writeFileSync(file, fileText);
  const active = new Set();
  const globalShortcut = {
    register: (/** @type {string} */ accelerator) => { active.add(accelerator); return true; },
    isRegistered: (/** @type {string} */ accelerator) => active.has(accelerator),
    unregister: (/** @type {string} */ accelerator) => { active.delete(accelerator); },
  };
  const noop = () => {};
  const registry = new ShortcutRegistry({
    globalShortcut,
    platform: Platform.WINDOWS,
    ...(setTimer ? { setTimer, clearTimer: noop } : {}),
    handlers: { [ShortcutAction.SUMMON]: noop, [ShortcutAction.HISTORY]: noop, [ShortcutAction.QUICK_BUBBLE]: noop },
  });
  const controller = new DeskPetController({
    resolveLaunch: () => ({ command: "agent", args: [] }),
    settingsStore: new SettingsStore({ file }),
    shortcutRegistry: registry,
  });
  return { controller, registry, file, active };
}

/** @param {DeskPetController} controller */
async function started(controller) {
  await controller.loadSettings();
  controller.prefs.shortcuts?.start(controller.prefs.settings.shortcuts);
}

test("a recorded chord is registered, shown, and saved; reset forgets it", async () => {
  const { controller, file, active } = setup();
  await started(controller);
  const changed = await dispatchIpc(controller, IpcAction.CHANGE_SHORTCUT, { action: ShortcutAction.SUMMON, change: ShortcutChange.SET, press: PRESS_K });
  const summon = changed.shortcuts.items.find((/** @type {{ action: string }} */ item) => item.action === ShortcutAction.SUMMON);
  assert.equal(summon.accelerator, NEW_CHORD);
  assert.equal(summon.source, ShortcutSource.SAVED);
  assert.equal(active.has(NEW_CHORD), true);
  assert.equal(active.has(DEFAULT_SUMMON_SHORTCUT), false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).shortcuts, { [ShortcutAction.SUMMON]: NEW_CHORD });
  assert.equal("shortcuts" in changed.settings, false, "the saved map stays in main");

  await controller.changeShortcut({ action: ShortcutAction.SUMMON, change: ShortcutChange.RESET });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).shortcuts, {});
  assert.equal(active.has(DEFAULT_SUMMON_SHORTCUT), true);
});

test("turning a shortcut off is saved as off and survives a restart", async () => {
  const first = setup();
  await started(first.controller);
  await first.controller.changeShortcut({ action: ShortcutAction.HISTORY, change: ShortcutChange.DISABLE });
  const second = setup({ fileText: readFileSync(first.file, "utf8") });
  await started(second.controller);
  const history = second.registry.views().find((item) => item.action === ShortcutAction.HISTORY);
  assert.equal(history?.accelerator, null);
  assert.equal(history?.source, ShortcutSource.SAVED);
});

test("a refused chord changes nothing, is not saved, and says why", async () => {
  const { controller, file, active } = setup();
  await started(controller);
  const refused = await controller.changeShortcut({ action: ShortcutAction.SUMMON, change: ShortcutChange.SET, press: PRESS_COPY });
  assert.deepEqual(refused.shortcuts.notice, { action: ShortcutAction.SUMMON, problem: ShortcutProblem.RESERVED });
  assert.equal(active.has(DEFAULT_SUMMON_SHORTCUT), true);
  assert.throws(() => readFileSync(file, "utf8"), /ENOENT/);
});

test("recording holds the shortcuts off and a refused chord brings them back", async () => {
  const { controller, active } = setup();
  await started(controller);
  await dispatchIpc(controller, IpcAction.SET_SHORTCUT_RECORDING, { recording: true });
  assert.equal(active.size, 0);
  await controller.changeShortcut({ action: ShortcutAction.SUMMON, change: ShortcutChange.SET, press: PRESS_COPY });
  assert.equal(active.size, 3);
  await dispatchIpc(controller, IpcAction.SET_SHORTCUT_RECORDING, { recording: true });
  await dispatchIpc(controller, IpcAction.SET_SHORTCUT_RECORDING, { recording: false });
  assert.equal(active.size, 3);
});

test("the snapshot says when recording ends on its own, so the panel closes its recorder", async () => {
  /** @type {(() => void) | null} */
  let expire = null;
  const { controller, active } = setup({ setTimer: (fn) => { expire = fn; return setTimeout(() => {}, 0); } });
  const registry = /** @type {ShortcutRegistry} */ (controller.prefs.shortcuts);
  registry.onChange = () => controller.publish();
  await started(controller);
  assert.equal(controller.snapshot().shortcuts.recording, false);
  /** @type {boolean[]} */
  const published = [];
  controller.subscribe((state) => published.push(state.shortcuts.recording));
  await dispatchIpc(controller, IpcAction.SET_SHORTCUT_RECORDING, { recording: true });
  assert.equal(controller.snapshot().shortcuts.recording, true);
  assert.ok(expire, "recording has a time limit");
  /** @type {() => void} */ (expire)();
  assert.equal(active.size, 3, "the shortcuts are back on");
  assert.equal(controller.snapshot().shortcuts.recording, false);
  assert.equal(published.at(-1), false, "the panel hears that recording ended");
});

test("the shortcut IPC accepts only an action, a change and a key press", async () => {
  const { controller } = setup();
  await started(controller);
  const change = (/** @type {unknown} */ payload) => dispatchIpc(controller, IpcAction.CHANGE_SHORTCUT, payload);
  await assert.rejects(() => change({ action: "quit", change: ShortcutChange.RESET }), /unknown shortcut/);
  await assert.rejects(() => change({ action: ShortcutAction.SUMMON, change: "register" }), /unknown change/);
  await assert.rejects(() => change({ action: ShortcutAction.SUMMON, change: ShortcutChange.SET, accelerator: NEW_CHORD }), /only accepts/);
  await assert.rejects(() => change({ action: ShortcutAction.SUMMON, change: ShortcutChange.SET }), /key press/);
  await assert.rejects(() => change({ action: ShortcutAction.SUMMON, change: ShortcutChange.RESET, press: PRESS_K }), /key press/);
  await assert.rejects(() => dispatchIpc(controller, IpcAction.SET_SHORTCUT_RECORDING, { recording: "yes" }), /only accepts recording/);
});

test("a settings file from before shortcuts loads, and is written in the current format on the next change", async () => {
  const old = { version: PREVIOUS_VERSION, theme: Theme.NIGHT, desktopPreviews: true, previewSeconds: 8 };
  const { controller, file } = setup({ fileText: JSON.stringify(old) });
  await started(controller);
  assert.equal(controller.snapshot().settings.theme, Theme.NIGHT);
  assert.equal(controller.snapshot().settings.notice, null);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, PREVIOUS_VERSION, "loading alone does not rewrite it");
  await controller.changeShortcut({ action: ShortcutAction.HISTORY, change: ShortcutChange.DISABLE });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...old, version: SETTINGS_VERSION, petWalks: true, shortcuts: { [ShortcutAction.HISTORY]: null } });
});
