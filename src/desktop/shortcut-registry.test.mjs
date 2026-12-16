import assert from "node:assert/strict";
import test from "node:test";
import { Platform, ShortcutAction, ShortcutProblem, ShortcutSource } from "./accelerator.mjs";
import { RECORDING_MS, ShortcutRegistry } from "./shortcut-registry.mjs";
import { DEFAULT_HISTORY_SHORTCUT, DEFAULT_QUICK_BUBBLE_SHORTCUT, DEFAULT_SUMMON_SHORTCUT, HISTORY_SHORTCUT_ENV } from "./shortcut.mjs";

const NEW_CHORD = "CommandOrControl+Alt+K";
const OTHER_CHORD = "CommandOrControl+Alt+J";
const ENV_CHORD = "Control+Alt+Shift+J";
const OFF = "off";

/** A stand-in for Electron's globalShortcut that remembers what is registered right now. */
function fakeGlobalShortcut({ taken = /** @type {string[]} */ ([]) } = {}) {
  const active = new Map();
  return {
    active,
    registerCalls: /** @type {string[]} */ ([]),
    register(accelerator, handler) {
      this.registerCalls.push(accelerator);
      if (taken.includes(accelerator) || active.has(accelerator)) return false;
      active.set(accelerator, handler);
      return true;
    },
    isRegistered: (accelerator) => active.has(accelerator),
    unregister(accelerator) { active.delete(accelerator); },
  };
}

function setup({ env = {}, saved = {}, taken = /** @type {string[]} */ ([]) } = {}) {
  const globalShortcut = fakeGlobalShortcut({ taken });
  const pressed = /** @type {string[]} */ ([]);
  const timers = /** @type {Array<() => void>} */ ([]);
  let changes = 0;
  const registry = new ShortcutRegistry({
    globalShortcut,
    env,
    platform: Platform.WINDOWS,
    handlers: {
      [ShortcutAction.SUMMON]: () => pressed.push(ShortcutAction.SUMMON),
      [ShortcutAction.HISTORY]: () => pressed.push(ShortcutAction.HISTORY),
      [ShortcutAction.QUICK_BUBBLE]: () => pressed.push(ShortcutAction.QUICK_BUBBLE),
    },
    onChange: () => { changes += 1; },
    setTimer: (fn) => { timers.push(fn); return setTimeout(() => {}, 0); },
    clearTimer: (timer) => clearTimeout(timer),
  });
  registry.start(saved);
  return { registry, globalShortcut, pressed, timers, changes: () => changes };
}

/** @param {ShortcutRegistry} registry @param {string} action */
const view = (registry, action) => registry.views().find((item) => item.action === action);

test("defaults register in order and show what is really active", () => {
  const { registry, globalShortcut } = setup();
  assert.deepEqual([...globalShortcut.active.keys()], [DEFAULT_SUMMON_SHORTCUT, DEFAULT_HISTORY_SHORTCUT, DEFAULT_QUICK_BUBBLE_SHORTCUT]);
  assert.deepEqual(view(registry, ShortcutAction.SUMMON), {
    action: ShortcutAction.SUMMON, accelerator: DEFAULT_SUMMON_SHORTCUT, label: "Ctrl+Alt+Shift+D",
    source: ShortcutSource.DEFAULT, registered: true, problem: null, editable: true,
  });
});

test("an environment value beats a saved one, and is not editable", () => {
  const { registry, globalShortcut } = setup({ env: { [HISTORY_SHORTCUT_ENV]: ENV_CHORD }, saved: { [ShortcutAction.HISTORY]: NEW_CHORD } });
  const history = view(registry, ShortcutAction.HISTORY);
  assert.equal(history?.accelerator, ENV_CHORD);
  assert.equal(history?.source, ShortcutSource.ENV);
  assert.equal(history?.editable, false);
  assert.deepEqual(registry.change(ShortcutAction.HISTORY, OTHER_CHORD), { ok: false, problem: ShortcutProblem.ENV_OVERRIDE });
  assert.deepEqual(registry.reset(ShortcutAction.HISTORY), { ok: false, problem: ShortcutProblem.ENV_OVERRIDE });
  assert.equal(globalShortcut.active.has(ENV_CHORD), true);
  const off = setup({ env: { [HISTORY_SHORTCUT_ENV]: OFF } });
  assert.equal(view(off.registry, ShortcutAction.HISTORY)?.accelerator, null);
  assert.equal(view(off.registry, ShortcutAction.HISTORY)?.source, ShortcutSource.ENV);
});

