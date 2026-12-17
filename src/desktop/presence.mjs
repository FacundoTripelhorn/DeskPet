import { bodyRect } from "./geometry.mjs";
import { catFromBounds, rendererLayout, sameLayout } from "./pet-window-layout.mjs";
import { relativeIn } from "./placement.mjs";
import { moveCat, placeWindow, reconcilePlacement, resetPlacement, restorePlacement } from "./pet-placement.mjs";
import { forgetHidden, hidePet, runSummon, shownAndReachable } from "./pet-visibility.mjs";
import { petLayout } from "./window-layout.mjs";
import { watchDisplays } from "./window-watch.mjs";

export { catFromBounds, rendererLayout };

const PLACEMENT_VERSION = 1;
const UNKNOWN_SOURCE = "unknown";

/** @typedef {import("./geometry.mjs").Point} Point */
/** @typedef {import("./geometry.mjs").Rect} Rect */
/** @typedef {import("./geometry.mjs").Display} Display */
/** @typedef {import("./window-layout.mjs").PetLayout} PetLayout */
/** @typedef {import("./pet-window-layout.mjs").RendererLayout} RendererLayout */
/** @typedef {import("./pet-window-layout.mjs").Intent} Intent */
/** @typedef {import("./pet-window-layout.mjs").PlacementRecord} PlacementRecord */
/** @typedef {import("./pet-window-layout.mjs").SummonResult} SummonResult */
/** @typedef {import("./pet-window-layout.mjs").PresenceScreen} PresenceScreen */
/** @typedef {import("./pet-window-layout.mjs").PetWindow} PetWindow */

/**
 * Keeps Dinosaurio reachable. Owns the cat position, the remembered placement
 * (`intent`), and the pet window bounds. It does not touch the Cursor session.
 *
 * `screen` is Electron's screen module or a stand-in with the same methods.
 * `getWindow` returns the live pet window or null; `ensureWindow` creates one.
 */
export class PetPresence {
  hidden = false;
  displaced = false;
  bubble = false;
  quick = false;
  /** @type {Point | null} */ cat = null;
  /** Set while the panel is docked; his spot then is not his remembered placement. @type {import("./dock-layout.mjs").DockLayout | null} */ docked = null;
  /** @type {Intent | null} */ intent = null;
  /** @type {PetLayout | null} */ layout = null;
  /** @type {PetWindow | null} */ appliedWindow = null;
  /** @type {Rect | null} */ appliedBounds = null;
  /** @type {RendererLayout | null} */ sentLayout = null;
  /** @type {Promise<SummonResult> | null} */ summoning = null;
  /** @type {(() => void) | null} */ detach = null;

