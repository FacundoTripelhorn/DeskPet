import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SUMMON_SHORTCUT,
  DEFAULT_HISTORY_SHORTCUT,
  DEFAULT_QUICK_BUBBLE_SHORTCUT,
  acceleratorKey,
  historyShortcutSetting,
  quickBubbleShortcutSetting,
  registerHistoryShortcut,
  registerQuickBubbleShortcut,
  registerSummonShortcut,
  shortcutLabel,
  summonShortcutSetting,
  TRAY_TOOLTIP_MAX,
  trayTooltip,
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
  assert.equal(shortcutLabel(DEFAULT_SUMMON_SHORTCUT, "win32"), "Ctrl+Alt+Shift+D");
  assert.equal(shortcutLabel(DEFAULT_SUMMON_SHORTCUT, "darwin"), "Cmd+Option+Shift+D");
  assert.equal(shortcutLabel("CommandOrControl+Shift+P", "win32"), "Ctrl+Shift+P");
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

test("History uses a safe global chord instead of stealing Ctrl+K from other apps", () => {
  assert.equal(DEFAULT_HISTORY_SHORTCUT, "CommandOrControl+Alt+Shift+H");
  assert.notEqual(DEFAULT_HISTORY_SHORTCUT, "Control+K");
  assert.deepEqual(historyShortcutSetting({}), { accelerator: DEFAULT_HISTORY_SHORTCUT, source: "default" });
  assert.deepEqual(historyShortcutSetting({ DESKPET_HISTORY_SHORTCUT: "off" }), { accelerator: null, source: "disabled" });
  assert.deepEqual(historyShortcutSetting({ DESKPET_HISTORY_SHORTCUT: "Control+Alt+Shift+J" }), {
    accelerator: "Control+Alt+Shift+J", source: "env",
  });
  assert.equal(historyShortcutSetting({ DESKPET_HISTORY_SHORTCUT: "Ctrl + K" }).source, "invalid");
});

test("global History shortcut can open a hidden panel and is cleaned up separately from summon", () => {
  const shortcuts = fakeShortcuts();
  let summons = 0;
  let historyOpen = 0;
  const summon = registerSummonShortcut({
    globalShortcut: shortcuts,
    accelerator: DEFAULT_SUMMON_SHORTCUT,
    onPress: () => { summons++; },
  });
  const history = registerHistoryShortcut({
    globalShortcut: shortcuts,
    accelerator: DEFAULT_HISTORY_SHORTCUT,
    onPress: () => { historyOpen++; },
  });
  assert.equal(history.registered, true);
  assert.equal(summon.registered, true);
  shortcuts.handlers.get(DEFAULT_HISTORY_SHORTCUT)();
  assert.equal(historyOpen, 1);
  assert.equal(summons, 0);
  assert.equal(unregisterSummonShortcut(shortcuts, history), true);
  assert.equal(unregisterSummonShortcut(shortcuts, summon), true);
  assert.deepEqual(shortcuts.unregistered, [DEFAULT_HISTORY_SHORTCUT, DEFAULT_SUMMON_SHORTCUT]);
});

test("unavailable global History shortcut does not block the separate summon shortcut", () => {
  const shortcuts = fakeShortcuts({ register: (accelerator) => accelerator !== DEFAULT_HISTORY_SHORTCUT });
  const logs = [];
  const history = registerHistoryShortcut({
    globalShortcut: shortcuts,
    accelerator: DEFAULT_HISTORY_SHORTCUT,
    onPress: () => {},
    log: (line) => logs.push(line),
  });
  assert.equal(history.registered, false);
  assert.equal(history.reason, "unavailable");
  assert.match(logs.at(-1), /History shortcut.*unavailable/);
  assert.equal(registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => {} }).registered, true);
});

