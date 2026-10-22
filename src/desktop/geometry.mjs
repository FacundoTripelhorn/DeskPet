import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";

/**
 * Pet window geometry, in Electron screen coordinates (DIP).
 * `cat` is the top-left of the 208×109 frame canvas on screen. The window is
 * laid out around it with room reserved for every bubble, so showing or hiding a
 * bubble never moves or resizes the native window (Issue #42).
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

/**
 * The unread-reply marker (Issue #26), in frame pixels: a 12x12 box just right of his ears.
 * It is drawn over the window, never into the sprite, and this box (plus a 2 px margin) is clear
 * of every opaque pixel in every frame he plays, so it never covers his face or changes the art
 * (checked by src/renderer/unread-boundary.test.mjs). It starts at CAT_BODY's top, below the
 * Quick Bubble's pointer, and stays inside the fixed pet window (Issue #42).
 */
export const UNREAD_MARK = Object.freeze({ x: 164, y: 18, size: 12 });

/**
 * Quick Bubble (Issue #17, docs/DESIGN.md 2 and 6.10), all in DIP.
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
const QUICK_REACH = QUICK_GAP + QUICK_POINTER;
/** Transparent room around the bubble so its drop shadow is not cut off by the window. */
export const QUICK_SHADOW_ROOM = 36;
/** The bubble keeps this far from the work area's edges. */
export const QUICK_EDGE = 4;
/** The pointer stays this far from the bubble's side (the corner radius plus room). */
export const QUICK_POINTER_MARGIN = 28;

/**
 * The pet window's fixed vertical layout (Issue #42). Resizing a transparent window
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
 * Where the Quick Bubble goes for a cat at `cat`, on the display whose usable
 * `workArea` holds him. Pure and in DIP, so it is the same on every monitor and
 * scale factor: Electron already gives each work area in DIP.
 *
 * - Horizontally the bubble centres on the cat's body and shifts sideways, as far
 *   as needed, to stay `QUICK_EDGE` inside the work area. The pointer then moves
 *   along the bubble so it still lands on the cat (`pointerX`, from the bubble's
 *   left edge).
 * - Vertically it sits above him, and flips below when the full-height bubble does
 *   not fit above. The choice uses the maximum height, not the current content,
 *   so a growing reply never makes it jump. If neither side has room for the
 *   maximum, the roomier side wins and `maxHeight` shrinks to what is left.
 * - It never leaves the work area and never overlaps the idle body.
 *
 * `inset` is the distance from the cat frame's bottom edge (above) or top edge
 * (below) to the bubble's edge nearest the cat, which is where the renderer pins it.
 */
export function quickBubbleLayout(cat, workArea = null) {
  const half = QUICK_WIDTH / 2;
  const frameCenterX = cat.x + FRAME_WIDTH / 2;
  const bodyCenterX = cat.x + CAT_BODY.x + CAT_BODY.width / 2;
  let centerX = bodyCenterX;
  if (workArea) {
    const low = workArea.x + QUICK_EDGE + half;
    const high = workArea.x + workArea.width - QUICK_EDGE - half;
    centerX = low <= high ? clamp(bodyCenterX, low, high) : workArea.x + workArea.width / 2;
  }
  const offsetX = Math.round(centerX - frameCenterX);
  const left = frameCenterX + offsetX - half;
  const pointerX = Math.round(clamp(bodyCenterX - left, QUICK_POINTER_MARGIN, QUICK_WIDTH - QUICK_POINTER_MARGIN));

  const reach = QUICK_REACH;
  const bodyTop = cat.y + CAT_BODY.y;
  const bodyBottom = bodyTop + CAT_BODY.height;
  const roomAbove = workArea ? bodyTop - reach - (workArea.y + QUICK_EDGE) : Infinity;
  const roomBelow = workArea ? workArea.y + workArea.height - QUICK_EDGE - (bodyBottom + reach) : Infinity;
  let placement = "above";
  if (roomAbove < QUICK_MAX_HEIGHT) {
    if (roomBelow >= QUICK_MAX_HEIGHT || roomBelow > roomAbove) placement = "below";
  }
  const room = placement === "above" ? roomAbove : roomBelow;
  const maxHeight = Math.round(clamp(room, QUICK_MIN_HEIGHT, QUICK_MAX_HEIGHT));
  const inset = placement === "above"
    ? FRAME_HEIGHT - CAT_BODY.y + reach
    : CAT_BODY.y + CAT_BODY.height + reach;
  return { placement, offsetX, pointerX, inset, maxHeight };
}