test("a saved chord beats the default, and saved off stays off", () => {
  const { registry, globalShortcut } = setup({ saved: { [ShortcutAction.SUMMON]: NEW_CHORD, [ShortcutAction.QUICK_BUBBLE]: null } });
  assert.equal(view(registry, ShortcutAction.SUMMON)?.source, ShortcutSource.SAVED);
  assert.equal(globalShortcut.active.has(NEW_CHORD), true);
  assert.equal(globalShortcut.active.has(DEFAULT_SUMMON_SHORTCUT), false);
  assert.equal(view(registry, ShortcutAction.QUICK_BUBBLE)?.accelerator, null);
  assert.equal(globalShortcut.active.has(DEFAULT_QUICK_BUBBLE_SHORTCUT), false);
});

test("a change takes effect at once and leaves no old binding behind, however often it repeats", () => {
  const { registry, globalShortcut, pressed } = setup();
  for (const chord of [NEW_CHORD, OTHER_CHORD, NEW_CHORD, OTHER_CHORD]) {
    assert.deepEqual(registry.change(ShortcutAction.SUMMON, chord), { ok: true });
  }
  assert.deepEqual([...globalShortcut.active.keys()].sort(), [DEFAULT_HISTORY_SHORTCUT, DEFAULT_QUICK_BUBBLE_SHORTCUT, OTHER_CHORD].sort());
  globalShortcut.active.get(OTHER_CHORD)();
  assert.deepEqual(pressed, [ShortcutAction.SUMMON]);
});

test("a chord another app owns is refused and the working binding stays", () => {
  const { registry, globalShortcut } = setup({ taken: [NEW_CHORD] });
  assert.deepEqual(registry.change(ShortcutAction.SUMMON, NEW_CHORD), { ok: false, problem: ShortcutProblem.UNAVAILABLE });
  assert.equal(globalShortcut.active.has(DEFAULT_SUMMON_SHORTCUT), true);
  assert.equal(view(registry, ShortcutAction.SUMMON)?.accelerator, DEFAULT_SUMMON_SHORTCUT);
  assert.equal(view(registry, ShortcutAction.SUMMON)?.registered, true);
});

test("a default another app owns shows as not active", () => {
  const { registry } = setup({ taken: [DEFAULT_HISTORY_SHORTCUT] });
  assert.equal(view(registry, ShortcutAction.HISTORY)?.registered, false);
  assert.equal(view(registry, ShortcutAction.HISTORY)?.problem, ShortcutProblem.UNAVAILABLE);
});

test("two DeskPet shortcuts can never share a chord", () => {
  const { registry } = setup();
  assert.deepEqual(registry.change(ShortcutAction.QUICK_BUBBLE, DEFAULT_SUMMON_SHORTCUT.replace("CommandOrControl", "Control")), { ok: false, problem: ShortcutProblem.DUPLICATE });
  const saved = setup({ saved: { [ShortcutAction.QUICK_BUBBLE]: DEFAULT_SUMMON_SHORTCUT } });
  assert.equal(view(saved.registry, ShortcutAction.QUICK_BUBBLE)?.problem, ShortcutProblem.DUPLICATE);
  assert.equal(view(saved.registry, ShortcutAction.SUMMON)?.registered, true, "the earlier shortcut keeps its chord");
});

test("turning off and resetting a shortcut", () => {
  const { registry, globalShortcut } = setup();
  assert.deepEqual(registry.change(ShortcutAction.HISTORY, null), { ok: true });
  assert.equal(globalShortcut.active.has(DEFAULT_HISTORY_SHORTCUT), false);
  assert.equal(view(registry, ShortcutAction.HISTORY)?.source, ShortcutSource.SAVED);
  assert.deepEqual(registry.reset(ShortcutAction.HISTORY), { ok: true });
  assert.equal(globalShortcut.active.has(DEFAULT_HISTORY_SHORTCUT), true);
  assert.equal(view(registry, ShortcutAction.HISTORY)?.source, ShortcutSource.DEFAULT);
});

test("recording holds every shortcut off, and they come back on stop or after the time limit", () => {
  const { registry, globalShortcut, timers } = setup();
  registry.suspend();
  assert.equal(globalShortcut.active.size, 0, "the chord being recorded cannot run");
  registry.resume();
  assert.equal(globalShortcut.active.size, 3);
  registry.suspend();
  assert.equal(timers.length, 2);
  assert.ok(RECORDING_MS > 0);
  timers[1]();
  assert.equal(globalShortcut.active.size, 3, "a forgotten recording does not leave the shortcuts off");
});

test("a change while recording registers again first, and release lets go of exactly what was registered", () => {
  const { registry, globalShortcut } = setup();
  registry.suspend();
  assert.deepEqual(registry.change(ShortcutAction.SUMMON, NEW_CHORD), { ok: true });
  assert.deepEqual([...globalShortcut.active.keys()].sort(), [DEFAULT_HISTORY_SHORTCUT, DEFAULT_QUICK_BUBBLE_SHORTCUT, NEW_CHORD].sort());
  registry.release();
  assert.equal(globalShortcut.active.size, 0);
  assert.equal(registry.anyRegistered(), false);
});