  /**
   * @param {{
   *   screen: PresenceScreen,
   *   store?: { save(record: PlacementRecord): void, close(): Promise<void> } | null,
   *   topmostLevel?: Parameters<PetWindow["setAlwaysOnTop"]>[1],
   *   getWindow: () => PetWindow | null,
   *   ensureWindow?: () => Promise<PetWindow | null>,
   *   sendLayout?: (layout: RendererLayout) => void,
   *   onCatMoved?: (cat: Point) => void,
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

  /** @param {Point} cat */
  displayFor(cat) {
    try {
      return this.screen.getDisplayMatching(bodyRect(cat)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * @param {Point} cat
   * @returns {Intent}
   */
  intentFor(cat) {
    const display = this.displayFor(cat);
    return {
      cat: { x: cat.x, y: cat.y },
      displayId: display?.id ?? null,
      relative: display ? relativeIn(cat, display.workArea) : { x: 1, y: 1 },
    };
  }

  /**
   * Where he starts: the remembered placement, resolved on today's displays. Returns the bounds.
   * @param {PlacementRecord | null | undefined} record
   */
  restore(record) {
    return restorePlacement(this, record);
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
    const cat = this.cat;
    if (!cat) throw new Error("Dinosaurio has no position yet.");
    return petLayout(cat, {
      bubble: this.bubble,
      quick: this.quick,
      workArea: this.displayFor(cat)?.workArea ?? null,
    });
  }

  /**
   * Applies the layout to the window. Never publishes a snapshot, so it cannot
   * loop through broadcast. Bounds read back from the window can differ by a
   * few pixels after DIP rounding, so they are compared with what was last
   * applied. `force` (recovery, display changes) also checks where the window
   * really is and puts it back if something else moved it (`placeWindow`).
   */
  apply({ force = false } = {}) {
    const layout = this.computeLayout();
    this.layout = layout;
    const win = this.liveWindow();
    if (!win) return layout;
    placeWindow(this, win, { bounds: layout.bounds, force });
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
      version: PLACEMENT_VERSION,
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
  hide({ source = UNKNOWN_SOURCE } = {}) {
    return hidePet(this, source);
  }

  /**
   * Clears a remembered hidden state before the window is first shown, when
   * there is no tray icon or shortcut to bring him back.
   * @param {string} reason
   */
  forgetHidden(reason) {
    return forgetHidden(this, reason);
  }

  /**
   * Whether the shortcut should put him away. Windows offers no supported
   * "is this window covered" query, so a visible, unminimized pet whose body
   * is on a display counts as shown even if another window covers him.
   */
  shownAndReachable() {
    return shownAndReachable(this);
  }

  /** The global shortcut: hide him when he is shown, otherwise summon him. */
  async toggle({ source = "shortcut" } = {}) {
    if (this.summoning) return { ...(await this.summoning), action: "summon" };
    if (this.shownAndReachable()) return this.hide({ source });
    return { ...(await this.summon({ source })), action: "summon" };
  }

  /**
   * The short reply preview. The Quick Bubble replaces it while that is open.
   * @param {boolean} on
   */
  setBubble(on) {
    return this.setBubbles({ preview: on, quick: this.quick });
  }

  /**
   * The Quick Bubble. Opening or closing it never moves the cat and never resizes
   * or moves the native window: the window already has room for it, so
   * only the renderer's layout changes. It never takes focus either: focus is the
   * caller's decision, after an explicit click or the global shortcut.
   * @param {boolean} on
   */
  setQuickBubble(on) {
    return this.setBubbles({ preview: this.bubble, quick: on });
  }

  /**
   * Both flags at once, so one snapshot sends the renderer one layout. Bounds do not change.
   * @param {{ preview: unknown, quick: unknown }} flags
   */
  setBubbles({ preview, quick }) {
    const nextPreview = preview === true;
    const nextQuick = quick === true;
    if (nextPreview === this.bubble && nextQuick === this.quick) return false;
    this.bubble = nextPreview;
    this.quick = nextQuick;
    this.apply();
    return true;
  }

  /**
   * Drag target from the renderer. Clamped so the cat body stays on screen.
   * @param {Point} desired
   */
  moveTo(desired) {
    return moveCat(this, desired);
  }

  /** Display layout, resolution, scale, or work area changed. */
  reconcile(reason = "display-change") {
    return reconcilePlacement(this, reason);
  }

  /** Bottom-right of the primary work area, remembered as the new placement. */
  reset() {
    return resetPlacement(this);
  }

  /**
   * The one recovery action for the tray, the global shortcut, and a second launch.
   * Concurrent requests share one run; repeated requests are idempotent.
   */
  summon({ source = UNKNOWN_SOURCE, activate = true } = {}) {
    if (this.summoning) return this.summoning;
    this.summoning = runSummon(this, source, activate).finally(() => {
      this.summoning = null;
    });
    return this.summoning;
  }

  /** Reconcile his placement whenever the displays change. Returns the function that stops it. */
  attach() {
    if (this.detach) return this.detach;
    const stop = watchDisplays(this.screen, (event) => this.reconcile(event), this.log);
    this.detach = () => {
      stop();
      this.detach = null;
    };
    return this.detach;
  }

  async dispose() {
    this.detach?.();
    await this.store?.close();
  }
}
