import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SUMMON_SHORTCUT,
  registerSummonShortcut,
  shortcutLabel,
  summonShortcutSetting,
  unregisterSummonShortcut,
} from "./shortcut.mjs";

function fakeShortcuts({ register = () => true, isRegistered = () => true, unregister = () => {} } = {}) {
  const handlers = new Map();
  return {
    handlers,
    unregistered: [],
    register(accelerator, handler) {
      const ok = register(accelerator);
      if (ok) handlers.set(accelerator, handler);
      return ok;
    },
    isRegistered: (accelerator) => isRegistered(accelerator),
    unregister(accelerator) {
      this.unregistered.push(accelerator);
      unregister(accelerator);
    },
  };
}

test("the shortcut setting defaults to Ctrl+Alt+Shift+D and can be changed or turned off", () => {
  assert.deepEqual(summonShortcutSetting({}), { accelerator: DEFAULT_SUMMON_SHORTCUT, source: "default" });
  assert.deepEqual(summonShortcutSetting({ DESKPET_SUMMON_SHORTCUT: " Control+Alt+K " }), { accelerator: "Control+Alt+K", source: "env" });
  for (const off of ["", "off", "NONE", "disabled"]) {
    assert.deepEqual(summonShortcutSetting({ DESKPET_SUMMON_SHORTCUT: off }), { accelerator: null, source: "disabled" });
  }
  assert.deepEqual(summonShortcutSetting({ DESKPET_SUMMON_SHORTCUT: "Control + Alt" }).source, "invalid");
  assert.deepEqual(summonShortcutSetting({ DESKPET_SUMMON_SHORTCUT: "x".repeat(65) }).source, "invalid");
  assert.equal(shortcutLabel(DEFAULT_SUMMON_SHORTCUT), "Ctrl+Alt+Shift+D");
  assert.equal(shortcutLabel("CommandOrControl+Shift+P"), "Ctrl+Shift+P");
  assert.equal(shortcutLabel(null), "");
});

test("a registered shortcut calls the summon handler", () => {
  const shortcuts = fakeShortcuts();
  let pressed = 0;
  const state = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => { pressed += 1; } });
  assert.deepEqual(state, { registered: true, accelerator: DEFAULT_SUMMON_SHORTCUT, reason: null });
  shortcuts.handlers.get(DEFAULT_SUMMON_SHORTCUT)();
  shortcuts.handlers.get(DEFAULT_SUMMON_SHORTCUT)();
  assert.equal(pressed, 2);
});

test("a shortcut owned by another app fails gracefully", () => {
  const logs = [];
  const shortcuts = fakeShortcuts({ register: () => false });
  const state = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => {}, log: (line) => logs.push(line) });
  assert.deepEqual(state, { registered: false, accelerator: DEFAULT_SUMMON_SHORTCUT, reason: "unavailable" });
  assert.match(logs[0], /unavailable.*tray icon/);
  assert.equal(unregisterSummonShortcut(shortcuts, state), false);
  assert.deepEqual(shortcuts.unregistered, []);
});

test("register succeeding but isRegistered reporting false counts as a failure", () => {
  const shortcuts = fakeShortcuts({ isRegistered: () => false });
  const state = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => {} });
  assert.equal(state.registered, false);
  assert.equal(state.reason, "unavailable");
});

test("an accelerator Electron rejects does not throw", () => {
  const logs = [];
  const shortcuts = fakeShortcuts({
    register: () => {
      throw new Error("Failed to parse accelerator");
    },
  });
  const state = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: "Hyper+Q", onPress: () => {}, log: (line) => logs.push(line) });
  assert.deepEqual(state, { registered: false, accelerator: "Hyper+Q", reason: "invalid" });
  assert.match(logs[0], /not a valid accelerator/);
});

test("a disabled shortcut registers nothing", () => {
  const shortcuts = fakeShortcuts({
    register: () => {
      throw new Error("should not be called");
    },
  });
  assert.deepEqual(registerSummonShortcut({ globalShortcut: shortcuts, accelerator: null, onPress: () => {} }), {
    registered: false,
    accelerator: null,
    reason: "disabled",
  });
});

test("handler errors are contained and unregister runs once on shutdown", () => {
  const logs = [];
  const shortcuts = fakeShortcuts({ unregister: () => {} });
  const state = registerSummonShortcut({
    globalShortcut: shortcuts,
    accelerator: DEFAULT_SUMMON_SHORTCUT,
    onPress: () => {
      throw new Error("window gone");
    },
    log: (line) => logs.push(line),
  });
  assert.doesNotThrow(() => shortcuts.handlers.get(DEFAULT_SUMMON_SHORTCUT)());
  assert.match(logs.at(-1), /handler failed: window gone/);
  assert.equal(unregisterSummonShortcut(shortcuts, state), true);
  assert.deepEqual(shortcuts.unregistered, [DEFAULT_SUMMON_SHORTCUT]);
  const throwing = fakeShortcuts({ unregister: () => { throw new Error("already gone"); } });
  assert.equal(unregisterSummonShortcut(throwing, state), false);
});
