/**
 * Where the bubbles and the panel go around Dinosaurio, in DIP. Pure functions of where he is
 * and his display's work area (geometry.mjs has the sizes and the rectangle helpers).
 */
import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import {
  BUBBLE_EDGE,
  BUBBLE_GAP,
  BUBBLE_MAX_HEIGHT,
  BUBBLE_SIDE_ROOM,
  BUBBLE_WIDTH,
  CAT_BODY,
  PET_CAT_TOP,
  PET_SIDE_PAD,
  PET_WINDOW_HEIGHT,
  QUICK_EDGE,
  QUICK_MAX_HEIGHT,
  QUICK_MIN_HEIGHT,
  QUICK_POINTER_MARGIN,
  QUICK_REACH,
  QUICK_SHADOW_ROOM,
  QUICK_WIDTH,
  clamp,
} from "./geometry.mjs";

/** Which side of Dinosaurio a bubble sits on. */
export const Placement = Object.freeze({ ABOVE: "above", BELOW: "below" });

/** The panel's default gap beside the pet window, and the height it keeps when it can. */
const PANEL_GAP = 10;
const PANEL_MIN_HEIGHT = 420;

/**
 * @typedef {import("./geometry.mjs").Point} Point
 * @typedef {import("./geometry.mjs").Rect} Rect
 * @typedef {typeof Placement[keyof typeof Placement]} PlacementName
 * @typedef {{ placement: PlacementName, offsetX: number, pointerX: number, inset: number, maxHeight: number }} QuickLayout
 * @typedef {{ placement: PlacementName, offsetX: number }} SpeechLayout
 * @typedef {{ bounds: Rect, catOffset: Point, bubble: SpeechLayout | null, quick: QuickLayout | null }} PetLayout
 * @typedef {{ width: number, height: number, gap?: number, minHeight?: number }} PanelOptions
 */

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
 * @param {Point} cat
 * @param {Rect | null} [workArea]
 * @returns {QuickLayout}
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
  /** @type {PlacementName} */
  let placement = Placement.ABOVE;
  if (roomAbove < QUICK_MAX_HEIGHT) {
    if (roomBelow >= QUICK_MAX_HEIGHT || roomBelow > roomAbove) placement = Placement.BELOW;
  }
  const room = placement === Placement.ABOVE ? roomAbove : roomBelow;
  const maxHeight = Math.round(clamp(room, QUICK_MIN_HEIGHT, QUICK_MAX_HEIGHT));
  const inset = placement === Placement.ABOVE
    ? FRAME_HEIGHT - CAT_BODY.y + reach
    : CAT_BODY.y + CAT_BODY.height + reach;
  return { placement, offsetX, pointerX, inset, maxHeight };
}

/**
 * The bubble's rectangle on screen at its maximum height, from a `petLayout`
 * result that has a `quick` part. Tests and diagnostics use it to prove the
 * bubble stays on screen and clear of the cat.
 * @param {PetLayout | null | undefined} layout
 * @returns {Rect | null}
 */
export function quickBubbleRect(layout) {
  if (!layout?.quick) return null;
  const { quick, bounds, catOffset } = layout;
  const frameTop = bounds.y + catOffset.y;
  const x = bounds.x + bounds.width / 2 + quick.offsetX - QUICK_WIDTH / 2;
  const y = quick.placement === Placement.ABOVE
    ? frameTop + FRAME_HEIGHT - quick.inset - quick.maxHeight
    : frameTop + quick.inset;
  return { x, y, width: QUICK_WIDTH, height: quick.maxHeight };
}

/**
 * Where the short reply preview goes: above the cat, or below when it does not fit
 * above, shifted sideways (within half a frame) to stay inside the work area.
 * @param {Point} cat
 * @param {Rect | null} [workArea]
 * @returns {SpeechLayout}
 */
export function speechBubbleLayout(cat, workArea = null) {
  const centerX = cat.x + FRAME_WIDTH / 2;
  const half = BUBBLE_WIDTH / 2;
  let offsetX = 0;
  /** @type {PlacementName} */
  let placement = Placement.ABOVE;
  if (workArea) {
    const low = workArea.x + BUBBLE_EDGE + half - centerX;
    const high = workArea.x + workArea.width - BUBBLE_EDGE - half - centerX;
    if (low <= high) offsetX = clamp(0, low, high);
    offsetX = Math.round(clamp(offsetX, -FRAME_WIDTH / 2, FRAME_WIDTH / 2));
    const fitsAbove = cat.y - BUBBLE_GAP - BUBBLE_MAX_HEIGHT >= workArea.y;
    const fitsBelow = cat.y + FRAME_HEIGHT + BUBBLE_GAP + BUBBLE_MAX_HEIGHT <= workArea.y + workArea.height;
    if (!fitsAbove && fitsBelow) placement = Placement.BELOW;
  }
  return { placement, offsetX };
}

/**
 * Window bounds around a fixed cat. They depend only on where the cat is (and his work
 * area), never on which bubble is showing, so opening or closing the Quick Bubble or the
 * reply preview never calls `setBounds`. The window is centered on the cat
 * horizontally and keeps his frame `PET_CAT_TOP` from its top, so the renderer can pin him
 * with constants and is right from its first frame, whatever the layout IPC is doing.
 * Its width covers both bubbles' sideways shift, so it changes only when a drag or a
 * display change brings him near a work-area edge.
 *
 * `quick` and `bubble` choose which bubble the renderer is told to draw (the Quick Bubble
 * wins, because the preview is hidden while it is open).
 * @param {Point} cat
 * @param {{ bubble?: boolean, quick?: boolean, workArea?: Rect | null }} [options]
 * @returns {PetLayout}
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
 * @param {Point} cat
 * @param {Rect} workArea
 * @param {PanelOptions} options
 * @returns {{ bounds: Rect, tail: { edge: "left" | "right", top: number } }}
 */
export function panelShellLayout(cat, workArea, { width: desiredWidth, height: preferred, gap = PANEL_GAP, minHeight = PANEL_MIN_HEIGHT }) {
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

/**
 * Backward-compatible panel geometry helper, used by existing placement tests.
 * @param {Point} cat
 * @param {Rect} workArea
 * @param {PanelOptions} options
 */
export function panelBounds(cat, workArea, options) {
  return panelShellLayout(cat, workArea, options).bounds;
}
