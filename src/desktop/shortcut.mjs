export const DEFAULT_SUMMON_SHORTCUT = "Control+Alt+Shift+D";
export const SUMMON_SHORTCUT_ENV = "DESKPET_SUMMON_SHORTCUT";

const DISABLED = /^(off|none|disabled?|false)$/i;
const ACCELERATOR = /^[\x21-\x7e]{1,64}$/;

/**
 * Summon accelerator from `DESKPET_SUMMON_SHORTCUT`. Unset uses the default.
 * `off`, `none`, or an empty value turns the shortcut off. Spaces, control
 * characters, or an overlong value fall back to the default. Electron parses
 * the rest when it registers the shortcut.
 */
export function summonShortcutSetting(env = process.env) {
  const raw = env?.[SUMMON_SHORTCUT_ENV];
  if (raw == null) return { accelerator: DEFAULT_SUMMON_SHORTCUT, source: "default" };
  const value = String(raw).trim();
  if (value === "" || DISABLED.test(value)) return { accelerator: null, source: "disabled" };
  if (!ACCELERATOR.test(value)) return { accelerator: DEFAULT_SUMMON_SHORTCUT, source: "invalid" };
  return { accelerator: value, source: "env" };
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
export function registerSummonShortcut({ globalShortcut, accelerator, onPress, log = () => {} }) {
  if (!accelerator) return { registered: false, accelerator: null, reason: "disabled" };
  let registered = false;
  try {
    registered = globalShortcut.register(accelerator, () => {
      try {
        onPress();
      } catch (error) {
        log(`Summon shortcut handler failed: ${error?.message ?? error}`);
      }
    }) === true;
  } catch (error) {
    log(`Summon shortcut ${accelerator} is not a valid accelerator (${error?.message ?? error}). Use the tray icon instead.`);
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
    log(`Summon shortcut ${accelerator} is unavailable; another app may own it. Use the tray icon instead.`);
    return { registered: false, accelerator, reason: "unavailable" };
  }
  log(`Summon shortcut ${accelerator} is registered.`);
  return { registered: true, accelerator, reason: null };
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
