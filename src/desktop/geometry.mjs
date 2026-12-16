import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";

/**
 * Pet window geometry, in Electron screen coordinates (DIP).
 * `cat` is the top-left of the 208×109 frame canvas on screen. The window is
 * laid out around it with room reserved for every bubble, so showing or hiding a
 * bubble never moves or resizes the native window.
 * Displays are plain `{ id, bounds, workArea }` objects; Electron's Display fits.
 * Where the bubbles and the panel go around him is in window-layout.mjs.
 *
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ id: number, bounds: Rect, workArea: Rect }} Display
 */

export const PET_SIDE_PAD = 8;
export const PET_TOP_PAD = 16;
export const PET_WIDTH = FRAME_WIDTH + PET_SIDE_PAD * 2;
export const PET_HEIGHT = FRAME_HEIGHT + PET_TOP_PAD;

// Must match .speech-bubble width in src/renderer/styles/chat.css.
export const BUBBLE_WIDTH = 220;
export const BUBBLE_GAP = 4;
// The tallest desktop bubble (src/renderer/styles/chat.css and attention.css): four clamped lines
// at 12px × 1.35, an action line below them (2px + one line) and 16px padding, rounded up. The
// problem bubble's title and three-line body fit the same height.
export const BUBBLE_MAX_HEIGHT = 104;
// The bubble, its gap and room for its shadow above the cat.
export const BUBBLE_SPACE = 128;
// Room beside the bubble for its box shadow.
export const BUBBLE_SIDE_ROOM = 30;
export const BUBBLE_EDGE = 4;

export const DEFAULT_INSET = 36;

/**
 * The opaque idle footprint inside one frame: the union of the idle clip's
 * opaque pixels. This box must stay inside the work area so Dinosaurio can
 * always be grabbed; transparent margins may hang past a screen edge.
 */
export const CAT_BODY = { x: 60, y: 18, width: 104, height: 87 };

/**
 * Quick Bubble (docs/interface.md 2 and 6.10), all in DIP.
 * The width and maximum height are the design's. The bubble is laid out around
 * `CAT_BODY`, the cat's real footprint, not the 208x109 frame, so its pointer
 * lands on him and not on the transparent margin above his head.
 * The window is sized for the *maximum* bubble and never changes size while a
 * reply streams: the bubble grows inside the window, and every transparent
 * pixel around it stays click-through.
 */
export const QUICK_WIDTH = 340;
export const QUICK_MAX_HEIGHT = 260;
/** Below this the bubble is not usable; a work area that small is not a real screen. */
export const QUICK_MIN_HEIGHT = 96;
/** How far the 16px rotated-square pointer's tip reaches past the bubble's edge (16 / sqrt 2). */
export const QUICK_POINTER = 11;
/** Space between that tip and the cat's body. */
export const QUICK_GAP = 2;
/** From the bubble's edge to the cat's body: the pointer plus the gap. */
export const QUICK_REACH = QUICK_GAP + QUICK_POINTER;
/** Transparent room around the bubble so its drop shadow is not cut off by the window. */
export const QUICK_SHADOW_ROOM = 36;
/** The bubble keeps this far from the work area's edges. */
export const QUICK_EDGE = 4;
/** The pointer stays this far from the bubble's side (the corner radius plus room). */
export const QUICK_POINTER_MARGIN = 28;

/**
 * The pet window's fixed vertical layout. Resizing a transparent window
 * makes Windows present the previous frame at the new origin for a frame or two, so a
 * window that grew for the Quick Bubble showed Dinosaurio up and to the left for an
 * instant. The window therefore always reserves room for the tallest bubble above him
 * *and* below him, and the cat's frame sits at a constant `PET_CAT_TOP` from its top,
 * horizontally centred. Bubbles only change what the page draws, never the window.
 */
export const PET_ABOVE = Math.max(
  PET_TOP_PAD,
  BUBBLE_SPACE,
  QUICK_MAX_HEIGHT + QUICK_SHADOW_ROOM + QUICK_REACH - CAT_BODY.y,
);
export const PET_BELOW = Math.max(
  BUBBLE_SPACE,
  CAT_BODY.y + CAT_BODY.height + QUICK_REACH + QUICK_MAX_HEIGHT + QUICK_SHADOW_ROOM - FRAME_HEIGHT,
);
export const PET_CAT_TOP = PET_ABOVE;
export const PET_WINDOW_HEIGHT = PET_ABOVE + FRAME_HEIGHT + PET_BELOW;

