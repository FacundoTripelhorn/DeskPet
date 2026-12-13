// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { FRAME_WIDTH } from "../pet/catalog.mjs";
import {
  PET_CAT_TOP,
  bodyRect,
  isReachable,
  nearestReachable,
  samePoint,
  sameRect,
  visibleArea,
} from "./geometry.mjs";
import { defaultCatPosition, relativeIn, resolvePlacement } from "./placement.mjs";
import { petLayout } from "./window-layout.mjs";

const DISPLAY_EVENTS = ["display-added", "display-removed", "display-metrics-changed"];

/** How far (DIP) bounds read back from a window may drift from what was set, from DIP rounding. */
const BOUNDS_SLACK = 2;

function nearRect(a, b, slack = BOUNDS_SLACK) {
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) <= slack && Math.abs(a.y - b.y) <= slack
    && Math.abs(a.width - b.width) <= slack && Math.abs(a.height - b.height) <= slack;
}

function sameBubble(a, b) {
  if (!a || !b) return a === b;
  return a.placement === b.placement && a.offsetX === b.offsetX;
}

function sameQuick(a, b) {
  if (!a || !b) return a === b;
  return sameBubble(a, b) && a.pointerX === b.pointerX && a.inset === b.inset && a.maxHeight === b.maxHeight;
}

function sameLayout(a, b) {
  if (!a || !b) return false;
  return sameBubble(a.bubble, b.bubble) && sameQuick(a.quick, b.quick);
}

/**
 * The window is centered on the cat and keeps his frame `PET_CAT_TOP` from its top,
 * whatever bubble is showing, so the cat reads back from the bounds alone.
 */
export function catFromBounds(bounds) {
  return {
    x: Math.round(bounds.x + bounds.width / 2 - FRAME_WIDTH / 2),
    y: bounds.y + PET_CAT_TOP,
  };
}

/** What the pet page is told: presentation only, never bounds or screen coordinates. */
export function rendererLayout(layout) {
  return {
    bubble: layout?.bubble ? { ...layout.bubble } : null,
    quick: layout?.quick ? { ...layout.quick } : null,
  };
}

/**
 * Keeps Dinosaurio reachable. Owns the cat position, the remembered placement
 * (`intent`), and the pet window bounds. It does not touch the Cursor session.
 *
 * `screen` is Electron's screen module or a stand-in with the same methods.
 * `getWindow` returns the live pet window or null; `ensureWindow` creates one.
 */
export class PetPresence {
  /**
   * @param {{
   *   screen: any,
   *   store?: { save(record: object): void, close(): Promise<void> } | null,
   *   topmostLevel?: string,
   *   getWindow: () => any,
   *   ensureWindow?: () => Promise<any>,
   *   sendLayout?: (layout: {
   *     bubble: { placement: "above" | "below", offsetX: number } | null,
   *     quick: { placement: "above" | "below", offsetX: number, pointerX: number, inset: number, maxHeight: number } | null,
   *   }) => void,
   *   onCatMoved?: (cat: { x: number, y: number }) => void,
   *   afterLayout?: () => void,
   *   onHiddenChange?: (hidden: boolean, source: string) => void,
   *   log?: (message: string) => void,
   * }} options
   */
  constructor({
    screen,
    store = null,
    topmostLevel = "floating",
    getWindow,
    ensureWindow,
    sendLayout = () => {},
    onCatMoved = () => {},
    afterLayout = () => {},
    onHiddenChange = () => {},
    log = () => {},
  }) {
    this.screen = screen;
    this.store = store;
    this.topmostLevel = topmostLevel;
    this.getWindow = getWindow;
    this.ensureWindow = ensureWindow ?? (async () => getWindow());
    this.sendLayout = sendLayout;
    this.onCatMoved = onCatMoved;
    this.afterLayout = afterLayout;
    this.onHiddenChange = onHiddenChange;
    this.log = log;
    this.hidden = false;
    this.cat = null;
    this.intent = null;
    this.displaced = false;
    this.bubble = false;
    this.quick = false;
    this.layout = null;
    this.appliedWindow = null;
    this.appliedBounds = null;
    this.sentLayout = null;
    this.summoning = null;
    this.detach = null;
  }

