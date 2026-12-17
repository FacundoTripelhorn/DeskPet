import { EventEmitter } from "node:events";
import { displayMatching, displayNearestPoint } from "../../src/desktop/geometry.mjs";
import { PetPresence } from "../../src/desktop/presence.mjs";

/**
 * Stand-ins for Electron's screen and the pet window, and a `PetPresence` wired to them, for the
 * presence and docking tests. Everything the presence does is recorded on `state`.
 */

export const display = (id, x, y, width, height, taskbar = 48) => ({
  id,
  scaleFactor: 1,
  bounds: { x, y, width, height },
  workArea: { x, y, width, height: height - taskbar },
});

export const PRIMARY = display(1, 0, 0, 1920, 1080);
export const LEFT = display(2, -1920, 0, 1920, 1080, 0);

export function fakeScreen(displays, cursor = { x: 960, y: 540 }) {
  const screen = new EventEmitter();
  screen.displays = displays;
  screen.cursor = cursor;
  screen.getAllDisplays = () => screen.displays;
  screen.getPrimaryDisplay = () => screen.displays.find((item) => item.id === PRIMARY.id) ?? screen.displays[0];
  screen.getDisplayMatching = (rect) => displayMatching(rect, screen.displays);
  screen.getDisplayNearestPoint = (point) => displayNearestPoint(point, screen.displays);
  screen.getCursorScreenPoint = () => ({ ...screen.cursor });
  return screen;
}

export function fakeWindow(bounds = { x: 0, y: 0, width: 10, height: 10 }) {
  const win = new EventEmitter();
  Object.assign(win, {
    bounds: { ...bounds },
    visible: true,
    minimized: false,
    topmost: true,
    destroyed: false,
    calls: [],
    isDestroyed: () => win.destroyed,
    getBounds: () => ({ ...win.bounds }),
    setBounds(next) {
      win.calls.push("setBounds");
      win.bounds = { ...next };
    },
    isMinimized: () => win.minimized,
    restore() {
      win.calls.push("restore");
      win.minimized = false;
    },
    isVisible: () => win.visible,
    isFocused: () => false,
    show() {
      win.calls.push("show");
      win.visible = true;
    },
    showInactive() {
      win.calls.push("showInactive");
      win.visible = true;
    },
    hide() {
      win.calls.push("hide");
      win.visible = false;
    },
    moveTop() {
      win.calls.push("moveTop");
    },
    setAlwaysOnTop(flag, level) {
      win.calls.push(`setAlwaysOnTop:${flag}:${level}`);
      win.topmost = flag;
    },
    isAlwaysOnTop: () => win.topmost,
  });
  return win;
}

export function harness({ displays = [PRIMARY], record = null, cursor } = {}) {
  const screen = fakeScreen(displays, cursor);
  const state = { win: fakeWindow(), saves: [], layouts: [], moved: [], hiddenChanges: [], logs: [], created: 0, closed: false };
  const store = {
    save: (item) => state.saves.push(item),
    close: async () => {
      state.closed = true;
    },
  };
  const presence = new PetPresence({
    screen,
    store,
    topmostLevel: "pop-up-menu",
    getWindow: () => state.win,
    ensureWindow: async () => {
      if (!state.win || state.win.isDestroyed()) {
        state.created += 1;
        state.win = fakeWindow(presence.bounds());
      }
      return state.win;
    },
    sendLayout: (layout) => state.layouts.push(layout),
    onCatMoved: (cat) => state.moved.push(cat),
    onHiddenChange: (hidden, source) => state.hiddenChanges.push([hidden, source]),
    log: (line) => state.logs.push(line),
  });
  const bounds = presence.restore(record);
  state.win.bounds = { ...bounds };
  return { presence, screen, state };
}