/**
 * @param {number} value
 * @param {number} low
 * @param {number} high
 */
export const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/**
 * @param {Point | null | undefined} a
 * @param {Point | null | undefined} b
 */
export function samePoint(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y);
}

/**
 * @param {Rect | null | undefined} a
 * @param {Rect | null | undefined} b
 */
export function sameRect(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

/**
 * @param {Point} cat
 * @returns {Rect}
 */
export function bodyRect(cat) {
  return { x: cat.x + CAT_BODY.x, y: cat.y + CAT_BODY.y, width: CAT_BODY.width, height: CAT_BODY.height };
}

/**
 * @param {Point} cat
 * @returns {Rect}
 */
export function frameRect(cat) {
  return { x: cat.x, y: cat.y, width: FRAME_WIDTH, height: FRAME_HEIGHT };
}

/**
 * @param {Rect} rect
 * @returns {Point}
 */
export function rectCenter(rect) {
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
}

/**
 * @param {Rect} a
 * @param {Rect} b
 */
export function overlapArea(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * @param {Rect} outer
 * @param {Rect} inner
 */
export function containsRect(outer, inner) {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

/**
 * @param {Point} point
 * @param {Rect} rect
 */
function distanceToRect(point, rect) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

/**
 * Area of `rect` that falls on some work area. Displays do not overlap.
 * @param {Rect} rect
 * @param {Display[]} displays
 */
export function visibleArea(rect, displays) {
  let total = 0;
  for (const display of displays) total += overlapArea(rect, display.workArea);
  return total;
}

/**
 * True when the whole cat body is on usable screen, possibly across adjacent monitors.
 * @param {Point} cat
 * @param {Display[]} displays
 */
export function isReachable(cat, displays) {
  const body = bodyRect(cat);
  return visibleArea(body, displays) >= body.width * body.height;
}

/**
 * Display with the largest overlap, or the nearest one. Same rule as screen.getDisplayMatching.
 * @param {Rect} rect
 * @param {Display[]} displays
 * @returns {Display | null}
 */
export function displayMatching(rect, displays) {
  /** @type {Display | null} */
  let best = null;
  let bestArea = 0;
  for (const display of displays) {
    const area = overlapArea(rect, display.bounds);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best ?? displayNearestPoint(rectCenter(rect), displays);
}

/**
 * @param {Point} point
 * @param {Display[]} displays
 * @returns {Display | null}
 */
export function displayNearestPoint(point, displays) {
  /** @type {Display | null} */
  let best = null;
  let bestDistance = Infinity;
  for (const display of displays) {
    const distance = distanceToRect(point, display.bounds);
    if (distance < bestDistance) {
      best = display;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * @param {number} value
 * @param {number} low
 * @param {number} high
 */
function clampAxis(value, low, high) {
  return high < low ? Math.round((low + high) / 2) : clamp(value, low, high);
}

/**
 * Moves the cat the least distance that puts its body inside `workArea`.
 * @param {Point} cat
 * @param {Rect} workArea
 * @returns {Point}
 */
export function clampInto(cat, workArea) {
  return {
    x: clampAxis(cat.x, workArea.x - CAT_BODY.x, workArea.x + workArea.width - CAT_BODY.width - CAT_BODY.x),
    y: clampAxis(cat.y, workArea.y - CAT_BODY.y, workArea.y + workArea.height - CAT_BODY.height - CAT_BODY.y),
  };
}

/**
 * Keeps a reachable position; otherwise the closest position fully inside one work area.
 * @param {Point} cat
 * @param {Display[]} displays
 * @returns {Point}
 */
export function nearestReachable(cat, displays) {
  if (displays.length === 0 || isReachable(cat, displays)) return { x: cat.x, y: cat.y };
  /** @type {Point} */
  let best = { x: cat.x, y: cat.y };
  let bestDistance = Infinity;
  for (const display of displays) {
    const candidate = clampInto(cat, display.workArea);
    const distance = Math.hypot(candidate.x - cat.x, candidate.y - cat.y);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}