test("the Quick Bubble shortcut defaults to Ctrl+Alt+Shift+B and can be changed or turned off", () => {
  assert.equal(DEFAULT_QUICK_BUBBLE_SHORTCUT, "CommandOrControl+Alt+Shift+B");
  assert.deepEqual(quickBubbleShortcutSetting({}), { accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT, source: "default" });
  assert.deepEqual(quickBubbleShortcutSetting({ DESKPET_QUICK_BUBBLE_SHORTCUT: " Control+Alt+Shift+Q " }), {
    accelerator: "Control+Alt+Shift+Q", source: "env",
  });
  for (const off of ["", "off", "OFF", "none", "disabled", "false"]) {
    assert.deepEqual(quickBubbleShortcutSetting({ DESKPET_QUICK_BUBBLE_SHORTCUT: off }), { accelerator: null, source: "disabled" });
  }
  const invalid = quickBubbleShortcutSetting({ DESKPET_QUICK_BUBBLE_SHORTCUT: "Ctrl + B" });
  assert.deepEqual(invalid, { accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT, source: "invalid" });
  // The other shortcuts read their own variables only.
  assert.equal(summonShortcutSetting({ DESKPET_QUICK_BUBBLE_SHORTCUT: "off" }).accelerator, DEFAULT_SUMMON_SHORTCUT);
  assert.equal(historyShortcutSetting({ DESKPET_QUICK_BUBBLE_SHORTCUT: "off" }).accelerator, DEFAULT_HISTORY_SHORTCUT);
  assert.equal(shortcutLabel(DEFAULT_QUICK_BUBBLE_SHORTCUT), "Ctrl+Alt+Shift+B");
});

test("accelerators compare by chord, not spelling", () => {
  assert.equal(acceleratorKey("Control+Alt+Shift+D"), acceleratorKey("shift+ctrl+ALT+d"));
  assert.equal(acceleratorKey("CommandOrControl+Alt+Shift+H"), acceleratorKey("Control+Alt+Shift+H"));
  assert.notEqual(acceleratorKey("Control+Alt+Shift+B"), acceleratorKey("Control+Alt+Shift+D"));
  assert.notEqual(acceleratorKey("Control+Alt+B"), acceleratorKey("Control+Alt+Shift+B"));
  assert.equal(acceleratorKey(null), null);
  assert.equal(acceleratorKey(""), null);
});

test("the Quick Bubble shortcut never takes the summon or History chord", () => {
  for (const clash of ["Control+Alt+Shift+D", "Shift+Ctrl+Alt+d", "CmdOrCtrl+Alt+Shift+H"]) {
    const shortcuts = fakeShortcuts({ register: () => { throw new Error("must not be called"); } });
    const logs = [];
    const state = registerQuickBubbleShortcut({
      globalShortcut: shortcuts,
      accelerator: clash,
      reserved: [DEFAULT_SUMMON_SHORTCUT, DEFAULT_HISTORY_SHORTCUT],
      onPress: () => {},
      log: (line) => logs.push(line),
    });
    assert.deepEqual(state, { registered: false, accelerator: clash, reason: "conflict" }, clash);
    assert.match(logs[0], /same as another DeskPet shortcut/);
    assert.equal(unregisterSummonShortcut(shortcuts, state), false, "nothing to unregister");
  }
});

test("the Quick Bubble shortcut fails gracefully when another app owns it, Electron rejects it, or it is off", () => {
  const owned = registerQuickBubbleShortcut({
    globalShortcut: fakeShortcuts({ register: () => false }),
    accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT,
    reserved: [DEFAULT_SUMMON_SHORTCUT],
    onPress: () => {},
  });
  assert.deepEqual(owned, { registered: false, accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT, reason: "unavailable" });
  const logs = [];
  const rejected = registerQuickBubbleShortcut({
    globalShortcut: fakeShortcuts({ register: () => { throw new Error("Failed to parse accelerator"); } }),
    accelerator: "Hyper+B",
    onPress: () => {},
    log: (line) => logs.push(line),
  });
  assert.equal(rejected.reason, "invalid");
  assert.match(logs[0], /Quick Bubble shortcut Hyper\+B is not a valid accelerator/);
  assert.deepEqual(registerQuickBubbleShortcut({ globalShortcut: fakeShortcuts(), accelerator: null, onPress: () => {} }), {
    registered: false, accelerator: null, reason: "disabled",
  });
});

