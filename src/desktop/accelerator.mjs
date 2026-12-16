/**
 * Global shortcut chords: built from a key press, checked before anything is registered,
 * and labelled for people. Pure, so main and the panel share it.
 *
 * Chords are stored as Electron accelerators with a neutral primary modifier,
 * `CommandOrControl`: Ctrl on Windows and Cmd on macOS. What is reserved depends on the
 * platform, so adding macOS later means adding its list, not changing the saved format.
 */

/** The platforms DeskPet knows how to check, by `process.platform`. */
export const Platform = Object.freeze({
  WINDOWS: "win32",
  MAC: "darwin",
  LINUX: "linux",
});

/** DeskPet's global shortcuts, each defined once. Settings saves them under these keys. */
export const ShortcutAction = Object.freeze({
  SUMMON: "summon",
  HISTORY: "history",
  QUICK_BUBBLE: "quickBubble",
});

/** What the panel asks for one shortcut. */
export const ShortcutChange = Object.freeze({
  /** Use the chord the recorder captured. */
  SET: "set",
  /** Turn it off. */
  DISABLE: "disable",
  /** Go back to the default. */
  RESET: "reset",
});

/** Where an action's chord comes from. Precedence: environment, then saved, then default. */
export const ShortcutSource = Object.freeze({
  DEFAULT: "default",
  SAVED: "saved",
  ENV: "env",
});

/** Modifier names as Electron writes them, in the order DeskPet writes them. */
export const Modifier = Object.freeze({
  PRIMARY: "CommandOrControl",
  ALT: "Alt",
  SHIFT: "Shift",
});

/** Why a chord cannot be used. The panel words each one. */
export const ShortcutProblem = Object.freeze({
  /** Not a chord DeskPet can read. */
  INVALID: "invalid",
  /** Needs Ctrl (Cmd on macOS) or Alt, plus one letter, digit or function key. */
  NEEDS_MODIFIER: "needs-modifier",
  /** The Windows key, or a key DeskPet does not offer. */
  UNSUPPORTED_KEY: "unsupported-key",
  /** A chord people use every day (copy, paste, close window…). */
  RESERVED: "reserved",
  /** Another DeskPet shortcut already uses it. */
  DUPLICATE: "duplicate",
  /** The OS or another app owns it, so it did not register. */
  UNAVAILABLE: "unavailable",
  /** Set by an environment variable, so Settings cannot change it. */
  ENV_OVERRIDE: "env-override",
});

const KEY_PATTERN = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/;

/** Physical key codes (`KeyboardEvent.code`) that are only modifiers. */
const MODIFIER_CODES = new Set([
  "ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight",
  "MetaLeft", "MetaRight", "OSLeft", "OSRight", "AltGraph",
]);

/** Chords no app should take over globally, per platform. Primary-modifier based. */
const RESERVED = Object.freeze({
  [Platform.WINDOWS]: ["CommandOrControl+A", "CommandOrControl+C", "CommandOrControl+S", "CommandOrControl+V", "CommandOrControl+X", "CommandOrControl+Y", "CommandOrControl+Z", "Alt+F4"],
  [Platform.MAC]: ["CommandOrControl+A", "CommandOrControl+C", "CommandOrControl+H", "CommandOrControl+M", "CommandOrControl+Q", "CommandOrControl+S", "CommandOrControl+V", "CommandOrControl+W", "CommandOrControl+X", "CommandOrControl+Z"],
  [Platform.LINUX]: ["CommandOrControl+A", "CommandOrControl+C", "CommandOrControl+S", "CommandOrControl+V", "CommandOrControl+X", "CommandOrControl+Y", "CommandOrControl+Z", "Alt+F4"],
});

/** Modifier aliases Electron accepts, mapped to DeskPet's names. */
const MODIFIER_ALIASES = new Map([
  ["commandorcontrol", Modifier.PRIMARY],
  ["cmdorctrl", Modifier.PRIMARY],
  ["control", Modifier.PRIMARY],
  ["ctrl", Modifier.PRIMARY],
  ["alt", Modifier.ALT],
  ["option", Modifier.ALT],
  ["shift", Modifier.SHIFT],
]);
const MODIFIER_ORDER = [Modifier.PRIMARY, Modifier.ALT, Modifier.SHIFT];

/**
 * @typedef {{ code: string, ctrlKey: boolean, altKey: boolean, shiftKey: boolean, metaKey: boolean }} KeyPress
 * @typedef {typeof ShortcutProblem[keyof typeof ShortcutProblem]} ShortcutProblemName
 * @typedef {{ ok: true, accelerator: string } | { ok: false, problem: ShortcutProblemName }} ChordResult
 */

