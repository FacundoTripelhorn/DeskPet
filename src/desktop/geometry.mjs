import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";

/**
 * Pet window geometry, in Electron screen coordinates (DIP).
 * `cat` is the top-left of the 208×109 frame canvas on screen. The window is
 * laid out around it, so opening or closing the speech bubble never moves the cat.
 * Displays are plain `{ id, bounds, workArea }` objects; Electron's Display fits.
 */

export const PET_SIDE_PAD = 8;
export const PET_TOP_PAD = 16;
export const PET_WIDTH = FRAME_WIDTH + PET_SIDE_PAD * 2;
export const PET_HEIGHT = FRAME_HEIGHT + PET_TOP_PAD;

// Must match .speech-bubble width in styles.css.
export const BUBBLE_WIDTH = 220;
export const BUBBLE_GAP = 4;
// Four clamped lines at 12px × 1.35 plus 16px padding (styles.css), rounded up.
export const BUBBLE_MAX_HEIGHT = 84;
export const BUBBLE_SPACE = 108;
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

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

export function samePoint(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y);
}

export function sameRect(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

export function bodyRect(cat) {
  return { x: cat.x + CAT_BODY.x, y: cat.y + CAT_BODY.y, width: CAT_BODY.width, height: CAT_BODY.height };
}

export function frameRect(cat) {
  return { x: cat.x, y: cat.y, width: FRAME_WIDTH, height: FRAME_HEIGHT };
}

export function rectCenter(rect) {
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
}

export function overlapArea(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

export function containsRect(outer, inner) {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

function distanceToRect(point, rect) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

/** Area of `rect` that falls on some work area. Displays do not overlap. */
export function visibleArea(rect, displays) {
  let total = 0;
  for (const display of displays) total += overlapArea(rect, display.workArea);
  return total;
}

/** True when the whole cat body is on usable screen, possibly across adjacent monitors. */
export function isReachable(cat, displays) {
  const body = bodyRect(cat);
  return visibleArea(body, displays) >= body.width * body.height;
}

/** Display with the largest overlap, or the nearest one. Same rule as screen.getDisplayMatching. */
export function displayMatching(rect, displays) {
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

export function displayNearestPoint(point, displays) {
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

function clampAxis(value, low, high) {
  return high < low ? Math.round((low + high) / 2) : clamp(value, low, high);
}

/** Moves the cat the least distance that puts its body inside `workArea`. */
export function clampInto(cat, workArea) {
  return {
    x: clampAxis(cat.x, workArea.x - CAT_BODY.x, workArea.x + workArea.width - CAT_BODY.width - CAT_BODY.x),
    y: clampAxis(cat.y, workArea.y - CAT_BODY.y, workArea.y + workArea.height - CAT_BODY.height - CAT_BODY.y),
  };
}

/** Keeps a reachable position; otherwise the closest position fully inside one work area. */
export function nearestReachable(cat, displays) {
  if (displays.length === 0 || isReachable(cat, displays)) return { x: cat.x, y: cat.y };
  let best = null;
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

/** Where the body sits in the work area, 0..1 per axis. 1,1 is the bottom-right corner. */
export function relativeIn(cat, workArea) {
  const spanX = workArea.width - CAT_BODY.width;
  const spanY = workArea.height - CAT_BODY.height;
  return {
    x: spanX > 0 ? clamp((cat.x + CAT_BODY.x - workArea.x) / spanX, 0, 1) : 0.5,
    y: spanY > 0 ? clamp((cat.y + CAT_BODY.y - workArea.y) / spanY, 0, 1) : 0.5,
  };
}

export function fromRelative(relative, workArea) {
  const spanX = Math.max(0, workArea.width - CAT_BODY.width);
  const spanY = Math.max(0, workArea.height - CAT_BODY.height);
  return clampInto({
    x: Math.round(workArea.x + relative.x * spanX - CAT_BODY.x),
    y: Math.round(workArea.y + relative.y * spanY - CAT_BODY.y),
  }, workArea);
}

/** First-run spot: the pet window 36px in from the bottom-right of the work area. */
export function defaultCatPosition(workArea) {
  return clampInto({
    x: workArea.x + workArea.width - DEFAULT_INSET - PET_WIDTH + PET_SIDE_PAD,
    y: workArea.y + workArea.height - DEFAULT_INSET - PET_HEIGHT + PET_TOP_PAD,
  }, workArea);
}

/**
 * Window bounds around a fixed cat. The window is always centered on the cat
 * horizontally, so the renderer can center the canvas and stay correct during a
 * resize. The bubble goes above the cat, or below when there is no room above,
 * and shifts sideways to stay inside the work area.
 */
export function petLayout(cat, { bubble = false, workArea = null } = {}) {
  const centerX = cat.x + FRAME_WIDTH / 2;
  if (!bubble) {
    return {
      bounds: { x: cat.x - PET_SIDE_PAD, y: cat.y - PET_TOP_PAD, width: PET_WIDTH, height: PET_HEIGHT },
      catOffset: { x: PET_SIDE_PAD, y: PET_TOP_PAD },
      bubble: null,
    };
  }
  const half = BUBBLE_WIDTH / 2;
  let offsetX = 0;
  let placement = "above";
  if (workArea) {
    const low = workArea.x + BUBBLE_EDGE + half - centerX;
    const high = workArea.x + workArea.width - BUBBLE_EDGE - half - centerX;
    if (low <= high) offsetX = clamp(0, low, high);
    offsetX = Math.round(clamp(offsetX, -FRAME_WIDTH / 2, FRAME_WIDTH / 2));
    const fitsAbove = cat.y - BUBBLE_GAP - BUBBLE_MAX_HEIGHT >= workArea.y;
    const fitsBelow = cat.y + FRAME_HEIGHT + BUBBLE_GAP + BUBBLE_MAX_HEIGHT <= workArea.y + workArea.height;
    if (!fitsAbove && fitsBelow) placement = "below";
  }
  const halfWidth = Math.max(FRAME_WIDTH / 2 + PET_SIDE_PAD, Math.abs(offsetX) + half + BUBBLE_SIDE_ROOM);
  const height = FRAME_HEIGHT + BUBBLE_SPACE;
  const x = centerX - halfWidth;
  const y = placement === "above" ? cat.y + FRAME_HEIGHT - height : cat.y;
  return {
    bounds: { x, y, width: halfWidth * 2, height },
    catOffset: { x: cat.x - x, y: cat.y - y },
    bubble: { placement, offsetX },
  };
}

/** Conversation panel beside the cat, inside the work area of the cat's display. */
export function panelBounds(cat, workArea, { width, height: preferred, gap = 10, minHeight = 420 }) {
  const height = Math.min(preferred, Math.max(Math.min(minHeight, workArea.height), workArea.height - 16));
  const right = workArea.x + workArea.width;
  const bottom = workArea.y + workArea.height;
  let x = cat.x + FRAME_WIDTH + PET_SIDE_PAD + gap;
  if (x + width > right) x = cat.x - PET_SIDE_PAD - gap - width;
  x = Math.max(workArea.x, Math.min(x, right - width));
  let y = Math.min(cat.y - PET_TOP_PAD, bottom - height);
  y = Math.max(workArea.y, y);
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/**
 * Where the cat should be for a remembered placement on the current displays.
 * `intent` is `{ cat, displayId, relative }`. A reachable remembered spot is kept.
 * If its monitor is still there but the spot is not, the same relative spot on
 * that monitor is used. If the monitor is gone, the same relative spot on the
 * nearest remaining monitor is used and the result is marked `displaced`.
 */
export function resolvePlacement(intent, displays) {
  if (displays.length === 0) return { cat: { ...intent.cat }, displayId: intent.displayId, displaced: false };
  const home = displays.find((display) => display.id === intent.displayId) ?? null;
  if (isReachable(intent.cat, displays)) {
    const displayId = home ? home.id : displayMatching(bodyRect(intent.cat), displays).id;
    return { cat: { ...intent.cat }, displayId, displaced: false };
  }
  if (home) {
    return { cat: nearestReachable(fromRelative(intent.relative, home.workArea), displays), displayId: home.id, displaced: false };
  }
  const fallback = displayNearestPoint(rectCenter(bodyRect(intent.cat)), displays);
  return {
    cat: nearestReachable(fromRelative(intent.relative, fallback.workArea), displays),
    displayId: fallback.id,
    displaced: true,
  };
}
