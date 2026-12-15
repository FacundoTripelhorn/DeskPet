import { FRAME_WIDTH } from "../pet/catalog.mjs";
import { PET_CAT_TOP } from "./geometry.mjs";

/**
 * Comparing pet window layouts, and reading the cat back from the window's bounds. Pure
 * helpers for `PetPresence`.
 */

/** @typedef {import("./geometry.mjs").Point} Point */
/** @typedef {import("./geometry.mjs").Rect} Rect */
/** @typedef {import("./window-layout.mjs").PetLayout} PetLayout */
/** @typedef {import("./window-layout.mjs").SpeechLayout} SpeechLayout */
/** @typedef {import("./window-layout.mjs").QuickLayout} QuickLayout */
/** @typedef {{ bubble: SpeechLayout | null, quick: QuickLayout | null }} RendererLayout */
/** @typedef {{ cat: Point, displayId: number | null, relative: Point }} Intent */
/** @typedef {Intent & { version?: number, hidden?: boolean }} PlacementRecord */
/**
 * What a summon did, for the log and the caller.
 * @typedef {{ ok: boolean, source: string, moved?: boolean, relocated?: boolean, wasHidden?: boolean,
 *   windowOffscreen?: boolean, topmostBefore?: boolean, topmostAfter?: boolean, visible?: boolean }} SummonResult
 */

/**
 * The parts of Electron's screen module `PetPresence` uses.
 * @typedef {Pick<import("electron").Screen,
 *   "getAllDisplays" | "getDisplayMatching" | "getPrimaryDisplay" | "getDisplayNearestPoint" | "getCursorScreenPoint" | "on" | "removeListener">} PresenceScreen
 */

/**
 * The parts of the pet window `PetPresence` uses.
 * @typedef {Pick<import("electron").BrowserWindow,
 *   "isDestroyed" | "getBounds" | "setBounds" | "isVisible" | "isMinimized" | "restore" | "hide" | "show"
 *   | "showInactive" | "isAlwaysOnTop" | "setAlwaysOnTop" | "moveTop">} PetWindow
 */


/** How far (DIP) bounds read back from a window may drift from what was set, from DIP rounding. */
const BOUNDS_SLACK = 2;

/**
 * Whether two rectangles match within the DIP rounding slack.
 * @param {Rect | null | undefined} a
 * @param {Rect | null | undefined} b
 */
export function nearRect(a, b) {
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) <= BOUNDS_SLACK && Math.abs(a.y - b.y) <= BOUNDS_SLACK
    && Math.abs(a.width - b.width) <= BOUNDS_SLACK && Math.abs(a.height - b.height) <= BOUNDS_SLACK;
}

/**
 * @param {SpeechLayout | null} a
 * @param {SpeechLayout | null} b
 */
function sameBubble(a, b) {
  if (!a || !b) return a === b;
  return a.placement === b.placement && a.offsetX === b.offsetX;
}

/**
 * @param {QuickLayout | null} a
 * @param {QuickLayout | null} b
 */
function sameQuick(a, b) {
  if (!a || !b) return a === b;
  return sameBubble(a, b) && a.pointerX === b.pointerX && a.inset === b.inset && a.maxHeight === b.maxHeight;
}

/**
 * Whether the renderer would draw both layouts the same.
 * @param {RendererLayout | null} a
 * @param {RendererLayout | null} b
 */
export function sameLayout(a, b) {
  if (!a || !b) return false;
  return sameBubble(a.bubble, b.bubble) && sameQuick(a.quick, b.quick);
}

/**
 * The window is centered on the cat and keeps his frame `PET_CAT_TOP` from its top,
 * whatever bubble is showing, so the cat reads back from the bounds alone.
 * @param {Rect} bounds
 * @returns {Point}
 */
export function catFromBounds(bounds) {
  return {
    x: Math.round(bounds.x + bounds.width / 2 - FRAME_WIDTH / 2),
    y: bounds.y + PET_CAT_TOP,
  };
}

/**
 * What the pet page is told: presentation only, never bounds or screen coordinates.
 * @param {RendererLayout | null | undefined} layout
 * @returns {RendererLayout}
 */
export function rendererLayout(layout) {
  return {
    bubble: layout?.bubble ? { ...layout.bubble } : null,
    quick: layout?.quick ? { ...layout.quick } : null,
  };
}