/**
 * The bubble's rectangle on screen at its maximum height, from a `petLayout`
 * result that has a `quick` part. Tests and diagnostics use it to prove the
 * bubble stays on screen and clear of the cat.
 */
export function quickBubbleRect(layout) {
  const quick = layout?.quick;
  if (!quick) return null;
  const { bounds } = layout;
  const frameTop = bounds.y + layout.catOffset.y;
  const x = bounds.x + bounds.width / 2 + quick.offsetX - QUICK_WIDTH / 2;
  const y = quick.placement === "above"
    ? frameTop + FRAME_HEIGHT - quick.inset - quick.maxHeight
    : frameTop + quick.inset;
  return { x, y, width: QUICK_WIDTH, height: quick.maxHeight };
}

/**
 * Where the short reply preview goes: above the cat, or below when it does not fit
 * above, shifted sideways (within half a frame) to stay inside the work area.
 */
export function speechBubbleLayout(cat, workArea = null) {
  const centerX = cat.x + FRAME_WIDTH / 2;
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
  return { placement, offsetX };
}

/**
 * Window bounds around a fixed cat. They depend only on where the cat is (and his work
 * area), never on which bubble is showing, so opening or closing the Quick Bubble or the
 * reply preview never calls `setBounds` (Issue #42). The window is centered on the cat
 * horizontally and keeps his frame `PET_CAT_TOP` from its top, so the renderer can pin him
 * with constants and is right from its first frame, whatever the layout IPC is doing.
 * Its width covers both bubbles' sideways shift, so it changes only when a drag or a
 * display change brings him near a work-area edge.
 *
 * `quick` and `bubble` choose which bubble the renderer is told to draw (the Quick Bubble
 * wins, because the preview is hidden while it is open).
 */
export function petLayout(cat, { bubble = false, quick = false, workArea = null } = {}) {
  const centerX = cat.x + FRAME_WIDTH / 2;
  const place = quickBubbleLayout(cat, workArea);
  const speech = speechBubbleLayout(cat, workArea);
  const halfWidth = Math.max(
    FRAME_WIDTH / 2 + PET_SIDE_PAD,
    Math.abs(place.offsetX) + QUICK_WIDTH / 2 + QUICK_SHADOW_ROOM,
    Math.abs(speech.offsetX) + BUBBLE_WIDTH / 2 + BUBBLE_SIDE_ROOM,
  );
  return {
    bounds: { x: centerX - halfWidth, y: cat.y - PET_CAT_TOP, width: halfWidth * 2, height: PET_WINDOW_HEIGHT },
    catOffset: { x: halfWidth - FRAME_WIDTH / 2, y: PET_CAT_TOP },
    bubble: bubble && !quick ? speech : null,
    quick: quick ? place : null,
  };
}

/**
 * Layout for the transparent panel window in Electron DIP coordinates.
 * The existing 14px panel-root padding is reserved for the decorative tail;
 * the tail is never drawn outside BrowserWindow bounds, where it would clip.
 * Both the renderer and geometry tests consume this single placement decision.
 */
export function panelShellLayout(cat, workArea, { width: desiredWidth, height: preferred, gap = 10, minHeight = 420 }) {
  const width = Math.min(desiredWidth, Math.max(1, workArea.width));
  const height = Math.min(preferred, Math.max(Math.min(minHeight, workArea.height), workArea.height - 16));
  const right = workArea.x + workArea.width;
  const bottom = workArea.y + workArea.height;
  const head = { x: cat.x + CAT_BODY.x + CAT_BODY.width / 2, y: cat.y + 34 };
  const besideRight = cat.x + FRAME_WIDTH + PET_SIDE_PAD + gap;
  const besideLeft = cat.x - PET_SIDE_PAD - gap - width;
  const preferredX = besideRight + width <= right ? besideRight : besideLeft;
  const x = clamp(preferredX, workArea.x, right - width);
  // Align near the head, then clamp inside this display's usable area.
  const y = clamp(head.y - 64, workArea.y, bottom - height);
  const edge = x + width / 2 >= head.x ? "left" : "right";
  // The tail is 14x24. Its center aims at the head, inside the panel window.
  const top = clamp(head.y - y - 12, 24, Math.max(24, height - 60));
  return {
    bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) },
    tail: { edge, top: Math.round(top) },
  };
}

/** Backward-compatible panel geometry helper, used by existing placement tests. */
export function panelBounds(cat, workArea, options) {
  return panelShellLayout(cat, workArea, options).bounds;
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