/** Whether a key code is a modifier on its own, which the recorder waits past. @param {unknown} code */
export function isModifierCode(code) {
  return typeof code === "string" && MODIFIER_CODES.has(code);
}

/**
 * The key part of a chord from a physical key code, so the layout does not change it:
 * `KeyD` → `D`, `Digit4` → `4`, `F9` → `F9`. Anything else is null.
 * @param {string} code
 */
function keyFromCode(code) {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  return KEY_PATTERN.test(code) && code.startsWith("F") ? code : null;
}

/** The longest physical key code the recorder may send (`KeyboardEvent.code`, e.g. "F24"). */
export const MAX_KEY_CODE_LENGTH = 32;

/**
 * Builds and checks a chord from one key press in the recorder. The Windows key (Meta on
 * Windows and Linux) is never offered; on macOS Cmd is the primary modifier.
 * @param {unknown} press Untrusted renderer input.
 * @param {string} platform
 * @returns {ChordResult}
 */
export function acceleratorFromPress(press, platform) {
  if (press == null || typeof press !== "object") return { ok: false, problem: ShortcutProblem.INVALID };
  const { code, ctrlKey, altKey, shiftKey, metaKey } = /** @type {Record<string, unknown>} */ (press);
  if (typeof code !== "string" || code.length > MAX_KEY_CODE_LENGTH) return { ok: false, problem: ShortcutProblem.INVALID };
  if ([ctrlKey, altKey, shiftKey, metaKey].some((flag) => typeof flag !== "boolean")) return { ok: false, problem: ShortcutProblem.INVALID };
  const mac = platform === Platform.MAC;
  if (!mac && metaKey) return { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY };
  if (mac && ctrlKey) return { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY };
  const key = keyFromCode(code);
  if (!key) return { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY };
  const parts = [];
  if (mac ? metaKey : ctrlKey) parts.push(Modifier.PRIMARY);
  if (altKey) parts.push(Modifier.ALT);
  if (shiftKey) parts.push(Modifier.SHIFT);
  return checkAccelerator([...parts, key].join("+"), platform);
}

/** The longest chord text accepted anywhere: from the panel, the environment or settings.json. */
export const MAX_ACCELERATOR_LENGTH = 64;
const PRINTABLE = /^[\x21-\x7e]+$/;

/**
 * Whether a value can be chord text at all: printable ASCII, not empty, not too long.
 * Every way a chord comes in checks this first.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isAcceleratorText(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ACCELERATOR_LENGTH && PRINTABLE.test(value);
}

/**
 * Normalizes and checks a chord: one or more of CommandOrControl, Alt and Shift (at least
 * CommandOrControl or Alt), then one letter, digit or F1–F24, and not reserved here.
 * @param {unknown} accelerator
 * @param {string} platform
 * @returns {ChordResult}
 */
export function checkAccelerator(accelerator, platform) {
  if (!isAcceleratorText(accelerator)) {
    return { ok: false, problem: ShortcutProblem.INVALID };
  }
  const parts = accelerator.split("+").map((part) => part.trim());
  const key = parts.pop()?.toUpperCase() ?? "";
  const modifiers = new Set();
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES.get(part.toLowerCase());
    if (!modifier) return { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY };
    modifiers.add(modifier);
  }
  if (!KEY_PATTERN.test(key)) return { ok: false, problem: ShortcutProblem.UNSUPPORTED_KEY };
  if (!modifiers.has(Modifier.PRIMARY) && !modifiers.has(Modifier.ALT)) return { ok: false, problem: ShortcutProblem.NEEDS_MODIFIER };
  const normalized = [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join("+");
  const reserved = RESERVED[/** @type {keyof typeof RESERVED} */ (platform)] ?? RESERVED[Platform.WINDOWS];
  if (reserved.includes(normalized)) return { ok: false, problem: ShortcutProblem.RESERVED };
  return { ok: true, accelerator: normalized };
}

/**
 * A chord as people read it: Ctrl+Alt+Shift+D on Windows, Cmd+Option+Shift+D on macOS.
 * @param {string | null | undefined} accelerator
 * @param {string} platform
 */
export function acceleratorLabel(accelerator, platform) {
  if (!accelerator) return "";
  const mac = platform === Platform.MAC;
  return accelerator.split("+").map((part) => {
    const modifier = MODIFIER_ALIASES.get(part.trim().toLowerCase());
    if (modifier === Modifier.PRIMARY) return mac ? "Cmd" : "Ctrl";
    if (modifier === Modifier.ALT) return mac ? "Option" : "Alt";
    return part.trim();
  }).join("+");
}