  displays() {
    try {
      return this.screen.getAllDisplays();
    } catch {
      return [];
    }
  }

  liveWindow() {
    const win = this.getWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  displayFor(cat) {
    try {
      return this.screen.getDisplayMatching(bodyRect(cat)) ?? null;
    } catch {
      return null;
    }
  }

  intentFor(cat) {
    const display = this.displayFor(cat);
    return {
      cat: { x: cat.x, y: cat.y },
      displayId: display?.id ?? null,
      relative: display ? relativeIn(cat, display.workArea) : { x: 1, y: 1 },
    };
  }

  restore(record) {
    this.hidden = record?.hidden === true;
    if (record) {
      this.intent = { cat: { ...record.cat }, displayId: record.displayId, relative: { ...record.relative } };
    } else {
      this.intent = this.intentFor(defaultCatPosition(this.screen.getPrimaryDisplay().workArea));
    }
    const placed = resolvePlacement(this.intent, this.displays());
    this.cat = placed.cat;
    this.displaced = placed.displaced;
    if (!placed.displaced) this.intent.displayId = placed.displayId;
    this.layout = this.computeLayout();
    return { ...this.layout.bounds };
  }

  catPosition() {
    return this.cat ? { ...this.cat } : null;
  }

  /** True after the user put him away; only a summon shows him again. */
  isHidden() {
    return this.hidden;
  }

  bounds() {
    return this.layout ? { ...this.layout.bounds } : null;
  }

  computeLayout() {
    return petLayout(this.cat, {
      bubble: this.bubble,
      quick: this.quick,
      workArea: this.displayFor(this.cat)?.workArea ?? null,
    });
  }

  /**
   * Applies the layout to the window. Never publishes a snapshot, so it cannot
   * loop through broadcast. Bounds read back from the window can differ by a
   * few pixels after DIP rounding, so they are compared with what was last
   * applied. `force` (recovery, display changes) also checks where the window
   * really is and puts it back if something else moved it. A native move or
   * resize is skipped when nothing changed, because resizing a transparent window
   * can show a stale frame at the new origin.
   */
  apply({ force = false } = {}) {
    const layout = this.computeLayout();
    this.layout = layout;
    const win = this.liveWindow();
    if (!win) return layout;
    const changed = this.appliedWindow !== win || !sameRect(this.appliedBounds, layout.bounds);
    let displaced = false;
    if (force && !changed) {
      try {
        displaced = !nearRect(win.getBounds(), layout.bounds);
      } catch {
        displaced = true;
      }
    }
    if (changed || displaced) {
      win.setBounds(layout.bounds);
      this.appliedWindow = win;
      this.appliedBounds = { ...layout.bounds };
    }
    if (!sameLayout(this.sentLayout, layout)) {
      this.sentLayout = layout;
      this.sendLayout(rendererLayout(layout));
    }
    this.afterLayout();
    return layout;
  }

  /** The renderer reloaded and needs the current layout again. */
  resendLayout() {
    this.sentLayout = null;
    if (this.cat) this.apply();
  }

  persist() {
    if (!this.store || !this.intent) return;
    this.store.save({
      version: 1,
      cat: { ...this.intent.cat },
      displayId: this.intent.displayId,
      relative: { ...this.intent.relative },
      hidden: this.hidden,
    });
  }

  /**
   * Puts Dinosaurio away without quitting. Display changes and bubble resizes
   * still update the hidden window's bounds, but nothing here shows it again.
   */
  hide({ source = "unknown" } = {}) {
    const changed = !this.hidden;
    this.hidden = true;
    const win = this.liveWindow();
    if (win?.isVisible()) win.hide();
    if (changed) {
      this.persist();
      this.log(`Hid Dinosaurio (${source}).`);
      this.onHiddenChange(true, source);
    }
    return { ok: true, action: "hide", source, changed };
  }

  /**
   * Clears a remembered hidden state before the window is first shown, when
   * there is no tray icon or shortcut to bring him back.
   */
  forgetHidden(reason) {
    if (!this.hidden) return false;
    this.hidden = false;
    this.persist();
    this.log(`Showing Dinosaurio although he was hidden last time: ${reason}.`);
    this.onHiddenChange(false, "startup");
    return true;
  }

  /**
   * Whether the shortcut should put him away. Windows offers no supported
   * "is this window covered" query, so a visible, unminimized pet whose body
   * is on a display counts as shown even if another window covers him.
   */
  shownAndReachable() {
    if (this.hidden) return false;
    const win = this.liveWindow();
    if (!win || !win.isVisible() || win.isMinimized()) return false;
    const displays = this.displays();
    if (displays.length === 0) return true;
    return isReachable(catFromBounds(win.getBounds()), displays)
      && (this.cat === null || isReachable(this.cat, displays));
  }

  /** The global shortcut: hide him when he is shown, otherwise summon him. */
  async toggle({ source = "shortcut" } = {}) {
    if (this.summoning) return { ...(await this.summoning), action: "summon" };
    if (this.shownAndReachable()) return this.hide({ source });
    return { ...(await this.summon({ source })), action: "summon" };
  }

  /** The short reply preview. The Quick Bubble replaces it while that is open. */
  setBubble(on) {
    return this.setBubbles({ preview: on, quick: this.quick });
  }

  /**
   * The Quick Bubble. Opening or closing it never moves the cat and never resizes
   * or moves the native window: the window already has room for it, so
   * only the renderer's layout changes. It never takes focus either: focus is the
   * caller's decision, after an explicit click or the global shortcut.
   */
  setQuickBubble(on) {
    return this.setBubbles({ preview: this.bubble, quick: on });
  }

  /** Both flags at once, so one snapshot sends the renderer one layout. Bounds do not change. */
  setBubbles({ preview, quick }) {
    const nextPreview = preview === true;
    const nextQuick = quick === true;
    if (nextPreview === this.bubble && nextQuick === this.quick) return false;
    this.bubble = nextPreview;
    this.quick = nextQuick;
    this.apply();
    return true;
  }

  /** Drag target from the renderer. Clamped so the cat body stays on screen. */
  moveTo(desired) {
    const next = nearestReachable(desired, this.displays());
    this.cat = next;
    this.intent = this.intentFor(next);
    this.displaced = false;
    this.apply();
    this.persist();
    return { ...next };
  }

  /** Display layout, resolution, scale, or work area changed. */
  reconcile(reason = "display-change") {
    if (!this.intent || !this.cat) return { moved: false, displaced: this.displaced };
    const placed = resolvePlacement(this.intent, this.displays());
    const moved = !samePoint(placed.cat, this.cat);
    this.cat = placed.cat;
    this.displaced = placed.displaced;
    if (!placed.displaced && placed.displayId !== this.intent.displayId) {
      this.intent = { ...this.intent, displayId: placed.displayId };
      this.persist();
    }
    this.apply({ force: true });
    if (moved) {
      this.log(`Moved Dinosaurio after ${reason}${placed.displaced ? " (his monitor is unavailable)" : ""}.`);
      this.onCatMoved({ ...this.cat });
    }
    return { moved, displaced: placed.displaced };
  }

  /** Bottom-right of the primary work area, remembered as the new placement. */
  reset() {
    const cat = defaultCatPosition(this.screen.getPrimaryDisplay().workArea);
    const moved = !samePoint(cat, this.cat);
    this.cat = cat;
    this.intent = this.intentFor(cat);
    this.displaced = false;
    this.apply();
    this.persist();
    if (moved) this.onCatMoved({ ...cat });
    return { ...cat };
  }

  /**
   * The one recovery action for the tray, the global shortcut, and a second launch.
   * Concurrent requests share one run; repeated requests are idempotent.
   */
  summon({ source = "unknown", activate = true } = {}) {
    if (this.summoning) return this.summoning;
    this.summoning = this.runSummon(source, activate).finally(() => {
      this.summoning = null;
    });
    return this.summoning;
  }

  async runSummon(source, activate) {
    const win = await this.ensureWindow();
    if (!win || win.isDestroyed()) {
      this.log(`Could not summon Dinosaurio (${source}): the pet window is unavailable.`);
      return { ok: false, source };
    }
    if (win.isMinimized()) win.restore();

    const displays = this.displays();
    // The tracked spot wins over the window's reported bounds. If something
    // else moved the window, the forced apply below puts it back.
    const windowOffscreen = displays.length > 0 && !isReachable(catFromBounds(win.getBounds()), displays);
    let cat = this.cat ?? catFromBounds(win.getBounds());
    let relocated = false;
    if (displays.length > 0 && !isReachable(cat, displays)) {
      relocated = true;
      if (visibleArea(bodyRect(cat), displays) > 0) {
        cat = nearestReachable(cat, displays);
      } else {
        const display = this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
        cat = defaultCatPosition(display.workArea);
      }
    }
    const moved = !samePoint(cat, this.cat);
    const wasHidden = this.hidden;
    this.cat = cat;
    this.hidden = false;
    if (moved || relocated) {
      this.intent = this.intentFor(cat);
      this.displaced = false;
    }
    if (moved || relocated || wasHidden) this.persist();

    const topmostBefore = win.isAlwaysOnTop();
    win.setAlwaysOnTop(true, this.topmostLevel);
    if (activate) win.show();
    else if (!win.isVisible()) win.showInactive();
    this.apply({ force: true });
    win.moveTop();
    if (moved) this.onCatMoved({ ...cat });
    if (wasHidden) this.onHiddenChange(false, source);

    const result = {
      ok: true,
      source,
      moved,
      relocated,
      wasHidden,
      windowOffscreen,
      topmostBefore,
      topmostAfter: win.isAlwaysOnTop(),
      visible: win.isVisible(),
    };
    this.log(
      `Summoned Dinosaurio (${source}): wasHidden=${wasHidden} moved=${moved} relocated=${relocated} windowOffscreen=${windowOffscreen} `
      + `alwaysOnTop ${topmostBefore}->${result.topmostAfter} visible=${result.visible}.`,
    );
    return result;
  }

  attach() {
    if (this.detach) return this.detach;
    const listeners = DISPLAY_EVENTS.map((name) => {
      const listener = () => {
        try {
          this.reconcile(name);
        } catch (error) {
          this.log(`Could not reconcile Dinosaurio after ${name}: ${error?.message ?? error}`);
        }
      };
      this.screen.on(name, listener);
      return [name, listener];
    });
    this.detach = () => {
      for (const [name, listener] of listeners) this.screen.removeListener(name, listener);
      this.detach = null;
    };
    return this.detach;
  }

  async dispose() {
    this.detach?.();
    await this.store?.close();
  }
}

/**
 * Event-driven always-on-top check for one window. When Windows reports the
 * topmost style is gone, it logs that and reasserts it once for that event.
 * There is no timer and no z-order loop. `debug` also logs every event.
 */
export function watchTopmost(win, { name, level, log, debug = false }) {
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
  const listeners = ["focus", "blur", "show"].map((event) => [event, () => check(event)]);
  if (debug) {
    listeners.push(["hide", () => log(`${name} hide`)]);
    listeners.push(["always-on-top-changed", (_event, value) => log(`${name} always-on-top-changed: ${value}`)]);
  }
  for (const [event, listener] of listeners) win.on(event, listener);
  return {
    check,
    dispose() {
      if (win.isDestroyed()) return;
      for (const [event, listener] of listeners) win.removeListener(event, listener);
    },
  };
}
