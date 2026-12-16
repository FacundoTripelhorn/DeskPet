import { ShortcutProblem, ShortcutSource, acceleratorLabel, isAcceleratorText } from "./accelerator.mjs";

// Defaults use the neutral primary modifier: Ctrl on Windows, Cmd on macOS.
export const DEFAULT_SUMMON_SHORTCUT = "CommandOrControl+Alt+Shift+D";
export const SUMMON_SHORTCUT_ENV = "DESKPET_SUMMON_SHORTCUT";
export const DEFAULT_HISTORY_SHORTCUT = "CommandOrControl+Alt+Shift+H";
export const HISTORY_SHORTCUT_ENV = "DESKPET_HISTORY_SHORTCUT";
export const DEFAULT_QUICK_BUBBLE_SHORTCUT = "CommandOrControl+Alt+Shift+B";

/** A shortcut deliberately turned off. Its one name; the enums below reuse it. */
const SHORTCUT_DISABLED = "disabled";

/** Where an environment shortcut setting came from. Shared states reuse their canonical names. */
export const EnvSetting = Object.freeze({
  DEFAULT: ShortcutSource.DEFAULT,
  ENV: ShortcutSource.ENV,
  DISABLED: SHORTCUT_DISABLED,
  INVALID: ShortcutProblem.INVALID,
});

/** Why a shortcut is not registered. Shared states reuse their canonical names. */
export const ShortcutReason = Object.freeze({
  DISABLED: SHORTCUT_DISABLED,
  INVALID: ShortcutProblem.INVALID,
  UNAVAILABLE: ShortcutProblem.UNAVAILABLE,
  CONFLICT: "conflict",
});
export const QUICK_BUBBLE_SHORTCUT_ENV = "DESKPET_QUICK_BUBBLE_SHORTCUT";

const DISABLED = /^(off|none|disabled?|false)$/i;

/**
 * @typedef {Record<string, string | undefined>} Env
 * @typedef {{ register(accelerator: string, fn: () => void): boolean, isRegistered(accelerator: string): boolean }} GlobalShortcut
 * @typedef {{ globalShortcut: GlobalShortcut, accelerator: string | null, onPress: () => void, log?: (message: string) => void }} ShortcutOptions
 * @typedef {{ registered: boolean, accelerator: string | null, reason: string | null }} ShortcutState
 */

/**
 * Summon accelerator from `DESKPET_SUMMON_SHORTCUT`. Unset uses the default.
 * `off`, `none`, or an empty value turns the shortcut off. Spaces, control
 * characters, or an overlong value fall back to the default. Electron parses
 * the rest when it registers the shortcut.
 * @param {Env | null | undefined} env
 * @param {string} key
 * @param {string} fallback
 * @returns {{ accelerator: string | null, source: string }}
 */
function shortcutSetting(env, key, fallback) {
  const raw = env?.[key];
  if (raw == null) return { accelerator: fallback, source: EnvSetting.DEFAULT };
  const value = String(raw).trim();
  if (value === "" || DISABLED.test(value)) return { accelerator: null, source: EnvSetting.DISABLED };
  if (!isAcceleratorText(value)) return { accelerator: fallback, source: EnvSetting.INVALID };
  return { accelerator: value, source: EnvSetting.ENV };
}

export function summonShortcutSetting(env = process.env) {
  return shortcutSetting(env, SUMMON_SHORTCUT_ENV, DEFAULT_SUMMON_SHORTCUT);
}

/** Separate global shortcut; Ctrl+K stays app-local to avoid hijacking other apps. */
export function historyShortcutSetting(env = process.env) {
  return shortcutSetting(env, HISTORY_SHORTCUT_ENV, DEFAULT_HISTORY_SHORTCUT);
}

/** Quick Bubble toggle. Same parsing as the others: unset, `off`, or an accelerator. */
export function quickBubbleShortcutSetting(env = process.env) {
  return shortcutSetting(env, QUICK_BUBBLE_SHORTCUT_ENV, DEFAULT_QUICK_BUBBLE_SHORTCUT);
}

const MODIFIER_ALIASES = new Map([
  ["control", "ctrl"],
  ["ctrl", "ctrl"],
  ["commandorcontrol", "ctrl"],
  ["cmdorctrl", "ctrl"],
  ["alt", "alt"],
  ["option", "alt"],
  ["altgr", "altgr"],
  ["shift", "shift"],
  ["super", "super"],
  ["meta", "super"],
  ["command", "super"],
  ["cmd", "super"],
]);

/**
 * A comparable form of an accelerator, so `Ctrl+Alt+Shift+D` and `shift+control+alt+d`
 * count as the same chord. This is for spotting DeskPet's own shortcuts colliding, not
 * for validating input; Electron still parses what it registers.
 * @param {unknown} accelerator
 * @returns {string | null}
 */
