import assert from "node:assert/strict";
import test from "node:test";
import { EnvSetting, ShortcutReason } from "./shortcut.mjs";
import { Platform, ShortcutProblem, ShortcutSource, acceleratorFromPress, MAX_ACCELERATOR_LENGTH, MAX_KEY_CODE_LENGTH, acceleratorLabel, checkAccelerator, isAcceleratorText, isModifierCode } from "./accelerator.mjs";

const NONE = Object.freeze({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
/** @param {string} code @param {Partial<typeof NONE>} mods */
const press = (code, mods = {}) => ({ ...NONE, ...mods, code });

test("a Windows key press becomes a chord with the neutral primary modifier", () => {
  assert.deepEqual(acceleratorFromPress(press("KeyK", { ctrlKey: true, altKey: true }), Platform.WINDOWS), { ok: true, accelerator: "CommandOrControl+Alt+K" });
  assert.deepEqual(acceleratorFromPress(press("Digit7", { altKey: true, shiftKey: true }), Platform.WINDOWS), { ok: true, accelerator: "Alt+Shift+7" });
  assert.deepEqual(acceleratorFromPress(press("F9", { ctrlKey: true }), Platform.WINDOWS), { ok: true, accelerator: "CommandOrControl+F9" });
});

test("macOS is ready: Cmd is the primary modifier, and Control is not offered", () => {
  assert.deepEqual(acceleratorFromPress(press("KeyK", { metaKey: true, altKey: true }), Platform.MAC), { ok: true, accelerator: "CommandOrControl+Alt+K" });
  assert.equal(acceleratorFromPress(press("KeyK", { ctrlKey: true, altKey: true }), Platform.MAC).ok, false);
  assert.deepEqual(acceleratorFromPress(press("KeyQ", { metaKey: true }), Platform.MAC), { ok: false, problem: ShortcutProblem.RESERVED });
  assert.equal(acceleratorLabel("CommandOrControl+Alt+Shift+D", Platform.MAC), "Cmd+Option+Shift+D");
  assert.equal(acceleratorLabel("CommandOrControl+Alt+Shift+D", Platform.WINDOWS), "Ctrl+Alt+Shift+D");
});

test("the Windows key, unsupported keys and Shift-only chords are refused before anything registers", () => {
  assert.deepEqual(acceleratorFromPress(press("KeyD", { metaKey: true }), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY });
  assert.deepEqual(acceleratorFromPress(press("Tab", { altKey: true }), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY });
  assert.deepEqual(acceleratorFromPress(press("KeyK", { shiftKey: true }), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.NEEDS_MODIFIER });
  assert.deepEqual(acceleratorFromPress(press("KeyK"), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.NEEDS_MODIFIER });
});

test("everyday chords are reserved on Windows", () => {
  for (const code of ["KeyC", "KeyV", "KeyX", "KeyZ", "KeyA", "KeyS"]) {
    assert.deepEqual(acceleratorFromPress(press(code, { ctrlKey: true }), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.RESERVED }, code);
  }
  assert.deepEqual(acceleratorFromPress(press("F4", { altKey: true }), Platform.WINDOWS), { ok: false, problem: ShortcutProblem.RESERVED });
  assert.equal(acceleratorFromPress(press("KeyC", { ctrlKey: true, shiftKey: true }), Platform.WINDOWS).ok, true, "with Shift it is a different chord");
});

test("malformed presses from the page are refused", () => {
  for (const bad of [null, "KeyK", {}, { ...NONE, code: 5 }, { ...NONE, ctrlKey: "yes", code: "KeyK" }, press("K".repeat(MAX_KEY_CODE_LENGTH + 1), { ctrlKey: true })]) {
    assert.equal(acceleratorFromPress(bad, Platform.WINDOWS).ok, false);
  }
});

test("saved or environment chords are normalized, so spelling does not hide a duplicate", () => {
  assert.deepEqual(checkAccelerator("shift+control+alt+d", Platform.WINDOWS), { ok: true, accelerator: "CommandOrControl+Alt+Shift+D" });
  assert.deepEqual(checkAccelerator("Alt+Super+D", Platform.WINDOWS), { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY });
  assert.deepEqual(checkAccelerator("", Platform.WINDOWS), { ok: false, problem: ShortcutProblem.INVALID });
  assert.equal(isModifierCode("ShiftLeft"), true);
  assert.equal(isModifierCode("KeyA"), false);
});

test("one length and character check guards every way a chord comes in", () => {
  const longest = `Alt+${"F".repeat(MAX_ACCELERATOR_LENGTH - "Alt+".length)}`;
  assert.equal(isAcceleratorText(longest), true);
  assert.equal(isAcceleratorText(`${longest}1`), false);
  assert.equal(isAcceleratorText(""), false);
  assert.equal(isAcceleratorText("Alt+\u00e9"), false);
  assert.equal(isAcceleratorText(42), false);
  assert.deepEqual(checkAccelerator(`${longest}1`, Platform.WINDOWS), { ok: false, problem: ShortcutProblem.INVALID });
});

test("shortcut states shared with Settings have one value each", () => {
  assert.equal(EnvSetting.DEFAULT, ShortcutSource.DEFAULT);
  assert.equal(EnvSetting.ENV, ShortcutSource.ENV);
  assert.equal(EnvSetting.INVALID, ShortcutProblem.INVALID);
  assert.equal(ShortcutReason.INVALID, ShortcutProblem.INVALID);
  assert.equal(ShortcutReason.UNAVAILABLE, ShortcutProblem.UNAVAILABLE);
  assert.equal(ShortcutReason.DISABLED, EnvSetting.DISABLED);
});
