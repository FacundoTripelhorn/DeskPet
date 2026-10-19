export const DEFAULT_SUMMON_SHORTCUT = "Control+Alt+Shift+D";
export const SUMMON_SHORTCUT_ENV = "DESKPET_SUMMON_SHORTCUT";
export const DEFAULT_HISTORY_SHORTCUT = "Control+Alt+Shift+H";
export const HISTORY_SHORTCUT_ENV = "DESKPET_HISTORY_SHORTCUT";

const DISABLED = /^(off|none|disabled?|false)$/i;
const ACCELERATOR = /^[\x21-\x7e]{1,64}$/;

/**
 * Summon accelerator from `DESKPET_SUMMON_SHORTCUT`. Unset uses the default.
 * `off`, `none`, or an empty value turns the shortcut off. Spaces, control
 * characters, or an overlong value fall back to the default. Electron parses
 * the rest when it registers the shortcut.
 */
function shortcutSetting(env, key, fallback) {
  const raw = env?.[key];
  if (raw == null) return { accelerator: fallback, source: "default" };
  const value = String(raw).trim();
  if (value === "" || DISABLED.test(value)) return { accelerator: null, source: "disabled" };
  if (!ACCELERATOR.test(value)) return { accelerator: fallback, source: "invalid" };
  return { accelerator: value, source: "env" };
}

export function summonShortcutSetting(env = process.env) {
  return shortcutSetting(env, SUMMON_SHORTCUT_ENV, DEFAULT_SUMMON_SHORTCUT);
}

/** Separate global shortcut; Ctrl+K stays app-local to avoid hijacking other apps. */
export function historyShortcutSetting(env = process.env) {
  return shortcutSetting(env, HISTORY_SHORTCUT_ENV, DEFAULT_HISTORY_SHORTCUT);
}

/** Short label for the tray tooltip, e.g. Ctrl+Alt+Shift+D. */
export function shortcutLabel(accelerator) {
  if (!accelerator) return "";
  return accelerator
    .split("+")
    .map((part) => (/^(control|ctrl|commandorcontrol|cmdorctrl)$/i.test(part) ? "Ctrl" : part))
    .join("+");
}

/**
 * Registers the global summon shortcut. A conflict or an invalid accelerator is
 * reported in the result and logged. It never throws, so startup and the tray
 * keep working without it.
 *
 * @param {{
 *   globalShortcut: { register(accelerator: string, fn: () => void): boolean, isRegistered(accelerator: string): boolean },
 *   accelerator: string | null,
 *   onPress: () => void,
 *   log?: (message: string) => void,
 * }} options
 * @returns {{ registered: boolean, accelerator: string | null, reason: string | null }}
 */
function registerNamedShortcut({ globalShortcut, accelerator, onPress, log = () => {}, name }) {
  if (!accelerator) return { registered: false, accelerator: null, reason: "disabled" };
  let registered = false;
  try {
    registered = globalShortcut.register(accelerator, () => {
      try {
        onPress();
      } catch (error) {
        log(`${name} shortcut handler failed: ${error?.message ?? error}`);
      }
    }) === true;
  } catch (error) {
    log(`${name} shortcut ${accelerator} is not a valid accelerator (${error?.message ?? error}). Use the tray icon instead.`);
    return { registered: false, accelerator, reason: "invalid" };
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
    return { registered: false, accelerator, reason: "unavailable" };
  }
  log(`${name} shortcut ${accelerator} is registered.`);
  return { registered: true, accelerator, reason: null };
}

export function registerSummonShortcut(options) {
  return registerNamedShortcut({ ...options, name: "Summon" });
}

export function registerHistoryShortcut(options) {
  return registerNamedShortcut({ ...options, name: "History" });
}

export function unregisterSummonShortcut(globalShortcut, state) {
  if (!state?.registered || !state.accelerator) return false;
  try {
    globalShortcut.unregister(state.accelerator);
    return true;
  } catch {
    return false;
  }
}