export function acceleratorKey(accelerator) {
  if (typeof accelerator !== "string" || accelerator.trim() === "") return null;
  const parts = accelerator.split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return null;
  const key = parts.at(-1);
  const modifiers = [...new Set(parts.slice(0, -1).map((part) => MODIFIER_ALIASES.get(part) ?? part))].sort();
  return [...modifiers, key].join("+");
}

/**
 * Short label for the tray tooltip, e.g. Ctrl+Alt+Shift+D.
 * @param {string | null | undefined} accelerator
 * @param {string} [platform]
 */
export function shortcutLabel(accelerator, platform = process.platform) {
  return acceleratorLabel(accelerator, platform);
}

/** Windows keeps 127 characters of a tray tooltip. */
export const TRAY_TOOLTIP_MAX = 127;

/**
 * The tray tooltip. It names only shortcuts that really registered (pass a null
 * accelerator otherwise). Windows cuts tooltips at 127 characters, so it stays short.
 *
 * @param {{ summon: { accelerator: string | null, label: string }, quickBubble: { accelerator: string | null, label: string } }} shortcuts
 */
export function trayTooltip(shortcuts, { unread = false, needsYou = false } = {}) {
  const parts = [];
  // First, so a long shortcut list can never cut it off. Words, not counts.
  if (needsYou) parts.push("needs you");
  if (unread) parts.push("new reply to read");
  if (shortcuts?.quickBubble?.accelerator) parts.push(`${shortcuts.quickBubble.label} quick chat`);
  if (shortcuts?.summon?.accelerator) parts.push(`${shortcuts.summon.label} show/hide`);
  const text = parts.length > 0 ? `DeskPet: ${parts.join(" · ")}` : "DeskPet: Dinosaurio";
  return text.length <= TRAY_TOOLTIP_MAX ? text : `${text.slice(0, TRAY_TOOLTIP_MAX - 1)}…`;
}

/**
 * Registers the global summon shortcut. A conflict or an invalid accelerator is
 * reported in the result and logged. It never throws, so startup and the tray
 * keep working without it.
 *
 * @param {ShortcutOptions & { name: string }} options
 * @returns {ShortcutState}
 */
function registerNamedShortcut({ globalShortcut, accelerator, onPress, log = () => {}, name }) {
  if (!accelerator) return { registered: false, accelerator: null, reason: ShortcutReason.DISABLED };
  let registered = false;
  try {
    registered = globalShortcut.register(accelerator, () => {
      try {
        onPress();
      } catch (error) {
        log(`${name} shortcut handler failed: ${/** @type {Error} */ (error)?.message ?? error}`);
      }
    }) === true;
  } catch (error) {
    log(`${name} shortcut ${accelerator} is not a valid accelerator (${/** @type {Error} */ (error)?.message ?? error}). Use the tray icon instead.`);
    return { registered: false, accelerator, reason: ShortcutReason.INVALID };
  }
  if (registered) {
    try {
      registered = globalShortcut.isRegistered(accelerator) === true;
    } catch {
      registered = false;
    }
  }
  if (!registered) {
    log(`${name} shortcut ${accelerator} is unavailable; another app may own it. Use the tray icon instead.`);
    return { registered: false, accelerator, reason: ShortcutReason.UNAVAILABLE };
  }
  log(`${name} shortcut ${accelerator} is registered.`);
  return { registered: true, accelerator, reason: null };
}

/** @param {ShortcutOptions} options */
export function registerSummonShortcut(options) {
  return registerNamedShortcut({ ...options, name: "Summon" });
}

/** @param {ShortcutOptions} options */
export function registerHistoryShortcut(options) {
  return registerNamedShortcut({ ...options, name: "History" });
}

/**
 * The Quick Bubble shortcut is registered after summon and History. If it names the same
 * chord as one of those (`reserved`), it is not registered at all, so it can never take
 * over or shadow them; the result says `conflict` and the older shortcut keeps working.
 *
 * @param {ShortcutOptions & { reserved?: string[] }} options
 * @returns {ShortcutState}
 */
export function registerQuickBubbleShortcut({ reserved = [], log = () => {}, ...options }) {
  const key = acceleratorKey(options.accelerator);
  const clash = key ? reserved.find((other) => acceleratorKey(other) === key) : undefined;
  if (clash) {
    log(`Quick Bubble shortcut ${options.accelerator} is the same as another DeskPet shortcut (${clash}); it was not registered. Click Dinosaurio instead.`);
    return { registered: false, accelerator: options.accelerator, reason: ShortcutReason.CONFLICT };
  }
  return registerNamedShortcut({ ...options, log, name: "Quick Bubble" });
}

/**
 * @param {{ unregister(accelerator: string): void }} globalShortcut
 * @param {{ registered: boolean, accelerator: string | null } | null | undefined} state
 */
export function unregisterSummonShortcut(globalShortcut, state) {
  if (!state?.registered || !state.accelerator) return false;
  try {
    globalShortcut.unregister(state.accelerator);
    return true;
  } catch {
    return false;
  }
}
