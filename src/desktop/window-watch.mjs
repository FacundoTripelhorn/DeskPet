/**
 * The parts of an Electron window the always-on-top watch uses.
 * @typedef {Pick<import("electron").BrowserWindow,
 *   "isDestroyed" | "isAlwaysOnTop" | "setAlwaysOnTop" | "isVisible" | "isFocused" | "getBounds" | "on" | "removeListener">} TopmostWindow
 */

/** @typedef {(event: string, listener: (...args: unknown[]) => void) => unknown} Subscribe */

/** The window events after which Windows may have dropped the topmost style. */
const CHECKED_EVENTS = ["focus", "blur", "show"];

/**
 * Event-driven always-on-top check for one window. When Windows reports the
 * topmost style is gone, it logs that and reasserts it once for that event.
 * There is no timer and no z-order loop. `debug` also logs every event.
 * @param {TopmostWindow} win
 * @param {{ name: string, level: Parameters<TopmostWindow["setAlwaysOnTop"]>[1], log: (message: string) => void, debug?: boolean }} options
 */
export function watchTopmost(win, { name, level, log, debug = false }) {
  /** @param {string} event */
  const check = (event) => {
    if (win.isDestroyed()) return;
    const topmost = win.isAlwaysOnTop();
    if (debug) {
      log(`${name} ${event}: alwaysOnTop=${topmost} visible=${win.isVisible()} focused=${win.isFocused()} bounds=${JSON.stringify(win.getBounds())}`);
    }
    if (!topmost && win.isVisible()) {
      log(`${name} lost always-on-top after ${event}; reasserting it once.`);
      win.setAlwaysOnTop(true, level);
    }
  };
  /** @type {Array<[string, (...args: unknown[]) => void]>} */
  const listeners = CHECKED_EVENTS.map((event) => [event, () => check(event)]);
  if (debug) {
    listeners.push(["hide", () => log(`${name} hide`)]);
    listeners.push(["always-on-top-changed", (_event, value) => log(`${name} always-on-top-changed: ${value}`)]);
  }
  // Electron types each event name separately; these listeners take only what every event passes.
  const on = /** @type {Subscribe} */ (win.on.bind(win));
  const off = /** @type {Subscribe} */ (win.removeListener.bind(win));
  for (const [event, listener] of listeners) on(event, listener);
  return {
    check,
    dispose() {
      if (win.isDestroyed()) return;
      for (const [event, listener] of listeners) off(event, listener);
    },
  };
}

/** The screen events after which Dinosaurio's placement is checked again. */
const DISPLAY_EVENTS = ["display-added", "display-removed", "display-metrics-changed"];

/**
 * Calls `onChange` with the event name whenever a display is added, removed or changes. A
 * failing `onChange` is logged, never thrown into Electron's event loop.
 * @param {Pick<import("electron").Screen, "on" | "removeListener">} screen
 * @param {(event: string) => void} onChange
 * @param {(message: string) => void} log
 * @returns {() => void} stops watching
 */
export function watchDisplays(screen, onChange, log) {
  // Electron types each display event separately; these listeners read none of their arguments.
  const on = /** @type {(name: string, listener: () => void) => unknown} */ (screen.on.bind(screen));
  const off = /** @type {(name: string, listener: () => void) => unknown} */ (screen.removeListener.bind(screen));
  const listeners = DISPLAY_EVENTS.map((name) => {
    const listener = () => {
      try {
        onChange(name);
      } catch (error) {
        log(`Could not reconcile Dinosaurio after ${name}: ${error instanceof Error ? error.message : error}`);
      }
    };
    on(name, listener);
    return /** @type {const} */ ([name, listener]);
  });
  return () => {
    for (const [name, listener] of listeners) off(name, listener);
  };
}
