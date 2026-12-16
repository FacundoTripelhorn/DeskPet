/**
 * Where Dinosaurio goes on the current displays: the first-run spot, the remembered spot kept
 * as a relative position, and what happens to it when monitors change. In DIP, like
 * geometry.mjs.
 */
import {
  CAT_BODY,
  DEFAULT_INSET,
  PET_HEIGHT,
  PET_SIDE_PAD,
  PET_TOP_PAD,
  PET_WIDTH,
  bodyRect,
  clamp,
  clampInto,
  displayMatching,
  displayNearestPoint,
  isReachable,
  nearestReachable,
  rectCenter,
} from "./geometry.mjs";

/**
 * @typedef {import("./geometry.mjs").Point} Point
 * @typedef {import("./geometry.mjs").Rect} Rect
 * @typedef {import("./geometry.mjs").Display} Display
 */

/**
 * Where the body sits in the work area, 0..1 per axis. 1,1 is the bottom-right corner.
 * @param {Point} cat
 * @param {Rect} workArea
 * @returns {Point}
 */
export function relativeIn(cat, workArea) {
  const spanX = workArea.width - CAT_BODY.width;
  const spanY = workArea.height - CAT_BODY.height;
  return {
    x: spanX > 0 ? clamp((cat.x + CAT_BODY.x - workArea.x) / spanX, 0, 1) : 0.5,
    y: spanY > 0 ? clamp((cat.y + CAT_BODY.y - workArea.y) / spanY, 0, 1) : 0.5,
  };
}

/**
 * @param {Point} relative
 * @param {Rect} workArea
 * @returns {Point}
 */
export function fromRelative(relative, workArea) {
  const spanX = Math.max(0, workArea.width - CAT_BODY.width);
  const spanY = Math.max(0, workArea.height - CAT_BODY.height);
  return clampInto({
    x: Math.round(workArea.x + relative.x * spanX - CAT_BODY.x),
    y: Math.round(workArea.y + relative.y * spanY - CAT_BODY.y),
  }, workArea);
}

/**
 * First-run spot: the pet window 36px in from the bottom-right of the work area.
 * @param {Rect} workArea
 * @returns {Point}
 */
export function defaultCatPosition(workArea) {
  return clampInto({
    x: workArea.x + workArea.width - DEFAULT_INSET - PET_WIDTH + PET_SIDE_PAD,
    y: workArea.y + workArea.height - DEFAULT_INSET - PET_HEIGHT + PET_TOP_PAD,
  }, workArea);
}

/**
 * Where the cat should be for a remembered placement on the current displays.
 * `intent` is `{ cat, displayId, relative }`. A reachable remembered spot is kept.
 * If its monitor is still there but the spot is not, the same relative spot on
 * that monitor is used. If the monitor is gone, the same relative spot on the
 * nearest remaining monitor is used and the result is marked `displaced`.
 * @param {{ cat: Point, displayId: number | null, relative: Point }} intent
 * @param {Display[]} displays
 * @returns {{ cat: Point, displayId: number | null, displaced: boolean }}
 */
export function resolvePlacement(intent, displays) {
  const [first] = displays;
  if (!first) return { cat: { ...intent.cat }, displayId: intent.displayId, displaced: false };
  // With at least one display, matching and nearest always find one; `first` only satisfies the types.
  const home = displays.find((display) => display.id === intent.displayId) ?? null;
  if (isReachable(intent.cat, displays)) {
    const displayId = home ? home.id : (displayMatching(bodyRect(intent.cat), displays) ?? first).id;
    return { cat: { ...intent.cat }, displayId, displaced: false };
  }
  if (home) {
    return { cat: nearestReachable(fromRelative(intent.relative, home.workArea), displays), displayId: home.id, displaced: false };
  }
  const fallback = displayNearestPoint(rectCenter(bodyRect(intent.cat)), displays) ?? first;
  return {
    cat: nearestReachable(fromRelative(intent.relative, fallback.workArea), displays),
    displayId: fallback.id,
    displaced: true,
  };
}