test("summon, History and Quick Bubble register side by side, fire separately, and all unregister on quit", () => {
  const shortcuts = fakeShortcuts();
  const pressed = { summon: 0, history: 0, quick: 0 };
  const summon = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => { pressed.summon++; } });
  const history = registerHistoryShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_HISTORY_SHORTCUT, onPress: () => { pressed.history++; } });
  const quick = registerQuickBubbleShortcut({
    globalShortcut: shortcuts,
    accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT,
    reserved: [DEFAULT_SUMMON_SHORTCUT, DEFAULT_HISTORY_SHORTCUT],
    onPress: () => { pressed.quick++; },
  });
  assert.equal(quick.registered, true);
  assert.deepEqual([...shortcuts.handlers.keys()].sort(), [
    DEFAULT_QUICK_BUBBLE_SHORTCUT, DEFAULT_HISTORY_SHORTCUT, DEFAULT_SUMMON_SHORTCUT,
  ].sort());
  shortcuts.handlers.get(DEFAULT_QUICK_BUBBLE_SHORTCUT)();
  shortcuts.handlers.get(DEFAULT_QUICK_BUBBLE_SHORTCUT)();
  shortcuts.handlers.get(DEFAULT_SUMMON_SHORTCUT)();
  shortcuts.handlers.get(DEFAULT_HISTORY_SHORTCUT)();
  assert.deepEqual(pressed, { summon: 1, history: 1, quick: 2 });
  for (const state of [summon, history, quick]) assert.equal(unregisterSummonShortcut(shortcuts, state), true);
  assert.deepEqual(shortcuts.unregistered, [DEFAULT_SUMMON_SHORTCUT, DEFAULT_HISTORY_SHORTCUT, DEFAULT_QUICK_BUBBLE_SHORTCUT]);
});

test("an unavailable Quick Bubble shortcut leaves summon and History working", () => {
  const shortcuts = fakeShortcuts({ register: (accelerator) => accelerator !== DEFAULT_QUICK_BUBBLE_SHORTCUT });
  const summon = registerSummonShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_SUMMON_SHORTCUT, onPress: () => {} });
  const history = registerHistoryShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_HISTORY_SHORTCUT, onPress: () => {} });
  const quick = registerQuickBubbleShortcut({ globalShortcut: shortcuts, accelerator: DEFAULT_QUICK_BUBBLE_SHORTCUT, onPress: () => {} });
  assert.equal(quick.registered, false);
  assert.equal(summon.registered, true);
  assert.equal(history.registered, true);
});

test("the tray tooltip names only the shortcuts that registered", () => {
  const on = (accelerator) => ({ accelerator, label: shortcutLabel(accelerator) });
  const off = { accelerator: null, label: "" };
  assert.equal(
    trayTooltip({ summon: on(DEFAULT_SUMMON_SHORTCUT), quickBubble: on(DEFAULT_QUICK_BUBBLE_SHORTCUT) }),
    "DeskPet: Ctrl+Alt+Shift+B quick chat · Ctrl+Alt+Shift+D show/hide",
  );
  assert.equal(trayTooltip({ summon: on("Control+Alt+K"), quickBubble: off }), "DeskPet: Ctrl+Alt+K show/hide");
  assert.equal(trayTooltip({ summon: off, quickBubble: on("Control+Alt+Shift+Q") }), "DeskPet: Ctrl+Alt+Shift+Q quick chat");
  assert.equal(trayTooltip({ summon: off, quickBubble: off }), "DeskPet: Dinosaurio");
  const longest = trayTooltip({ summon: on("x".repeat(64)), quickBubble: on("y".repeat(64)) });
  assert.equal(longest.length, TRAY_TOOLTIP_MAX, "two maximum-length accelerators are cut to the Windows limit");
  assert.ok(longest.endsWith("…"));
});
